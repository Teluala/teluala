/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import type { FrameState, GlobeRenderPass, LayerContext } from 'teluala';
import { composeViewProjection, uploadBuffer } from 'teluala';
import type {
  FeatureIdSet,
  PrimitiveGpuBackend,
  PrimitiveRenderEntry,
  PrimitiveSampler,
  PrimitiveTexture,
  RenderPrimitive,
} from './types.js';
import { metadataEntityAt } from './metadata.js';

const MODEL_WGSL = `
struct Uniforms {
  vp: mat4x4<f32>,
  color: vec4<f32>,
  alphaCutoff: f32,
  unlit: u32,
  opacity: f32,
  padding: u32,
};
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(1) @binding(0) var colorTexture: texture_2d<f32>;
@group(1) @binding(1) var colorSampler: sampler;
struct Output {
  @builtin(position) position: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) texcoord: vec2<f32>,
};
@vertex fn vs(
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) texcoord: vec2<f32>,
) -> Output {
  var output: Output;
  output.position = u.vp * vec4<f32>(position, 1.0);
  output.normal = normal;
  output.texcoord = texcoord;
  return output;
}
@fragment fn fs(input: Output) -> @location(0) vec4<f32> {
  var color = textureSample(colorTexture, colorSampler, input.texcoord) * u.color;
  if (color.a < u.alphaCutoff) { discard; }
  if (u.unlit == 0u) {
    let light = normalize(vec3<f32>(0.45, 0.25, 0.86));
    color = vec4<f32>(color.rgb * (0.3 + 0.7 * max(dot(normalize(input.normal), light), 0.0)), color.a);
  }
  return vec4<f32>(color.rgb, color.a * u.opacity);
}`;

const PICK_WGSL = `
struct PickUniforms {
  vp: mat4x4<f32>,
  alphaCutoff: f32,
  factorAlpha: f32,
  idBase: u32,
  nullFeatureId: u32,
  hasNullFeatureId: u32,
  padding0: u32,
  padding1: u32,
  padding2: u32,
};
@group(0) @binding(0) var<uniform> u: PickUniforms;
@group(1) @binding(0) var colorTexture: texture_2d<f32>;
@group(1) @binding(1) var colorSampler: sampler;
struct PickOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) texcoord: vec2<f32>,
  @location(1) @interpolate(flat) featureId: u32,
};
@vertex fn pickVs(
  @location(0) position: vec3<f32>,
  @location(1) texcoord: vec2<f32>,
  @location(2) featureId: u32,
) -> PickOutput {
  var output: PickOutput;
  output.position = u.vp * vec4<f32>(position, 1.0);
  output.texcoord = texcoord;
  output.featureId = featureId;
  return output;
}
@fragment fn pickFs(input: PickOutput) -> @location(0) u32 {
  if (u.hasNullFeatureId != 0u && input.featureId == u.nullFeatureId) { discard; }
  let alpha = textureSample(colorTexture, colorSampler, input.texcoord).a * u.factorAlpha;
  if (alpha < u.alphaCutoff) { discard; }
  return u.idBase + input.featureId;
}`;

const MIPMAP_WGSL = `
@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@group(0) @binding(1) var sourceSampler: sampler;
struct Output {
  @builtin(position) position: vec4<f32>,
  @location(0) texcoord: vec2<f32>,
};
@vertex fn vs(@builtin(vertex_index) vertexIndex: u32) -> Output {
  let positions = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  var output: Output;
  let position = positions[vertexIndex];
  output.position = vec4(position, 0.0, 1.0);
  output.texcoord = position * vec2(0.5, -0.5) + vec2(0.5);
  return output;
}
@fragment fn fs(input: Output) -> @location(0) vec4<f32> {
  return textureSampleLevel(sourceTexture, sourceSampler, input.texcoord, 0.0);
}`;

const UNIFORM_BYTES = 96;
const VERTEX_STRIDE = 32;

function validateModelMatrix(matrix: RenderPrimitive['modelMatrix']): void {
  if (matrix === undefined) return;
  if (
    typeof matrix !== 'object' ||
    matrix === null ||
    matrix.length !== 16 ||
    !Array.prototype.every.call(
      matrix,
      (value: unknown) => typeof value === 'number' && Number.isFinite(value),
    )
  ) {
    throw new TypeError(
      'primitive.modelMatrix must contain 16 finite numbers (column-major, world units)',
    );
  }
}

interface GpuPickPrimitive {
  readonly pickPipeline: GPURenderPipeline;
  readonly featureId: GPUBuffer;
  readonly byteLength: number;
  destroy(): void;
}

