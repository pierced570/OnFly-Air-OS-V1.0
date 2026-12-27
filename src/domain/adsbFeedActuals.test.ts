import { describe, expect, it } from 'vitest'
import type { AdsbPosition } from '@/adapters/adsb'
import { adsbUpdatesForChain, proposeAdsbActuals } from '@/domain/adsbActuals'
import type { FeedFacts } from '@/domain/adsbFeed'
import type { ChainLeg } from '@/domain/etaChain'
import {
  feedPositioningPending,
  resolveFeedPosition,
  type FeedAirportLookup,
} from './adsbFeedActuals'

/** The trip: pick up at Akron-Canton, deliver to Dallas Love. */
const CAK = { lat: 40.9161, lon: -81.4422 }
const DAL = { lat: 32.8471, lon: -96.8518 }
/** The operator's base, where the aircraft starts the day. */
const BKL = { lat: 41.5175, lon: -81.6833 }

const lookup: FeedAirportLookup = (code) =>
  code === 'KCAK' ? CAK : code === 'KDAL' ? DAL : null

const NOW = '2026-12-27T18:00:00.000Z'
const ago = (min: number) =>
  new Date(Date.parse(NOW) - min * 60_000).toISOString()
/** A point `nm` nautical miles north of a place. */
const north = (p: { lat: number; lon: number }, nm: number) => ({
  lat: p.lat + nm / 60,
  lon: p.lon,
})

function facts(over: Partial<FeedFacts> = {}): FeedFacts {
  return {
    phase: 'on_ground',
    typeCode: 'PC12',
    flight: null,
    trackDeg: null,
    vertRateFpm: null,
    missingSince: null,
    takeoffAt: null,
    takeoffLat: null,
    takeoffLon: null,
    takeoffGapS: null,
    landingAt: null,
    landingLat: null,
    landingLon: null,
    landingGapS: null,
    landingInferred: false,
    ...over,
  }
}

/** A free-feed position exactly as the server sends it: no route, flags off. */
function feedPos(
  at: { lat: number; lon: number },
  phase: 'airborne' | 'on_ground',
  f: Partial<FeedFacts>,
): AdsbPosition {
  const feed = facts({ phase, ...f })
  return {
    tail: 'N310KS',
    lat: at.lat,
    lon: at.lon,
    alt: phase === 'airborne' ? 21_000 : 0,
    gs: phase === 'airborne' ? 260 : 0,
    seenAt: ago(1),
    laddBlocked: false,
    phase,
    lastTakeoffAt: feed.takeoffAt,
    lastLandingAt: feed.landingAt,
    takeoffIsActual: false,
    landingIsActual: false,
    originIcao: null,
    destinationIcao: null,
    source: 'adsblol',
    feed,
  }
}

const trip = { airFromIcao: 'KCAK', airToIcao: 'KDAL', nowIso: NOW, lookup }
const resolve = (p: AdsbPosition, over: object = {}) =>
  resolveFeedPosition(p, { ...trip, ...over })
/** What would be written on the trip (the raw feed position goes in). */
const propose = (p: AdsbPosition, over: object = {}) =>
  proposeAdsbActuals({
    adsb: p,
    airFromIcao: 'KCAK',
    airToIcao: 'KDAL',
    nowIso: NOW,
    ...over,
  })

const takeoffAt = (p: { lat: number; lon: number }, min: number, gapS = 60) => ({
  takeoffAt: ago(min),
  takeoffLat: p.lat,
  takeoffLon: p.lon,
  takeoffGapS: gapS,
})
const landingAt = (p: { lat: number; lon: number }, min: number, gapS = 60) => ({
  landingAt: ago(min),
  landingLat: p.lat,
  landingLon: p.lon,
  landingGapS: gapS,
})

describe('positions that are not from the free feed', () => {
  it('are left exactly as they came', () => {
    const fa: AdsbPosition = {
      tail: 'N1',
      lat: 1,
      lon: 2,
      alt: 0,
      gs: 0,
      seenAt: NOW,
      originIcao: 'KCAK',
      destinationIcao: 'KDAL',
      takeoffIsActual: true,
      lastTakeoffAt: ago(30),
    }
    expect(resolveFeedPosition(fa, trip)).toBe(fa)
    expect(resolveFeedPosition(null, trip)).toBeNull()
    expect(resolveFeedPosition(undefined, trip)).toBeUndefined()
  })
})

