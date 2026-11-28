/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import {
  LAYER_SPEC,
  type GlobeLayer,
  type LayerContext,
  type GlobeRenderPass,
  type FrameState,
} from 'teluala';
import { LabelBackend } from './labelBackend.js';
import type { VectorLabel } from './types.js';
import type { VectorSpriteAtlas } from './sprites.js';

export type LabelInput = Pick<VectorLabel, 'key' | 'lon' | 'lat' | 'text'> &
  Partial<Omit<VectorLabel, 'key' | 'lon' | 'lat' | 'text'>>;
/** A label with every style option resolved; an option set to undefined takes its default. */
export function withLabelDefaults(label: LabelInput) {
  return {
    ...label,
    size: label.size ?? 14,
    fontFamily: label.fontFamily ?? 'sans-serif',
    color: label.color ?? '#ffffff',
    haloColor: label.haloColor ?? '#15202b',
    haloWidth: label.haloWidth ?? 1,
    offset: label.offset ?? ([0, 0] as const),
    allowOverlap: label.allowOverlap ?? false,
    properties: label.properties ?? {},
  };
}
export interface LabelLayerOptions {
  readonly name?: string;
  readonly sortKey?: number;
  /** Combine map and application labels here so they share collision decisions. Order sets priority. */
  readonly labels: (frame: FrameState) => readonly LabelInput[];
  readonly altitudeMeters?: number;
  readonly spriteAtlas?: VectorSpriteAtlas | null;
}
export interface LabelLayer extends GlobeLayer {
  setSpriteAtlas(atlas: VectorSpriteAtlas | null): void;
}

export function createLabelLayer(options: LabelLayerOptions): LabelLayer {
  const name = options.name ?? 'labels';
  const sortKey = options.sortKey ?? 900;
  const altitude = options.altitudeMeters ?? 0;
  if (
    typeof name !== 'string' ||
    !name ||
    !Number.isFinite(sortKey) ||
    !Number.isFinite(altitude) ||
    typeof options.labels !== 'function'
  ) {
    throw new TypeError(
      'Label layer needs a name, finite sort key and altitude, and a labels function',
    );
  }
  let backend: LabelBackend | null = null;
  let context: LayerContext | null = null;
  let destroyed = false;
  let atlas = options.spriteAtlas ?? null;
  return {
    name,
    sortKey,
    layerSpec: LAYER_SPEC,
    init(ctx) {
      if (destroyed || backend) throw new Error('Label layer cannot be initialized');
      context = ctx;
      backend = new LabelBackend(ctx, altitude);
      if (atlas) backend.setSpriteAtlas(atlas);
    },
    draw(pass: GlobeRenderPass, frame: FrameState) {
      if (!backend || destroyed) throw new Error('Label layer is not initialized');
      const keys = new Set<string>();
      const labels = options.labels(frame).map((label): VectorLabel => {
        if (
          typeof label.key !== 'string' ||
          !label.key ||
          keys.has(label.key) ||
          typeof label.text !== 'string' ||
          !Number.isFinite(label.lon) ||
          !Number.isFinite(label.lat) ||
          Math.abs(label.lat) > 90 ||
          (label.altitudeMeters !== undefined && !Number.isFinite(label.altitudeMeters))
        ) {
          throw new TypeError(
            'Labels need unique non-empty keys and finite geographic coordinates',
          );
        }
        keys.add(label.key);
        const styled = withLabelDefaults(label);
        if (
          !Number.isFinite(styled.size) ||
          styled.size <= 0 ||
          !Number.isFinite(styled.haloWidth) ||
          styled.haloWidth < 0 ||
          !styled.offset.every(Number.isFinite)
        ) {
          throw new TypeError('Label size, halo and offset must be finite with a positive size');
        }
        return styled;
      });
      backend.draw(pass, frame, labels);
    },
    setSpriteAtlas(value) {
      if (destroyed) throw new Error('Label layer is destroyed');
      atlas = value;
      backend?.setSpriteAtlas(value);
      context?.invalidate();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      backend?.destroy();
      backend = null;
      context = null;
      atlas = null;
    },
  };
}
