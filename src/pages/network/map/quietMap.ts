/**
 * The basemap behind Network → Map, in a dark and a light version.
 *
 * Land, water, borders, highways and city names are our own small files (cut
 * down from Natural Earth, public domain, by scripts/build-trip-basemap.ts),
 * so at trip scale nothing is fetched from a map service. Zoomed in to a town,
 * OpenStreetMap's street tiles fade in, toned to match.
 */

import maplibregl, { type LayerSpecification, type SourceSpecification } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import bordersUrl from '@/data/basemap/borders.json?url'
import citiesUrl from '@/data/basemap/cities.json?url'
import lakesUrl from '@/data/basemap/lakes.json?url'
import landUrl from '@/data/basemap/land.json?url'
import roadsUrl from '@/data/basemap/roads.json?url'
import statesUrl from '@/data/basemap/states.json?url'
import urbanUrl from '@/data/basemap/urban.json?url'

export type MapTone = {
  water: string
  land: string
  urban: string
  road: string
  stateLine: string
  countryLine: string
  city: string
  state: string
  /** Street tiles: [value black becomes, value white becomes, opacity]. */
  street: [number, number, number]
  route: string
  routeEdge: string
  area: string
  areaOpacity: number
  known: string
  knownEdge: string
  lead: string
  leadEdge: string
  bubble: string
  bubbleText: string
  bubbleRim: string
  bubbleRimKnown: string
  name: string
  nameEdge: string
}

export const DARK_TONE: MapTone = {
  water: '#101113',
  land: '#1d1d21',
  urban: '#27272c',
  road: '#36363d',
  stateLine: 'rgba(255,255,255,.13)',
  countryLine: 'rgba(255,255,255,.26)',
  city: '#96928a',
  state: '#5c5a61',
  street: [0.74, 0.08, 0.85],
  route: '#E3B341',
  routeEdge: 'rgba(10,10,12,.75)',
  area: '#E3B341',
  areaOpacity: 0.07,
  known: '#E3B341',
  knownEdge: '#141416',
  lead: '#D8D3C6',
  leadEdge: '#141416',
  bubble: '#2b2b31',
  bubbleText: '#F7F2E3',
  bubbleRim: 'rgba(247,242,227,.42)',
  bubbleRimKnown: '#E3B341',
  name: '#F7F2E3',
  nameEdge: 'rgba(20,20,22,.92)',
}

export const LIGHT_TONE: MapTone = {
  water: '#d2d6d4',
  land: '#f7f3e9',
  urban: '#ebe4d3',
  road: '#ddd2bc',
  stateLine: 'rgba(74,60,28,.24)',
  countryLine: 'rgba(74,60,28,.5)',
  city: '#6f6757',
  state: '#b0a48b',
  street: [0.2, 1, 0.8],
  route: '#a87b00',
  routeEdge: 'rgba(255,253,246,.9)',
  area: '#a87b00',
  areaOpacity: 0.09,
  known: '#d3a21a',
  knownEdge: '#2b2108',
  lead: '#4a4439',
  leadEdge: '#fffdf6',
  bubble: '#fffdf6',
  bubbleText: '#17140f',
  bubbleRim: 'rgba(74,60,28,.55)',
  bubbleRimKnown: '#b58500',
  name: '#17140f',
  nameEdge: 'rgba(251,248,240,.95)',
}

export const FONT = ['Inter', 'system-ui', 'sans-serif']
export const FONT_STRONG = ['Inter Semibold', 'Inter', 'system-ui', 'sans-serif']

/** Street tiles come in, and our own roads and names go out, across these zooms. */
export const STREETS: [number, number] = [8.6, 9.6]
const fadeOut = (full: number): maplibregl.ExpressionSpecification => ['interpolate', ['linear'], ['zoom'], STREETS[0], full, STREETS[1], 0]

const geo = (data: string): SourceSpecification => ({ type: 'geojson', data })

const SOURCES: Record<string, SourceSpecification> = {
  land: geo(landUrl),
  lakes: geo(lakesUrl),
  borders: geo(bordersUrl),
  roads: geo(roadsUrl),
  urban: geo(urbanUrl),
  cities: geo(citiesUrl),
  states: geo(statesUrl),
  streets: {
    type: 'raster',
    tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
    tileSize: 256,
    maxzoom: 19,
    attribution: '© OpenStreetMap contributors',
  },
}