describe('the flight that brings the aircraft to the pickup', () => {
  // Left base 70 minutes ago, landed at the pickup 40 minutes ago.
  const positioned = feedPos(CAK, 'on_ground', {
    ...takeoffAt(BKL, 70),
    ...landingAt(north(CAK, 0.4), 40),
  })

  it('is an arrival at the pickup, not the live leg', () => {
    const r = resolve(positioned)
    expect(r.destinationIcao).toBe('KCAK')
    expect(r.originIcao).toBeNull()
    expect(r.landingIsActual).toBe(true)
    expect(r.takeoffIsActual).toBe(false)

    const p = propose(positioned)
    expect(p.originArrivalAt).toBe(ago(40))
    expect(p.takeoffAt).toBeNull()
    expect(p.destLandingAt).toBeNull()
  })

  it('logs only the positioning arrival on the trip', () => {
    const updates = adsbUpdatesForChain(chain(), propose(positioned))
    expect(updates).toEqual([{ seq: 1, actual_end: ago(40) }])
  })

  it('still in the air on the way in: nothing is logged', () => {
    const inbound = feedPos(north(CAK, 30), 'airborne', takeoffAt(BKL, 12))
    const r = resolve(inbound)
    expect(r.originIcao).toBeNull()
    expect(r.destinationIcao).toBeNull()
    expect(r.takeoffIsActual).toBe(false)
    expect(propose(inbound).fromActuals).toBe(false)
  })

  it('seen parked at the pickup with no landing on record: where, but no time', () => {
    const parked = feedPos(north(CAK, 0.3), 'on_ground', {})
    const r = resolve(parked)
    expect(r.destinationIcao).toBe('KCAK')
    expect(r.lastLandingAt).toBeNull()
    expect(r.landingIsActual).toBe(false)
    // "Last seen" is not an arrival time: the aircraft may have sat there all day.
    expect(propose(parked).fromActuals).toBe(false)
  })
})

describe('the live leg', () => {
  it('wheels-up from the pickup, watched closely, is logged', () => {
    const enroute = feedPos({ lat: 37.2, lon: -89.1 }, 'airborne', {
      ...takeoffAt(north(CAK, 0.5), 95, 90),
      // The landing that brought it to the pickup is older: an earlier flight.
      ...landingAt(CAK, 150),
    })
    const r = resolve(enroute)
    expect(r.originIcao).toBe('KCAK')
    expect(r.destinationIcao).toBe('KDAL')
    expect(r.takeoffIsActual).toBe(true)
    expect(r.lastLandingAt).toBeNull()

    const p = propose(enroute)
    expect(p.takeoffAt).toBe(ago(95))
    expect(p.originArrivalAt).toBeNull()
    expect(p.destLandingAt).toBeNull()
  })

  it('takeoff and landing both seen: both logged, with the air time', () => {
    const delivered = feedPos(DAL, 'on_ground', {
      ...takeoffAt(CAK, 215),
      ...landingAt(north(DAL, 0.6), 5),
    })
    const p = propose(delivered)
    expect(p.takeoffAt).toBe(ago(215))
    expect(p.destLandingAt).toBe(ago(5))
    expect(p.airTimeMin).toBe(210)
    expect(adsbUpdatesForChain(chain(), p)).toEqual([
      { seq: 2, actual_start: ago(215), actual_end: ago(5) },
    ])
  })

  it('a takeoff nobody was watching for 25 minutes is not logged as a time', () => {
    const loose = feedPos({ lat: 38.5, lon: -86 }, 'airborne', takeoffAt(CAK, 60, 25 * 60))
    const r = resolve(loose)
    // The route is still known…
    expect(r.originIcao).toBe('KCAK')
    expect(r.destinationIcao).toBe('KDAL')
    // …but the time is not good enough to write on the trip.
    expect(r.takeoffIsActual).toBe(false)
    expect(propose(loose).fromActuals).toBe(false)
  })

  it('a gap of exactly ten minutes still counts; no gap figure does not', () => {
    const edge = feedPos({ lat: 38.5, lon: -86 }, 'airborne', takeoffAt(CAK, 60, 600))
    expect(resolve(edge).takeoffIsActual).toBe(true)
    const unknown = feedPos({ lat: 38.5, lon: -86 }, 'airborne', {
      ...takeoffAt(CAK, 60),
      takeoffGapS: null,
    })
    expect(resolve(unknown).takeoffIsActual).toBe(false)
  })

  it('lost from view after leaving the pickup: the takeoff is still the trip’s', () => {
    const lost = feedPos({ lat: 39.4, lon: -84 }, 'airborne', {
      ...takeoffAt(CAK, 50),
      phase: 'lost',
      missingSince: ago(20),
    })
    expect(propose(lost).takeoffAt).toBe(ago(50))
  })

  it('left the pickup but is flying away from the destination: not this leg', () => {
    // Akron to Dallas is south-west; this one is over Maine.
    const away = feedPos({ lat: 44.8, lon: -69.5 }, 'airborne', takeoffAt(CAK, 90))
    const r = resolve(away)
    expect(r.originIcao).toBe('KCAK')
    expect(r.destinationIcao).toBeNull()
    expect(propose(away).fromActuals).toBe(false)
  })

  it('left the pickup and landed somewhere else: nothing is logged', () => {
    const diverted = feedPos({ lat: 36.1, lon: -86.7 }, 'on_ground', {
      ...takeoffAt(CAK, 120),
      ...landingAt({ lat: 36.1245, lon: -86.6782 }, 15),
    })
    const r = resolve(diverted)
    expect(r.destinationIcao).toBeNull()
    expect(r.landingIsActual).toBe(false)
    expect(propose(diverted).fromActuals).toBe(false)
  })
})

