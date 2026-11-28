# @teluala/gltf

A glTF 2.0 and GLB loader for Teluala render primitives. The application supplies
initial bytes and chooses whether to render the result. Loading does not create
a globe, GPU resources, a worker or a cache.

## Install

```sh
npm install teluala@beta @teluala/render-primitives@beta @teluala/gltf@beta
```

## Load and place a model

```js
import { loadGltfContent } from '@teluala/gltf';
import { placeGltfPrimitives } from '@teluala/gltf/placement';
import { createPrimitiveLayer, createWebGpuPrimitiveBackend } from '@teluala/render-primitives';

const url = 'https://example.com/model.glb';
const bytes = await (await fetch(url)).arrayBuffer();
const model = await loadGltfContent(bytes, url);
const primitives = placeGltfPrimitives(model.primitives, {
  lon: 0, lat: 0, heightMeters: 100, headingDegrees: 0, scale: 1,
});
const entries = [{ key: 'model', primitives }];
globe.attachLayer(createPrimitiveLayer({
  name: 'model',
  controller: { update: () => ({ entries }), destroy() {} },
  backend: createWebGpuPrimitiveBackend(),
}));
```

The loader preserves model axes and units, applies node transforms, and returns
primitives, byte counts, extension names and warnings. Relative resources are
resolved against `sourceUrl`. `fetch`, `signal` and `decodeImage` can be supplied
in the loading options.

`placeGltfPrimitives` keeps positions local, creates a double-precision placement
matrix and rotates normals into world coordinates, so it takes the primitives of
the loaded model and refuses placed ones. It shares positions, material
and image ownership with the loaded model. One model unit is a metre at scale 1;
Y points up, -Z points forward, and heading is clockwise from north. Height is
above the ellipsoid. To place relative to terrain, sample its height first and
add the desired offset. `gltfPlacementMatrix` exposes the matrix separately.

The root loader imports only arithmetic and metadata-decoding subpaths.
The optional `./placement` subpath imports the engine's geodetic helpers.

Supported content includes triangle and point primitives, base-color textures,
`KHR_materials_unlit`, `EXT_texture_webp`, `EXT_mesh_features`, and
`EXT_structural_metadata`. Unsupported required extensions produce explicit
errors. Animation, skinning and optional compression decoders are not provided.
The application owns cancellation and the lifetime of decoded image bitmaps.

## License

MIT