interface UniformRing {
  buffer: GPUBuffer;
  bindGroup: GPUBindGroup;
  capacity: number;
  staging: ArrayBuffer;
  f32: Float32Array;
  view: DataView;
}

interface GpuPrimitive {
  readonly source: RenderPrimitive;
  readonly pipeline: GPURenderPipeline;
  /** Shared per (texture, sampler); identical objects for consecutive draws so the pass wrapper drops the re-bind. */
  readonly materialBindGroup: GPUBindGroup;
  readonly materialKey: string;
  /** Blend pipeline for opacityScale < 1 (created on first fade); bind groups are layout-compatible and shared. */
  fadePipeline?: GPURenderPipeline;
  /** Interleaved position/normal/texcoord, VERTEX_STRIDE bytes per vertex. */
  readonly vertex: GPUBuffer;
  readonly vertexCount: number;
  readonly index: GPUBuffer;
  readonly textureKey?: string;
  readonly samplerKey?: string;
  readonly byteLength: number;
  readonly featureSet?: FeatureIdSet;
  pick: GpuPickPrimitive | null;
  destroy(): void;
}

interface SharedTexture {
  readonly texture: GPUTexture;
  readonly byteLength: number;
  readonly mipLevelCount: number;
  readonly mipmapped: boolean;
}

export interface WebGpuPrimitiveBackendSnapshot {
  readonly resources: number;
  readonly bytes: number;
  readonly renderBytes: number;
  readonly pickResources: number;
  readonly pickBytes: number;
  readonly pickPipelines: number;
  readonly textures: number;
  readonly textureBytes: number;
  readonly mipmappedTextures: number;
  readonly samplers: number;
  readonly textureUploads: number;
  readonly textureReuses: number;
  readonly textureDestroyed: number;
  readonly uploaded: number;
  readonly reused: number;
  readonly destroyed: number;
  readonly draws: number;
  readonly pickDraws: number;
  readonly picksResolved: number;
}

export interface WebGpuPrimitiveBackendOptions {
  /** Select a consistently-labelled EXT_mesh_features ID set; otherwise the first set is used. */
  readonly featureIdLabel?: string;
}

export interface WebGpuPrimitiveBackend extends PrimitiveGpuBackend {
  snapshot(): WebGpuPrimitiveBackendSnapshot;
  /** 0..1 multiplier on every primitive's alpha, applied per frame in the shader (0 skips the draws). */
  opacityScale: number;
}

function textureKey(texture: PrimitiveTexture): string {
  return `${texture.sourceKey}|rgba8unorm-srgb`;
}

function resourceKey(entry: PrimitiveRenderEntry, primitive: RenderPrimitive): string {
  return `${entry.key}\u0000${primitive.key}`;
}

function samplerKey(sampler: PrimitiveSampler): string {
  return [
    sampler.magFilter,
    sampler.minFilter,
    sampler.mipmapFilter,
    sampler.usesMipmaps ? 'mip' : 'base',
    sampler.addressModeU,
    sampler.addressModeV,
  ].join('/');
}

function mipLevelCount(width: number, height: number): number {
  return 1 + Math.floor(Math.log2(Math.max(width, height)));
}

function textureByteLength(width: number, height: number, levels: number): number {
  let total = 0;
  for (let level = 0; level < levels; level++) {
    total += Math.max(1, width >> level) * Math.max(1, height >> level) * 4;
  }
  return total;
}

