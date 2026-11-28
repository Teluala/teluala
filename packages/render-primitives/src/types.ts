/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import type { FrameState, GlobeRenderPass, LayerContext } from 'teluala';

export type PrimitiveMode = 'triangles' | 'points';

export interface PrimitiveTextureImage {
  readonly bitmap: ImageBitmap;
  readonly sourceKey: string;
}

export type PrimitiveTextureFilter = 'nearest' | 'linear';
export type PrimitiveTextureAddressMode = 'clamp-to-edge' | 'mirror-repeat' | 'repeat';

export interface PrimitiveSampler {
  readonly magFilter: PrimitiveTextureFilter;
  readonly minFilter: PrimitiveTextureFilter;
  readonly mipmapFilter: PrimitiveTextureFilter;
  readonly usesMipmaps: boolean;
  readonly addressModeU: PrimitiveTextureAddressMode;
  readonly addressModeV: PrimitiveTextureAddressMode;
}

export interface PrimitiveTexture extends PrimitiveTextureImage {
  readonly texCoord: 0 | 1;
  readonly sampler: PrimitiveSampler;
}

export interface PrimitiveMaterial {
  readonly baseColorFactor: readonly [number, number, number, number];
  readonly baseColorTexture?: PrimitiveTexture;
  readonly alphaMode: 'OPAQUE' | 'MASK' | 'BLEND';
  readonly alphaCutoff: number;
  readonly doubleSided: boolean;
  readonly unlit: boolean;
}

export type MetadataValue = number | string | boolean | readonly number[] | null;

export interface MetadataEntity {
  readonly class: string;
  readonly properties: Readonly<Record<string, MetadataValue>>;
}

export interface PropertyTable {
  readonly name?: string;
  readonly class: string;
  readonly count: number;
  readonly properties: Readonly<Record<string, readonly MetadataValue[]>>;
}

export interface FeatureIdSet {
  readonly featureCount: number;
  /**
   * Exclusive upper bound of the raw non-null ID values. Sizes the GPU pick
   * ID range; featureCount cannot, because it counts unique features while
   * IDs may sparsely index a larger property table.
   */
  readonly idUpperBound: number;
  readonly featureIds: Uint32Array;
  readonly nullFeatureId?: number;
  readonly label?: string;
  readonly propertyTable?: PropertyTable;
}

export interface RenderPrimitive {
  readonly key: string;
  readonly mode: PrimitiveMode;
  /**
   * Teluala world coordinates (ECEF metres divided by WGS84 semi-major axis),
   * or model-space coordinates when modelMatrix is set.
   */
  readonly positions: Float32Array;
  /** World-space normals (the model matrix is not applied to normals). */
  readonly normals: Float32Array;
  /**
   * Optional column-major 4x4 model-to-world matrix in world units. The backend
   * composes it with the frame's double-precision view-projection and rounds
   * only at upload, so positions can stay small model-space Float32 values
   * (for example an anchor-relative east-north-up frame or a glTF node
   * transform).
   * Without it, positions are uploaded as world coordinates, whose Float32
   * quantum at Earth-radius scale is 0.2-0.4 m.
   */
  readonly modelMatrix?: readonly number[];
  /** Texture coordinate sets indexed by glTF TEXCOORD_n. Sets 0 and 1 are supported. */
  readonly texcoordSets: readonly Float32Array[];
  readonly indices: Uint32Array;
  readonly material: PrimitiveMaterial;
  readonly featureIdSets: readonly FeatureIdSet[];
  readonly metadata?: unknown;
}

export interface PrimitiveRenderEntry {
  /** Application-defined identifier, returned as `entryKey` by picking. */
  readonly key: string;
  readonly primitives: readonly RenderPrimitive[];
  readonly metadata?: unknown;
}

export interface PrimitivePickResult {
  readonly kind: 'feature' | 'primitive';
  readonly entryKey: string;
  readonly primitiveKey: string;
  readonly featureId?: number;
  readonly featureIdLabel?: string;
  readonly metadata?: MetadataEntity | unknown;
}

export interface PrimitiveControllerUpdate {
  readonly entries?: readonly PrimitiveRenderEntry[];
  readonly needsRender?: boolean;
}

export interface PrimitiveLayerController {
  init?(context: LayerContext): void;
  update(frame: FrameState): PrimitiveControllerUpdate | void;
  attribution?(): readonly string[];
  destroy(): void;
}

export interface PrimitiveGpuBackend {
  init(context: LayerContext): void;
  draw(pass: GlobeRenderPass, frame: FrameState, entries: readonly PrimitiveRenderEntry[]): void;
  pickDraw?(
    pass: GlobeRenderPass,
    frame: FrameState,
    entries: readonly PrimitiveRenderEntry[],
    idBase: number,
  ): number;
  pickResolve?(localId: number): PrimitivePickResult | null;
  destroy(): void;
}

export interface PrimitiveLayerOptions {
  readonly name?: string;
  readonly sortKey?: number;
  readonly controller: PrimitiveLayerController;
  readonly backend: PrimitiveGpuBackend;
}
