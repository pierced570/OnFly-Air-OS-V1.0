import { describe, expect, it } from 'vitest'
import sample from '@/fixtures/adsb_feed_sample.json'
import {
  FEED_SOURCE,
  SWEEP_TYPE_CODES,
  applySighting,
  compassPoint,
  emptyTailState,
  feedBearingDeg,
  feedDistanceNm,
  feedPointUrl,
  feedRegUrl,
  feedTypeUrl,
  fleetTupleToSighting,
  parseFeedResponse,
  stateToFleetTuple,
  stateToPosition,
  tailPhase,
  toSighting,
  type FeedResponseRaw,
  type Sighting,
  type TailState,
} from './adsbFeed'

const T0 = Date.parse('2026-12-27T03:00:00Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()

/** A look at a made-up tail; override what the case needs. */
function look(min: number, over: Partial<Sighting> = {}): Sighting {
  return {
    tail: 'N100XX',
    hex: 'a00001',
    typeCode: 'PA31',
    flight: 'N100XX',
    lat: 40.9,
    lon: -81.44,
    altFt: 6000,
    gsKt: 190,
    trackDeg: 200,
    vertRateFpm: 0,
    onGround: false,
    seenAt: at(min),
    ...over,
  }
}

const parked = (min: number, lat = 40.9161, lon = -81.4422) =>
  look(min, { lat, lon, altFt: 0, gsKt: 0, onGround: true, vertRateFpm: null })

/** Feed looks one after another; null = asked and not there. */
function replay(steps: Array<[number, Sighting | null]>): TailState {
  let state: TailState | null = null
  for (const [min, s] of steps) state = applySighting(state, s, at(min))
  return state!
}

describe('parsing a real feed reply', () => {
  const parsed = parseFeedResponse(sample as FeedResponseRaw, T0)

  it('keeps every aircraft that has a registration and a position', () => {
    // 13 records in the sample; one has no position.
    expect(parsed.sightings).toHaveLength(12)
    expect(parsed.sightings.map((s) => s.tail)).not.toContain('A9C-BAH')
  })

  it('reads altitude, speed and type for an aircraft in cruise', () => {
    const jet = parsed.sightings.find((s) => s.tail === 'N177JB')!
    expect(jet.typeCode).toBe('LJ45')
    expect(jet.altFt).toBe(43000)
    expect(jet.gsKt).toBe(415)
    expect(jet.onGround).toBe(false)
    expect(jet.flight).toBe('N177JB')
  })

  it('treats the feed\'s "ground" altitude as on the ground, at zero feet', () => {
    const g = parsed.sightings.find((s) => s.tail === 'N44GJ')!
    expect(g.onGround).toBe(true)
    expect(g.altFt).toBe(0)
  })

  it('dates the position from when it was received, not from when we asked', () => {
    const stale = parsed.sightings.find((s) => s.tail === 'N347KA')!
    const ageS = (parsed.nowMs - Date.parse(stale.seenAt)) / 1000
    expect(Math.round(ageS)).toBe(25)
  })

  it('uses the clock in the reply when there is one', () => {
    expect(parsed.nowMs).toBe((sample as FeedResponseRaw).now)
  })

  it('treats a crawl with a real altitude as on the ground', () => {
    const s = toSighting({ r: 'N1', lat: 40, lon: -80, alt_baro: 1250, gs: 6 }, T0)!
    expect(s.onGround).toBe(true)
    expect(s.altFt).toBe(0)
  })

  it('drops records with no registration, no position or an impossible position', () => {
    expect(toSighting({ lat: 40, lon: -80 }, T0)).toBeNull()
    expect(toSighting({ r: 'N1', lat: 40 }, T0)).toBeNull()
    expect(toSighting({ r: 'N1', lat: 140, lon: -80 }, T0)).toBeNull()
  })

  it('copes with an empty or missing reply', () => {
    expect(parseFeedResponse(null, T0).sightings).toEqual([])
    expect(parseFeedResponse({ ac: null }, T0).sightings).toEqual([])
  })
})

describe('working out takeoffs and landings between looks', () => {
  it('first look in the air: no takeoff is claimed', () => {
    const s = replay([[0, look(0)]])
    expect(s.takeoffAt).toBeNull()
    expect(tailPhase(s, T0)).toBe('airborne')
  })

  it('parked, then flying: takeoff from where it was parked, with the gap we were not looking', () => {
    const s = replay([
      [0, parked(0)],
      [5, look(5, { altFt: 2500, lat: 40.95, lon: -81.5 })],
    ])
    expect(s.takeoffAt).toBe(at(5))
    expect(s.takeoffLat).toBeCloseTo(40.9161, 4)
    expect(s.takeoffGapS).toBe(300)
    expect(s.landingAt).toBeNull()
  })

  it('watched all the way down: landing at the first ground position', () => {
    const s = replay([
      [0, look(0, { altFt: 1800, vertRateFpm: -600 })],
      [1, parked(1, 41.4117, -81.8498)],
    ])
    expect(s.landingAt).toBe(at(1))
    expect(s.landingLat).toBeCloseTo(41.4117, 4)
    expect(s.landingGapS).toBe(60)
    expect(s.landingInferred).toBe(false)
    expect(tailPhase(s, T0 + 60_000)).toBe('on_ground')
  })

  it('went quiet low and descending: called "probably landed" only after six minutes', () => {
    const low = look(0, { altFt: 2200, vertRateFpm: -700, gsKt: 120 })
    const early = replay([
      [0, low],
      [3, null],
    ])
    expect(early.missingSince).toBe(at(3))
    expect(early.landingAt).toBeNull()

    const later = replay([
      [0, low],
      [3, null],
      [8, null],
    ])
    expect(later.landingInferred).toBe(true)
    expect(later.landingAt).toBe(at(0))
    expect(later.landingLat).toBeCloseTo(40.9, 4)
    expect(later.missingSince).toBe(at(3))
    expect(tailPhase(later, T0 + 8 * 60_000)).toBe('landed_inferred')
  })

  it('went quiet at cruise: never called a landing, just "lost"', () => {
    const s = replay([
      [0, look(0, { altFt: 23000, vertRateFpm: 0, gsKt: 280 })],
      [5, null],
      [10, null],
      [40, null],
    ])
    expect(s.landingAt).toBeNull()
    expect(s.landingInferred).toBe(false)
    expect(tailPhase(s, T0 + 40 * 60_000)).toBe('lost')
  })

  it('a guessed landing is taken back when the aircraft shows up flying minutes later', () => {
    const s = replay([
      [0, look(0, { altFt: 2500, vertRateFpm: -500 })],
      [7, null],
      [10, look(10, { altFt: 3000, lat: 41.1, lon: -81.6 })],
    ])
    expect(s.landingAt).toBeNull()
    expect(s.landingInferred).toBe(false)
    expect(s.missingSince).toBeNull()
    expect(s.takeoffAt).toBeNull()
  })

  it('a guessed landing followed much later by flying is a new takeoff from that spot', () => {
    const s = replay([
      [0, look(0, { altFt: 2500, vertRateFpm: -500 })],
      [7, null],
      [90, look(90, { altFt: 4000, lat: 41.2, lon: -81.7 })],
    ])
    expect(s.landingInferred).toBe(true)
    expect(s.landingAt).toBe(at(0))
    expect(s.takeoffAt).toBe(at(90))
    expect(s.takeoffLat).toBeCloseTo(40.9, 4)
    expect(tailPhase(s, T0 + 90 * 60_000)).toBe('airborne')
  })

  it('a guessed landing is confirmed, and pinned to the ramp, when it is seen parked', () => {
    const s = replay([
      [0, look(0, { altFt: 2500, vertRateFpm: -500 })],
      [7, null],
      [30, parked(30, 40.92, -81.45)],
    ])
    expect(s.landingAt).toBe(at(0))
    expect(s.landingInferred).toBe(false)
    expect(s.landingLat).toBeCloseTo(40.92, 4)
  })

  it('dropped off coverage on approach, later seen parked: landing dated at the first missed look', () => {
    const s = replay([
      [0, look(0, { altFt: 7000, vertRateFpm: 0 })], // not "low", so no guess
      [5, null],
      [45, parked(45, 39.9, -82.9)],
    ])
    expect(s.landingAt).toBe(at(5))
    expect(s.landingGapS).toBe(45 * 60)
    expect(s.landingLat).toBeCloseTo(39.9, 4)
  })

  it('parked at one airport, later parked at another: it flew while nobody was looking', () => {
    const s = replay([
      [0, parked(0, 37.65, -97.43)],
      [180, parked(180, 32.85, -96.85)],
    ])
    expect(s.landingAt).toBe(at(180))
    expect(s.landingLat).toBeCloseTo(32.85, 4)
    expect(s.landingGapS).toBe(180 * 60)
    expect(s.takeoffAt).toBeNull()
  })

  it('taxiing around the same airport is not a flight', () => {
    const s = replay([
      [0, parked(0, 40.9161, -81.4422)],
      [10, parked(10, 40.921, -81.448)],
    ])
    expect(s.landingAt).toBeNull()
    expect(s.lat).toBeCloseTo(40.921, 4)
  })

  it('a full trip: positions in, sits, flies the leg, lands', () => {
    const s = replay([
      [0, look(0, { altFt: 5000 })],
      [20, parked(20, 40.9161, -81.4422)], // landed at pickup
      [60, look(60, { altFt: 3000, lat: 40.8, lon: -81.6 })], // off again
      [61, look(61, { altFt: 4500, lat: 40.7, lon: -81.8 })],
      [110, look(110, { altFt: 1500, vertRateFpm: -700, lat: 39.92, lon: -84.2 })],
      [111, parked(111, 39.9024, -84.2194)], // down at the far end
    ])
    expect(s.takeoffAt).toBe(at(60))
    expect(s.takeoffLat).toBeCloseTo(40.9161, 4)
    expect(s.landingAt).toBe(at(111))
    expect(s.landingLat).toBeCloseTo(39.9024, 4)
    expect(Date.parse(s.landingAt!)).toBeGreaterThan(Date.parse(s.takeoffAt!))
  })

  it('an older reply never overwrites a newer position', () => {
    const newer = replay([[10, look(10, { lat: 41 })]])
    const after = applySighting(newer, look(4, { lat: 39 }), at(11))
    expect(after.lat).toBe(41)
    expect(after.checkedAt).toBe(at(11))
  })

  it('asked about a tail that has never been seen: nothing is concluded', () => {
    const s = applySighting(emptyTailState('N100XX'), null, at(0))
    expect(s.missingSince).toBeNull()
    expect(s.checkedAt).toBe(at(0))
    expect(tailPhase(s, T0)).toBe('no_data')
  })

  it('a parked aircraft that stops transmitting stays "on the ground"', () => {
    const s = replay([
      [0, parked(0)],
      [10, null],
      [600, null],
    ])
    expect(tailPhase(s, T0 + 600 * 60_000)).toBe('on_ground')
    expect(s.landingAt).toBeNull()
  })
})

describe('what the app receives', () => {
  it('a position in the shape the tracking adapter already speaks, never marked "actual"', () => {
    const s = replay([
      [0, parked(0)],
      [5, look(5)],
    ])
    const p = stateToPosition(s, T0 + 5 * 60_000)
    expect(p.source).toBe(FEED_SOURCE)
    expect(p.phase).toBe('airborne')
    expect(p.alt).toBe(6000)
    expect(p.lastTakeoffAt).toBe(at(5))
    // Only the app knows the trip's airports; the server never claims these.
    expect(p.takeoffIsActual).toBe(false)
    expect(p.landingIsActual).toBe(false)
    expect(p.originIcao).toBeNull()
    expect(p.feed.takeoffGapS).toBe(300)
  })

  it('a tail with no history is plain "no data"', () => {
    const p = stateToPosition(emptyTailState('n1'), T0)
    expect(p.phase).toBe('no_data')
    expect(p.tail).toBe('N1')
    expect(p.lat).toBe(0)
  })

  it('"probably landed" reads as on the ground with the flag kept', () => {
    const s = replay([
      [0, look(0, { altFt: 2000, vertRateFpm: -600 })],
      [8, null],
    ])
    const p = stateToPosition(s, T0 + 8 * 60_000)
    expect(p.phase).toBe('on_ground')
    expect(p.feed.phase).toBe('landed_inferred')
    expect(p.feed.landingInferred).toBe(true)
  })

  it('fleet rows survive the round trip through the compact form', () => {
    const s = replay([
      [0, look(0, { altFt: 1500, vertRateFpm: -600 })],
      [1, parked(1, 41.4117, -81.8498)],
    ])
    const tuple = stateToFleetTuple(s, T0 + 60_000)!
    const back = fleetTupleToSighting(tuple)
    expect(back.tail).toBe('N100XX')
    expect(back.phase).toBe('on_ground')
    expect(back.lat).toBeCloseTo(41.4117, 4)
    expect(back.landingAt).toBe(at(1))
    expect(back.typeCode).toBe('PA31')
    expect(stateToFleetTuple(emptyTailState('N1'), T0)).toBeNull()
  })
})

describe('feed addresses and geometry', () => {
  it('puts many tails in one request', () => {
    expect(feedRegUrl(['n52mg', ' N177JB ', ''])).toBe(
      'https://api.adsb.lol/v2/reg/N52MG,N177JB',
    )
  })

  it('puts every charter type in one request, with no duplicates', () => {
    expect(new Set(SWEEP_TYPE_CODES).size).toBe(SWEEP_TYPE_CODES.length)
    expect(SWEEP_TYPE_CODES).toEqual(
      expect.arrayContaining(['PA31', 'C310', 'AEST', 'C208', 'PC12', 'BE20', 'LJ45', 'C56X']),
    )
    const url = feedTypeUrl(SWEEP_TYPE_CODES)
    expect(url.startsWith('https://api.adsb.lol/v2/type/PA31,')).toBe(true)
    expect(url.length).toBeLessThan(1200)
    for (const code of SWEEP_TYPE_CODES) expect(code).toMatch(/^[A-Z0-9]{2,4}$/)
  })

  it('never asks for more than the 250 NM the feed allows around a point', () => {
    expect(feedPointUrl(40.91612, -81.44221, 900)).toBe(
      'https://api.adsb.lol/v2/point/40.9161/-81.4422/250',
    )
  })

  it('measures distance and direction', () => {
    // Akron-Canton to Dayton is about 150 NM to the south-west.
    const nm = feedDistanceNm(40.9161, -81.4422, 39.9024, -84.2194)
    expect(nm).toBeGreaterThan(135)
    expect(nm).toBeLessThan(150)
    expect(compassPoint(feedBearingDeg(40.9161, -81.4422, 39.9024, -84.2194))).toBe('SW')
    expect(compassPoint(0)).toBe('N')
    expect(compassPoint(359)).toBe('N')
  })
})
