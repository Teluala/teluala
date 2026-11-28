/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { GlobeEngine, ControllerLayer } from '../dist/index.js';

test('layer diagnostics are sampled on request and track attachment order', () => {
  const engine = Object.create(GlobeEngine.prototype);
  let requests = 0;
  engine.layers = [
    { name: 'base', sortKey: 10 },
    {
      name: 'models',
      sortKey: 100,
      snapshot() {
        requests++;
        return { bytes: 64 };
      },
    },
  ];
  assert.deepEqual(engine.layerStats(), [
    { name: 'base', sortKey: 10, snapshot: null },
    { name: 'models', sortKey: 100, snapshot: { bytes: 64 } },
  ]);
  assert.equal(requests, 1);
  engine.layers.splice(1, 1);
  assert.equal(engine.layerStats().length, 1);
  assert.equal(requests, 1);
});

test('controller layers expose entry count and independent controller/backend diagnostics', () => {
  class Layer extends ControllerLayer {
    constructor(options) {
      super('test', options, { name: 'test', sortKey: 0 });
    }
  }
  const layer = new Layer({
    controller: {
      update: () => ({ entries: ['a', 'b'] }),
      snapshot: () => ({ tiles: 2 }),
      destroy() {},
    },
    backend: { init() {}, draw() {}, snapshot: () => ({ textures: 1 }), destroy() {} },
  });
  layer.init({ invalidate() {} });
  layer.update({});
  assert.deepEqual(layer.snapshot(), {
    entries: 2,
    controller: { tiles: 2 },
    backend: { textures: 1 },
  });
  layer.destroy();
  assert.throws(() => layer.snapshot(), /destroyed/);
});
