/**
 * The dark map both Network maps are drawn on (aircraft companies, ground
 * carriers): same tiles, same tone, same pins, same count bubbles.
 *
 * Text on the map is drawn by the browser itself (no font server), and pins
 * and bubbles are map layers, not page elements, so thousands stay smooth.
 */

import type { FeatureCollection } from 'geojson'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { EMPTY_FEATURES, US_BOUNDS } from '@/domain/mapGeo'

export const MAP_GOLD = '#E3B341'
export const MAP_CREAM = '#F4F2EC'
export const MAP_INK = '#131317'
export const MAP_FONT = ['Inter', 'system-ui', 'sans-serif']

export function createDarkMap(container: HTMLElement): maplibregl.Map {
  const map = new maplibregl.Map({
    container,
    style: {
      version: 8,
      sources: {
        osm: {
          type: 'raster',
          tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
          tileSize: 256,
          attribution: '© OpenStreetMap',
        },
      },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': MAP_INK } },
        {
          id: 'osm',
          type: 'raster',
          source: 'osm',
          paint: { 'raster-saturation': -0.85, 'raster-brightness-max': 0.42, 'raster-contrast': 0.12 },
        },
      ],
    },
    bounds: US_BOUNDS,
    fitBoundsOptions: { padding: 12 },
    maxZoom: 15,
    dragRotate: false,
    pitchWithRotate: false,
    attributionControl: { compact: true },
  })
  map.touchZoomRotate.disableRotation()
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
  return map
}

export function pinElement(label: string, drop: boolean): HTMLElement {
  const el = document.createElement('div')
  el.className = drop ? 'opf-pin is-drop' : 'opf-pin'
  el.appendChild(document.createElement('i'))
  el.appendChild(document.createTextNode(label))
  return el
}

export function setMapData(map: maplibregl.Map, source: string, data: FeatureCollection): void {
  ;(map.getSource(source) as maplibregl.GeoJSONSource | undefined)?.setData(data)
}

/** The 50-mile ring, drawn under everything else. */
export function addRingLayer(map: maplibregl.Map): void {
  map.addSource('ring', { type: 'geojson', data: EMPTY_FEATURES })
  map.addLayer({
    id: 'ring',
    type: 'line',
    source: 'ring',
    paint: { 'line-color': MAP_CREAM, 'line-width': 1.4, 'line-opacity': 0.7 },
  })
}

/** Pins closer together than this, on screen, become one count bubble. */
const CLUSTER_RADIUS_PX = 32
/** Past this zoom every pin stands alone. */
export const CLUSTER_MAX_ZOOM = 9

/**
 * A pin source that merges into count bubbles when zoomed out. `known` on a
 * pin (1 or 0) turns a bubble's rim gold when anyone inside it has it set.
 */
export function addClusteredSource(map: maplibregl.Map, id: string, radiusPx = CLUSTER_RADIUS_PX): void {
  map.addSource(id, {
    type: 'geojson',
    data: EMPTY_FEATURES,
    cluster: true,
    clusterRadius: radiusPx,
    clusterMaxZoom: CLUSTER_MAX_ZOOM,
    clusterProperties: { known: ['+', ['get', 'known']] },
  })
}

export function addClusterLayers(map: maplibregl.Map, source: string): void {
  const rim: maplibregl.ExpressionSpecification = ['case', ['>', ['get', 'known'], 0], MAP_GOLD, 'rgba(244,242,236,.75)']
  map.addLayer({
    id: `${source}-bubble`,
    type: 'circle',
    source,
    filter: ['has', 'point_count'],
    paint: {
      'circle-radius': ['step', ['get', 'point_count'], 13, 10, 16, 30, 20, 100, 25],
      'circle-color': 'rgba(16,16,19,.92)',
      'circle-stroke-color': rim,
      'circle-stroke-width': 2,
    },
  })
  map.addLayer({
    id: `${source}-count`,
    type: 'symbol',
    source,
    filter: ['has', 'point_count'],
    layout: {
      'text-field': ['get', 'point_count_abbreviated'],
      'text-font': MAP_FONT,
      'text-size': 13,
      'text-allow-overlap': true,
      'text-ignore-placement': true,
    },
    paint: { 'text-color': MAP_CREAM },
  })
}

/** A cream ring round the pin whose card is open. */
export function addPickedLayer(map: maplibregl.Map): void {
  map.addSource('picked', { type: 'geojson', data: EMPTY_FEATURES })
  map.addLayer({
    id: 'picked',
    type: 'circle',
    source: 'picked',
    paint: { 'circle-radius': 15, 'circle-opacity': 0, 'circle-stroke-color': MAP_CREAM, 'circle-stroke-width': 2.5 },
  })
}

export function setPickedSpot(map: maplibregl.Map, at: { lat: number; lon: number } | null): void {
  setMapData(
    map,
    'picked',
    at
      ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [at.lon, at.lat] } }] }
      : EMPTY_FEATURES,
  )
}

export function clusterSource(map: maplibregl.Map, source: string): maplibregl.GeoJSONSource {
  return map.getSource(source) as maplibregl.GeoJSONSource
}

/** The topmost feature of these layers at a point, with some slack for a thumb. */
export function featureAt(
  map: maplibregl.Map,
  point: maplibregl.Point,
  layers: string[],
  slackPx = 0,
): maplibregl.MapGeoJSONFeature | null {
  const present = layers.filter((l) => map.getLayer(l))
  if (!present.length) return null
  const exact = map.queryRenderedFeatures(point, { layers: present })
  if (exact.length || !slackPx) return exact[0] ?? null
  const near = map.queryRenderedFeatures(
    [
      [point.x - slackPx, point.y - slackPx],
      [point.x + slackPx, point.y + slackPx],
    ],
    { layers: present },
  )
  return near[0] ?? null
}

/** Did this tap come from a finger? Fingers get more slack than a mouse. */
export function tapSlack(e: MouseEvent): number {
  return 'pointerType' in e && e.pointerType === 'mouse' ? 3 : 12
}

/** A small text label that follows the pointer. Text only, never markup. */
export function hoverLabel(map: maplibregl.Map): { show: (at: maplibregl.LngLat, lines: string[]) => void; hide: () => void } {
  const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'opf-maptip', offset: 12, maxWidth: '260px' })
  return {
    show(at, lines) {
      const el = document.createElement('div')
      lines.forEach((text, i) => {
        const row = document.createElement(i === 0 ? 'b' : 'span')
        row.textContent = text
        el.appendChild(row)
      })
      popup.setLngLat(at).setDOMContent(el)
      if (!popup.isOpen()) popup.addTo(map)
    },
    hide() {
      popup.remove()
    },
  }
}
