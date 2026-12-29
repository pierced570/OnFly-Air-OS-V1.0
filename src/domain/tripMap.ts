/**
 * The trip map on Network → Map: two places, the straight line between them,
 * and who is around. Operators (Air) and carriers (Trucks) are both turned
 * into `MapSpot`s, so one map and one list serve them both.
 *
 * A spot is where a company is based, or where one of its aircraft was last
 * seen. Neither one says anything is free. Internal only. Pure TypeScript.
 */

import type { Feature, FeatureCollection, Polygon } from 'geojson'
import { lookupAirport, searchAirports, type AirportInfo } from '@/domain/airports'
import { haversineMiles, haversineNm } from '@/domain/geo'
import { roughDrive } from '@/domain/groundCarriers'
import { MILES_PER_DEG_LAT, ringAround } from '@/domain/mapGeo'
import { flightMinutesFromNmGs, formatHoursMinutes, SOFT_CLASS_PROFILES } from '@/domain/softPricing'

export type MapMode = 'air' | 'trucks'
/** Whose neighbourhood: the pickup, the line between, or the drop-off. */
export type TripSide = 'pickup' | 'way' | 'drop'

export type LatLon = { lat: number; lon: number }

export type TripPoint = LatLon & {
  icao: string
  /** "CAK": what is said out loud and drawn on the map. */
  code: string
  /** "Akron, OH" */
  place: string
}

export const RADIUS_CHOICES = [50, 100, 200, 400] as const
export const DEFAULT_RADIUS_MI = 100

// ---------------------------------------------------------------------------
// Typing a place
// ---------------------------------------------------------------------------

export function tripPointOf(a: AirportInfo): TripPoint {
  return {
    icao: a.icao,
    code: a.iata || a.icao.replace(/^K(?=[A-Z0-9]{3}$)/, ''),
    place: a.state ? `${a.city}, ${a.state}` : a.city || a.name,
    lat: a.lat,
    lon: a.lon,
  }
}

/** An airport code out of a link, or null. */
export function tripPointFromCode(code: string | null | undefined): TripPoint | null {
  const a = code ? lookupAirport(code) : null
  return a ? tripPointOf(a) : null
}

/** How likely a field is the one people mean when they say a city's name. */
function mainAirportWeight(a: AirportInfo): number {
  return (
    (a.iata && a.icao === `K${a.iata}` ? 4 : a.iata ? 1 : 0) +
    (a.name.toLowerCase().startsWith(a.city.toLowerCase()) ? 3 : 0) +
    (/international|intercontinental/i.test(a.name) ? 2 : /regional|metropolitan/i.test(a.name) ? 1 : 0)
  )
}

/**
 * What a typed code or city could be, best guess first, so Enter alone is
 * nearly always right: "cak", "Akron", "akron, oh".
 */
export function searchTripPlaces(text: string, limit = 6): AirportInfo[] {
  const q = text.trim().toLowerCase()
  if (!q) return []
  const [city = '', state] = q.split(',').map((s) => s.trim())
  const exact = lookupAirport(q)
  const found =
    state === undefined
      ? searchAirports(q, 60)
      : searchAirports(city, 200).filter((a) => a.city.toLowerCase().startsWith(city) && a.state.toLowerCase().startsWith(state))
  const inCity = (a: AirportInfo) => a.city.toLowerCase() === city || `${a.city} ${a.state}`.toLowerCase() === q
  const named = found.filter(inCity).sort((a, b) => mainAirportWeight(b) - mainAirportWeight(a))
  const out = [...(exact ? [exact] : []), ...named, ...found.filter((a) => !inCity(a))]
  return [...new Map(out.map((a) => [a.icao, a])).values()].slice(0, limit)
}

// ---------------------------------------------------------------------------
// The line
// ---------------------------------------------------------------------------

export function straightMiles(a: LatLon, b: LatLon): number {
  return haversineMiles(a.lat, a.lon, b.lat, b.lon)
}

/** "1,016 mi" */
export function milesText(miles: number): string {
  return `${Math.round(miles).toLocaleString('en-US')} mi`
}

/**
 * Rough time for the line: in the air at the app's planning speeds, or by road
 * at its planning speed. Block time, call-out and loading are not in it.
 */
