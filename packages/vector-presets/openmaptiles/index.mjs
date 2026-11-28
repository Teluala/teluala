/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
export function createOpenMapTilesPreset({ languages = [] } = {}) {
  if (
    !Array.isArray(languages) ||
    languages.some((value) => typeof value !== 'string' || !/^[a-zA-Z][a-zA-Z0-9-]*$/.test(value))
  ) {
    throw new TypeError('languages must be an array of language codes');
  }
  const fields = [...new Set(languages.map((language) => `name:${language}`)), 'name'];
  const shape = (id, title, sourceLayer, type, color, filter) => ({
    id,
    title,
    enabled: true,
    group: 'Geometry',
    style: {
      id,
      sourceLayer,
      type,
      paint: { color, ...(type === 'line' ? { width: 1.5 } : {}) },
      ...(filter ? { filter } : {}),
    },
  });
  const road = (id, classes, minZoom, width, color) => ({
    id,
    sourceLayer: 'transportation',
    type: 'line',
    minZoom,
    filter: ['in', 'class', ...classes],
    paint: { color, width },
  });
  const named = (id, sourceLayer, filter, size, extra = {}) => ({
    id,
    sourceLayer,
    textField: [...fields],
    ...(filter ? { filter } : {}),
    size,
    color: '#ffffff',
    haloColor: '#152532',
    haloWidth: 2,
    ...extra,
  });
  const dashed = (id, title, sourceLayer, color, filter, dashArray, enabled = true) => ({
    id,
    title,
    enabled,
    group: 'Geometry',
    style: { id, sourceLayer, type: 'line', paint: { color, width: 1.2, dashArray }, filter },
  });
  const roadClasses = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service'];
  const majorRanks = ['in', 'rank', 1, 2, 3];
  const place = (id, classes, minZoom, maxZoom, size, extra) => ({
    id,
    sourceLayer: 'place',
    textField: [...fields],
    minZoom,
    maxZoom,
    size,
    filter: extra ? ['all', ['in', 'class', ...classes], extra] : ['in', 'class', ...classes],
    color: '#ffffff',
    haloColor: '#152532',
    haloWidth: 2,
  });
  const catalog = [
    shape('water', 'Water', 'water', 'fill', '#1c4965'),
    shape('buildings', 'Buildings', 'building', 'fill', '#637986'),
    shape('rivers', 'Waterways', 'waterway', 'line', '#3f81a8'),
    {
      id: 'roads',
      title: 'Roads',
      enabled: true,
      group: 'Geometry',
      styles: [
        road('roads-path', ['path', 'track'], 14, 0.6, '#727d72'),
        road(
          'roads-local',
          ['minor', 'service', 'raceway', 'busway', 'bus_guideway'],
          12,
          0.9,
          '#9b9b85',
        ),
        road('roads-secondary', ['secondary', 'tertiary'], 9, 1.2, '#c6b477'),
        road('roads-primary', ['primary'], 7, 1.8, '#dfbd66'),
        road('roads-major', ['motorway', 'trunk'], 4, 2.4, '#e8b84c'),
      ],
    },
    shape('railways', 'Railways', 'transportation', 'line', '#c0533f', [
      'in',
      'class',
      'rail',
      'transit',
    ]),
    shape('landcover-wood', 'Woodland', 'landcover', 'fill', '#2f5d3a', ['in', 'class', 'wood']),
    shape('landcover-grass', 'Grassland and farmland', 'landcover', 'fill', '#4f6b3a', [
      'in',
      'class',
      'grass',
      'farmland',
    ]),
    shape('landcover-ice', 'Glaciers and snow', 'landcover', 'fill', '#b8d0d8', [
      'in',
      'class',
      'ice',
    ]),
    shape('parks', 'Parks and protected areas', 'park', 'fill', '#3a6b4a'),
    dashed(
      'boundaries',
      'Boundaries',
      'boundary',
      '#b899b8',
      ['in', 'admin_level', 2, 3, 4],
      [8, 3, 2, 3],
    ),
    dashed(
      'ferries',
      'Ferry routes',
      'transportation',
      '#86b4c1',
      ['==', 'class', 'ferry'],
      [8, 5],
    ),
    shape('aeroways', 'Runways and taxiways', 'aeroway', 'line', '#9ba7ad', [
      'in',
      'class',
      'runway',
      'taxiway',
    ]),
    {
      id: 'place-names',
      title: 'Place names',
      enabled: true,
      group: 'Labels',
      labels: [
        place('place-continents', ['continent'], 0, 2, 19),
        place('place-countries', ['country'], 2, 6, 18),
        place('place-regions', ['state', 'province'], 4, 8, 15),
        place('place-major-cities', ['city'], 4, 30, 17, majorRanks),
        place('place-cities', ['city'], 7, 30, 15, ['!', majorRanks]),
        place('place-towns', ['town'], 9, 30, 14),
        place('place-villages', ['village'], 11, 30, 13),
        place('place-districts', ['borough', 'suburb'], 12, 30, 12),
        place(
          'place-local',
          ['quarter', 'neighbourhood', 'hamlet', 'isolated_dwelling'],
          14,
          30,
          11,
        ),
        place('place-islands', ['island', 'aboriginal_lands'], 10, 30, 12),
      ],
    },
    {
      id: 'station-names',
      title: 'Station names',
      enabled: true,
      group: 'Labels',
      label: named(
        'station-names',
        'poi',
        [
          'all',
          ['==', 'class', 'railway'],
          ['in', 'subclass', 'station', 'halt', 'subway', 'tram_stop'],
          ['has', 'name'],
        ],
        13,
        { minZoom: 11 },
      ),
    },
    {
      id: 'mountain-names',
      title: 'Peak names',
      enabled: true,
      group: 'Labels',
      labels: [
        named('mountain-major', 'mountain_peak', ['all', ['has', 'name'], majorRanks], 13, {
          minZoom: 7,
        }),
        named('mountain-minor', 'mountain_peak', ['all', ['has', 'name'], ['!', majorRanks]], 12, {
          minZoom: 11,
        }),
      ],
    },
    {
      id: 'water-names',
      title: 'Water names',
      enabled: true,
      group: 'Labels',
      label: named('water-names', 'water_name', ['has', 'name'], 13),
    },
    {
      id: 'park-names',
      title: 'Park names',
      enabled: true,
      group: 'Labels',
      label: named('park-names', 'park', ['has', 'name'], 12, { minZoom: 9 }),
    },
    {
      id: 'road-names',
      title: 'Road names',
      enabled: true,
      group: 'Labels',
      label: named(
        'road-names',
        'transportation_name',
        ['all', ['in', 'class', ...roadClasses], ['has', 'name']],
        12,
        { placement: 'line', minZoom: 12 },
      ),
    },
    {
      id: 'road-numbers',
      title: 'Road numbers',
      enabled: true,
      group: 'Labels',
      label: {
        id: 'road-numbers',
        sourceLayer: 'transportation_name',
        textField: 'ref',
        filter: ['all', ['in', 'class', 'motorway', 'trunk', 'primary'], ['has', 'ref']],
        placement: 'line',
        minZoom: 6,
        size: 12,
        color: '#ffffff',
        haloColor: '#152532',
        haloWidth: 2,
      },
    },
    {
      id: 'aerodrome-names',
      title: 'Airport names',
      enabled: true,
      group: 'Labels',
      label: named('aerodrome-names', 'aerodrome_label', ['has', 'name'], 13, { minZoom: 8 }),
    },
    {
      id: 'poi-names',
      title: 'Points of interest',
      enabled: false,
      group: 'Labels',
      label: named('poi-names', 'poi', ['all', ['has', 'name'], ['!=', 'class', 'railway']], 12, {
        minZoom: 13,
      }),
    },
  ];
  return {
    id: 'openmaptiles',
    schemaId: 'openmaptiles',
    supportedVersion: '3.16.0',
    minZoom: 0,
    attribution: ['© OpenMapTiles', '© OpenStreetMap contributors'],
    catalog,
    style: {
      version: 1,
      layers: catalog.flatMap((item) => item.styles ?? (item.style ? [item.style] : [])),
    },
    labels: catalog.flatMap((item) => item.labels ?? (item.label ? [item.label] : [])),
  };
}
