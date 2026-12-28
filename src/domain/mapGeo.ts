/**
 * Small pure helpers shared by the staff maps (aircraft companies and ground
 * carriers): the 50-mile ring, and fanning out pins that share one spot.
 */

import type { FeatureCollection } from 'geojson'

/** The ring drawn round a pickup or a pinned spot, in statute miles. */
export const MAP_RING_MI = 50

/** Everything in the lower 48 states, west/south then east/north. */
export const US_BOUNDS: [[number, number], [number, number]] = [
  [-125, 24.3],
  [-66.5, 49.6],
]

export const MILES_PER_DEG_LAT = 69.05
const GOLDEN_ANGLE = 2.399963229728653

export const EMPTY_FEATURES: FeatureCollection = { type: 'FeatureCollection', features: [] }

function lonScale(lat: number): number {
  return 1 / Math.max(0.2, Math.cos((lat * Math.PI) / 180))
}

/** West/south and east/north corners of a box `miles` out from a point. */
export function boundsAround(lat: number, lon: number, miles: number): [[number, number], [number, number]] {
  const dLat = miles / MILES_PER_DEG_LAT
  const dLon = dLat * lonScale(lat)
  return [
    [lon - dLon, lat - dLat],
    [lon + dLon, lat + dLat],
  ]
}

/** A circle `miles` out from a point, as one line. */
export function ringAround(lat: number, lon: number, miles: number): FeatureCollection {
  const dLat = miles / MILES_PER_DEG_LAT
  const dLon = dLat * lonScale(lat)
  const pts: [number, number][] = []
  for (let i = 0; i <= 72; i++) {
    const a = (i / 72) * 2 * Math.PI
    pts.push([lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)])
  }
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: pts } }],
  }
}

/**
 * Pins that sit on the very same spot (forty companies at one airport) are
 * fanned out in a small spiral, so that zooming in always splits them. The
 * first one stays exactly on the spot; the order decides who is nearest to it.
 */
export function fanOut<T extends { lat: number; lon: number }>(rows: readonly T[], stepDeg = 0.012): T[] {
  const taken = new Map<string, number>()
  return rows.map((row) => {
    const spot = `${row.lat.toFixed(3)}|${row.lon.toFixed(3)}`
    const i = taken.get(spot) ?? 0
    taken.set(spot, i + 1)
    if (i === 0) return row
    const r = stepDeg * Math.sqrt(i)
    const a = i * GOLDEN_ANGLE
    return { ...row, lat: row.lat + r * Math.sin(a), lon: row.lon + r * Math.cos(a) * lonScale(row.lat) }
  })
}
