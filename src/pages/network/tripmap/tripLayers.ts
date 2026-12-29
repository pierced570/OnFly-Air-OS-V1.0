/** Everything the trip map draws on top of the basemap, back to front. */

import type { ExpressionSpecification, LayerSpecification, Map as MapLibre } from 'maplibre-gl'
import { EMPTY_FEATURES } from '@/domain/mapGeo'
import { addClusteredSource } from '@/pages/network/map/darkMap'
import { FONT_STRONG, STREETS, type MapTone } from '@/pages/network/map/quietMap'

/** Tapped in this order: what is on top first. */
export const DOT_LAYERS = ['picked-dot', 'near-dot', 'seen', 'fleet-dot', 'far-dot']
export const BUBBLE_LAYERS = ['near-bubble', 'fleet-bubble']

const PLANE = 'plane'
const PLANE_AIR = 'plane-air'
const BLANK = 'blank'
const BLANK_PX = 16

const single: ExpressionSpecification = ['!', ['has', 'point_count']]
const known: ExpressionSpecification = ['==', ['get', 'known'], 1]
const byKnown = (yes: string, no: string): ExpressionSpecification => ['case', known, yes, no]
const count: ExpressionSpecification = ['coalesce', ['get', 'point_count'], 1]
/** Bubble radius in pixels. */
const bubbleSize: ExpressionSpecification = ['step', ['get', 'point_count'], 12, 10, 15, 40, 19, 120, 24]

/**
 * One set of merged dots. `near` is drawn bigger than the whole fleet, with
 * its names from further out.
 */
function dots(id: 'near' | 'fleet', t: MapTone): LayerSpecification[] {
  const near = id === 'near'
  return [
    {
      id: `${id}-name`,
      type: 'symbol',
      source: id,
      minzoom: near ? 5 : 6.5,
      filter: single,
      layout: {
        'text-field': ['get', 'name'],
        'text-font': FONT_STRONG,
        'text-size': near ? 12.5 : 12,
        'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
        'text-radial-offset': 0.95,
        'text-justify': 'auto',
        'text-max-width': 12,
        'text-padding': 4,
        'symbol-sort-key': ['get', 'order'],
      },
      paint: { 'text-color': t.name, 'text-halo-color': t.nameEdge, 'text-halo-width': 1.6 },
    },
    {
      id: `${id}-dot`,
      type: 'circle',
      source: id,
      filter: single,
      paint: {
        'circle-radius': near ? ['interpolate', ['linear'], ['zoom'], 4, 5, 8, 7.5] : ['interpolate', ['linear'], ['zoom'], 3, 3.6, 8, 6.5],
        'circle-color': byKnown(t.known, t.lead),
        'circle-stroke-color': byKnown(t.knownEdge, t.leadEdge),
        'circle-stroke-width': 1.6,
      },
    },
    {
      id: `${id}-bubble`,
      type: 'circle',
      source: id,
      filter: ['has', 'point_count'],
      paint: {
        'circle-radius': bubbleSize,
        'circle-color': t.bubble,
        'circle-stroke-color': ['case', ['>', ['get', 'known'], 0], t.bubbleRimKnown, t.bubbleRim],
        'circle-stroke-width': 1.6,
      },
    },
    {
      id: `${id}-count`,
      type: 'symbol',
      source: id,
      filter: ['has', 'point_count'],
      layout: {
        'text-field': ['get', 'point_count_abbreviated'],
        'text-font': FONT_STRONG,
        'text-size': 12,
        'text-allow-overlap': true,
        'text-ignore-placement': true,
      },
      paint: { 'text-color': t.bubbleText },
    },
  ]
}

/** Unseen boxes the size of the dots, so no name is ever written across one. */
function block(source: 'near' | 'fleet'): LayerSpecification {
  return {
    id: `${source}-block`,
    type: 'symbol',
    source,
    layout: {
      'icon-image': BLANK,
      'icon-size': ['case', ['has', 'point_count'], ['/', ['*', 1.8, bubbleSize], BLANK_PX], 0.7],
      'icon-allow-overlap': true,
      'icon-padding': 0,
    },
  }
}

/**
 * Everyone outside the area: small and faint, and under the names on the map.
 * Dots that would touch are one dot, a little bigger.
 */
function farDots(t: MapTone): LayerSpecification {
  return {
    id: 'far-dot',
    type: 'circle',
    source: 'far',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, ['step', count, 1.4, 4, 2], 6, ['step', count, 2.6, 4, 3.8], 9, 4.6],
      'circle-color': ['case', ['>', ['get', 'known'], 0], t.known, t.lead],
      'circle-opacity': ['case', ['>', ['get', 'known'], 0], 0.8, 0.45],
    },
  }
}

