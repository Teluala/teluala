# @teluala/render-primitives

WebGPU rendering of triangle and point primitives for Teluala. The package owns
GPU resources, materials, textures, feature picking and model matrices. File
loading and content selection are supplied by the application.

## Install

```sh
npm install teluala@beta @teluala/render-primitives@beta
```

```js
import { createPrimitiveLayer, createWebGpuPrimitiveBackend } from '@teluala/render-primitives';

const backend = createWebGpuPrimitiveBackend();
globe.attachLayer(createPrimitiveLayer({ controller, backend }));
```

A controller's `update(frame)` supplies `{ entries }`. Each entry contains an
application-defined `key`, its `primitives` and optional `metadata`. A pick result
names the entry by `entryKey` and the primitive by `primitiveKey`.
The controller owns its fetches, image bitmaps and cancellation. The backend owns
its GPU resources and releases them when its layer is detached.

`RenderPrimitive.modelMatrix` is a column-major 4×4 model-to-world matrix.
Positions can stay in local model coordinates. The backend combines the matrix
with `FrameState.vp64` in double precision and rounds only for GPU upload.
Normals are world-space vectors; the model matrix does not transform them.
For glTF placement, `placeGltfPrimitives` supplies both the matrix and the normals.

Feature IDs and property tables participate in the engine's shared GPU picking
pass. Picking resources are allocated when picking is requested.
`backend.snapshot()` reports rendering and picking resource usage;
`globe.layerStats()` exposes diagnostics of attached layers.

The `./math` and `./metadata-decoder` subpaths provide matrix arithmetic and
structural metadata decoding without initializing a renderer.

## License

MIT
