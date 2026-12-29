import { describe, expect, it } from 'vitest'
import {
  lineMiddle,
  milesOffLine,
  milesText,
  reachArea,
  roughTimes,
  searchTripPlaces,
  spotRow,
  straightMiles,
  tripPointFromCode,
  usableSide,
  whoIsNear,
  type MapSpot,
  type TripPoint,
} from '@/domain/tripMap'

const cak = tripPointFromCode('KCAK')!
const dfw = tripPointFromCode('dfw')!
const point = (code: string, lat: number, lon: number): TripPoint => ({ code, icao: code, place: code, lat, lon })
const west = point('W', 40, -90)
const east = point('E', 40, -80)

const spot = (key: string, lat: number, lon: number, more: Partial<MapSpot> = {}): MapSpot => ({
  key,
  name: `${key} Test Air`,
  known: false,
  place: '',
  what: '',
  phone: '330-555-0100',
  dot: { lat, lon },
  base: { lat, lon },
  href: null,
  seen: [],
  ...more,
})

describe('typing a place', () => {
  const first = (q: string) => searchTripPlaces(q)[0]?.icao

  it('takes a code, a city, or a city and the start of a state', () => {
    expect(first('cak')).toBe('KCAK')
    expect(first('KDFW')).toBe('KDFW')
    expect(first('akron, o')).toBe('KCAK')
    expect(first('Akron OH')).toBe('KCAK')
  })

  it('puts the field people mean first, so Enter alone works', () => {
    expect(['Akron', 'Detroit', 'Denver', 'Cleveland', 'Houston', 'Atlanta', 'Memphis'].map(first)).toEqual([
      'KCAK',
      'KDTW',
      'KDEN',
      'KCLE',
      'KIAH',
      'KATL',
      'KMEM',
    ])
  })

  it('has nothing to say for an empty box or a place it does not know', () => {
    expect(searchTripPlaces('  ')).toEqual([])
    expect(searchTripPlaces('zzqqxx')).toEqual([])
    expect(tripPointFromCode('')).toBeNull()
    expect(tripPointFromCode('QQQQ')).toBeNull()
  })

  it('never lists the same field twice', () => {
    const codes = searchTripPlaces('akron', 20).map((a) => a.icao)
    expect(new Set(codes).size).toBe(codes.length)
  })
})

describe('the line', () => {
  it('gives miles, and rough times from the planning speeds', () => {
    expect(milesText(straightMiles(cak, dfw))).toBe('1,022 mi')
    expect(roughTimes('air', cak, dfw).map((t) => t.label)).toEqual(['Jet', 'Turboprop'])
    expect(roughTimes('air', cak, dfw)[0]!.value).toMatch(/^2h \d\dm$/)
    const road = roughTimes('trucks', cak, dfw)
    expect(road[0]!.value).toBe('~1,226 mi')
    expect(road[1]!.value).toBe('~24h 30m')
  })

  it('measures from the line as it is drawn, and from the end past it', () => {
    expect(milesOffLine({ lat: 40, lon: -85 }, west, east)).toBeCloseTo(0, 3)
    expect(milesOffLine({ lat: 41, lon: -85 }, west, east)).toBeCloseTo(69, 0)
    expect(milesOffLine({ lat: 40, lon: -79 }, west, east)).toBeCloseTo(straightMiles(east, { lat: 40, lon: -79 }), 3)
    // Both ends the same place.
    expect(milesOffLine({ lat: 41, lon: -90 }, west, west)).toBeCloseTo(69, 0)
  })

  it('finds the middle, on the line', () => {
    const mid = lineMiddle(cak, dfw)
    expect(mid.lon).toBeCloseTo((cak.lon + dfw.lon) / 2, 6)
    expect(milesOffLine(mid, cak, dfw)).toBeCloseTo(0, 3)
  })
})

describe('where to look', () => {
  it('falls back to the end there is', () => {
    expect(usableSide({ from: west, to: east }, 'way')).toBe('way')
    expect(usableSide({ from: west, to: null }, 'way')).toBe('pickup')
    expect(usableSide({ from: null, to: east }, 'pickup')).toBe('drop')
    expect(usableSide({ from: null, to: null }, 'pickup')).toBeNull()
  })

  it('shades a circle round one end, or a band along the line', () => {
    expect(reachArea({ from: null, to: null }, 'pickup', 100).features).toEqual([])
    for (const side of ['pickup', 'way', 'drop'] as const) {
      const [area] = reachArea({ from: west, to: east }, side, 100).features
      if (area?.geometry.type !== 'Polygon') throw new Error('not an area')
      const ring = area.geometry.coordinates[0]!
      expect(ring[0]).toEqual(ring.at(-1))
      // Every point of the edge is about 100 miles from what it goes round.
      for (const [lon, lat] of ring) {
        const at = { lat: lat!, lon: lon! }
        const miles = side === 'way' ? milesOffLine(at, west, east) : straightMiles(at, side === 'pickup' ? west : east)
        expect(miles).toBeGreaterThan(96)
        expect(miles).toBeLessThan(104)
      }
    }
  })
})

describe('who is around', () => {
  const seenEast = { tail: 'N1TEST', what: 'Light jet', lat: 40.1, lon: -80, airborne: false, trackDeg: null, text: 'On the ground, 2 h ago' }
  const spots = [
    spot('far', 45, -100),
    spot('mid', 40.5, -85),
    spot('near', 40.2, -90),
    spot('visitor', 30, -110, { seen: [seenEast] }),
  ]
  const trip = { from: west, to: east }
  const keys = (side: 'pickup' | 'way' | 'drop', radius = 100) => whoIsNear(spots, trip, side, radius).map((r) => r.spot.key)

  it('lists the pickup, the line or the drop-off, nearest first', () => {
    expect(keys('pickup')).toEqual(['near'])
    expect(keys('way')).toEqual(['near', 'mid', 'visitor'])
    expect(keys('drop')).toEqual(['visitor'])
    expect(whoIsNear(spots, { from: null, to: null }, 'pickup', 400)).toEqual([])
  })

  it('counts an operator from an aircraft last seen there, and says so', () => {
    const [row] = whoIsNear(spots, trip, 'drop', 100)
    expect(row).toMatchObject({ bySeen: true, seen: seenEast })
    expect(row!.miles).toBeLessThan(10)
  })

  it('says how far off the line only along the way', () => {
    const mid = whoIsNear(spots, trip, 'way', 100).find((r) => r.spot.key === 'mid')!
    expect(mid.offMiles).toBeCloseTo(34.5, 0)
    expect(mid.miles).toBeCloseTo(straightMiles(west, { lat: 40.5, lon: -85 }), 3)
    expect(whoIsNear(spots, trip, 'pickup', 100)[0]!.offMiles).toBeNull()
  })

  it('uses the distance on file when there is one, as the Ground list does', () => {
    const listed = spot('listed', 40, -90, { baseMiles: () => 12 })
    expect(whoIsNear([listed], trip, 'pickup', 100)[0]!.miles).toBe(12)
    expect(whoIsNear([listed], trip, 'pickup', 10)).toEqual([])
  })

  it('has a row for a dot outside the area too', () => {
    expect(spotRow(spots[0]!, trip, 'pickup').miles).toBeGreaterThan(500)
    expect(spotRow(spots[0]!, { from: null, to: null }, 'pickup').miles).toBeNaN()
  })
})
