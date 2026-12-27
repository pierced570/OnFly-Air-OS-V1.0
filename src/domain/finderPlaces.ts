/**
 * One way to turn an airport code into a place for the operator finder.
 *
 * The tracking files write "IAD" and "OH22"; the trip bar writes "KIAD"; a
 * dispatcher types either. A place is looked up in the directory's tracked
 * spots first (they carry the coordinates the tracking file gave), then in the
 * app's airport catalog.
 */

import { haversineNm } from '@/domain/geo'
import type { FinderIndex, FinderSpot } from '@/domain/operatorDirectory'
import { spotLabel } from '@/domain/operatorDirectory'

export type Place = {
  /** Short code to show and link: "IAD", "OH22". */
  code: string
  /** Id in the app's airport catalog, '' when it is not there. */
  icao: string
  /** Town. */
  name: string
  state: string
  /** "Dulles, VA (IAD)". */
  label: string
  lat: number | null
  lon: number | null
}

/** What the app's airport catalog knows about a code; null when unknown. */
export type CatalogAirport = {
  icao: string
  iata: string
  name: string
  city: string
  state: string
  lat: number
  lon: number
}
export type CatalogLookup = (code: string) => CatalogAirport | null

export type PlaceLookup = (code: string | null | undefined) => Place | null

function fromSpot(spot: FinderSpot): Place {
  return {
    code: spot.code,
    icao: spot.icao,
    name: spot.name,
    state: spot.state,
    label: spot.label,
    lat: spot.lat,
    lon: spot.lon,
  }
}

const cache = new WeakMap<FinderIndex, Map<string, string>>()

/** Catalog id → spot code, for the spots the catalog knows. */
function spotsByIcao(index: FinderIndex): Map<string, string> {
  let map = cache.get(index)
  if (!map) {
    map = new Map()
    for (const spot of index.spots.values()) {
      if (spot.icao && !map.has(spot.icao)) map.set(spot.icao, spot.code)
    }
    cache.set(index, map)
  }
  return map
}

export function makePlaceLookup(index: FinderIndex, catalog?: CatalogLookup | null): PlaceLookup {
  const byIcao = spotsByIcao(index)
  return (raw) => {
    const code = (raw ?? '').trim().toUpperCase()
    if (!code) return null
    const direct = index.spots.get(code)
    if (direct) {
      // A spot the tracking file named but nobody could place: let the catalog try.
      if (direct.lat == null && catalog) {
        const a = catalog(code)
        if (a && !direct.name) return fromCatalog(a)
      }
      return fromSpot(direct)
    }
    const viaIcao = byIcao.get(code)
    if (viaIcao) return fromSpot(index.spots.get(viaIcao)!)
    const a = catalog?.(code)
    if (!a) return null
    const known = byIcao.get(a.icao)
    return known ? fromSpot(index.spots.get(known)!) : fromCatalog(a)
  }
}

function fromCatalog(a: CatalogAirport): Place {
  const usShort = /^K[A-Z0-9]{3}$/.test(a.icao) ? a.icao.slice(1) : ''
  const code = a.iata || usShort || a.icao
  const town = a.city || a.name
  const state = /^[A-Z]{2}$/.test(a.state) ? a.state : ''
  return { code, icao: a.icao, name: town, state, label: spotLabel(code, town, state), lat: a.lat, lon: a.lon }
}

/** True when two codes name the same airport ("IAD" and "KIAD"). */
export function samePlace(lookup: PlaceLookup, a: string | null | undefined, b: string | null | undefined): boolean {
  const x = (a ?? '').trim().toUpperCase()
  const y = (b ?? '').trim().toUpperCase()
  if (!x || !y) return false
  if (x === y) return true
  const px = lookup(x)
  const py = lookup(y)
  if (!px || !py) return false
  if (px.code === py.code) return true
  return Boolean(px.icao) && px.icao === py.icao
}

/** Great-circle NM between a place and a point; null when the place has no coordinates. */
export function placeNm(place: Place | null, lat: number, lon: number): number | null {
  if (!place || place.lat == null || place.lon == null) return null
  return haversineNm(place.lat, place.lon, lat, lon)
}
