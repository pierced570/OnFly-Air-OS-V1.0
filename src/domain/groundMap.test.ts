import { describe, expect, it } from 'vitest'
import {
  EMPTY_GROUND_FACTS,
  GROUND_CARRIER_TYPES,
  NO_GROUND_FILTERS,
  rankGroundListings,
  type GroundListing,
  type RankedGroundListing,
} from '@/domain/groundCarriers'
import {
  buildGroundPins,
  groundMapLine,
  groundPinsWithin,
  groundPlaceLine,
  groundTypeColor,
  groundTypeLetter,
  groundVehicleLine,
} from '@/domain/groundMap'

const listing = (over: Partial<GroundListing>): GroundListing => ({
  key: 'k',
  name: 'Test Vans',
  aka: '',
  type: 'Expedite',
  phone: '330-555-0100',
  email: '',
  website: '',
  city: 'Akron',
  state: 'OH',
  nearestIcao: 'KCAK',
  milesFromNearest: 10,
  lat: 41.08,
  lon: -81.52,
  trucks: 3,
  drivers: 1,
  liability: null,
  mc: '',
  dot: '',
  hazmat: false,
  fmcsaUpdated: '',
  goodFirstCall: false,
  active: true,
  source: 'file',
  vendor: null,
  status: 'new',
  facts: EMPTY_GROUND_FACTS,
  ...over,
})
const rank = (l: GroundListing): RankedGroundListing => ({ listing: l, miles: null, basis: null, tier: 2, notAskedYet: [] })
const airport = (icao: string) => (icao === 'KCAK' ? { lat: 40.916, lon: -81.442 } : null)

const inTown = listing({ key: 'a' })
const sameTown = listing({ key: 'b' })
const roughOne = listing({ key: 'c', city: 'Smallville', lat: null, lon: null, milesFromNearest: 40 })
const lost = listing({ key: 'd', city: '', state: '', lat: null, lon: null, nearestIcao: '', milesFromNearest: null })
const { pins, unplaced } = buildGroundPins([lost, roughOne, inTown, sameTown].map(rank), airport)
const pin = (key: string) => pins.find((p) => p.key === key)!

describe('ground carriers on the map', () => {
  it('uses the town when it is known, else the airport marked rough, and reports the rest', () => {
    expect(pin('a')).toMatchObject({ lat: 41.08, lon: -81.52, rough: false })
    expect(pin('c')).toMatchObject({ lat: 40.916, lon: -81.442, rough: true })
    expect(unplaced.map((l) => l.key)).toEqual(['d'])
  })

  it('two in one town do not sit on top of each other', () => {
    expect([pin('b').lat, pin('b').lon]).not.toEqual([41.08, -81.52])
  })

  it('lists who is within the ring with the same miles as the list view', () => {
    const cak = { lat: 40.916, lon: -81.442, icao: 'KCAK', label: 'CAK' }
    const near = groundPinsWithin(pins, cak, 50, airport)
    expect(near.map((p) => [p.key, p.miles])).toEqual([
      ['a', 10],
      ['b', 10],
      ['c', 40],
    ])
    expect(groundPinsWithin(pins, cak, 30, airport).map((p) => p.key)).toEqual(['a', 'b'])
    const ranked = rankGroundListings([inTown, sameTown, roughOne], cak, NO_GROUND_FILTERS, { airportPoint: airport, radiusMi: 50 })
    expect(near.map((p) => p.miles)).toEqual(ranked.map((r) => r.miles))
  })

  it('says where a rough one is drawn', () => {
    expect(groundPlaceLine(pin('a'))).toBe('Akron, OH')
    expect(groundPlaceLine(pin('c'))).toBe('Smallville, OH · shown at CAK, about 40 mi from them')
  })

  it('counts vehicles from the courier row first, then the file', () => {
    expect(groundVehicleLine(inTown)).toBe('3 vehicles on file · 1 driver')
    expect(groundVehicleLine(listing({ trucks: null }))).toBe('Vehicle count not on file')
    const vehicles = (['sprinter', 'sprinter', 'box_truck'] as const).map((kind) => ({ kind }))
    expect(groundVehicleLine(listing({ vendor: { vehicles } as unknown as GroundListing['vendor'] }))).toBe('2 × Sprinter, 1 × Box truck')
  })

  it('every type has its own colour and its own letter', () => {
    expect(new Set(GROUND_CARRIER_TYPES.map(groundTypeColor)).size).toBe(GROUND_CARRIER_TYPES.length)
    expect(new Set(GROUND_CARRIER_TYPES.map(groundTypeLetter)).size).toBe(GROUND_CARRIER_TYPES.length)
  })

  it('the count line owns up to what it could not place', () => {
    expect(groundMapLine(pins, 4, 1)).toBe(
      'Showing 3 of the 4 ground carriers on file. 1 has a town the map cannot place, so it sits at the airport nearest to it (hollow dots). 1 has no location on file and is only in the list.',
    )
    expect(groundMapLine([pin('a')], 4, 0)).toBe('Showing 1 of the 4 ground carriers on file.')
  })
})