describe('a landing at the destination that is not the live leg', () => {
  it('an aircraft arriving at the destination from somewhere else is not a delivery', () => {
    const home = feedPos(DAL, 'on_ground', {
      ...takeoffAt({ lat: 29.6454, lon: -95.2789 }, 80),
      ...landingAt(DAL, 20),
    })
    const r = resolve(home)
    expect(r.destinationIcao).toBe('KDAL')
    expect(r.originIcao).toBeNull()
    expect(propose(home).destLandingAt).toBeNull()
    expect(propose(home).fromActuals).toBe(false)
  })

  it('takeoff never seen, landed at the destination: taken to have come from the pickup', () => {
    const arrived = feedPos(DAL, 'on_ground', landingAt(DAL, 12))
    const r = resolve(arrived)
    expect(r.originIcao).toBe('KCAK')
    expect(r.destinationIcao).toBe('KDAL')
    const p = propose(arrived)
    expect(p.destLandingAt).toBe(ago(12))
    expect(p.takeoffAt).toBeNull()
  })

  it('…but not while the trip still shows the aircraft on its way to the pickup', () => {
    // The aircraft lives at the destination and has not left for the pickup yet.
    const atHome = feedPos(DAL, 'on_ground', landingAt(DAL, 180))
    const r = resolve(atHome, { positioningPending: true })
    expect(r.originIcao).toBeNull()
    expect(propose(atHome, { positioningPending: true }).fromActuals).toBe(false)
  })

  it('a landing older than the takeoff belongs to an earlier flight', () => {
    // Landed at the destination this morning, has since left again.
    const gone = feedPos({ lat: 33.9, lon: -95 }, 'airborne', {
      ...landingAt(DAL, 300),
      ...takeoffAt(DAL, 20),
    })
    const r = resolve(gone)
    expect(r.lastLandingAt).toBeNull()
    expect(r.landingIsActual).toBe(false)
    // Leaving the destination is not this trip's wheels-up either.
    expect(r.takeoffIsActual).toBe(false)
    expect(propose(gone).fromActuals).toBe(false)
  })
})

describe('a landing nobody saw (went quiet low and slow)', () => {
  const quiet = (nm: number) =>
    feedPos(north(DAL, nm), 'on_ground', {
      phase: 'landed_inferred',
      ...takeoffAt(CAK, 200),
      ...landingAt(north(DAL, nm), 9, 8 * 60),
      landingInferred: true,
    })

  it('counts within six miles of the destination', () => {
    const r = resolve(quiet(5))
    expect(r.destinationIcao).toBe('KDAL')
    expect(r.landingIsActual).toBe(true)
    expect(propose(quiet(5)).destLandingAt).toBe(ago(9))
  })

  it('does not count seven miles out — it may be another field', () => {
    const r = resolve(quiet(7))
    expect(r.destinationIcao).toBeNull()
    expect(r.landingIsActual).toBe(false)
    expect(propose(quiet(7)).destLandingAt).toBeNull()
  })

  it('a landing that was seen may be up to eight miles from the field', () => {
    const seen = feedPos(north(DAL, 7), 'on_ground', {
      ...takeoffAt(CAK, 200),
      ...landingAt(north(DAL, 7), 9),
    })
    expect(resolve(seen).destinationIcao).toBe('KDAL')
    const far = feedPos(north(DAL, 9), 'on_ground', {
      ...takeoffAt(CAK, 200),
      ...landingAt(north(DAL, 9), 9),
    })
    expect(resolve(far).destinationIcao).toBeNull()
  })
})

