/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import { ControllerLayer, type FrameState, type GlobeLayer, type GlobeRenderPass } from 'teluala';
import type {
  PrimitiveControllerUpdate,
  PrimitiveGpuBackend,
  PrimitiveLayerController,
  PrimitiveLayerOptions,
  PrimitiveRenderEntry,
} from './types.js';

export interface PrimitiveLayer extends GlobeLayer {
  attribution(): string[];
}

class DefaultPrimitiveLayer
  extends ControllerLayer<
    PrimitiveRenderEntry,
    PrimitiveControllerUpdate,
    PrimitiveLayerController,
    PrimitiveGpuBackend
  >
  implements PrimitiveLayer
{
  constructor(options: PrimitiveLayerOptions) {
    super('primitive', options, { name: 'primitives', sortKey: 200 });
  }

  pickDraw(pass: GlobeRenderPass, frame: FrameState, idBase: number): number {
    if (this.destroyed) return 0;
    this.requireInitialized();
    return this.backend.pickDraw?.(pass, frame, this.entries, idBase) ?? 0;
  }

  pickResolve(localId: number): unknown {
    if (this.destroyed) return null;
    this.requireInitialized();
    return this.backend.pickResolve?.(localId) ?? null;
  }
}

export function createPrimitiveLayer(options: PrimitiveLayerOptions): PrimitiveLayer {
  if (!options) throw new TypeError('primitive layer options are required');
  return new DefaultPrimitiveLayer(options);
}
