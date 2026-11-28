/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import type { PropertyTable, MetadataValue } from './types.js';

export class UnsupportedMetadataFeatureError extends Error {
  readonly feature: string;

  constructor(feature: string) {
    super(`Unsupported 3D metadata feature: ${feature}`);
    this.name = 'UnsupportedMetadataFeatureError';
    this.feature = feature;
  }
}

type JsonObject = Record<string, unknown>;

interface MetadataSchema {
  readonly classes: JsonObject;
  readonly enums: JsonObject;
}

export interface DecodePropertyTablesOptions {
  readonly schema: unknown;
  readonly propertyTables: readonly unknown[];
  readonly bufferViews: readonly unknown[];
  readonly buffers: readonly Uint8Array[];
  readonly label?: string;
}

function object(value: unknown, label: string): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  return value as JsonObject;
}

function integer(value: unknown, label: string, minimum = 0): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum) {
    throw new RangeError(`${label} must be a safe integer >= ${minimum}`);
  }
  return value as number;
}

function schema(value: unknown, label: string): MetadataSchema {
  const source = object(value, label);
  return {
    classes: object(source.classes, `${label}.classes`),
    enums: source.enums === undefined ? {} : object(source.enums, `${label}.enums`),
  };
}

function viewBytes(
  viewIndexValue: unknown,
  bufferViews: readonly unknown[],
  buffers: readonly Uint8Array[],
  label: string,
): Uint8Array {
  const viewIndex = integer(viewIndexValue, label);
  if (viewIndex >= bufferViews.length) throw new RangeError(`${label} is outside bufferViews`);
  const definition = object(bufferViews[viewIndex], `bufferViews[${viewIndex}]`);
  const bufferIndex = integer(definition.buffer, `bufferViews[${viewIndex}].buffer`);
  if (bufferIndex >= buffers.length) {
    throw new RangeError(`bufferViews[${viewIndex}] references a missing buffer`);
  }
  const byteOffset = integer(definition.byteOffset ?? 0, `bufferViews[${viewIndex}].byteOffset`);
  const byteLength = integer(definition.byteLength, `bufferViews[${viewIndex}].byteLength`);
  if (byteOffset + byteLength > buffers[bufferIndex].byteLength) {
    throw new RangeError(`bufferViews[${viewIndex}] exceeds its buffer`);
  }
  return buffers[bufferIndex].subarray(byteOffset, byteOffset + byteLength);
}

const COMPONENT_SIZE: Readonly<Record<string, number>> = {
  INT8: 1,
  UINT8: 1,
  INT16: 2,
  UINT16: 2,
  INT32: 4,
  UINT32: 4,
  FLOAT32: 4,
  FLOAT64: 8,
};

function readNumeric(view: DataView, offset: number, componentType: string): number {
  switch (componentType) {
    case 'INT8':
      return view.getInt8(offset);
    case 'UINT8':
      return view.getUint8(offset);
    case 'INT16':
      return view.getInt16(offset, true);
    case 'UINT16':
      return view.getUint16(offset, true);
    case 'INT32':
      return view.getInt32(offset, true);
    case 'UINT32':
      return view.getUint32(offset, true);
    case 'FLOAT32':
      return view.getFloat32(offset, true);
    case 'FLOAT64':
      return view.getFloat64(offset, true);
    case 'INT64':
    case 'UINT64':
      throw new UnsupportedMetadataFeatureError(
        `${componentType} values outside the JavaScript number contract`,
      );
    default:
      throw new UnsupportedMetadataFeatureError(`componentType ${componentType}`);
  }
}

function normalize(value: number, componentType: string): number {
  switch (componentType) {
    case 'INT8':
      return Math.max(value / 127, -1);
    case 'UINT8':
      return value / 255;
    case 'INT16':
      return Math.max(value / 32767, -1);
    case 'UINT16':
      return value / 65535;
    case 'INT32':
      return Math.max(value / 2147483647, -1);
    case 'UINT32':
      return value / 4294967295;
    default:
      return value;
  }
}

function components(type: unknown): number {
  switch (type) {
    case 'SCALAR':
      return 1;
    case 'VEC2':
      return 2;
    case 'VEC3':
      return 3;
    case 'VEC4':
      return 4;
    case 'MAT2':
      return 4;
    case 'MAT3':
      return 9;
    case 'MAT4':
      return 16;
    default:
      throw new UnsupportedMetadataFeatureError(`property type ${String(type)}`);
  }
}