export function tripLayers(t: MapTone): LayerSpecification[] {
  return [
    farDots(t),
    { id: 'area', type: 'fill', source: 'area', paint: { 'fill-color': t.area, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], STREETS[0], t.areaOpacity, STREETS[1], 0] } },
    {
      id: 'area-edge',
      type: 'line',
      source: 'area',
      layout: { 'line-join': 'round' },
      paint: { 'line-color': t.area, 'line-width': 1.1, 'line-opacity': 0.5 },
    },
    {
      id: 'route-edge',
      type: 'line',
      source: 'route',
      layout: { 'line-cap': 'round' },
      paint: { 'line-color': t.routeEdge, 'line-width': 7, 'line-blur': 2 },
    },
    {
      id: 'route',
      type: 'line',
      source: 'route',
      layout: { 'line-cap': 'round' },
      paint: { 'line-color': t.route, 'line-width': 2.6 },
    },
    {
      id: 'tether',
      type: 'line',
      source: 'tether',
      paint: { 'line-color': t.name, 'line-width': 1.2, 'line-opacity': 0.6, 'line-dasharray': [2, 2.5] },
    },
    ...dots('fleet', t),
    {
      id: 'seen',
      type: 'symbol',
      source: 'seen',
      filter: ['any', ['==', ['get', 'near'], 1], ['>=', ['zoom'], 6]],
      layout: {
        'icon-image': ['case', ['==', ['get', 'air'], 1], PLANE_AIR, PLANE],
        'icon-rotate': ['get', 'turn'],
        'icon-rotation-alignment': 'map',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 4, 0.72, 9, 1],
        'icon-allow-overlap': true,
      },
      paint: { 'icon-opacity': ['case', ['==', ['get', 'near'], 1], 1, 0.6] },
    },
    {
      id: 'end-dot',
      type: 'circle',
      source: 'ends',
      paint: {
        'circle-radius': 5,
        'circle-color': ['case', ['==', ['get', 'to'], 1], t.route, t.land],
        'circle-stroke-color': ['case', ['==', ['get', 'to'], 1], t.land, t.route],
        'circle-stroke-width': 2.6,
      },
    },
    ...dots('near', t),
    {
      id: 'picked-ring',
      type: 'circle',
      source: 'picked',
      paint: { 'circle-radius': 15, 'circle-color': t.known, 'circle-opacity': 0.2, 'circle-stroke-color': t.route, 'circle-stroke-width': 1.6 },
    },
    {
      id: 'picked-dot',
      type: 'circle',
      source: 'picked',
      paint: {
        'circle-radius': 8,
        'circle-color': byKnown(t.known, t.lead),
        'circle-stroke-color': byKnown(t.knownEdge, t.leadEdge),
        'circle-stroke-width': 1.8,
      },
    },
    {
      id: 'picked-name',
      type: 'symbol',
      source: 'picked',
      layout: {
        'text-field': ['get', 'name'],
        'text-font': FONT_STRONG,
        'text-size': 13.5,
        'text-variable-anchor': ['left', 'right', 'bottom', 'top'],
        'text-radial-offset': 1.5,
        'text-justify': 'auto',
        'text-max-width': 14,
        'text-allow-overlap': true,
      },
      paint: { 'text-color': t.name, 'text-halo-color': t.nameEdge, 'text-halo-width': 2 },
    },
    block('fleet'),
    block('near'),
    // The code labels and the miles are page elements; these keep their places clear.
    {
      id: 'label-block',
      type: 'symbol',
      source: 'labels',
      layout: {
        'icon-image': BLANK,
        'icon-size': ['match', ['get', 'k'], 'miles', 4.6, 'flag', 3, 1.1],
        'icon-offset': ['match', ['get', 'k'], 'flag', ['literal', [0, -12.5]], ['literal', [0, 0]]],
        'icon-allow-overlap': true,
        'icon-padding': 0,
      },
    },
  ]
}

/** A small airplane from above, pointing north, drawn at 2x. */
function plane(fill: string, edge: string): ImageData | null {
  const size = 48
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.scale(2, 2)
  const body = new Path2D(
    'M12 1.8c.9 0 1.5 1.2 1.5 2.9v4.2l8.3 4.9v2.1l-8.3-2.5v4.9l2.6 1.9v1.6L12 20.7l-4.1 1.1v-1.6l2.6-1.9v-4.9l-8.3 2.5v-2.1l8.3-4.9V4.7c0-1.7.6-2.9 1.5-2.9z',
  )
  ctx.lineJoin = 'round'
  ctx.lineWidth = 2.6
  ctx.strokeStyle = edge
  ctx.stroke(body)
  ctx.fillStyle = fill
  ctx.fill(body)
  return ctx.getImageData(0, 0, size, size)
}

/** The planes are pictures, so they are drawn again when the tone changes. */
export function setPlanes(map: MapLibre, t: MapTone): void {
  for (const [id, fill, edge] of [
    [PLANE, t.lead, t.leadEdge],
    [PLANE_AIR, t.known, t.knownEdge],
  ] as const) {
    const image = plane(fill, edge)
    if (!image) continue
    if (map.hasImage(id)) map.updateImage(id, image)
    else map.addImage(id, image, { pixelRatio: 2 })
  }
}

/** The line grows out of the pickup: `share` of it shows. */
export function growRoute(map: MapLibre, share: number, t: MapTone): void {
  for (const [id, color] of [
    ['route-edge', t.routeEdge],
    ['route', t.route],
  ] as const) {
    const part: ExpressionSpecification = ['step', ['line-progress'], color, Math.max(0.001, share), 'rgba(0,0,0,0)']
    map.setPaintProperty(id, 'line-gradient', share < 1 ? part : undefined)
  }
}

/** The ones lit up carry their own bigger name, so their usual one steps aside. */
export function hideNames(map: MapLibre, keys: string[]): void {
  for (const id of ['near-name', 'fleet-name']) map.setFilter(id, ['all', single, ['!', ['in', ['get', 'key'], ['literal', keys]]]])
}

export function addTripLayers(map: MapLibre, t: MapTone): void {
  setPlanes(map, t)
  map.addImage(BLANK, { width: BLANK_PX, height: BLANK_PX, data: new Uint8Array(BLANK_PX * BLANK_PX * 4) })
  addClusteredSource(map, 'fleet')
  addClusteredSource(map, 'near')
  addClusteredSource(map, 'far', 5)
  map.addSource('route', { type: 'geojson', data: EMPTY_FEATURES, lineMetrics: true })
  for (const id of ['area', 'tether', 'seen', 'ends', 'picked', 'labels']) {
    map.addSource(id, { type: 'geojson', data: EMPTY_FEATURES })
  }
  for (const layer of tripLayers(t)) map.addLayer(layer, layer.id === 'far-dot' ? 'state-names' : undefined)
}
