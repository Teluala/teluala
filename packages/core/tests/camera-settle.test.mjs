/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ecef, WGS84_A } from '../dist/math3d.js';
import { cameraEye, geodetic, settleLookAt } from '../dist/cameraMath.js';
import { CAMERA_LIMITS, GlobeEngine, changeDetector } from '../dist/engine.js';

const M = 1 / 6378137;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('geodetic() inverts ecef() for points at camera altitudes', () => {
  for (const [lon, lat, alt] of [
    [0, 0, 0],
    [12.5, -7.25, 1500 * M],
    [-120.5, -45.25, 2.4],
    [179.9, 84.9, 0.012],
    [10, -89.9, 1e-4],
  ]) {
    const g = geodetic(ecef(lon, lat, alt));
    assert.ok(Math.abs(g.lon - lon) < 1e-9, `lon ${lon}`);
    assert.ok(Math.abs(g.lat - lat) < 1e-9, `lat ${lat}`);
    assert.ok(Math.abs(g.alt - alt) < 1e-9, `alt ${alt}`);
  }
});

const cam = { lon: 10.5, lat: 20.25, range: 5.57e-4, heading: 0.3, pitch: -0.785, roll: 0 };

test('settleLookAt keeps the eye fixed and puts the look-at point on the ground', () => {
  const ground = (lon, lat) => (300 + 2000 * (lon - 10.5) + 500 * (lat - 20.25)) * M;
  const before = cameraEye(cam, 0);
  const s = settleLookAt(cam, 0, ground, CAMERA_LIMITS);
  assert.ok(s, 'settles');
  const after = cameraEye({ ...s, roll: 0 }, s.targetAlt);
  assert.ok(dist(before, after) < 1e-9, `eye moved ${dist(before, after) / M} m`);
  assert.ok(Math.abs(s.targetAlt - ground(s.lon, s.lat)) < 1e-9, 'look-at on the ground');
  assert.ok(
    s.range < cam.range,
    'looking down, ground above the stale look-at meets the ray sooner',
  );
  assert.ok(Math.abs(s.heading - cam.heading) < 1e-3 && Math.abs(s.pitch - cam.pitch) < 1e-3);
});

test('settleLookAt: moving the eye instead shifts the picture', () => {
  const h = 300 * M;
  const before = cameraEye(cam, 0);
  const moved = cameraEye(cam, h);
  assert.ok(dist(before, moved) > 299 * M);
});

test('settleLookAt converges on a slope facing the camera that is steeper than the line of sight', () => {
  const steep = { ...cam, heading: 0, pitch: -Math.PI / 4 };
  const latA = cam.lat - 500 / 111320;
  const ground = (lon, lat) => Math.min(1500, Math.max(0, 2 * (lat - latA) * 111320)) * M;
  const before = cameraEye(steep, 0);
  const s = settleLookAt(steep, 0, ground, CAMERA_LIMITS);
  assert.ok(s, 'converges');
  const after = cameraEye({ ...s, roll: 0 }, s.targetAlt);
  assert.ok(dist(before, after) < 1e-9, `eye moved ${dist(before, after) / M} m`);
  assert.ok(Math.abs(s.targetAlt - ground(s.lon, s.lat)) < 1e-9, 'look-at on the ground');
  assert.ok(
    s.targetAlt > 100 * M && s.targetAlt < 1400 * M,
    'the look-at is on the slope, not the flat top',
  );
});

test('settleLookAt returns null when the line of sight is too shallow or leaves the limits', () => {
  const flat = () => 300 * M;
  assert.equal(settleLookAt({ ...cam, pitch: -0.02 }, 0, flat, CAMERA_LIMITS), null);
  assert.equal(
    settleLookAt({ ...cam, range: CAMERA_LIMITS.rangeMin * 1.01 }, 0, () => 100 * M, CAMERA_LIMITS),
    null,
    'ground 100 m above the look-at would need a range under rangeMin',
  );
  assert.equal(
    settleLookAt(cam, 0, () => 0, CAMERA_LIMITS)?.range.toFixed(12),
    cam.range.toFixed(12),
  );
});

test('settleLookAt handles the look-at point already on the ground (no change)', () => {
  const s = settleLookAt(cam, 300 * M, () => 300 * M, CAMERA_LIMITS);
  assert.ok(s);
  assert.ok(Math.abs(s.range - cam.range) < 1e-12 && Math.abs(s.lon - cam.lon) < 1e-12);
});

test('engine: settling onto ground at height 0 is a settle, not a failure (the eye stays put on every frame)', () => {
  const engine = Object.create(GlobeEngine.prototype);
  const c = { ...cam };
  const before = cameraEye(c, 300 * M);
  Object.assign(engine, {
    camera: c,
    camTargetAlt: 300 * M,
    anchorLookAt: false,
    cameraMoved: changeDetector(),
    camAltQuietAt: 0,
    ownCameraSig: '',
    cameraLimits: CAMERA_LIMITS,
    altitudeToWorld: (h) => h * M,
    terrainHeightMeters: () => 0,
  });
  engine.cameraMoved(c.lon, c.lat, c.range, c.heading, c.pitch, c.roll);
  for (let frame = 0; frame < 5; frame++) engine.updateCamTargetAlt(1000 + frame);
  assert.equal(engine.camTargetAlt, 0, 'look-at altitude is exactly the ground height');
  const after = cameraEye(c, engine.camTargetAlt);
  assert.ok(dist(before, after) < 0.05 * M, `eye moved ${dist(before, after) / M} m`);
});