function transformed(value: number, offset: unknown, scale: unknown, component: number): number {
  const componentValue = (candidate: unknown, fallback: number): number => {
    if (candidate === undefined) return fallback;
    const selected = Array.isArray(candidate) ? candidate[component] : candidate;
    if (typeof selected !== 'number' || !Number.isFinite(selected)) {
      throw new TypeError('metadata offset/scale must be finite');
    }
    return selected;
  };
  return value * componentValue(scale, 1) + componentValue(offset, 0);
}

function decodeNumericProperty(
  classProperty: JsonObject,
  tableProperty: JsonObject,
  count: number,
  bytes: Uint8Array,
): MetadataValue[] {
  const componentType = classProperty.componentType;
  if (typeof componentType !== 'string') {
    throw new TypeError('numeric metadata property componentType is required');
  }
  const size = COMPONENT_SIZE[componentType];
  if (!size) throw new UnsupportedMetadataFeatureError(`componentType ${componentType}`);
  const width = components(classProperty.type);
  const required = count * width * size;
  if (bytes.byteLength < required) {
    throw new RangeError('metadata property values bufferView is too short');
  }
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = tableProperty.offset ?? classProperty.offset;
  const scale = tableProperty.scale ?? classProperty.scale;
  const noData = classProperty.noData;
  const values: MetadataValue[] = [];
  for (let row = 0; row < count; row++) {
    const raw: number[] = [];
    for (let component = 0; component < width; component++) {
      raw.push(readNumeric(data, (row * width + component) * size, componentType));
    }
    const isNoData =
      noData !== undefined &&
      (width === 1
        ? raw[0] === noData
        : Array.isArray(noData) &&
          noData.length === width &&
          raw.every((value, component) => value === noData[component]));
    if (isNoData) {
      values.push((classProperty.default ?? null) as MetadataValue);
      continue;
    }
    const tuple = raw.map((value, component) => {
      if (classProperty.normalized === true) value = normalize(value, componentType);
      return transformed(value, offset, scale, component);
    });
    values.push(width === 1 ? tuple[0] : tuple);
  }
  return values;
}

