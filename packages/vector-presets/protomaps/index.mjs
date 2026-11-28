/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
export function createProtomapsPreset({ languages = [] } = {}) {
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
  const road = (id, kind, minZoom, width, color) => ({
    id,
    sourceLayer: 'roads',
    type: 'line',
    minZoom,
    filter: ['==', 'kind', kind],
    paint: { color, width },
  });
  const place = (id, kind, minZoom, maxZoom, size) => ({
    id,
    sourceLayer: 'places',
    textField: [...fields],
    filter: ['==', 'kind', kind],
    minZoom,
    maxZoom,
    minZoomField: 'min_zoom',
    size,
    color: '#ffffff',
    haloColor: '#152532',
    haloWidth: 2,
  });
  const catalog = [
    shape('water', 'Water', 'water', 'fill', '#1c4965'),
    shape('buildings', 'Buildings', 'buildings', 'fill', '#637986', [
      'in',
      'kind',
      'building',
      'building_part',
    ]),
    shape('rivers', 'Waterways', 'water', 'line', '#3f81a8', [
      'in',
      'kind_detail',
      'river',
      'stream',
      'canal',
      'ditch',
      'drain',
    ]),
    {
      id: 'roads',
      title: 'Roads',
      enabled: true,
      group: 'Geometry',
      styles: [
        road('roads-path', 'path', 14, 0.6, '#727d72'),
        road('roads-local', 'minor_road', 12, 0.9, '#9b9b85'),
        road('roads-primary', 'major_road', 7, 1.8, '#dfbd66'),
        road('roads-major', 'highway', 4, 2.4, '#e8b84c'),
      ],
    },
    shape('railways', 'Railways', 'roads', 'line', '#c0533f', ['==', 'kind', 'rail']),
    {
      id: 'place-names',
      title: 'Place names',
      enabled: true,
      group: 'Labels',
      labels: [
        place('place-countries', 'country', 0, 6, 18),
        place('place-regions', 'region', 3, 8, 15),
        place('place-localities', 'locality', 0, 30, 15),
        place('place-neighbourhoods', 'neighbourhood', 14, 30, 11),
      ],
    },
  ];
  return {
    id: 'protomaps-v4',
    schemaId: 'protomaps-basemap',
    supportedVersion: '4',
    minZoom: 0,
    attribution: ['© OpenStreetMap contributors', 'Natural Earth', 'Protomaps'],
    catalog,
    style: {
      version: 1,
      layers: catalog.flatMap((item) => item.styles ?? (item.style ? [item.style] : [])),
    },
    labels: catalog.flatMap((item) => item.labels ?? []),
  };
}
