/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import type { RenderPrimitive } from '@teluala/render-primitives';
export type {
  FeatureIdSet as GltfFeatureIdSet,
  PrimitiveMaterial as GltfMaterial,
  RenderPrimitive as GltfRenderPrimitive,
  PrimitiveSampler as GltfSampler,
  PrimitiveTexture as GltfTexture,
  PrimitiveTextureImage as GltfTextureImage,
} from '@teluala/render-primitives';
export interface LoadedGltfContent {
  readonly primitives: readonly RenderPrimitive[];
  readonly sourceBytes: number;
  readonly externalBytes: number;
  readonly extensionsUsed: readonly string[];
  readonly warnings: readonly string[];
}
