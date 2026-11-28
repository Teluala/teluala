/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import {
  inverseTransposeNormal3,
  multiply4,
  trsMatrix,
  type Mat4,
} from '@teluala/render-primitives/math';
import {
  decodeMetadataPropertyTables,
  UnsupportedMetadataFeatureError,
} from '@teluala/render-primitives/metadata-decoder';
import type {
  GltfFeatureIdSet,
  GltfMaterial,
  GltfRenderPrimitive,
  GltfSampler,
  GltfTexture,
  GltfTextureImage,
  LoadedGltfContent,
} from './types.js';

const IDENTITY_4: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const GLB_MAGIC = 0x46546c67;
const GLB_JSON_CHUNK = 0x4e4f534a;
const GLB_BIN_CHUNK = 0x004e4942;
const SUPPORTED_REQUIRED_EXTENSIONS = new Set([
  'KHR_materials_unlit',
  'EXT_mesh_features',
  'EXT_structural_metadata',
  'EXT_texture_webp',
]);

export class UnsupportedGltfFeatureError extends Error {
  readonly feature: string;

  constructor(feature: string) {
    super(`Unsupported glTF 2.0 feature: ${feature}`);
    this.name = 'UnsupportedGltfFeatureError';
    this.feature = feature;
  }
}

export interface LoadGltfOptions {
  readonly signal?: AbortSignal;
  readonly fetch?: typeof globalThis.fetch;
  /** Maps glTF model coordinates to output coordinates; identity by default. */
  readonly transform?: Mat4;
  /** Uniform output scale, applied after transform; defaults to 1. */
  readonly positionScale?: number;
  readonly decodeImage?: (
    bytes: Uint8Array,
    mimeType: string,
    sourceUrl: string,
  ) => Promise<ImageBitmap>;
}

interface ParsedContainer {
  readonly document: Record<string, unknown>;
  readonly binaryChunk?: Uint8Array;
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);
  return value;
}

function index(value: unknown, length: number, label: string): number {
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) >= length) {
    throw new RangeError(`${label} is outside 0..${length - 1}`);
  }
  return value as number;
}

function optionalIndex(value: unknown, length: number, label: string): number | undefined {
  return value === undefined ? undefined : index(value, length, label);
}

function parseContainer(data: ArrayBuffer | Uint8Array): ParsedContainer {
  const bytes =
    data instanceof Uint8Array
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
  if (
    bytes.byteLength >= 12 &&
    new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true) === GLB_MAGIC
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(4, true) !== 2) {
      throw new UnsupportedGltfFeatureError(`GLB version ${view.getUint32(4, true)}`);
    }
    const declaredLength = view.getUint32(8, true);
    if (declaredLength !== bytes.byteLength) {
      throw new RangeError('GLB declared length does not match its byte length');
    }
    let offset = 12;
    let document: Record<string, unknown> | undefined;
    let binaryChunk: Uint8Array | undefined;
    while (offset < bytes.byteLength) {
      if (offset + 8 > bytes.byteLength) throw new RangeError('truncated GLB chunk header');
      const chunkLength = view.getUint32(offset, true);
      const chunkType = view.getUint32(offset + 4, true);
      offset += 8;
      if (offset + chunkLength > bytes.byteLength) throw new RangeError('truncated GLB chunk');
      const chunk = bytes.subarray(offset, offset + chunkLength);
      if (chunkType === GLB_JSON_CHUNK) {
        if (document) throw new TypeError('GLB contains multiple JSON chunks');
        const json = new TextDecoder().decode(chunk).replace(/[\u0000\u0020]+$/g, '');
        document = object(JSON.parse(json), 'glTF');
      } else if (chunkType === GLB_BIN_CHUNK && !binaryChunk) binaryChunk = chunk;
      offset += chunkLength;
    }
    if (!document) throw new TypeError('GLB JSON chunk is required');
    return { document, binaryChunk };
  }
  const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, '');
  return { document: object(JSON.parse(text), 'glTF') };
}

/** True when decoding would require network access outside the supplied glTF/GLB bytes. */
export function gltfHasExternalResources(data: ArrayBuffer | Uint8Array): boolean {
  const { document } = parseContainer(data);
  const definitions = [
    ...(document.buffers === undefined ? [] : array(document.buffers, 'buffers')),
    ...(document.images === undefined ? [] : array(document.images, 'images')),
  ];
  if (
    definitions.some((value) => {
      const definition = object(value, 'glTF resource');
      return typeof definition.uri === 'string' && !definition.uri.startsWith('data:');
    })
  ) {
    return true;
  }
  const extensions =
    document.extensions === undefined ? {} : object(document.extensions, 'glTF.extensions');
  const structural =
    extensions.EXT_structural_metadata === undefined
      ? undefined
      : object(extensions.EXT_structural_metadata, 'EXT_structural_metadata');
  return typeof structural?.schemaUri === 'string' && !structural.schemaUri.startsWith('data:');
}

