/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import type { MetadataEntity, PropertyTable } from './types.js';

export function metadataEntityAt(
  table: PropertyTable | undefined,
  index: number | null,
): MetadataEntity | undefined {
  if (
    !table ||
    !Number.isInteger(index) ||
    (index as number) < 0 ||
    (index as number) >= table.count
  ) {
    return undefined;
  }
  return {
    class: table.class,
    properties: Object.fromEntries(
      Object.entries(table.properties).map(([propertyId, values]) => [
        propertyId,
        values[index as number] ?? null,
      ]),
    ),
  };
}
