/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import type { MvtStyleDocument, MvtStyleLayerDefinition, MvtLabelStyle } from '@teluala/vector';

export interface PresetCatalogEntry {
  id: string;
  title: string;
  enabled: boolean;
  group: string;
  style?: MvtStyleLayerDefinition;
  styles?: MvtStyleLayerDefinition[];
  label?: MvtLabelStyle;
  labels?: MvtLabelStyle[];
}
export interface VectorPreset {
  id: string;
  schemaId: string;
  supportedVersion: string;
  minZoom: number;
  attribution: string[];
  catalog: PresetCatalogEntry[];
  style: MvtStyleDocument;
  labels: MvtLabelStyle[];
}
export interface PresetOptions {
  languages?: readonly string[];
}