export function roughTimes(mode: MapMode, a: LatLon, b: LatLon): { label: string; value: string }[] {
  if (mode === 'trucks') {
    const d = roughDrive(straightMiles(a, b))
    return [
      { label: 'By road', value: `~${milesText(d.roadMiles)}` },
      { label: 'Drive', value: `~${formatHoursMinutes(Math.max(1, Math.round(d.minutes / 15)) * 15)}` },
    ]
  }
  const nm = haversineNm(a.lat, a.lon, b.lat, b.lon)
  const at = (kts: number) => formatHoursMinutes(flightMinutesFromNmGs(nm, kts))
  return [
    { label: 'Jet', value: at(SOFT_CLASS_PROFILES.light_jet.avg_gs_kts) },
    { label: 'Turboprop', value: at(SOFT_CLASS_PROFILES.turboprop.avg_gs_kts) },
  ]
}

const rad = Math.PI / 180
/** Map height of a latitude, in the same units as degrees of longitude. */
const mapY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * rad) / 2)) / rad
const mapLat = (y: number) => (2 * Math.atan(Math.exp(y * rad)) - Math.PI / 2) / rad

/** The closest point on the line as it is drawn: straight on the map, not a great circle. */
function nearestOnLine(p: LatLon, a: LatLon, b: LatLon): LatLon {
  const ay = mapY(a.lat)
  const dx = b.lon - a.lon
  const dy = mapY(b.lat) - ay
  const len2 = dx * dx + dy * dy
  const t = len2 ? Math.max(0, Math.min(1, ((p.lon - a.lon) * dx + (mapY(p.lat) - ay) * dy) / len2)) : 0
  return { lat: mapLat(ay + t * dy), lon: a.lon + t * dx }
}

export function milesOffLine(p: LatLon, a: LatLon, b: LatLon): number {
  return straightMiles(p, nearestOnLine(p, a, b))
}

export function lineMiddle(a: LatLon, b: LatLon): LatLon {
  return { lat: mapLat((mapY(a.lat) + mapY(b.lat)) / 2), lon: (a.lon + b.lon) / 2 }
}

// ---------------------------------------------------------------------------
// The area being looked at
// ---------------------------------------------------------------------------

export type TripEnds = { from: TripPoint | null; to: TripPoint | null }

/** The side that can really be shown with the points there are; null with none. */
export function usableSide(trip: TripEnds, side: TripSide): TripSide | null {
  if (trip.from && trip.to) return side
  return trip.from ? 'pickup' : trip.to ? 'drop' : null
}

/** A band `miles` either side of the line, round at both ends. */
function band(a: LatLon, b: LatLon, miles: number): Feature<Polygon> {
  const reach = (lat: number) => miles / MILES_PER_DEG_LAT / Math.max(0.2, Math.cos(lat * rad))
  const ay = mapY(a.lat)
  const by = mapY(b.lat)
  const heading = Math.atan2(by - ay, b.lon - a.lon)
  const ring: [number, number][] = []
  const put = (x: number, y: number, angle: number) => {
    const r = reach(mapLat(y))
    ring.push([x + r * Math.cos(angle), mapLat(y + r * Math.sin(angle))])
  }
  const STEPS = 24
  for (let i = 0; i <= STEPS; i++) {
    const t = i / STEPS
    put(a.lon + t * (b.lon - a.lon), ay + t * (by - ay), heading + Math.PI / 2)
  }
  for (let i = 1; i < STEPS; i++) put(b.lon, by, heading + Math.PI / 2 - (i / STEPS) * Math.PI)
  for (let i = STEPS; i >= 0; i--) {
    const t = i / STEPS
    put(a.lon + t * (b.lon - a.lon), ay + t * (by - ay), heading - Math.PI / 2)
  }
  for (let i = 1; i < STEPS; i++) put(a.lon, ay, heading - Math.PI / 2 - (i / STEPS) * Math.PI)
  ring.push(ring[0]!)
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } }
}

