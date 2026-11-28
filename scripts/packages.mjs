/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
/** Dependency order for building, packing and publishing the public workspace, with each package's path. */
export const releasePackages = [
  { path: 'packages/core', name: 'teluala' },
  { path: 'packages/terrain', name: '@teluala/terrain' },
  { path: 'packages/raster', name: '@teluala/raster' },
  { path: 'packages/vector', name: '@teluala/vector' },
  { path: 'packages/vector-presets', name: '@teluala/vector-presets' },
  { path: 'packages/render-primitives', name: '@teluala/render-primitives' },
  { path: 'packages/gltf', name: '@teluala/gltf' },
];