function decodeDataUri(uri: string): { bytes: Uint8Array; mimeType: string } {
  const match = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(uri);
  if (!match) throw new TypeError('invalid data URI');
  const mimeType = match[1] || 'application/octet-stream';
  if (match[2]) {
    const binary = atob(match[3]);
    return { bytes: Uint8Array.from(binary, (character) => character.charCodeAt(0)), mimeType };
  }
  return { bytes: new TextEncoder().encode(decodeURIComponent(match[3])), mimeType };
}

async function fetchBytes(
  url: string,
  fetcher: typeof globalThis.fetch,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const response = await fetcher(url, { signal });
  if (!response.ok) throw new Error(`glTF resource ${response.status}: ${url}`);
  return new Uint8Array(await response.arrayBuffer());
}

function componentSize(componentType: number): number {
  switch (componentType) {
    case 5120:
    case 5121:
      return 1;
    case 5122:
    case 5123:
      return 2;
    case 5125:
    case 5126:
      return 4;
    default:
      throw new UnsupportedGltfFeatureError(`accessor componentType ${componentType}`);
  }
}

function componentCount(type: unknown): number {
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
      throw new UnsupportedGltfFeatureError(`accessor type ${String(type)}`);
  }
}

function readComponent(
  view: DataView,
  offset: number,
  componentType: number,
  normalized: boolean,
): number {
  switch (componentType) {
    case 5120: {
      const value = view.getInt8(offset);
      return normalized ? Math.max(value / 127, -1) : value;
    }
    case 5121: {
      const value = view.getUint8(offset);
      return normalized ? value / 255 : value;
    }
    case 5122: {
      const value = view.getInt16(offset, true);
      return normalized ? Math.max(value / 32767, -1) : value;
    }
    case 5123: {
      const value = view.getUint16(offset, true);
      return normalized ? value / 65535 : value;
    }
    case 5125:
      return view.getUint32(offset, true);
    case 5126:
      return view.getFloat32(offset, true);
    default:
      throw new UnsupportedGltfFeatureError(`accessor componentType ${componentType}`);
  }
}

function decodeAccessor(
  accessorIndex: number,
  accessors: readonly unknown[],
  bufferViews: readonly unknown[],
  buffers: readonly Uint8Array[],
  label: string,
): { values: Float64Array; count: number; components: number; componentType: number } {
  const accessor = object(accessors[index(accessorIndex, accessors.length, label)], label);
  if (accessor.sparse !== undefined) throw new UnsupportedGltfFeatureError('sparse accessors');
  const count = accessor.count;
  if (!Number.isInteger(count) || (count as number) < 0) {
    throw new RangeError(`${label}.count must be non-negative`);
  }
  const components = componentCount(accessor.type);
  const componentType = accessor.componentType;
  if (!Number.isInteger(componentType)) throw new TypeError(`${label}.componentType is required`);
  if (accessor.bufferView === undefined) {
    return {
      values: new Float64Array((count as number) * components),
      count: count as number,
      components,
      componentType: componentType as number,
    };
  }
  const bufferViewIndex = index(accessor.bufferView, bufferViews.length, `${label}.bufferView`);
  const bufferView = object(bufferViews[bufferViewIndex], `bufferViews[${bufferViewIndex}]`);
  const bufferIndex = index(
    bufferView.buffer,
    buffers.length,
    `bufferViews[${bufferViewIndex}].buffer`,
  );
  const bytes = buffers[bufferIndex];
  const size = componentSize(componentType as number);
  const packedStride = size * components;
  const stride = bufferView.byteStride === undefined ? packedStride : bufferView.byteStride;
  if (!Number.isInteger(stride) || (stride as number) < packedStride) {
    throw new RangeError(`${label} has an invalid byteStride`);
  }
  const start = Number(bufferView.byteOffset ?? 0) + Number(accessor.byteOffset ?? 0);
  const end = start + Math.max(0, (count as number) - 1) * (stride as number) + packedStride;
  const viewLength = bufferView.byteLength;
  if (
    ![start, viewLength].every(Number.isInteger) ||
    start < 0 ||
    (viewLength as number) < 0 ||
    end > ((bufferView.byteOffset ?? 0) as number) + (viewLength as number) ||
    end > bytes.byteLength
  ) {
    throw new RangeError(`${label} exceeds its bufferView`);
  }
  const values = new Float64Array((count as number) * components);
  const packed =
    stride === packedStride &&
    accessor.normalized !== true &&
    (componentType === 5126 ||
      componentType === 5125 ||
      componentType === 5123 ||
      componentType === 5121);
  if (packed) {
    const length = (count as number) * components;
    const absolute = bytes.byteOffset + start;
    const source =
      absolute % size === 0
        ? { buffer: bytes.buffer, offset: absolute }
        : { buffer: bytes.slice(start, start + length * size).buffer, offset: 0 };
    const typed =
      componentType === 5126
        ? new Float32Array(source.buffer, source.offset, length)
        : componentType === 5125
          ? new Uint32Array(source.buffer, source.offset, length)
          : componentType === 5123
            ? new Uint16Array(source.buffer, source.offset, length)
            : new Uint8Array(source.buffer, source.offset, length);
    values.set(typed);
    return { values, count: count as number, components, componentType: componentType as number };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let element = 0; element < (count as number); element++) {
    for (let component = 0; component < components; component++) {
      values[element * components + component] = readComponent(
        view,
        start + element * (stride as number) + component * size,
        componentType as number,
        accessor.normalized === true,
      );
    }
  }
  return { values, count: count as number, components, componentType: componentType as number };
}

function computeTriangleNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const ia = indices[index] * 3,
      ib = indices[index + 1] * 3,
      ic = indices[index + 2] * 3;
    const abx = positions[ib] - positions[ia],
      aby = positions[ib + 1] - positions[ia + 1],
      abz = positions[ib + 2] - positions[ia + 2];
    const acx = positions[ic] - positions[ia],
      acy = positions[ic + 1] - positions[ia + 1],
      acz = positions[ic + 2] - positions[ia + 2];
    const nx = aby * acz - abz * acy,
      ny = abz * acx - abx * acz,
      nz = abx * acy - aby * acx;
    normals[ia] += nx;
    normals[ia + 1] += ny;
    normals[ia + 2] += nz;
    normals[ib] += nx;
    normals[ib + 1] += ny;
    normals[ib + 2] += nz;
    normals[ic] += nx;
    normals[ic + 1] += ny;
    normals[ic + 2] += nz;
  }
  for (let offset = 0; offset < normals.length; offset += 3) {
    const x = normals[offset],
      y = normals[offset + 1],
      z = normals[offset + 2];
    const length = Math.hypot(x, y, z) || 1;
    normals[offset] = x / length;
    normals[offset + 1] = y / length;
    normals[offset + 2] = z / length;
  }
  return normals;
}

function nodeMatrix(node: Record<string, unknown>, label: string): Mat4 {
  if (node.matrix !== undefined) {
    if (
      !Array.isArray(node.matrix) ||
      node.matrix.length !== 16 ||
      !node.matrix.every(Number.isFinite)
    ) {
      throw new TypeError(`${label}.matrix must contain 16 finite numbers`);
    }
    return node.matrix as number[];
  }
  const translation =
    node.translation === undefined ? undefined : array(node.translation, `${label}.translation`);
  const rotation =
    node.rotation === undefined ? undefined : array(node.rotation, `${label}.rotation`);
  const scale = node.scale === undefined ? undefined : array(node.scale, `${label}.scale`);
  if (translation && (translation.length !== 3 || !translation.every(Number.isFinite))) {
    throw new TypeError(`${label}.translation is invalid`);
  }
  if (rotation && (rotation.length !== 4 || !rotation.every(Number.isFinite))) {
    throw new TypeError(`${label}.rotation is invalid`);
  }
  if (scale && (scale.length !== 3 || !scale.every(Number.isFinite))) {
    throw new TypeError(`${label}.scale is invalid`);
  }
  return trsMatrix(
    translation as number[] | undefined,
    rotation as number[] | undefined,
    scale as number[] | undefined,
  );
}

