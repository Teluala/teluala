/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { alignLatest, checkExisting, checkFiles, registry, waitForPublication } from './release.mjs';
import { releasePackages } from './packages.mjs';

test('release order contains all seven packages and places dependencies first', () => {
  assert.deepEqual(releasePackages.map((pkg) => pkg.name), [
    'teluala', '@teluala/terrain', '@teluala/raster', '@teluala/vector',
    '@teluala/vector-presets', '@teluala/render-primitives', '@teluala/gltf',
  ]);
  for (const pkg of releasePackages) assert.match(pkg.path, /^packages\/[a-z-]+$/);
});

test('preset tarballs include only the two declared schemas and their types', () => {
  const files = ['package.json', 'README.md', 'LICENSE', 'types.d.ts',
    'openmaptiles/index.mjs', 'openmaptiles/index.d.mts', 'protomaps/index.mjs', 'protomaps/index.d.mts'];
  assert.doesNotThrow(() => checkFiles(files, '@teluala/vector-presets'));
  assert.throws(() => checkFiles(files.filter((file) => file !== 'protomaps/index.d.mts'), '@teluala/vector-presets'), /missing/);
  assert.throws(() => checkFiles([...files, 'another-schema/index.mjs'], '@teluala/vector-presets'), /unexpected/);
});

test('post-publication verification tolerates registry propagation but never a different tarball', async () => {
  const entry = { name: 'teluala', version: '0.1.0-beta.3', integrity: 'sha512-reviewed' };
  let calls = 0;
  let sleeps = 0;
  const lookup = async (path) => {
    calls++;
    if (calls === 1) return null;
    if (path.includes('/')) return { ...entry, dist: { integrity: entry.integrity } };
    return { 'dist-tags': { beta: calls >= 5 ? entry.version : 'old' } };
  };
  await waitForPublication(entry, { lookup, sleep: async () => { sleeps++; } });
  assert.equal(sleeps, 2);
  await assert.rejects(waitForPublication(entry, {
    lookup: async () => ({ ...entry, dist: { integrity: 'sha512-wrong' } }),
    sleep: async () => { throw new Error('Should not retry mismatched artifacts'); },
  }), /Registry artifact differs/);
  await assert.rejects(waitForPublication(entry, {
    lookup: async () => null, sleep: async () => {}, attempts: 2,
  }), /visibility timed out/);
});

test('only registry 404 means absent; permissions and network errors stop publication', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ status: 404 });
    assert.equal(await registry('teluala/0.1.0-beta.3'), null);
    for (const status of [403, 429, 500]) {
      globalThis.fetch = async () => ({ status, ok: false });
      await assert.rejects(registry('teluala/0.1.0-beta.3'), /Registry lookup failed/);
    }
    globalThis.fetch = async () => { throw new Error('Network unavailable'); };
    await assert.rejects(registry('teluala/0.1.0-beta.3'), /Network unavailable/);
  } finally {
    globalThis.fetch = original;
  }
});

test('a partial release can skip only the exact existing tarball', () => {
  const entry = { name: 'teluala', version: '0.1.0-beta.3', integrity: 'sha512-reviewed' };
  const metadata = { ...entry, dist: { integrity: entry.integrity } };
  assert.doesNotThrow(() => checkExisting(metadata, entry));
  assert.throws(() => checkExisting({ ...metadata, dist: { integrity: 'sha512-different' } }, entry), /differs/);
  assert.throws(() => checkExisting({ ...metadata, version: '0.1.0-beta.2' }, entry), /version mismatch/);
});

test('worker and CDN artifacts must be present before any package is published', () => {
  const files = ['package.json', 'README.md', 'LICENSE', 'dist/index.js', 'dist/index.d.ts'];
  assert.throws(() => checkFiles(files, 'teluala'), /missing dist\/teluala.min.js/);
  assert.throws(() => checkFiles(files, '@teluala/terrain'), /missing dist\/demWorker.js/);
  assert.throws(() => checkFiles(files, '@teluala/vector'), /missing dist\/mvtWorkerEntry.js/);
  assert.doesNotThrow(() => checkFiles([...files, 'dist/teluala.min.js'], 'teluala'));
  assert.throws(() => checkFiles([...files, '.npmrc'], '@teluala/raster'), /unexpected file/);
  assert.throws(() => checkFiles([...files, 'dist/index.js.map'], '@teluala/raster'), /unexpected file/);
});

test('the default wait covers several minutes of registry propagation', async () => {
  const entry = { name: 'teluala', version: '0.1.0-beta.4', integrity: 'sha512-reviewed' };
  let waited = 0;
  await assert.rejects(waitForPublication(entry, {
    lookup: async () => null, sleep: async (ms) => { waited += ms; },
  }), /visibility timed out/);
  assert.ok(waited >= 5 * 60 * 1000, `waited ${waited} ms`);
});

test('the wait can follow the latest tag', async () => {
  const entry = { name: 'teluala', version: '0.1.0-beta.4', integrity: 'sha512-reviewed' };
  let calls = 0;
  const lookup = async (path) => {
    if (path.includes('/')) return { ...entry, dist: { integrity: entry.integrity } };
    calls++;
    return { 'dist-tags': { beta: entry.version, latest: calls >= 3 ? entry.version : '0.1.0-beta.3' } };
  };
  await waitForPublication(entry, { lookup, tag: 'latest', sleep: async () => {} });
  assert.equal(calls, 3);
});

test('latest moves to the release version only where it differs, and only when beta is the release', async () => {
  const entries = [
    { name: 'teluala', version: '0.1.0-beta.4' },
    { name: '@teluala/gltf', version: '0.1.0-beta.4' },
  ];
  const tags = { teluala: { beta: '0.1.0-beta.4', latest: '0.1.0-beta.3' }, '@teluala/gltf': { beta: '0.1.0-beta.4', latest: '0.1.0-beta.4' } };
  const lookup = async (path) => ({ 'dist-tags': tags[decodeURIComponent(path)] });
  const added = [];
  const waited = [];
  await alignLatest(entries, {
    lookup, addTag: async (spec) => { added.push(spec); return 0; }, wait: async (entry) => { waited.push(entry.name); },
  });
  assert.deepEqual(added, ['teluala@0.1.0-beta.4']);
  assert.deepEqual(waited, ['teluala']);

  tags.teluala.beta = '0.1.0-beta.3';
  await assert.rejects(alignLatest(entries, { lookup, addTag: async () => 0, wait: async () => {} }), /beta is not the release version/);
  tags.teluala.beta = '0.1.0-beta.4';
  await assert.rejects(alignLatest(entries, { lookup, addTag: async () => 1, wait: async () => {} }), /Setting latest failed/);
});
