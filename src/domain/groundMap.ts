/**
 * The ground carrier map on Network → Ground: one pin per carrier at its base
 * city, fanned out when several share a city. Internal only. Pure TypeScript.
 *
 * The carrier file places about half the carriers in their own city. For the
 * rest it only gives the airport they were listed under and how far away they
 * are, not in which direction, so those are drawn at that airport and marked
 * "rough" rather than put somewhere invented.
 */

import {
  listingMiles,
  type GroundListing,
  type GroundOrigin,
  type GroundPoint,
  type RankedGroundListing,
} from '@/domain/groundCarriers'
import { vehicleKindLabel } from '@/domain/groundVendors'
import { fanOut } from '@/domain/mapGeo'

export type GroundPin = {
  key: string
  lat: number
  lon: number
  /** Drawn at the airport they were listed under, not at their city. */
  rough: boolean
  listing: GroundListing
}

/** The letter drawn on a dot, so the type never rests on colour alone. */
const TYPE_LETTER: Record<string, string> = {
  'Sprinter / cargo van': 'V',
  Expedite: 'E',
  Courier: 'C',
  'Hot shot (pickup and flatbed)': 'H',
  'Air freight and AOG': 'A',
  'Small truck': 'T',
}

/**
 * Taken from the aircraft map's colour-blind-checked set, so any two can be
 * told apart on the dark map.
 */
const TYPE_COLOR: Record<string, string> = {
  'Sprinter / cargo van': '#32a8c7',
  Expedite: '#f75f4c',
  Courier: '#bc70ee',
  'Hot shot (pickup and flatbed)': '#309909',
  'Air freight and AOG': '#1961d4',
  'Small truck': '#915c08',
}

export function groundTypeColor(type: string): string {
  return TYPE_COLOR[type] ?? '#8e8e93'
}

export function groundTypeLetter(type: string): string {
  return TYPE_LETTER[type] ?? '?'
}

/** Where one carrier goes, or null when nothing on file says where it is. */
function placeOf(l: GroundListing, airportPoint: (icao: string) => GroundPoint | null): (GroundPoint & { rough: boolean }) | null {
  if (l.lat != null && l.lon != null) return { lat: l.lat, lon: l.lon, rough: false }
  const ap = l.nearestIcao ? airportPoint(l.nearestIcao) : null
  return ap ? { ...ap, rough: true } : null
}

export function buildGroundPins(
  rows: readonly RankedGroundListing[],
  airportPoint: (icao: string) => GroundPoint | null,
): { pins: GroundPin[]; unplaced: GroundListing[] } {
  const exact: GroundPin[] = []
  const rough: GroundPin[] = []
  const unplaced: GroundListing[] = []
  for (const { listing } of rows) {
    const p = placeOf(listing, airportPoint)
    if (!p) unplaced.push(listing)
    else (p.rough ? rough : exact).push({ key: listing.key, ...p, listing })
  }
  // Carriers really in a city keep the middle of the fan.
  return { pins: fanOut([...exact, ...rough]), unplaced }
}

/**
 * Pins within `miles` of the pickup, nearest first. The distance is worked out
 * exactly as the list view does it, so the two never disagree.
 */
export function groundPinsWithin(
  pins: readonly GroundPin[],
  origin: GroundOrigin,
  miles: number,
  airportPoint: (icao: string) => GroundPoint | null,
): (GroundPin & { miles: number })[] {
  const out: (GroundPin & { miles: number })[] = []
  for (const p of pins) {
    const m = listingMiles(p.listing, origin, airportPoint)
    if (m && m.miles <= miles) out.push({ ...p, miles: m.miles })
  }
  return out.sort((a, b) => a.miles - b.miles || a.listing.name.localeCompare(b.listing.name))
}

/** "2 Sprinters, 1 box truck" from the courier row, else "12 trucks on file". */
export function groundVehicleLine(l: GroundListing): string {
  const counts = new Map<string, number>()
  for (const v of l.vendor?.vehicles ?? []) counts.set(vehicleKindLabel(v.kind), (counts.get(vehicleKindLabel(v.kind)) ?? 0) + 1)
  if (counts.size) return [...counts].map(([k, n]) => `${n} × ${k}`).join(', ')
  if (l.trucks == null) return 'Vehicle count not on file'
  return `${l.trucks.toLocaleString('en-US')} ${l.trucks === 1 ? 'vehicle' : 'vehicles'} on file${l.drivers != null ? ` · ${l.drivers.toLocaleString('en-US')} ${l.drivers === 1 ? 'driver' : 'drivers'}` : ''}`
}

export function groundPlaceLine(p: Pick<GroundPin, 'rough' | 'listing'>): string {
  const { listing: l } = p
  const city = [l.city, l.state].filter(Boolean).join(', ') || 'City not on file'
  if (!p.rough) return city
  const code = l.nearestIcao.replace(/^K(?=[A-Z0-9]{3}$)/, '')
  return l.milesFromNearest
    ? `${city} · shown at ${code}, about ${Math.round(l.milesFromNearest)} mi from them`
    : `${city} · shown at ${code}`
}

/** The plain count under the map. */
export function groundMapLine(shown: readonly GroundPin[], total: number, unplaced: number): string {
  const n = (x: number) => x.toLocaleString('en-US')
  const rough = shown.reduce((c, p) => c + (p.rough ? 1 : 0), 0)
  const parts = [`Showing ${n(shown.length)} of the ${n(total)} ground carriers on file.`]
  if (rough === 1) parts.push('1 has a town the map cannot place, so it sits at the airport nearest to it (hollow dots).')
  else if (rough) parts.push(`${n(rough)} have a town the map cannot place, so they sit at the airport nearest to them (hollow dots).`)
  if (unplaced) parts.push(`${n(unplaced)} ${unplaced === 1 ? 'has' : 'have'} no location on file and ${unplaced === 1 ? 'is' : 'are'} only in the list.`)
  return parts.join(' ')
}