async function defaultDecodeImage(bytes: Uint8Array, mimeType: string): Promise<ImageBitmap> {
  if (typeof createImageBitmap !== 'function') {
    throw new Error('createImageBitmap is required for glTF textures');
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return createImageBitmap(new Blob([copy.buffer], { type: mimeType }));
}

/** Decode uncompressed glTF 2.0/GLB. */
export async function loadGltfContent(
  data: ArrayBuffer | Uint8Array,
  sourceUrl: string,
  options: LoadGltfOptions = {},
): Promise<LoadedGltfContent> {
  const sourceByteLength = data instanceof Uint8Array ? data.byteLength : data.byteLength;
  const { document, binaryChunk } = parseContainer(data);
  const asset = object(document.asset, 'glTF.asset');
  if (asset.version !== '2.0') {
    throw new UnsupportedGltfFeatureError(`asset.version ${String(asset.version)}`);
  }
  const extensionsRequired =
    document.extensionsRequired === undefined
      ? []
      : array(document.extensionsRequired, 'extensionsRequired');
  for (const extension of extensionsRequired) {
    if (typeof extension !== 'string') {
      throw new TypeError('extensionsRequired must contain strings');
    }
    if (!SUPPORTED_REQUIRED_EXTENSIONS.has(extension)) {
      throw new UnsupportedGltfFeatureError(`required extension ${extension}`);
    }
  }
  const extensionsUsed =
    document.extensionsUsed === undefined ? [] : array(document.extensionsUsed, 'extensionsUsed');
  if (!extensionsUsed.every((value) => typeof value === 'string')) {
    throw new TypeError('extensionsUsed must contain strings');
  }

  const fetcher = options.fetch ?? globalThis.fetch?.bind(globalThis);
  const bufferDefinitions =
    document.buffers === undefined ? [] : array(document.buffers, 'buffers');
  let externalBytes = 0;
  const buffers = await Promise.all(
    bufferDefinitions.map(async (value, bufferIndex) => {
      const definition = object(value, `buffers[${bufferIndex}]`);
      let bytes: Uint8Array;
      if (typeof definition.uri === 'string') {
        if (definition.uri.startsWith('data:')) bytes = decodeDataUri(definition.uri).bytes;
        else {
          if (typeof fetcher !== 'function') {
            throw new Error('fetch is required for external glTF buffers');
          }
          bytes = await fetchBytes(
            new URL(definition.uri, sourceUrl).href,
            fetcher,
            options.signal,
          );
          externalBytes += bytes.byteLength;
        }
      } else if (bufferIndex === 0 && binaryChunk) bytes = binaryChunk;
      else {
        throw new TypeError(`buffers[${bufferIndex}].uri is required outside the GLB binary chunk`);
      }
      if (
        !Number.isInteger(definition.byteLength) ||
        (definition.byteLength as number) < 0 ||
        bytes.byteLength < (definition.byteLength as number)
      ) {
        throw new RangeError(`buffers[${bufferIndex}] is shorter than byteLength`);
      }
      return bytes;
    }),
  );
  const bufferViews =
    document.bufferViews === undefined ? [] : array(document.bufferViews, 'bufferViews');
  const accessors = document.accessors === undefined ? [] : array(document.accessors, 'accessors');
  const images = document.images === undefined ? [] : array(document.images, 'images');
  const textures = document.textures === undefined ? [] : array(document.textures, 'textures');
  const samplers = document.samplers === undefined ? [] : array(document.samplers, 'samplers');
  const materials = document.materials === undefined ? [] : array(document.materials, 'materials');
  const meshes = document.meshes === undefined ? [] : array(document.meshes, 'meshes');
  const nodes = document.nodes === undefined ? [] : array(document.nodes, 'nodes');
  const scenes = document.scenes === undefined ? [] : array(document.scenes, 'scenes');
  const imageCache = new Map<number, Promise<GltfTextureImage>>();
  const warnings: string[] = [];

  const rootExtensions =
    document.extensions === undefined ? {} : object(document.extensions, 'glTF.extensions');
  const structural =
    rootExtensions.EXT_structural_metadata === undefined
      ? undefined
      : object(rootExtensions.EXT_structural_metadata, 'EXT_structural_metadata');
  let propertyTables: ReturnType<typeof decodeMetadataPropertyTables> = [];
  if (structural) {
    let schemaValue = structural.schema;
    if (schemaValue === undefined && typeof structural.schemaUri === 'string') {
      if (typeof fetcher !== 'function') {
        throw new Error('fetch is required for an external structural metadata schema');
      }
      const schemaUrl = new URL(structural.schemaUri, sourceUrl).href;
      const schemaBytes = await fetchBytes(schemaUrl, fetcher, options.signal);
      externalBytes += schemaBytes.byteLength;
      schemaValue = JSON.parse(new TextDecoder().decode(schemaBytes));
    }
    if (schemaValue === undefined) {
      throw new TypeError('EXT_structural_metadata requires schema or schemaUri');
    }
    const definitions =
      structural.propertyTables === undefined
        ? []
        : array(structural.propertyTables, 'EXT_structural_metadata.propertyTables');
    try {
      propertyTables = decodeMetadataPropertyTables({
        schema: schemaValue,
        propertyTables: definitions,
        bufferViews,
        buffers,
        label: 'EXT_structural_metadata',
      });
    } catch (error) {
      if (!(error instanceof UnsupportedMetadataFeatureError)) throw error;
      warnings.push(error.message);
    }
  }

  const loadImage = (textureIndex: number): Promise<GltfTextureImage> => {
    const texture = object(
      textures[index(textureIndex, textures.length, 'texture index')],
      `textures[${textureIndex}]`,
    );
    const webp = object(
      texture.extensions ?? {},
      `textures[${textureIndex}].extensions`,
    ).EXT_texture_webp;
    const sourceValue =
      webp === undefined
        ? texture.source
        : object(webp, `textures[${textureIndex}].extensions.EXT_texture_webp`).source;
    const imageIndex = index(sourceValue, images.length, `textures[${textureIndex}].source`);
    let cached = imageCache.get(imageIndex);
    if (cached) return cached;
    cached = (async () => {
      const image = object(images[imageIndex], `images[${imageIndex}]`);
      let bytes: Uint8Array;
      let mimeType: string;
      let imageUrl = `${sourceUrl}#image-${imageIndex}`;
      if (typeof image.uri === 'string') {
        if (image.uri.startsWith('data:')) {
          const decoded = decodeDataUri(image.uri);
          bytes = decoded.bytes;
          mimeType = decoded.mimeType;
        } else {
          if (typeof fetcher !== 'function') {
            throw new Error('fetch is required for external glTF images');
          }
          imageUrl = new URL(image.uri, sourceUrl).href;
          bytes = await fetchBytes(imageUrl, fetcher, options.signal);
          externalBytes += bytes.byteLength;
          mimeType =
            typeof image.mimeType === 'string' ? image.mimeType : 'application/octet-stream';
        }
      } else {
        const viewIndex = index(
          image.bufferView,
          bufferViews.length,
          `images[${imageIndex}].bufferView`,
        );
        const view = object(bufferViews[viewIndex], `bufferViews[${viewIndex}]`);
        const bufferIndex = index(view.buffer, buffers.length, `bufferViews[${viewIndex}].buffer`);
        const offset = (view.byteOffset ?? 0) as number;
        const length = view.byteLength as number;
        if (
          ![offset, length].every(Number.isInteger) ||
          offset < 0 ||
          length < 0 ||
          offset + length > buffers[bufferIndex].byteLength
        ) {
          throw new RangeError(`images[${imageIndex}] bufferView is invalid`);
        }
        bytes = buffers[bufferIndex].subarray(offset, offset + length);
        if (typeof image.mimeType !== 'string') {
          throw new TypeError(`images[${imageIndex}].mimeType is required`);
        }
        mimeType = image.mimeType;
      }
      const bitmap = await (options.decodeImage ?? defaultDecodeImage)(bytes, mimeType, imageUrl);
      return { bitmap, sourceKey: imageUrl };
    })();
    imageCache.set(imageIndex, cached);
    return cached;
  };

  const samplerFor = (texture: Record<string, unknown>, textureIndex: number): GltfSampler => {
    const definition =
      texture.sampler === undefined
        ? {}
        : object(
            samplers[index(texture.sampler, samplers.length, `textures[${textureIndex}].sampler`)],
            `samplers[${texture.sampler}]`,
          );
    const magFilter = definition.magFilter ?? 9729;
    if (magFilter !== 9728 && magFilter !== 9729) {
      throw new TypeError(`samplers[${texture.sampler}].magFilter is invalid`);
    }
    const minFilter = definition.minFilter ?? 9729;
    if (![9728, 9729, 9984, 9985, 9986, 9987].includes(minFilter as number)) {
      throw new TypeError(`samplers[${texture.sampler}].minFilter is invalid`);
    }
    const wrapS = definition.wrapS ?? 10497;
    const wrapT = definition.wrapT ?? 10497;
    const addressMode = (value: unknown, label: string) => {
      if (value === 33071) return 'clamp-to-edge' as const;
      if (value === 33648) return 'mirror-repeat' as const;
      if (value === 10497) return 'repeat' as const;
      throw new TypeError(`${label} is invalid`);
    };
    return {
      magFilter: magFilter === 9728 ? 'nearest' : 'linear',
      minFilter:
        minFilter === 9728 || minFilter === 9984 || minFilter === 9986 ? 'nearest' : 'linear',
      mipmapFilter: minFilter === 9986 || minFilter === 9987 ? 'linear' : 'nearest',
      usesMipmaps: (minFilter as number) >= 9984,
      addressModeU: addressMode(wrapS, `samplers[${texture.sampler}].wrapS`),
      addressModeV: addressMode(wrapT, `samplers[${texture.sampler}].wrapT`),
    };
  };

  const loadTexture = async (
    textureInfo: Record<string, unknown>,
    label: string,
  ): Promise<GltfTexture> => {
    const textureIndex = index(textureInfo.index, textures.length, `${label}.index`);
    const texture = object(textures[textureIndex], `textures[${textureIndex}]`);
    const texCoord = textureInfo.texCoord ?? 0;
    if (texCoord !== 0 && texCoord !== 1) {
      throw new UnsupportedGltfFeatureError(`${label}.texCoord ${String(texCoord)}`);
    }
    return {
      ...(await loadImage(textureIndex)),
      texCoord,
      sampler: samplerFor(texture, textureIndex),
    };
  };

  const materialFor = async (materialIndex: number | undefined): Promise<GltfMaterial> => {
    const material =
      materialIndex === undefined
        ? {}
        : object(materials[materialIndex], `materials[${materialIndex}]`);
    const pbr =
      material.pbrMetallicRoughness === undefined
        ? {}
        : object(material.pbrMetallicRoughness, 'pbrMetallicRoughness');
    const factor =
      pbr.baseColorFactor === undefined
        ? [1, 1, 1, 1]
        : array(pbr.baseColorFactor, 'baseColorFactor');
    if (factor.length !== 4 || !factor.every(Number.isFinite)) {
      throw new TypeError('baseColorFactor must contain four numbers');
    }
    const textureInfo =
      pbr.baseColorTexture === undefined
        ? undefined
        : object(pbr.baseColorTexture, 'baseColorTexture');
    const alphaMode = material.alphaMode ?? 'OPAQUE';
    if (!['OPAQUE', 'MASK', 'BLEND'].includes(alphaMode as string)) {
      throw new TypeError(`invalid alphaMode ${String(alphaMode)}`);
    }
    const alphaCutoff = material.alphaCutoff ?? 0.5;
    if (typeof alphaCutoff !== 'number' || !Number.isFinite(alphaCutoff)) {
      throw new TypeError('alphaCutoff must be finite');
    }
    return {
      baseColorFactor: factor as [number, number, number, number],
      baseColorTexture: textureInfo
        ? await loadTexture(textureInfo, 'baseColorTexture')
        : undefined,
      alphaMode: alphaMode as GltfMaterial['alphaMode'],
      alphaCutoff,
      doubleSided: material.doubleSided === true,
      unlit:
        object(material.extensions ?? {}, 'material.extensions').KHR_materials_unlit !== undefined,
    };
  };

  const outputTransform = options.transform ?? IDENTITY_4;
  const positionScale = options.positionScale ?? 1;
  if (outputTransform.length !== 16 || !Array.from(outputTransform).every(Number.isFinite)) {
    throw new TypeError('transform must contain 16 finite numbers');
  }
  if (!Number.isFinite(positionScale) || positionScale <= 0) {
    throw new RangeError('positionScale must be finite and positive');
  }
  const primitives: GltfRenderPrimitive[] = [];
  const visiting = new Set<number>();
  const visitNode = async (nodeIndex: number, parentMatrix: Mat4, path: string): Promise<void> => {
    if (visiting.has(nodeIndex)) throw new TypeError(`glTF node cycle at ${path}`);
    visiting.add(nodeIndex);
    const node = object(nodes[index(nodeIndex, nodes.length, path)], path);
    const world = multiply4(parentMatrix, nodeMatrix(node, path));
    if (node.mesh !== undefined) {
      const meshIndex = index(node.mesh, meshes.length, `${path}.mesh`);
      const mesh = object(meshes[meshIndex], `meshes[${meshIndex}]`);
      const meshPrimitives = array(mesh.primitives, `meshes[${meshIndex}].primitives`);
      for (let primitiveIndex = 0; primitiveIndex < meshPrimitives.length; primitiveIndex++) {
        const primitive = object(
          meshPrimitives[primitiveIndex],
          `meshes[${meshIndex}].primitives[${primitiveIndex}]`,
        );
        const primitiveExtensions =
          primitive.extensions === undefined
            ? {}
            : object(primitive.extensions, 'primitive.extensions');
        if (primitiveExtensions.KHR_draco_mesh_compression) {
          throw new UnsupportedGltfFeatureError(
            'KHR_draco_mesh_compression (install a future optional decoder)',
          );
        }
        const modeNumber = primitive.mode ?? 4;
        if (modeNumber !== 4 && modeNumber !== 0) {
          throw new UnsupportedGltfFeatureError(`primitive mode ${String(modeNumber)}`);
        }
        const attributes = object(primitive.attributes, 'primitive.attributes');
        const positionAccessor = decodeAccessor(
          index(attributes.POSITION, accessors.length, 'POSITION accessor'),
          accessors,
          bufferViews,
          buffers,
          'POSITION accessor',
        );
        if (positionAccessor.components !== 3 || positionAccessor.componentType !== 5126) {
          throw new UnsupportedGltfFeatureError('POSITION must be FLOAT VEC3');
        }
        const finalTransform = multiply4(outputTransform, world);
        const normalTransform = inverseTransposeNormal3(finalTransform);
        const positions = new Float32Array(positionAccessor.count * 3);
        {
          const m = finalTransform,
            values = positionAccessor.values;
          const m0 = m[0],
            m1 = m[1],
            m2 = m[2],
            m3 = m[3],
            m4 = m[4],
            m5 = m[5],
            m6 = m[6],
            m7 = m[7];
          const m8 = m[8],
            m9 = m[9],
            m10 = m[10],
            m11 = m[11],
            m12 = m[12],
            m13 = m[13],
            m14 = m[14],
            m15 = m[15];
          const scale = positionScale;
          for (let vertex = 0; vertex < positionAccessor.count; vertex++) {
            const x = values[vertex * 3],
              y = values[vertex * 3 + 1],
              z = values[vertex * 3 + 2];
            const w = m3 * x + m7 * y + m11 * z + m15;
            const k = w && w !== 1 ? scale / w : scale;
            positions[vertex * 3] = (m0 * x + m4 * y + m8 * z + m12) * k;
            positions[vertex * 3 + 1] = (m1 * x + m5 * y + m9 * z + m13) * k;
            positions[vertex * 3 + 2] = (m2 * x + m6 * y + m10 * z + m14) * k;
          }
        }
        let indices: Uint32Array;
        if (primitive.indices === undefined) {
          indices = Uint32Array.from({ length: positionAccessor.count }, (_, value) => value);
        } else {
          const decoded = decodeAccessor(
            index(primitive.indices, accessors.length, 'indices accessor'),
            accessors,
            bufferViews,
            buffers,
            'indices accessor',
          );
          if (decoded.components !== 1 || ![5121, 5123, 5125].includes(decoded.componentType)) {
            throw new UnsupportedGltfFeatureError('indices must be unsigned SCALAR');
          }
          indices = Uint32Array.from(decoded.values);
        }
        if (modeNumber === 4 && indices.length % 3 !== 0) {
          throw new RangeError('triangle indices must be divisible by three');
        }
        for (let i = 0; i < indices.length; i++) {
          if (indices[i] >= positionAccessor.count) {
            throw new RangeError('primitive index exceeds POSITION count');
          }
        }
        let normals: Float32Array;
        if (attributes.NORMAL !== undefined) {
          const decoded = decodeAccessor(
            index(attributes.NORMAL, accessors.length, 'NORMAL accessor'),
            accessors,
            bufferViews,
            buffers,
            'NORMAL accessor',
          );
          if (
            decoded.count !== positionAccessor.count ||
            decoded.components !== 3 ||
            decoded.componentType !== 5126
          ) {
            throw new UnsupportedGltfFeatureError('NORMAL must be FLOAT VEC3 matching POSITION');
          }
          normals = new Float32Array(decoded.count * 3);
          const n = normalTransform,
            source = decoded.values;
          for (let vertex = 0; vertex < decoded.count; vertex++) {
            const x = source[vertex * 3],
              y = source[vertex * 3 + 1],
              z = source[vertex * 3 + 2];
            const tx = n[0] * x + n[1] * y + n[2] * z;
            const ty = n[3] * x + n[4] * y + n[5] * z;
            const tz = n[6] * x + n[7] * y + n[8] * z;
            const length = Math.hypot(tx, ty, tz) || 1;
            normals[vertex * 3] = tx / length;
            normals[vertex * 3 + 1] = ty / length;
            normals[vertex * 3 + 2] = tz / length;
          }
        } else if (modeNumber === 4) normals = computeTriangleNormals(positions, indices);
        else {
          normals = new Float32Array(positionAccessor.count * 3);
          for (let vertex = 0; vertex < positionAccessor.count; vertex++) {
            normals[vertex * 3 + 2] = 1;
          }
        }
        const texcoordSets: Float32Array[] = [new Float32Array(positionAccessor.count * 2)];
        const availableTexcoordSets = new Set<number>();
        for (const setIndex of [0, 1]) {
          if (attributes[`TEXCOORD_${setIndex}`] !== undefined) {
            const texcoordAccessorIndex = index(
              attributes[`TEXCOORD_${setIndex}`],
              accessors.length,
              `TEXCOORD_${setIndex} accessor`,
            );
            const decoded = decodeAccessor(
              texcoordAccessorIndex,
              accessors,
              bufferViews,
              buffers,
              `TEXCOORD_${setIndex} accessor`,
            );
            const texcoordAccessor = object(
              accessors[texcoordAccessorIndex],
              `TEXCOORD_${setIndex} accessor`,
            );
            if (
              decoded.count !== positionAccessor.count ||
              decoded.components !== 2 ||
              ![5121, 5123, 5126].includes(decoded.componentType) ||
              (decoded.componentType !== 5126 && texcoordAccessor.normalized !== true)
            ) {
              throw new UnsupportedGltfFeatureError(
                `TEXCOORD_${setIndex} must be BYTE, SHORT, or FLOAT VEC2 matching POSITION`,
              );
            }
            texcoordSets[setIndex] = Float32Array.from(decoded.values);
            availableTexcoordSets.add(setIndex);
          }
        }
        const materialIndex = optionalIndex(
          primitive.material,
          materials.length,
          'primitive.material',
        );
        const resolvedMaterial = await materialFor(materialIndex);
        if (
          resolvedMaterial.baseColorTexture &&
          !availableTexcoordSets.has(resolvedMaterial.baseColorTexture.texCoord)
        ) {
          throw new TypeError(
            `baseColorTexture requires TEXCOORD_${resolvedMaterial.baseColorTexture.texCoord}`,
          );
        }
        const featureIdSets: GltfFeatureIdSet[] = [];
        if (primitiveExtensions.EXT_mesh_features !== undefined) {
          const meshFeatures = object(primitiveExtensions.EXT_mesh_features, 'EXT_mesh_features');
          const definitions = array(meshFeatures.featureIds, 'EXT_mesh_features.featureIds');
          for (let setIndex = 0; setIndex < definitions.length; setIndex++) {
            const definition = object(
              definitions[setIndex],
              `EXT_mesh_features.featureIds[${setIndex}]`,
            );
            const featureCount = definition.featureCount;
            if (
              !Number.isSafeInteger(featureCount) ||
              (featureCount as number) < 1 ||
              (featureCount as number) > 0xffffffff
            ) {
              throw new RangeError(
                `EXT_mesh_features.featureIds[${setIndex}].featureCount is invalid`,
              );
            }
            if (definition.texture !== undefined) {
              warnings.push(
                `Unsupported 3D metadata feature: texture feature IDs at set ${setIndex}`,
              );
              continue;
            }
            let decodedIds: Float64Array;
            if (definition.attribute === undefined) {
              decodedIds = Float64Array.from(
                { length: positionAccessor.count },
                (_, vertex) => vertex,
              );
              if (featureCount !== positionAccessor.count) {
                throw new RangeError(
                  `EXT_mesh_features.featureIds[${setIndex}].featureCount must match vertex count`,
                );
              }
            } else {
              if (!Number.isInteger(definition.attribute) || (definition.attribute as number) < 0) {
                throw new RangeError(
                  `EXT_mesh_features.featureIds[${setIndex}].attribute is invalid`,
                );
              }
              const semantic = `_FEATURE_ID_${definition.attribute}`;
              const accessorIndex = index(
                attributes[semantic],
                accessors.length,
                `${semantic} accessor`,
              );
              const accessorDefinition = object(accessors[accessorIndex], `${semantic} accessor`);
              if (accessorDefinition.normalized === true) {
                throw new TypeError(`${semantic} must not be normalized`);
              }
              const decoded = decodeAccessor(
                accessorIndex,
                accessors,
                bufferViews,
                buffers,
                `${semantic} accessor`,
              );
              if (decoded.count !== positionAccessor.count || decoded.components !== 1) {
                throw new TypeError(`${semantic} must be SCALAR matching POSITION`);
              }
              decodedIds = decoded.values;
            }
            const nullFeatureId = definition.nullFeatureId;
            if (
              nullFeatureId !== undefined &&
              (!Number.isSafeInteger(nullFeatureId) ||
                (nullFeatureId as number) < 0 ||
                (nullFeatureId as number) > 0xffffffff)
            ) {
              throw new RangeError(
                `EXT_mesh_features.featureIds[${setIndex}].nullFeatureId is invalid`,
              );
            }
            const label = definition.label;
            if (
              label !== undefined &&
              (typeof label !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(label))
            ) {
              throw new TypeError(`EXT_mesh_features.featureIds[${setIndex}].label is invalid`);
            }
            let propertyTable;
            if (definition.propertyTable !== undefined && propertyTables.length > 0) {
              propertyTable =
                propertyTables[
                  index(
                    definition.propertyTable,
                    propertyTables.length,
                    `EXT_mesh_features.featureIds[${setIndex}].propertyTable`,
                  )
                ];
              if (propertyTable.count < (featureCount as number)) {
                throw new RangeError(
                  `EXT_mesh_features.featureIds[${setIndex}] exceeds its property table`,
                );
              }
            }
            const idLimit = propertyTable ? propertyTable.count : 0x100000000;
            const ids = new Uint32Array(decodedIds.length);
            let idUpperBound = 0;
            for (let vertex = 0; vertex < decodedIds.length; vertex++) {
              const value = decodedIds[vertex];
              if (
                !Number.isSafeInteger(value) ||
                value < 0 ||
                value > 0xffffffff ||
                (value >= idLimit && value !== nullFeatureId)
              ) {
                throw new RangeError(
                  `EXT_mesh_features.featureIds[${setIndex}] contains an invalid feature ID`,
                );
              }
              ids[vertex] = value;
              if (value !== nullFeatureId && value >= idUpperBound) idUpperBound = value + 1;
            }
            featureIdSets.push({
              featureCount: featureCount as number,
              idUpperBound,
              featureIds: ids,
              ...(nullFeatureId === undefined ? {} : { nullFeatureId: nullFeatureId as number }),
              ...(label === undefined ? {} : { label: label as string }),
              ...(propertyTable ? { propertyTable } : {}),
            });
          }
        }
        primitives.push({
          key: `${sourceUrl}#${path}/mesh-${meshIndex}/primitive-${primitiveIndex}`,
          mode: modeNumber === 4 ? 'triangles' : 'points',
          positions,
          normals,
          texcoordSets,
          indices,
          material: resolvedMaterial,
          featureIdSets,
          metadata: primitive.extensions,
        });
      }
    }
    const children = node.children === undefined ? [] : array(node.children, `${path}.children`);
    for (let child = 0; child < children.length; child++) {
      await visitNode(
        index(children[child], nodes.length, `${path}.children[${child}]`),
        world,
        `${path}/${child}`,
      );
    }
    visiting.delete(nodeIndex);
  };

  let rootNodes: unknown[];
  if (scenes.length > 0) {
    const sceneIndex =
      document.scene === undefined ? 0 : index(document.scene, scenes.length, 'scene');
    const scene = object(scenes[sceneIndex], `scenes[${sceneIndex}]`);
    rootNodes = scene.nodes === undefined ? [] : array(scene.nodes, `scenes[${sceneIndex}].nodes`);
  } else {
    const children = new Set<number>();
    for (const node of nodes) {
      for (const child of (object(node, 'node').children as unknown[] | undefined) ?? []) {
        if (Number.isInteger(child)) children.add(child as number);
      }
    }
    rootNodes = nodes
      .map((_, nodeIndex) => nodeIndex)
      .filter((nodeIndex) => !children.has(nodeIndex));
  }
  try {
    for (let rootIndex = 0; rootIndex < rootNodes.length; rootIndex++) {
      await visitNode(
        index(rootNodes[rootIndex], nodes.length, `scene root ${rootIndex}`),
        IDENTITY_4,
        `node-${rootNodes[rootIndex]}`,
      );
    }
  } catch (error) {
    const settledImages = await Promise.allSettled(imageCache.values());
    for (const settled of settledImages) {
      if (settled.status === 'fulfilled') {
        try {
          settled.value.bitmap.close();
        } catch {}
      }
    }
    throw error;
  }
  return {
    primitives,
    sourceBytes: sourceByteLength,
    externalBytes,
    extensionsUsed: extensionsUsed as string[],
    warnings,
  };
}
