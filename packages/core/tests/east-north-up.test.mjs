/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { eastNorthUp, geodeticNormal } from '../dist/index.js';
import { v3 } from '../dist/math3d.js';

test('local basis agrees with geodetic up and the cross-product basis over the globe', () => {
  for (const lat of [-89.9, -60, 0, 60, 89.9]) {
    for (let lon = -180; lon <= 180; lon += 15) {
      const { east, north, up } = eastNorthUp(lon, lat);
      const expectedUp = geodeticNormal(lon, lat);
      const expectedEast = v3.norm(v3.cross([0, 0, 1], expectedUp));
      const expectedNorth = v3.cross(expectedUp, expectedEast);
      for (const [actual, expected] of [
        [east, expectedEast],
        [north, expectedNorth],
        [up, expectedUp],
      ]) {
        const where = `lon ${lon} lat ${lat}`;
        actual.forEach((value, i) =>
          assert.ok(
            Math.abs(value - expected[i]) < 1e-14,
            `${where}: component ${i} is ${value}, expected ${expected[i]}`,
          ),
        );
        const length = Math.hypot(...actual);
        assert.ok(Math.abs(length - 1) < 1e-14, `${where}: basis vector length ${length}`);
      }
    }
  }
});

test('local basis remains orthonormal at the poles and validates coordinates', () => {
  for (const lat of [-90, 90]) {
    const { east, north, up } = eastNorthUp(15, lat);
    const cross = v3.cross(east, north);
    cross.forEach((value, i) => assert.ok(Math.abs(value - up[i]) < 1e-14));
    assert.ok(Math.abs(Math.hypot(...east) - 1) < 1e-14);
  }
  for (const [lon, lat] of [
    [NaN, 0],
    [0, Infinity],
    [0, 91],
  ]) {
    assert.throws(() => eastNorthUp(lon, lat), /Longitude/);
  }
});

test('the camera path keeps working for a latitude the public helper rejects', async () => {
  const { cameraEye } = await import('../dist/cameraMath.js');
  const camera = { lon: 11, lat: 95, heading: 0.7, pitch: -0.7, range: 0.01, roll: 0 };
  assert.throws(() => eastNorthUp(camera.lon, camera.lat), RangeError);
  assert.ok(cameraEye(camera).every(Number.isFinite));
});
