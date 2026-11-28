# @teluala/raster

XYZ raster imagery layers for the [Teluala](https://teluala.github.io/) WebGPU globe.

`@teluala/raster` is an optional layer package. It plugs into the core `teluala`
package through `globe.attachLayer()` and has no runtime dependencies besides
`teluala` itself (a peer dependency). Combine it with `@teluala/terrain` to drape
imagery over elevation.

## Install

Install this package together with the core:

```sh
npm install teluala@beta @teluala/raster@beta
```

## Usage

```js
import { GlobeEngine } from 'teluala';
import {
  createRasterController,
  createRasterLayer,
  createWebGpuRasterBackend,
  createXyzRasterTileSource,
} from '@teluala/raster';

const globe = await GlobeEngine.create(document.querySelector('canvas'));
const controller = createRasterController({
  source: createXyzRasterTileSource({ url: 'https://tiles.example.com/{z}/{x}/{y}.png' }),
  minZoom: 1,
  maxZoom: 8,
  attribution: ['Imagery © your tile provider'],
});
globe.attachLayer(createRasterLayer({ controller, backend: createWebGpuRasterBackend() }));
```

Pass `groundSurface` (for example a surface from `@teluala/terrain`) to the
controller to follow the terrain.

## Changing settings without refetching imagery

Loaded images are kept when the terrain, the source or other settings change.

```js
// Follow the surface set with globe.setGroundSurface(); heights are re-attached
// to the loaded images when it changes, and dropped when it is set to null.
const controller = createRasterController({ source, groundSurface: 'engine' });
// Follow the exaggeration set with globe.setStyle({ exaggeration }).
const backend = createWebGpuRasterBackend({ exaggeration: 'engine' });

// Or drive them directly.
controller.setGroundSurface(surface); // or null for flat imagery
backend.exaggeration = 2;

// Change selection and hold options in place.
controller.reconfigure({ maxZoom: 12, holdUntilComplete: 300 });

// Replace the source: each tile keeps its previous image until the new one arrives.
// The previous source is returned, not destroyed, so it can be used again.
const previousSource = controller.setSource(nextSource);
```

`reconfigure` accepts `minZoom`, `maxZoom`, `tileSize`, `maxTiles`,
`fallbackMinZoom`, `retries`, `retryDelay`, `shouldRetry`,
`holdUntilComplete` and `holdFilter`; other keys throw a `TypeError`.

## License

MIT