function decodeOffsets(
  bytes: Uint8Array,
  count: number,
  componentType: unknown,
  label: string,
): number[] {
  const type = componentType === undefined ? 'UINT32' : componentType;
  if (typeof type !== 'string' || !['UINT8', 'UINT16', 'UINT32', 'UINT64'].includes(type)) {
    throw new TypeError(`${label} must use an unsigned offset type`);
  }
  if (type === 'UINT64') throw new UnsupportedMetadataFeatureError('UINT64 string offsets');
  const size = COMPONENT_SIZE[type];
  if (bytes.byteLength < (count + 1) * size) {
    throw new RangeError(`${label} bufferView is too short`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from({ length: count + 1 }, (_, index) => readNumeric(view, index * size, type));
}

function decodeProperty(
  classProperty: JsonObject,
  tableProperty: JsonObject,
  count: number,
  bufferViews: readonly unknown[],
  buffers: readonly Uint8Array[],
  metadataSchema: MetadataSchema,
  label: string,
): MetadataValue[] {
  if (classProperty.array === true) {
    throw new UnsupportedMetadataFeatureError(`${label} variable/fixed arrays`);
  }
  const type = classProperty.type;
  if (type === 'STRING') {
    const values = viewBytes(tableProperty.values, bufferViews, buffers, `${label}.values`);
    const offsets = decodeOffsets(
      viewBytes(tableProperty.stringOffsets, bufferViews, buffers, `${label}.stringOffsets`),
      count,
      tableProperty.stringOffsetType,
      `${label}.stringOffsets`,
    );
    const decoder = new TextDecoder();
    return offsets.slice(0, count).map((start, index) => {
      const end = offsets[index + 1];
      if (start > end || end > values.byteLength) {
        throw new RangeError(`${label} has invalid string offsets`);
      }
      const text = decoder.decode(values.subarray(start, end));
      if (classProperty.noData !== undefined && text === classProperty.noData) {
        return (classProperty.default ?? null) as MetadataValue;
      }
      return text;
    });
  }
  if (type === 'BOOLEAN') {
    const values = viewBytes(tableProperty.values, bufferViews, buffers, `${label}.values`);
    if (values.byteLength < Math.ceil(count / 8)) {
      throw new RangeError(`${label}.values bitstream is too short`);
    }
    return Array.from(
      { length: count },
      (_, index) => ((values[index >> 3] >> (index & 7)) & 1) === 1,
    );
  }
  if (type === 'ENUM') {
    const enumType = classProperty.enumType;
    if (typeof enumType !== 'string') throw new TypeError(`${label}.enumType is required`);
    const enumDefinition = object(metadataSchema.enums[enumType], `metadata enum ${enumType}`);
    const valueType =
      typeof enumDefinition.valueType === 'string' ? enumDefinition.valueType : 'UINT16';
    const numeric = decodeNumericProperty(
      { ...classProperty, type: 'SCALAR', componentType: valueType, normalized: false },
      tableProperty,
      count,
      viewBytes(tableProperty.values, bufferViews, buffers, `${label}.values`),
    );
    const names = new Map<number, string>();
    if (!Array.isArray(enumDefinition.values)) {
      throw new TypeError(`metadata enum ${enumType}.values must be an array`);
    }
    for (const entry of enumDefinition.values) {
      const item = object(entry, `metadata enum ${enumType} value`);
      if (typeof item.name !== 'string' || !Number.isSafeInteger(item.value)) {
        throw new TypeError(`metadata enum ${enumType} value is invalid`);
      }
      names.set(item.value as number, item.name);
    }
    return numeric.map((value) => {
      const name = names.get(value as number);
      if (name === undefined) {
        throw new UnsupportedMetadataFeatureError(
          `${label} enum ${enumType} value ${String(value)}`,
        );
      }
      if (classProperty.noData !== undefined && name === classProperty.noData) {
        return (classProperty.default ?? null) as MetadataValue;
      }
      return name;
    });
  }
  return decodeNumericProperty(
    classProperty,
    tableProperty,
    count,
    viewBytes(tableProperty.values, bufferViews, buffers, `${label}.values`),
  );
}

export function decodeMetadataPropertyTables(
  options: DecodePropertyTablesOptions,
): PropertyTable[] {
  const label = options.label ?? 'metadata';
  const metadataSchema = schema(options.schema, `${label}.schema`);
  return options.propertyTables.map((value, tableIndex) => {
    const definition = object(value, `${label}.propertyTables[${tableIndex}]`);
    const classId = definition.class;
    if (typeof classId !== 'string') {
      throw new TypeError(`${label}.propertyTables[${tableIndex}].class is required`);
    }
    const classDefinition = object(
      metadataSchema.classes[classId],
      `${label}.schema.classes.${classId}`,
    );
    const classProperties =
      classDefinition.properties === undefined
        ? {}
        : object(classDefinition.properties, `${label}.schema.classes.${classId}.properties`);
    const count = integer(definition.count, `${label}.propertyTables[${tableIndex}].count`, 1);
    const encoded =
      definition.properties === undefined
        ? {}
        : object(definition.properties, `${label}.propertyTables[${tableIndex}].properties`);
    const properties: Record<string, readonly MetadataValue[]> = {};
    for (const [propertyId, classPropertyValue] of Object.entries(classProperties)) {
      const classProperty = object(
        classPropertyValue,
        `${label}.schema.classes.${classId}.properties.${propertyId}`,
      );
      const tablePropertyValue = encoded[propertyId];
      if (tablePropertyValue === undefined) {
        if (classProperty.required === true) {
          throw new TypeError(`${label} required property ${propertyId} is missing`);
        }
        if (classProperty.default !== undefined) {
          properties[propertyId] = Array.from(
            { length: count },
            () => classProperty.default as MetadataValue,
          );
        }
        continue;
      }
      properties[propertyId] = decodeProperty(
        classProperty,
        object(
          tablePropertyValue,
          `${label}.propertyTables[${tableIndex}].properties.${propertyId}`,
        ),
        count,
        options.bufferViews,
        options.buffers,
        metadataSchema,
        `${label}.propertyTables[${tableIndex}].properties.${propertyId}`,
      );
    }
    return {
      ...(typeof definition.name === 'string' ? { name: definition.name } : {}),
      class: classId,
      count,
      properties,
    };
  });
}