/** The shaded area on the map: a circle round one end, or a band along the line. */
export function reachArea(trip: TripEnds, side: TripSide, miles: number): FeatureCollection {
  const real = usableSide(trip, side)
  if (!real) return { type: 'FeatureCollection', features: [] }
  if (real === 'way') return { type: 'FeatureCollection', features: [band(trip.from!, trip.to!, miles)] }
  const at = real === 'pickup' ? trip.from! : trip.to!
  const line = ringAround(at.lat, at.lon, miles).features[0]!.geometry
  return {
    type: 'FeatureCollection',
    features:
      line.type === 'LineString'
        ? [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [line.coordinates] } }]
        : [],
  }
}

// ---------------------------------------------------------------------------
// Who is around
// ---------------------------------------------------------------------------

/** One of an operator's aircraft, where it was last seen. */
export type MapSeen = LatLon & {
  tail: string
  /** "Light jet" */
  what: string
  airborne: boolean
  trackDeg: number | null
  /** "On the ground at Dallas Love, landed about 1 h ago" */
  text: string
}

export type MapSpot = {
  key: string
  name: string
  /** OnFly uses, approved or wants them. */
  known: boolean
  /** "Akron, OH" */
  place: string
  /** Aircraft or vehicles, in a few words. */
  what: string
  phone: string
  /** Where the dot is drawn (companies at one airport are fanned out). */
  dot: LatLon
  /** Where they really are. */
  base: LatLon
  /** Miles from a point to where they are based, when it is not simply `base`. */
  baseMiles?: (p: TripPoint) => number
  /** Link to their own card, when there is one. */
  href: string | null
  seen: MapSeen[]
}

export type NearRow = {
  spot: MapSpot
  /** From the end being looked at; from the pickup when looking along the way. */
  miles: number
  /** How far off the line, when looking along the way. */
  offMiles: number | null
  /** An aircraft of theirs seen inside the area. */
  seen: MapSeen | null
  /** It is that aircraft, not their base, that is inside the area or closer. */
  bySeen: boolean
}

/**
 * Everyone inside the area, nearest first. An operator counts from its base or
 * from where one of its aircraft was last seen, whichever is closer.
 */
export function whoIsNear(spots: readonly MapSpot[], trip: TripEnds, side: TripSide, radiusMi: number): NearRow[] {
  const real = usableSide(trip, side)
  if (!real) return []
  const { from, to } = trip
  const anchor = real === 'drop' ? to! : from!
  /** How far from the area's middle (the end, or the line). */
  const out = (p: LatLon) => (real === 'way' ? milesOffLine(p, from!, to!) : straightMiles(p, anchor))
  const rows: NearRow[] = []
  for (const spot of spots) {
    const baseFrom = spot.baseMiles?.(anchor) ?? straightMiles(spot.base, anchor)
    const baseOut = real === 'way' ? out(spot.base) : baseFrom
    let seen: MapSeen | null = null
    let seenOut = Infinity
    for (const s of spot.seen) {
      const d = out(s)
      if (d <= radiusMi && d < seenOut) {
        seen = s
        seenOut = d
      }
    }
    const baseIn = baseOut <= radiusMi
    if (!baseIn && !seen) continue
    const seenFrom = seen ? straightMiles(seen, anchor) : Infinity
    const bySeen = !baseIn || seenFrom < baseFrom
    rows.push({
      spot,
      miles: bySeen ? seenFrom : baseFrom,
      offMiles: real === 'way' ? (bySeen ? seenOut : baseOut) : null,
      seen,
      bySeen,
    })
  }
  return rows.sort((a, b) => a.miles - b.miles || Number(b.spot.known) - Number(a.spot.known) || a.spot.name.localeCompare(b.spot.name))
}

/** Plain miles for a spot that was tapped but is outside the area. */
export function spotRow(spot: MapSpot, trip: TripEnds, side: TripSide): NearRow {
  const real = usableSide(trip, side)
  const anchor = real === 'drop' ? trip.to : trip.from
  return {
    spot,
    miles: anchor ? (spot.baseMiles?.(anchor) ?? straightMiles(spot.base, anchor)) : NaN,
    offMiles: real === 'way' ? milesOffLine(spot.base, trip.from!, trip.to!) : null,
    seen: spot.seen[0] ?? null,
    bySeen: false,
  }
}