class DefaultWebGpuPrimitiveBackend implements WebGpuPrimitiveBackend {
  readonly #options: WebGpuPrimitiveBackendOptions;
  #context: LayerContext | null = null;
  #pipelines = new Map<string, GPURenderPipeline>();
  #pickPipelines = new Map<string, GPURenderPipeline>();
  #resources = new Map<string, GpuPrimitive>();
  #lastEntries: readonly PrimitiveRenderEntry[] | null = null;
  #lastResources: GpuPrimitive[] = [];
  #uniformLayout: GPUBindGroupLayout | null = null;
  #materialLayout: GPUBindGroupLayout | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #uniformRing: UniformRing | null = null;
  #pickRing: UniformRing | null = null;
  #uniformStride = 256;
  /** Material bind groups keyed by textureKey/samplerKey ('' = white texture, default sampler). */
  #materialGroups = new Map<string, GPUBindGroup>();
  #textures = new Map<string, SharedTexture>();
  #samplers = new Map<string, GPUSampler>();
  #whiteTexture: GPUTexture | null = null;
  #sampler: GPUSampler | null = null;
  #mipmapPipeline: GPURenderPipeline | null = null;
  #mipmapSampler: GPUSampler | null = null;
  #destroyed = false;
  #opacityScale = 1;
  #metrics = {
    uploaded: 0,
    reused: 0,
    destroyed: 0,
    draws: 0,
    pickDraws: 0,
    picksResolved: 0,
    textureUploads: 0,
    textureReuses: 0,
    textureDestroyed: 0,
  };
  #pickRanges: Array<{
    start: number;
    end: number;
    entry: PrimitiveRenderEntry;
    primitive: RenderPrimitive;
    featureSet?: FeatureIdSet;
  }> = [];

  constructor(options: WebGpuPrimitiveBackendOptions = {}) {
    if (
      options.featureIdLabel !== undefined &&
      (typeof options.featureIdLabel !== 'string' ||
        !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(options.featureIdLabel))
    ) {
      throw new TypeError('featureIdLabel must be a valid feature ID label');
    }
    this.#options = options;
  }

  init(context: LayerContext): void {
    if (this.#destroyed) throw new Error('WebGPU primitive backend is destroyed');
    if (this.#context) throw new Error('WebGPU primitive backend is already initialized');
    this.#context = context;
    this.#uniformStride = Math.max(
      UNIFORM_BYTES,
      context.device.limits?.minUniformBufferOffsetAlignment ?? 256,
    );
    this.#uniformLayout = context.device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: UNIFORM_BYTES },
        },
      ],
    });
    this.#materialLayout = context.device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float', viewDimension: '2d' },
        },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.#pipelineLayout = context.device.createPipelineLayout({
      bindGroupLayouts: [this.#uniformLayout, this.#materialLayout],
    });
    this.#sampler = context.device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
    });
    this.#whiteTexture = context.device.createTexture({
      size: [1, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    context.device.queue.writeTexture(
      { texture: this.#whiteTexture },
      new Uint8Array([255, 255, 255, 255]),
      {},
      [1, 1],
    );
  }

  #pipeline(
    primitive: RenderPrimitive,
    alphaMode = primitive.material.alphaMode,
  ): GPURenderPipeline {
    const context = this.#context;
    if (!context) throw new Error('WebGPU primitive backend is not initialized');
    const key = `${primitive.mode}/${alphaMode}/${primitive.material.doubleSided}`;
    let pipeline = this.#pipelines.get(key);
    if (pipeline) return pipeline;
    const module = context.device.createShaderModule({ code: MODEL_WGSL });
    const blend =
      alphaMode === 'BLEND'
        ? ({
            color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          } satisfies GPUBlendState)
        : undefined;
    pipeline = context.device.createRenderPipeline({
      layout: this.#pipelineLayout as GPUPipelineLayout,
      vertex: {
        module,
        entryPoint: 'vs',
        buffers: [
          {
            arrayStride: VERTEX_STRIDE,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x2' },
            ],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [{ format: context.colorFormat, blend }],
      },
      primitive: {
        topology: primitive.mode === 'triangles' ? 'triangle-list' : 'point-list',
        cullMode: primitive.material.doubleSided || primitive.mode === 'points' ? 'none' : 'back',
        frontFace: 'ccw',
      },
      depthStencil: {
        format: context.depthFormat,
        depthWriteEnabled: alphaMode !== 'BLEND',
        depthCompare: 'less-equal',
      },
      multisample: { count: context.samples },
    });
    this.#pipelines.set(key, pipeline);
    return pipeline;
  }

  #pickPipeline(primitive: RenderPrimitive): GPURenderPipeline {
    const context = this.#context;
    if (!context) throw new Error('WebGPU primitive backend is not initialized');
    const key = `${primitive.mode}/${primitive.material.doubleSided}/${primitive.material.alphaMode === 'BLEND'}`;
    let pipeline = this.#pickPipelines.get(key);
    if (pipeline) return pipeline;
    const module = context.device.createShaderModule({ code: PICK_WGSL });
    pipeline = context.device.createRenderPipeline({
      layout: this.#pipelineLayout as GPUPipelineLayout,
      vertex: {
        module,
        entryPoint: 'pickVs',
        buffers: [
          {
            arrayStride: VERTEX_STRIDE,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 24, format: 'float32x2' },
            ],
          },
          { arrayStride: 4, attributes: [{ shaderLocation: 2, offset: 0, format: 'uint32' }] },
        ],
      },
      fragment: { module, entryPoint: 'pickFs', targets: [{ format: 'r32uint' }] },
      primitive: {
        topology: primitive.mode === 'triangles' ? 'triangle-list' : 'point-list',
        cullMode: primitive.material.doubleSided || primitive.mode === 'points' ? 'none' : 'back',
        frontFace: 'ccw',
      },
      depthStencil: {
        format: context.depthFormat,
        depthWriteEnabled: primitive.material.alphaMode !== 'BLEND',
        depthCompare: 'less-equal',
      },
      multisample: { count: 1 },
    });
    this.#pickPipelines.set(key, pipeline);
    return pipeline;
  }

  #featureSet(primitive: RenderPrimitive): FeatureIdSet | undefined {
    const label = this.#options.featureIdLabel;
    return label === undefined
      ? primitive.featureIdSets[0]
      : primitive.featureIdSets.find((featureSet) => featureSet.label === label);
  }

  #sharedSampler(value: PrimitiveSampler): { key: string; sampler: GPUSampler } {
    const context = this.#context;
    if (!context) throw new Error('WebGPU primitive backend is not initialized');
    const key = samplerKey(value);
    let sampler = this.#samplers.get(key);
    if (!sampler) {
      sampler = context.device.createSampler({
        magFilter: value.magFilter,
        minFilter: value.minFilter,
        mipmapFilter: value.mipmapFilter,
        addressModeU: value.addressModeU,
        addressModeV: value.addressModeV,
        lodMinClamp: 0,
        lodMaxClamp: value.usesMipmaps ? 32 : 0,
      });
      this.#samplers.set(key, sampler);
    }
    return { key, sampler };
  }

  #generateMipmaps(texture: GPUTexture, levels: number): void {
    if (levels <= 1) return;
    const context = this.#context;
    if (!context) throw new Error('WebGPU primitive backend is not initialized');
    if (!this.#mipmapPipeline) {
      const module = context.device.createShaderModule({ code: MIPMAP_WGSL });
      this.#mipmapPipeline = context.device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm-srgb' }] },
        primitive: { topology: 'triangle-list' },
      });
      this.#mipmapSampler = context.device.createSampler({
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
    }
    const encoder = context.device.createCommandEncoder();
    for (let level = 1; level < levels; level++) {
      const bindGroup = context.device.createBindGroup({
        layout: this.#mipmapPipeline.getBindGroupLayout(0),
        entries: [
          {
            binding: 0,
            resource: texture.createView({ baseMipLevel: level - 1, mipLevelCount: 1 }),
          },
          { binding: 1, resource: this.#mipmapSampler as GPUSampler },
        ],
      });
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: texture.createView({ baseMipLevel: level, mipLevelCount: 1 }),
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      pass.setPipeline(this.#mipmapPipeline);
      pass.setBindGroup(0, bindGroup);
      pass.draw(3);
      pass.end();
    }
    context.device.queue.submit([encoder.finish()]);
  }

  #createSharedTexture(value: PrimitiveTexture, mipmapped: boolean): SharedTexture {
    const context = this.#context;
    if (!context) throw new Error('WebGPU primitive backend is not initialized');
    const { bitmap } = value;
    if (bitmap.width < 1 || bitmap.height < 1) {
      throw new RangeError('glTF texture dimensions must be positive');
    }
    const levels = mipmapped ? mipLevelCount(bitmap.width, bitmap.height) : 1;
    const texture = context.device.createTexture({
      size: [bitmap.width, bitmap.height],
      mipLevelCount: levels,
      format: 'rgba8unorm-srgb',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    try {
      context.device.queue.copyExternalImageToTexture({ source: bitmap }, { texture }, [
        bitmap.width,
        bitmap.height,
      ]);
      this.#generateMipmaps(texture, levels);
      return {
        texture,
        byteLength: textureByteLength(bitmap.width, bitmap.height, levels),
        mipLevelCount: levels,
        mipmapped,
      };
    } catch (error) {
      texture.destroy();
      throw error;
    }
  }

  #syncSharedResources(primitives: readonly RenderPrimitive[]): void {
    const desiredTextures = new Map<string, { value: PrimitiveTexture; mipmapped: boolean }>();
    const desiredSamplers = new Set<string>();
    for (const primitive of primitives) {
      const value = primitive.material.baseColorTexture;
      if (!value) continue;
      const key = textureKey(value);
      const previous = desiredTextures.get(key);
      desiredTextures.set(key, {
        value,
        mipmapped: Boolean(previous?.mipmapped || value.sampler.usesMipmaps),
      });
      desiredSamplers.add(samplerKey(value.sampler));
    }
    for (const [key, desired] of desiredTextures) {
      const existing = this.#textures.get(key);
      if (existing && (!desired.mipmapped || existing.mipmapped)) {
        this.#metrics.textureReuses++;
        continue;
      }
      if (existing) {
        for (const [resourceKey, resource] of this.#resources) {
          if (resource.textureKey === key) {
            resource.destroy();
            this.#resources.delete(resourceKey);
            this.#metrics.destroyed++;
          }
        }
        existing.texture.destroy();
        this.#metrics.textureDestroyed++;
        this.#dropMaterialGroups(key);
        this.#textures.delete(key);
      }
      this.#textures.set(key, this.#createSharedTexture(desired.value, desired.mipmapped));
      this.#metrics.textureUploads++;
    }
    for (const [key, shared] of this.#textures) {
      if (!desiredTextures.has(key)) {
        shared.texture.destroy();
        this.#textures.delete(key);
        this.#dropMaterialGroups(key);
        this.#metrics.textureDestroyed++;
      }
    }
    for (const key of this.#samplers.keys()) {
      if (!desiredSamplers.has(key)) this.#samplers.delete(key);
    }
  }

  #create(primitive: RenderPrimitive): GpuPrimitive {
    validateModelMatrix(primitive.modelMatrix);
    const context = this.#context;
    const sampler = this.#sampler;
    const whiteTexture = this.#whiteTexture;
    if (!context || !sampler || !whiteTexture) {
      throw new Error('WebGPU primitive backend is not initialized');
    }
    const pipeline = this.#pipeline(primitive);
    const featureSet = this.#featureSet(primitive);
    const materialTexture = primitive.material.baseColorTexture;
    const selectedTexcoords =
      primitive.texcoordSets[materialTexture?.texCoord ?? 0] ?? primitive.texcoordSets[0];
    if (!selectedTexcoords) throw new Error('glTF primitive is missing TEXCOORD_0');
    const vertexCount = primitive.positions.length / 3;
    if (
      primitive.normals.length !== vertexCount * 3 ||
      selectedTexcoords.length !== vertexCount * 2
    ) {
      throw new RangeError('glTF primitive normals/texcoords must match the POSITION count');
    }
    const interleaved = new Float32Array(vertexCount * 8);
    const positions = primitive.positions,
      normals = primitive.normals;
    for (let v = 0, o = 0; v < vertexCount; v++, o += 8) {
      interleaved[o] = positions[v * 3];
      interleaved[o + 1] = positions[v * 3 + 1];
      interleaved[o + 2] = positions[v * 3 + 2];
      interleaved[o + 3] = normals[v * 3];
      interleaved[o + 4] = normals[v * 3 + 1];
      interleaved[o + 5] = normals[v * 3 + 2];
      interleaved[o + 6] = selectedTexcoords[v * 2];
      interleaved[o + 7] = selectedTexcoords[v * 2 + 1];
    }
    let vertex: GPUBuffer | null = null;
    let indices: GPUBuffer | null = null;
    try {
      vertex = uploadBuffer(
        context.device,
        interleaved,
        GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      );
      indices = uploadBuffer(
        context.device,
        primitive.indices,
        GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      );
      const sharedTexture = materialTexture
        ? this.#textures.get(textureKey(materialTexture))
        : undefined;
      if (materialTexture && !sharedTexture) {
        throw new Error('shared glTF texture was not prepared');
      }
      const sharedSampler = materialTexture
        ? this.#sharedSampler(materialTexture.sampler)
        : undefined;
      const resolvedTextureKey = materialTexture ? textureKey(materialTexture) : '';
      const materialKey = `${resolvedTextureKey}\u0000${sharedSampler?.key ?? ''}`;
      const materialBindGroup = this.#materialGroup(
        materialKey,
        sharedTexture?.texture ?? whiteTexture,
        sharedSampler?.sampler ?? sampler,
      );
      const byteLength = interleaved.byteLength + primitive.indices.byteLength;
      const created = { vertex, indices };
      return {
        source: primitive,
        pipeline,
        materialBindGroup,
        materialKey,
        vertex,
        vertexCount,
        index: indices,
        ...(materialTexture
          ? { textureKey: resolvedTextureKey, samplerKey: sharedSampler?.key }
          : {}),
        byteLength,
        ...(featureSet ? { featureSet } : {}),
        pick: null,
        destroy() {
          this.pick?.destroy();
          created.vertex.destroy();
          created.indices.destroy();
        },
      };
    } catch (error) {
      vertex?.destroy();
      indices?.destroy();
      throw error;
    }
  }

  #dropMaterialGroups(resolvedTextureKey: string): void {
    for (const key of [...this.#materialGroups.keys()]) {
      if (key.split('\u0000')[0] === resolvedTextureKey) this.#materialGroups.delete(key);
    }
  }

  #materialGroup(key: string, texture: GPUTexture, sampler: GPUSampler): GPUBindGroup {
    const cached = this.#materialGroups.get(key);
    if (cached) return cached;
    const context = this.#context;
    if (!context || !this.#materialLayout) {
      throw new Error('WebGPU primitive backend is not initialized');
    }
    const group = context.device.createBindGroup({
      layout: this.#materialLayout,
      entries: [
        { binding: 0, resource: texture.createView() },
        { binding: 1, resource: sampler },
      ],
    });
    this.#materialGroups.set(key, group);
    return group;
  }

  /** Grows (never shrinks) the per-pass uniform buffer to hold `count` blocks; one bind group with a dynamic offset. */
  #ring(kind: 'draw' | 'pick', count: number): UniformRing {
    const context = this.#context;
    if (!context || !this.#uniformLayout) {
      throw new Error('WebGPU primitive backend is not initialized');
    }
    const current = kind === 'draw' ? this.#uniformRing : this.#pickRing;
    if (current && current.capacity >= count) return current;
    let capacity = current?.capacity ?? 64;
    while (capacity < count) capacity *= 2;
    current?.buffer.destroy();
    const stride = this.#uniformStride;
    const buffer = context.device.createBuffer({
      size: capacity * stride,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bindGroup = context.device.createBindGroup({
      layout: this.#uniformLayout,
      entries: [{ binding: 0, resource: { buffer, offset: 0, size: UNIFORM_BYTES } }],
    });
    const staging = new ArrayBuffer(capacity * stride);
    const ring: UniformRing = {
      buffer,
      bindGroup,
      capacity,
      staging,
      f32: new Float32Array(staging),
      view: new DataView(staging),
    };
    if (kind === 'draw') this.#uniformRing = ring;
    else this.#pickRing = ring;
    return ring;
  }

  #ensurePick(resource: GpuPrimitive): GpuPickPrimitive {
    if (resource.pick) return resource.pick;
    const context = this.#context;
    if (!context) throw new Error('WebGPU primitive backend is not initialized');
    const pickPipeline = this.#pickPipeline(resource.source);
    const featureId = uploadBuffer(
      context.device,
      resource.featureSet?.featureIds ?? new Uint32Array(resource.vertexCount),
      GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    );
    resource.pick = {
      pickPipeline,
      featureId,
      byteLength: resource.featureSet?.featureIds.byteLength ?? resource.vertexCount * 4,
      destroy() {
        featureId.destroy();
      },
    };
    return resource.pick;
  }

  draw(pass: GlobeRenderPass, frame: FrameState, entries: readonly PrimitiveRenderEntry[]): void {
    if (this.#destroyed) throw new Error('WebGPU primitive backend is destroyed');
    const context = this.#context;
    if (!context) throw new Error('WebGPU primitive backend is not initialized');
    if (!(frame.vp instanceof Float32Array) || frame.vp.length !== 16) {
      throw new TypeError('FrameState.vp must contain 16 Float32 values');
    }
    let resources = this.#lastResources;
    if (entries === this.#lastEntries) this.#metrics.reused += resources.length;
    else resources = this.#resolve(entries);
    this.#lastEntries = entries;
    this.#lastResources = resources;
    pass.setStencilReference(0);
    if (this.#opacityScale <= 0 || resources.length === 0) return;
    this.#drawResources(pass, frame, resources);
  }

  /** Resources for the entries, in draw order (BLEND last, then by material). */
  #resolve(entries: readonly PrimitiveRenderEntry[]): GpuPrimitive[] {
    const selected = entries.flatMap((entry) =>
      entry.primitives.map((primitive) => ({
        cacheKey: resourceKey(entry, primitive),
        primitive,
      })),
    );
    const active = new Set(selected.map((item) => item.cacheKey));
    for (const [key, resource] of this.#resources) {
      if (active.has(key)) continue;
      resource.destroy();
      this.#resources.delete(key);
      this.#metrics.destroyed++;
    }
    this.#syncSharedResources(selected.map((item) => item.primitive));
    const resources = selected.map(({ cacheKey, primitive }) => {
      let resource = this.#resources.get(cacheKey);
      if (resource?.source !== primitive) {
        if (resource) {
          resource.destroy();
          this.#metrics.destroyed++;
          this.#resources.delete(cacheKey);
        }
        resource = this.#create(primitive);
        this.#resources.set(cacheKey, resource);
        this.#metrics.uploaded++;
      } else this.#metrics.reused++;
      return resource;
    });
    resources.sort(
      (left, right) =>
        Number(left.source.material.alphaMode === 'BLEND') -
          Number(right.source.material.alphaMode === 'BLEND') ||
        (left.materialKey < right.materialKey ? -1 : left.materialKey > right.materialKey ? 1 : 0),
    );
    return resources;
  }

  #drawResources(
    pass: GlobeRenderPass,
    frame: FrameState,
    resources: readonly GpuPrimitive[],
  ): void {
    const context = this.#context!;
    const fading = this.#opacityScale < 1;
    const ring = this.#ring('draw', resources.length);
    const stride = this.#uniformStride;
    const f32Stride = stride / 4;
    for (let i = 0; i < resources.length; i++) {
      const material = resources[i].source.material;
      const base = i * f32Stride;
      composeViewProjection(
        ring.f32.subarray(base, base + 16),
        frame.vp,
        frame.vp64,
        resources[i].source.modelMatrix,
      );
      ring.f32[base + 16] = material.baseColorFactor[0];
      ring.f32[base + 17] = material.baseColorFactor[1];
      ring.f32[base + 18] = material.baseColorFactor[2];
      ring.f32[base + 19] = material.baseColorFactor[3];
      ring.f32[base + 20] = material.alphaMode === 'MASK' ? material.alphaCutoff : 0;
      ring.view.setUint32(i * stride + 84, material.unlit ? 1 : 0, true);
      ring.f32[base + 22] = this.#opacityScale;
    }
    context.device.queue.writeBuffer(ring.buffer, 0, ring.staging, 0, resources.length * stride);
    const offsets = [0];
    for (let i = 0; i < resources.length; i++) {
      const resource = resources[i];
      const material = resource.source.material;
      if (fading && material.alphaMode !== 'BLEND') {
        resource.fadePipeline ??= this.#pipeline(resource.source, 'BLEND');
        pass.setPipeline(resource.fadePipeline);
      } else {
        pass.setPipeline(resource.pipeline);
      }
      offsets[0] = i * stride;
      pass.setBindGroup(0, ring.bindGroup, offsets);
      pass.setBindGroup(1, resource.materialBindGroup);
      pass.setVertexBuffer(0, resource.vertex);
      pass.setIndexBuffer(resource.index, 'uint32');
      pass.drawIndexed(resource.source.indices.length, 1, 0);
      this.#metrics.draws++;
    }
  }

  pickDraw(
    pass: GlobeRenderPass,
    frame: FrameState,
    entries: readonly PrimitiveRenderEntry[],
    idBase: number,
  ): number {
    if (this.#destroyed) throw new Error('WebGPU primitive backend is destroyed');
    const context = this.#context;
    if (!context) throw new Error('WebGPU primitive backend is not initialized');
    if (!(frame.pickVp instanceof Float32Array) || frame.pickVp.length !== 16) {
      throw new TypeError('FrameState.pickVp must contain 16 Float32 values');
    }
    if (!Number.isSafeInteger(idBase) || idBase < 1 || idBase > 0xffffffff) {
      throw new RangeError('pick idBase must be a positive uint32');
    }
    this.#pickRanges = [];
    let consumed = 0;
    pass.setStencilReference(0);
    const items = entries
      .flatMap((entry) => entry.primitives.map((primitive) => ({ entry, primitive })))
      .sort(
        (left, right) =>
          Number(left.primitive.material.alphaMode === 'BLEND') -
          Number(right.primitive.material.alphaMode === 'BLEND'),
      );
    const ring = this.#ring('pick', Math.max(1, items.length));
    const stride = this.#uniformStride;
    const f32Stride = stride / 4;
    const offsets = [0];
    let slot = 0;
    for (const { entry, primitive } of items) {
      const resource = this.#resources.get(resourceKey(entry, primitive));
      if (!resource || resource.source !== primitive) continue;
      const pick = this.#ensurePick(resource);
      const count = resource.featureSet?.idUpperBound ?? 1;
      if (count > 0xffffffff - idBase - consumed + 1) {
        throw new RangeError('primitive picking exhausted uint32 IDs');
      }
      const base = slot * f32Stride;
      composeViewProjection(
        ring.f32.subarray(base, base + 16),
        frame.pickVp,
        frame.pickVp64,
        primitive.modelMatrix,
      );
      const material = primitive.material;
      ring.f32[base + 16] =
        material.alphaMode === 'MASK'
          ? material.alphaCutoff
          : material.alphaMode === 'BLEND'
            ? 0.001
            : 0;
      ring.f32[base + 17] = material.baseColorFactor[3];
      ring.view.setUint32(slot * stride + 72, idBase + consumed, true);
      ring.view.setUint32(slot * stride + 76, resource.featureSet?.nullFeatureId ?? 0, true);
      ring.view.setUint32(
        slot * stride + 80,
        resource.featureSet?.nullFeatureId === undefined ? 0 : 1,
        true,
      );
      offsets[0] = slot * stride;
      slot++;
      pass.setPipeline(pick.pickPipeline);
      pass.setBindGroup(0, ring.bindGroup, offsets);
      pass.setBindGroup(1, resource.materialBindGroup);
      pass.setVertexBuffer(0, resource.vertex);
      pass.setVertexBuffer(1, pick.featureId);
      pass.setIndexBuffer(resource.index, 'uint32');
      pass.drawIndexed(primitive.indices.length, 1, 0);
      this.#pickRanges.push({
        start: consumed,
        end: consumed + count,
        entry,
        primitive,
        ...(resource.featureSet ? { featureSet: resource.featureSet } : {}),
      });
      consumed += count;
      this.#metrics.pickDraws++;
    }
    if (slot > 0) context.device.queue.writeBuffer(ring.buffer, 0, ring.staging, 0, slot * stride);
    return consumed;
  }

  pickResolve(localId: number) {
    if (!Number.isSafeInteger(localId) || localId < 0) return null;
    const range = this.#pickRanges.find(({ start, end }) => localId >= start && localId < end);
    if (!range) return null;
    this.#metrics.picksResolved++;
    if (!range.featureSet) {
      return {
        kind: 'primitive' as const,
        entryKey: range.entry.key,
        primitiveKey: range.primitive.key,
        metadata: range.entry.metadata ?? range.primitive.metadata,
      };
    }
    const featureId = localId - range.start;
    return {
      kind: 'feature' as const,
      entryKey: range.entry.key,
      primitiveKey: range.primitive.key,
      featureId,
      ...(range.featureSet.label ? { featureIdLabel: range.featureSet.label } : {}),
      metadata: range.featureSet.propertyTable
        ? (metadataEntityAt(range.featureSet.propertyTable, featureId) ?? undefined)
        : (range.entry.metadata ?? range.primitive.metadata),
    };
  }

  /**
   * Per-frame opacity multiplier (0..1, default 1) for every primitive:
   * below 1 they draw through a blend pipeline variant with the alpha scaled
   * in the shader (no re-upload); 0 skips the draws. Changing it over
   * successive frames fades the primitives in or out.
   */
  get opacityScale(): number {
    return this.#opacityScale;
  }
  set opacityScale(value: number) {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new RangeError('opacityScale must be within 0..1');
    }
    this.#opacityScale = value;
  }

  snapshot(): WebGpuPrimitiveBackendSnapshot {
    const resources = [...this.#resources.values()];
    const textureBytes = [...this.#textures.values()].reduce(
      (sum, texture) => sum + texture.byteLength,
      0,
    );
    const renderBytes =
      resources.reduce((sum, resource) => sum + resource.byteLength, 0) + textureBytes;
    const pickBytes = resources.reduce(
      (sum, resource) => sum + (resource.pick?.byteLength ?? 0),
      0,
    );
    return {
      resources: this.#resources.size,
      bytes: renderBytes + pickBytes,
      renderBytes,
      pickResources: resources.filter((resource) => resource.pick !== null).length,
      pickBytes,
      pickPipelines: this.#pickPipelines.size,
      textures: this.#textures.size,
      textureBytes,
      mipmappedTextures: [...this.#textures.values()].filter((texture) => texture.mipmapped).length,
      samplers: this.#samplers.size,
      ...this.#metrics,
    };
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    for (const resource of this.#resources.values()) {
      resource.destroy();
      this.#metrics.destroyed++;
    }
    this.#resources.clear();
    for (const texture of this.#textures.values()) {
      texture.texture.destroy();
      this.#metrics.textureDestroyed++;
    }
    this.#textures.clear();
    this.#samplers.clear();
    this.#pickRanges = [];
    this.#whiteTexture?.destroy();
    this.#whiteTexture = null;
    this.#sampler = null;
    this.#mipmapPipeline = null;
    this.#mipmapSampler = null;
    this.#pipelines.clear();
    this.#pickPipelines.clear();
    this.#uniformRing?.buffer.destroy();
    this.#pickRing?.buffer.destroy();
    this.#uniformRing = null;
    this.#pickRing = null;
    this.#materialGroups.clear();
    this.#uniformLayout = null;
    this.#materialLayout = null;
    this.#pipelineLayout = null;
    this.#context = null;
  }
}

export function createWebGpuPrimitiveBackend(
  options: WebGpuPrimitiveBackendOptions = {},
): WebGpuPrimitiveBackend {
  return new DefaultWebGpuPrimitiveBackend(options);
}