describe('old facts', () => {
  it('a landing from more than twelve hours ago is some earlier day', () => {
    const stale = feedPos(DAL, 'on_ground', landingAt(DAL, 13 * 60))
    const r = resolve(stale)
    expect(r.lastLandingAt).toBeNull()
    expect(r.landingIsActual).toBe(false)
    // Still parked at the destination, so that much is said — without a time.
    expect(r.destinationIcao).toBe('KDAL')
    expect(propose(stale).fromActuals).toBe(false)
  })

  it('an old takeoff time is not logged, but where it left from still counts', () => {
    const longDay = feedPos(DAL, 'on_ground', {
      ...takeoffAt(CAK, 13 * 60),
      ...landingAt(DAL, 11 * 60),
    })
    const r = resolve(longDay)
    expect(r.lastTakeoffAt).toBeNull()
    expect(r.takeoffIsActual).toBe(false)
    expect(r.originIcao).toBe('KCAK')
    expect(r.landingIsActual).toBe(true)
  })
})

describe('housekeeping', () => {
  it('gives the same answer when run on its own answer', () => {
    const p = feedPos(DAL, 'on_ground', {
      ...takeoffAt(CAK, 215),
      ...landingAt(DAL, 5),
    })
    const once = resolve(p)
    expect(resolve(once)).toEqual(once)
  })

  it('never lets the old "no route on the reply" shortcut fire for feed positions', () => {
    // Up from base, down at base: a local flight with nothing to do with the trip.
    const local = feedPos(BKL, 'on_ground', {
      ...takeoffAt(BKL, 90),
      ...landingAt(BKL, 30),
    })
    const r = resolve(local)
    expect(r.takeoffIsActual).toBe(false)
    expect(r.landingIsActual).toBe(false)
    expect(propose(local).fromActuals).toBe(false)
  })

  it('reads the real airport list, with or without the leading K', () => {
    const p = feedPos(DAL, 'on_ground', {
      ...takeoffAt(CAK, 215),
      ...landingAt(DAL, 5),
    })
    const r = resolveFeedPosition(p, {
      airFromIcao: 'CAK',
      airToIcao: 'kdal',
      nowIso: NOW,
    })
    expect(r.originIcao).toBe('CAK')
    expect(r.destinationIcao).toBe('KDAL')
    expect(r.takeoffIsActual).toBe(true)
    expect(r.landingIsActual).toBe(true)
  })

  it('an airport it cannot place matches nothing', () => {
    const p = feedPos(DAL, 'on_ground', landingAt(DAL, 5))
    const r = resolveFeedPosition(p, {
      airFromIcao: 'ORIGIN',
      airToIcao: 'DEST',
      nowIso: NOW,
      lookup,
    })
    expect(r.destinationIcao).toBeNull()
    expect(r.landingIsActual).toBe(false)
  })
})

describe('is the trip still waiting on the aircraft to reach the pickup?', () => {
  it('yes while the positioning leg has no arrival and the live leg no wheels-up', () => {
    expect(feedPositioningPending(chain())).toBe(true)
  })

  it('no once the arrival is logged, once wheels-up is logged, or with no positioning leg', () => {
    const arrived = chain()
    arrived[0]!.actual_end = ago(60)
    expect(feedPositioningPending(arrived)).toBe(false)

    const off = chain()
    off[1]!.actual_start = ago(30)
    expect(feedPositioningPending(off)).toBe(false)

    expect(feedPositioningPending(chain().slice(1))).toBe(false)
  })
})

function chain(): ChainLeg[] {
  return [
    {
      seq: 1,
      type: 'position',
      branch: 'air',
      label: 'Position',
      event: 'Position',
      from: { lat: BKL.lat, lon: BKL.lon, icao: 'KBKL' },
      to: { lat: CAK.lat, lon: CAK.lon, icao: 'KCAK' },
      est_start: ago(120),
      est_end: ago(60),
      duration_min: 60,
      duration_key: 'acft_ttp',
      source: 'quoted',
      duration_source: 'quoted',
    },
    {
      seq: 2,
      type: 'air_leg',
      branch: 'air',
      label: 'Live',
      event: 'Wheels Up',
      from: { lat: CAK.lat, lon: CAK.lon, icao: 'KCAK' },
      to: { lat: DAL.lat, lon: DAL.lon, icao: 'KDAL' },
      est_start: ago(30),
      est_end: new Date(Date.parse(NOW) + 180 * 60_000).toISOString(),
      duration_min: 210,
      source: 'quoted',
      duration_source: 'quoted',
    },
  ]
}
