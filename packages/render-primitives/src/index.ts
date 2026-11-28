/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
export { createPrimitiveLayer } from './layer.js';
export { createWebGpuPrimitiveBackend } from './webgpuBackend.js';
export { metadataEntityAt } from './metadata.js';
export type { PrimitiveLayer } from './layer.js';
export type {
  WebGpuPrimitiveBackend,
  WebGpuPrimitiveBackendOptions,
  WebGpuPrimitiveBackendSnapshot,
} from './webgpuBackend.js';
export type {
  FeatureIdSet,
  MetadataEntity,
  MetadataValue,
  PrimitiveControllerUpdate,
  PrimitiveGpuBackend,
  PrimitiveLayerController,
  PrimitiveLayerOptions,
  PrimitiveMaterial,
  PrimitiveMode,
  PrimitivePickResult,
  PrimitiveRenderEntry,
  PrimitiveSampler,
  PrimitiveTexture,
  PrimitiveTextureAddressMode,
  PrimitiveTextureFilter,
  PrimitiveTextureImage,
  PropertyTable,
  RenderPrimitive,
} from './types.js';
