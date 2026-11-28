/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import { D2R, WORLD_PER_METER, eastNorthUp, ecef } from 'teluala';
import type { RenderPrimitive } from '@teluala/render-primitives';

export interface GltfPlacementOptions {
  readonly lon: number;
  readonly lat: number;
  /** Ellipsoid height in metres. Terrain-relative placement is resolved by the caller. */
  readonly heightMeters?: number;
  /** Clockwise rotation from north in degrees. The model's forward direction is -Z. */
  readonly headingDegrees?: number;
  /** Positive uniform scale; a model unit is one metre at scale 1. */
  readonly scale?: number;
}

/** Column-major, double-precision model-to-world matrix for a Y-up glTF model. */
export function gltfPlacementMatrix(options: GltfPlacementOptions): number[] {
  const { lon, lat, heightMeters = 0, headingDegrees = 0, scale = 1 } = options;
  if (
    !Number.isFinite(heightMeters) ||
    !Number.isFinite(headingDegrees) ||
    !Number.isFinite(scale) ||
    scale <= 0
  ) {
    throw new RangeError('Height and heading must be finite; scale must be finite and positive');
  }
  const { east, north, up } = eastNorthUp(lon, lat);
  const origin = ecef(lon, lat, heightMeters * WORLD_PER_METER);
  const heading = headingDegrees * D2R;
  const c = Math.cos(heading),
    s = Math.sin(heading),
    unit = scale * WORLD_PER_METER;
  const matrix = new Array<number>(16).fill(0);
  for (let axis = 0; axis < 3; axis++) {
    matrix[axis] = (c * east[axis] - s * north[axis]) * unit;
    matrix[4 + axis] = up[axis] * unit;
    matrix[8 + axis] = -(s * east[axis] + c * north[axis]) * unit;
    matrix[12 + axis] = origin[axis];
  }
  matrix[15] = 1;
  return matrix;
}

/** Keep positions local, set their placement, and rotate normals into world coordinates. */
export function placeGltfPrimitives(
  primitives: readonly RenderPrimitive[],
  options: GltfPlacementOptions,
): RenderPrimitive[] {
  const modelMatrix = gltfPlacementMatrix(options);
  return primitives.map((primitive) => {
    if (primitive.modelMatrix) {
      throw new TypeError(
        'placeGltfPrimitives needs the loaded primitives: this one is already placed',
      );
    }
    const normals = new Float32Array(primitive.normals.length);
    for (let i = 0; i < normals.length; i += 3) {
      const x = primitive.normals[i],
        y = primitive.normals[i + 1],
        z = primitive.normals[i + 2];
      const world = [0, 1, 2].map(
        (axis) => modelMatrix[axis] * x + modelMatrix[4 + axis] * y + modelMatrix[8 + axis] * z,
      );
      const length = Math.hypot(...world) || 1;
      normals.set(
        world.map((value) => value / length),
        i,
      );
    }
    return { ...primitive, normals, modelMatrix };
  });
}
