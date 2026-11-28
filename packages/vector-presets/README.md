# @teluala/vector-presets

Presentation presets for OpenMapTiles 3.16 and Protomaps basemap v4, used with
`@teluala/vector`. Presets contain style layers, labels, a catalog and attribution.
Importing or creating a preset does not fetch data, create workers or access the DOM.
Every call creates independent mutable configuration.

## Install

```sh
npm install teluala@beta @teluala/vector@beta @teluala/vector-presets@beta
```

```js
import { createOpenMapTilesPreset } from '@teluala/vector-presets/openmaptiles';
import { createProtomapsPreset } from '@teluala/vector-presets/protomaps';

const preset = createOpenMapTilesPreset({ languages: ['en'] });
// Pass preset.style, preset.labels and preset.attribution to your vector controller.
// Supply the tile source, credentials, processor and native zoom limit separately.
```

`languages` is a priority list of language codes. The last name fallback is the
feature's local `name`. Source properties remain unchanged. Symbols requiring
provider-specific sprite images are not configured by these presets.

Catalog entries have `style` or `styles`, and `label` or `labels`. Toggle every
member ID with `controller.setLayerVisibility(id, visible)`. An entry's `enabled`
value describes its initial selection; the application applies it.

OpenMapTiles covers roads, rail, water, buildings, place names, stations, peaks,
parks, boundaries, ferries, airports and selected points of interest. Dense POI
labels are off by default. Protomaps covers roads, rail, water, buildings and
place names, including feature-level `min_zoom` for labels.

OpenMapTiles catalog items beyond roads, rail, water, buildings and place names
(class values of the OpenMapTiles schema):

| Item                           | Source layer             | Contents                                                                                |
| ------------------------------ | ------------------------ | --------------------------------------------------------------------------------------- |
| landcover-wood / -grass / -ice | landcover                | Woodland, grassland and farmland, ice: separate fill items                              |
| parks / park-names             | park                     | Park and protected-area fill; names from z9                                             |
| boundaries                     | boundary                 | admin_level 2 to 4, dashed                                                              |
| ferries / aeroways             | transportation / aeroway | Ferry routes (dashed); runways and taxiways                                             |
| station-names                  | poi                      | class railway, subclass station / halt / subway / tram_stop; from z11                   |
| mountain-names                 | mountain_peak            | Two labels: rank 1 to 3 from z7, the rest from z11                                      |
| water-names                    | water_name               | Water names                                                                             |
| road-names / road-numbers      | transportation_name      | Names along the line (from z12); numbers from `ref` without language fallback (from z6) |
| aerodrome-names                | aerodrome_label          | Airport names (from z8)                                                                 |
| poi-names                      | poi                      | Names of points of interest other than rail stations; off by default (dense); from z13  |

Construction roads, complex text layout and sprite symbols are not configured.

Schemas: [OpenMapTiles](https://openmaptiles.org/schema/) and
[Protomaps](https://docs.protomaps.com/basemaps/layers).
These are selected presentations, not complete reproductions of every schema
layer or full multilingual text shaping. Tile hosting, CORS, authentication and
attribution requirements belong to the selected data provider.

## License

MIT