export function basemapLayers(t: MapTone): LayerSpecification[] {
  const [black, white, streetOpacity] = t.street
  return [
    { id: 'water', type: 'background', paint: { 'background-color': t.water } },
    { id: 'land', type: 'fill', source: 'land', paint: { 'fill-color': t.land } },
    {
      id: 'urban',
      type: 'fill',
      source: 'urban',
      minzoom: 4,
      paint: { 'fill-color': t.urban, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 4, 0, 6, 1] },
    },
    {
      id: 'lakes',
      type: 'fill',
      source: 'lakes',
      filter: ['<=', ['get', 'z'], ['zoom']],
      paint: { 'fill-color': t.water },
    },
    {
      id: 'roads',
      type: 'line',
      source: 'roads',
      minzoom: 4,
      filter: ['<=', ['get', 'z'], ['+', ['zoom'], 1]],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': t.road,
        'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.5, 7, ['case', ['<=', ['get', 'z'], 5], 1.4, 0.7], 10, ['case', ['<=', ['get', 'z'], 5], 2.6, 1.4]],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 4, 0, 5.2, 1, STREETS[0], 1, STREETS[1], 0],
      },
    },
    {
      id: 'streets',
      type: 'raster',
      source: 'streets',
      minzoom: STREETS[0],
      paint: {
        'raster-opacity': ['interpolate', ['linear'], ['zoom'], STREETS[0], 0, STREETS[1], streetOpacity],
        'raster-saturation': -1,
        'raster-brightness-min': black,
        'raster-brightness-max': white,
        'raster-fade-duration': 250,
      },
    },
    {
      id: 'state-lines',
      type: 'line',
      source: 'borders',
      filter: ['==', ['get', 'k'], 'state'],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': t.stateLine, 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.6, 8, 1.4], 'line-opacity': fadeOut(1) },
    },
    {
      id: 'country-lines',
      type: 'line',
      source: 'borders',
      filter: ['==', ['get', 'k'], 'country'],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': t.countryLine, 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.8, 8, 1.8], 'line-opacity': fadeOut(1) },
    },
    {
      id: 'state-names',
      type: 'symbol',
      source: 'states',
      minzoom: 3.6,
      maxzoom: 7,
      layout: {
        'text-field': ['upcase', ['get', 'n']],
        'text-font': FONT,
        'text-size': ['interpolate', ['linear'], ['zoom'], 3.6, 8.5, 6, 12],
        'text-letter-spacing': 0.22,
        'text-max-width': 7,
        'text-padding': 6,
      },
      paint: { 'text-color': t.state, 'text-opacity': ['interpolate', ['linear'], ['zoom'], 3.6, 0, 4, 1, 6.4, 1, 7, 0] },
    },
    {
      id: 'city-names',
      type: 'symbol',
      source: 'cities',
      minzoom: 3,
      maxzoom: STREETS[1],
      filter: ['<=', ['get', 'z'], ['+', ['zoom'], 0.4]],
      layout: {
        'text-field': ['get', 'n'],
        'text-font': FONT,
        'text-size': ['interpolate', ['linear'], ['zoom'], 3, 10.5, 6, ['case', ['<=', ['get', 'z'], 5.1], 12.5, 11], 9, ['case', ['<=', ['get', 'z'], 5.1], 15, 12]],
        'text-max-width': 8,
        'text-padding': 8,
        'symbol-sort-key': ['get', 'r'],
      },
      paint: { 'text-color': t.city, 'text-halo-color': t.land, 'text-halo-width': 1.2, 'text-opacity': fadeOut(1) },
    },
  ]
}

export function createQuietMap(container: HTMLElement, tone: MapTone, bounds: maplibregl.LngLatBoundsLike, padding: maplibregl.PaddingOptions): maplibregl.Map {
  const map = new maplibregl.Map({
    container,
    style: { version: 8, sources: SOURCES, layers: basemapLayers(tone) },
    bounds,
    fitBoundsOptions: { padding },
    minZoom: 2,
    maxZoom: 15,
    renderWorldCopies: false,
    dragRotate: false,
    pitchWithRotate: false,
    fadeDuration: 200,
    // Only the street tiles need a credit, and it shows only while they do.
    attributionControl: { compact: false },
  })
  map.touchZoomRotate.disableRotation()
  map.keyboard.disableRotation()
  return map
}

/** Same layers, other tone: only the paint changes, so nothing on the map is lost. */
export function repaint(map: maplibregl.Map, layers: LayerSpecification[]): void {
  for (const layer of layers) {
    if (!map.getLayer(layer.id)) continue
    for (const [key, value] of Object.entries(layer.paint ?? {})) map.setPaintProperty(layer.id, key as never, value as never)
  }
}
