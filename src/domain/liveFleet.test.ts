import { describe, expect, it } from 'vitest'
import sample from '@/fixtures/adsb_feed_sample.json'
import packJson from '@/fixtures/operator_directory.json'
import seedJson from '@/fixtures/operator_owner_seed.json'
import type { FeedResponseRaw, FleetTuple } from '@/domain/adsbFeed'
import { SAMPLE_LABEL, sampleFeedUsage, sampleFleetTuples } from '@/domain/adsbFeedSample'
import { lookupAirport } from '@/domain/airports'
import {
  buildFinderIndex,
  type DirectoryPack,
  type OwnerSeed,
} from '@/domain/operatorDirectory'
import {
  NOT_A_PROMISE,
  agoAbout,
  agoShort,
  feedPausedText,
  joinLiveFleet,
  liveHintsForPickup,
  liveStatusText,
  nearestAirportTo,
  normallyText,
  requestsLeftText,
  shortAirportName,
  spokenAirportName,
  spokenCode,
  zuluClock,
  type RankLiveHint,
} from './liveFleet'

const NOW = Date.parse('2026-12-27T18:00:00Z')
const sAgo = (min: number) => Math.round((NOW - min * 60_000) / 1000)

const DAL = lookupAirport('KDAL')!
const CAK = lookupAirport('KCAK')!
const ICT = lookupAirport('KICT')!

/** A made-up directory: three operators, five aircraft. */
const pack: DirectoryPack = {
  version: 1,
  operators: [
    ['KSAA', 'Kansas Air Freight Inc', '135', 'Cargo', 0, 'Wichita, KS', 'Checked', ICT.lat, ICT.lon, 'Central', 'Wichita, KS', 40, 1],
    ['OHAA', 'Buckeye Charter LLC', '135', 'Not sorted', 0, 'Akron, OH area', 'FAA district only', CAK.lat, CAK.lon, 'Great Lakes', 'Cleveland, OH', null, 1],
    ['TXAA', 'Lone Star Jets', '135', 'Likely VIP', 1, 'Dallas, TX', 'Checked', DAL.lat, DAL.lon, 'Southwest', 'Dallas, TX', 12, 1],
    ['GONE', 'Closed Shop Aviation', '135', 'Not sorted', 0, 'Tulsa, OK', 'Checked', 36.2, -95.9, 'Southwest', 'Tulsa, OK', null, 0],
  ],
  aircraft: [
    ['N310KS', 1, 'Cessna 310', 'KSAA', '', 1],
    ['N402KS', 1, 'Cessna 402', 'KSAA', '', 1],
    ['N58BK', 1, '', 'OHAA', '', 1],
    ['N560TX', 4, 'Citation V', 'TXAA', '', 1],
    ['N999RT', 1, 'Cessna 310', 'KSAA', '', 0],
    ['N1GONE', 1, 'Cessna 310', 'GONE', '', 1],
    // The same airframe on a second certificate.
    ['N402KS', 1, 'Cessna 402', 'TXAA', '', 1],
  ],
}
const index = buildFinderIndex(pack)

type Over = {
  alt?: number
  gs?: number
  track?: number | null
  phase?: FleetTuple[6]
  seenMin?: number
  landedMin?: number | null
  landLat?: number | null
  landLon?: number | null
}
function row(tail: string, lat: number, lon: number, o: Over = {}): FleetTuple {
  const phase = o.phase ?? 'g'
  const landed = o.landedMin === undefined ? null : o.landedMin
  return [
    tail,
    lat,
    lon,
    o.alt ?? (phase === 'a' || phase === 'l' ? 9000 : 0),
    o.gs ?? (phase === 'a' || phase === 'l' ? 180 : 0),
    o.track === undefined ? null : o.track,
    phase,
    sAgo(o.seenMin ?? 1),
    landed == null ? null : sAgo(landed),
    landed == null ? null : (o.landLat ?? lat),
    landed == null ? null : (o.landLon ?? lon),
    'C310',
  ]
}
const pickupDal = { code: 'KDAL', lat: DAL.lat, lon: DAL.lon }
const pickupCak = { code: 'KCAK', lat: CAK.lat, lon: CAK.lon }

describe('naming the airport an aircraft is sitting at', () => {
  it('says airports the way people do', () => {
    expect(shortAirportName('Dallas Love Field')).toBe('Dallas Love')
    expect(shortAirportName('Akron Canton Regional Airport')).toBe('Akron Canton')
    expect(shortAirportName('Addison Airport')).toBe('Addison')
    expect(shortAirportName('Dallas Fort Worth International Airport')).toBe('Dallas Fort Worth')
    expect(shortAirportName('Field of Dreams')).toBe('Field of Dreams')
  })

  it('calls a field named after a person by its city and code', () => {
    expect(spokenAirportName(lookupAirport('PHNL')!)).toBe('Honolulu (HNL)')
    expect(spokenAirportName(lookupAirport('KICT')!)).toBe('Wichita (ICT)')
    expect(spokenAirportName(lookupAirport('KDAL')!)).toBe('Dallas Love')
    expect(spokenAirportName(lookupAirport('KCAK')!)).toBe('Akron Canton')
    expect(spokenAirportName({ name: 'Some Very Long Private Strip', city: '', iata: '', icao: '00AA' })).toBe(
      'Some Very Long Private Strip',
    )
  })

  it('finds the field from a spot on its ramp', () => {
    const hit = nearestAirportTo(DAL.lat + 0.006, DAL.lon - 0.004)
    expect(hit?.code).toBe('KDAL')
    expect(hit?.name).toBe('Dallas Love')
    expect(hit!.nm).toBeLessThan(1)
  })

  it('names nothing in the middle of nowhere', () => {
    expect(nearestAirportTo(27.5, -89.5)).toBeNull()
    expect(nearestAirportTo(Number.NaN, 0)).toBeNull()
  })

  it('passes over a military ramp when a civil field is about as close', () => {
    // Honolulu's ramp sits between the airport's own reference point and Hickam's.
    const hnl = lookupAirport('PHNL')!
    const hik = lookupAirport('PHIK')!
    const between = { lat: (hnl.lat + hik.lat) / 2, lon: (hnl.lon + hik.lon) / 2 }
    expect(nearestAirportTo(between.lat, between.lon)?.code).toBe('PHNL')
  })
})

describe('joining what was seen to the directory', () => {
  it('keeps directory aircraft and drops the rest', () => {
    const live = joinLiveFleet(
      index,
      [
        row('N310KS', DAL.lat, DAL.lon, { landedMin: 62 }),
        row('N777ZZ', 40, -100), // not in the directory
        row('N999RT', 40, -100), // retired airframe
        row('N1GONE', 40, -100), // operator no longer active
      ],
      NOW,
    )
    expect(live.map((a) => a.tail)).toEqual(['N310KS'])
    const a = live[0]!
    expect(a.operatorKey).toBe('KSAA')
    expect(a.operatorName).toBe('Kansas Air Freight Inc')
    expect(a.cls).toBe('Twin piston')
    expect(a.model).toBe('Cessna 310')
    expect(a.phase).toBe('on_ground')
    expect(a.landedAt).toBe(new Date(sAgo(62) * 1000).toISOString())
    expect(a.landingInferred).toBe(false)
    expect(a.nearestAirport).toMatchObject({ code: 'KDAL', name: 'Dallas Love' })
  })

  it('an aircraft on two certificates comes back once for each', () => {
    const live = joinLiveFleet(index, [row('N402KS', 36, -97, { phase: 'a', track: 185 })], NOW)
    expect(live.map((a) => a.operatorKey).sort()).toEqual(['KSAA', 'TXAA'])
    expect(live.every((a) => a.phase === 'airborne' && a.trackDeg === 185)).toBe(true)
    expect(live.every((a) => a.landedAt === null && a.nearestAirport === undefined)).toBe(true)
  })

  it('reads the phase codes: lost counts as in the air, a guessed landing as on the ground', () => {
    const live = joinLiveFleet(
      index,
      [
        row('N310KS', 36, -97, { phase: 'l', seenMin: 40 }),
        row('N58BK', CAK.lat, CAK.lon + 0.02, { phase: 'i', seenMin: 14, landedMin: 14 }),
      ],
      NOW,
    )
    const lost = live.find((a) => a.tail === 'N310KS')!
    expect(lost.phase).toBe('airborne')
    const quiet = live.find((a) => a.tail === 'N58BK')!
    expect(quiet.phase).toBe('on_ground')
    expect(quiet.landingInferred).toBe(true)
    expect(quiet.landedAt).not.toBeNull()
  })

  it('a landing on record somewhere else is not this stop', () => {
    const live = joinLiveFleet(
      index,
      [row('N310KS', DAL.lat, DAL.lon, { landedMin: 300, landLat: ICT.lat, landLon: ICT.lon })],
      NOW,
    )
    expect(live[0]!.landedAt).toBeNull()
  })

  it('an old landing on record is forgotten while the aircraft is in the air', () => {
    const live = joinLiveFleet(index, [row('N310KS', 35, -97, { phase: 'a', landedMin: 200 })], NOW)
    expect(live[0]!.landedAt).toBeNull()
  })

  it('forgets anything not seen for a day, and keeps the fresher of two rows', () => {
    expect(joinLiveFleet(index, [row('N310KS', 35, -97, { seenMin: 25 * 60 })], NOW)).toEqual([])
    const live = joinLiveFleet(
      index,
      [row('N310KS', 35, -97, { seenMin: 30 }), row('N310KS', 36, -98, { seenMin: 2 })],
      NOW,
    )
    expect(live).toHaveLength(1)
    expect(live[0]!.lat).toBe(36)
  })
})

describe('the hint a booker reads', () => {
  const hintsFor = (rows: FleetTuple[], pickup = pickupDal, opts?: { maxNm?: number }) =>
    liveHintsForPickup(index, joinLiveFleet(index, rows, NOW), pickup, NOW, opts)

  it('reads like the owner talks', () => {
    // Parked on the ramp at Addison, nine miles north of Love.
    const ads = lookupAirport('KADS')!
    const hints = hintsFor([row('N310KS', ads.lat, ads.lon, { landedMin: 62 })])
    const h = hints.get('KSAA')!
    expect(h.text).toBe(
      "N310KS (Cessna 310, normally Wichita) landed at Addison about 1 h ago — 7 NM from your pickup. Seen there, not a promise it's free.",
    )
    expect(h.tail).toBe('N310KS')
    expect(h.phase).toBe('on_ground')
    expect(h.nm).toBeGreaterThan(6)
    expect(h.nm).toBeLessThan(9)
    expect(h.landingInferred).toBe(false)
    expect(h.landedAt).toBe(new Date(sAgo(62) * 1000).toISOString())
    expect(h.seenAt).toBe(new Date(sAgo(1) * 1000).toISOString())
  })

  it('has exactly the fields the call list reads', () => {
    const h = hintsFor([row('N310KS', DAL.lat, DAL.lon, { landedMin: 20 })]).get('KSAA')!
    const expected: Array<keyof RankLiveHint> = [
      'landedAt',
      'landingInferred',
      'nm',
      'phase',
      'seenAt',
      'tail',
      'text',
    ]
    expect(Object.keys(h).sort()).toEqual(expected)
  })

  it('says so when it is sitting at the pickup airport itself', () => {
    const h = hintsFor([row('N310KS', DAL.lat, DAL.lon, { landedMin: 20 })]).get('KSAA')!
    expect(h.text).toBe(
      "N310KS (Cessna 310, normally Wichita) landed at Dallas Love about 20 min ago — at your pickup airport. Seen there, not a promise it's free.",
    )
  })

  it('says "probably landed" when nobody saw the landing', () => {
    const h = hintsFor([
      row('N310KS', DAL.lat + 0.02, DAL.lon, { phase: 'i', seenMin: 14, landedMin: 14 }),
    ]).get('KSAA')!
    expect(h.landingInferred).toBe(true)
    expect(h.text).toContain('probably landed at Dallas Love about 15 min ago')
    expect(h.text.endsWith(NOT_A_PROMISE)).toBe(true)
  })

  it('in the air: how far, which way, how long ago', () => {
    // 39 NM south-west of Akron-Canton.
    const h = hintsFor(
      [row('N58BK', CAK.lat - 0.46, CAK.lon - 0.61, { phase: 'a', track: 40, seenMin: 1 })],
      pickupCak,
    ).get('OHAA')!
    expect(h.phase).toBe('airborne')
    expect(h.landedAt).toBeNull()
    expect(h.text).toBe(
      "N58BK (Twin piston, normally around Akron) in the air 39 NM SW of CAK, 1 min ago. Seen there, not a promise it's free.",
    )
  })

  it('on the ground with no landing on record: seen, not landed', () => {
    const h = hintsFor([row('N310KS', DAL.lat, DAL.lon, { seenMin: 25 })]).get('KSAA')!
    expect(h.landedAt).toBeNull()
    expect(h.text).toBe(
      "N310KS (Cessna 310, normally Wichita) on the ground at Dallas Love, seen about 25 min ago — at your pickup airport. Seen there, not a promise it's free.",
    )
  })

  it('every hint carries the "not a promise" sentence', () => {
    const hints = hintsFor([
      row('N310KS', DAL.lat, DAL.lon, { landedMin: 20 }),
      row('N58BK', DAL.lat + 0.5, DAL.lon, { phase: 'a' }),
      row('N560TX', DAL.lat, DAL.lon),
    ])
    expect(hints.size).toBe(3)
    for (const h of hints.values()) expect(h.text.endsWith(NOT_A_PROMISE)).toBe(true)
  })

  it('picks, per operator, a fresh landing over a parked aircraft over one in the air', () => {
    const farFresh = row('N310KS', DAL.lat + 1.5, DAL.lon, { landedMin: 45 }) // 90 NM, landed 45 min ago
    const nearParked = row('N402KS', DAL.lat + 0.1, DAL.lon, { seenMin: 30 }) // 6 NM, no landing known
    expect(hintsFor([farFresh, nearParked]).get('KSAA')!.tail).toBe('N310KS')

    const overhead = row('N310KS', DAL.lat + 0.05, DAL.lon, { phase: 'a' })
    expect(hintsFor([overhead, nearParked]).get('KSAA')!.tail).toBe('N402KS')

    // Same kind of sighting: the nearer one.
    const a = row('N310KS', DAL.lat + 0.9, DAL.lon, { landedMin: 30 })
    const b = row('N402KS', DAL.lat + 0.2, DAL.lon, { landedMin: 200 })
    expect(hintsFor([a, b]).get('KSAA')!.tail).toBe('N402KS')
  })

  it('a landing more than six hours old is just a parked aircraft', () => {
    const old = row('N310KS', DAL.lat + 0.1, DAL.lon, { landedMin: 7 * 60 })
    const fresh = row('N402KS', DAL.lat + 1, DAL.lon, { landedMin: 60 })
    expect(hintsFor([old, fresh]).get('KSAA')!.tail).toBe('N402KS')
  })

  it('leaves out aircraft too far away, and airborne ones that are far or stale', () => {
    expect(hintsFor([row('N310KS', ICT.lat, ICT.lon, { landedMin: 30 })]).size).toBe(0) // ~280 NM
    expect(hintsFor([row('N310KS', DAL.lat + 1.5, DAL.lon, { phase: 'a' })]).size).toBe(0) // 90 NM up
    expect(hintsFor([row('N310KS', DAL.lat + 0.3, DAL.lon, { phase: 'l', seenMin: 40 })]).size).toBe(0)
    // A wider search brings the Wichita aircraft back.
    expect(hintsFor([row('N310KS', ICT.lat, ICT.lon, { landedMin: 30 })], pickupDal, { maxNm: 400 }).size).toBe(1)
  })

  it('gives each operator holding the tail its own hint', () => {
    const hints = hintsFor([row('N402KS', DAL.lat, DAL.lon, { landedMin: 10 })])
    expect([...hints.keys()].sort()).toEqual(['KSAA', 'TXAA'])
    expect(hints.get('TXAA')!.text).toContain('normally Dallas')
  })

  it('no pickup position, no hints', () => {
    const live = joinLiveFleet(index, [row('N310KS', DAL.lat, DAL.lon)], NOW)
    expect(liveHintsForPickup(index, live, { code: '', lat: Number.NaN, lon: 0 }, NOW).size).toBe(0)
  })
})

describe('small wording helpers', () => {
  const iso = (min: number) => new Date(NOW - min * 60_000).toISOString()

  it('exact ages for positions, rounded ones for landings', () => {
    expect(agoShort(iso(0), NOW)).toBe('just now')
    expect(agoShort(iso(1), NOW)).toBe('1 min ago')
    expect(agoShort(iso(47), NOW)).toBe('47 min ago')
    expect(agoShort(iso(200), NOW)).toBe('3 h ago')
    expect(agoAbout(iso(1), NOW)).toBe('just now')
    expect(agoAbout(iso(7), NOW)).toBe('about 7 min ago')
    expect(agoAbout(iso(23), NOW)).toBe('about 25 min ago')
    expect(agoAbout(iso(58), NOW)).toBe('about 1 h ago')
    expect(agoAbout(iso(170), NOW)).toBe('about 3 h ago')
  })

  it('codes and bases the way they are said', () => {
    expect(spokenCode('KCAK')).toBe('CAK')
    expect(spokenCode('phnl')).toBe('PHNL')
    expect(spokenCode('7OH2')).toBe('7OH2')
    expect(normallyText({ base: 'Wichita, KS', baseConfirmed: true })).toBe('normally Wichita')
    expect(normallyText({ base: 'Teterboro, NJ area', baseConfirmed: false })).toBe('normally around Teterboro')
    expect(normallyText({ base: 'Zanesville, OH (KZZV)', baseConfirmed: true })).toBe('normally Zanesville')
    expect(normallyText({ base: '', baseConfirmed: false })).toBe('')
    expect(normallyText(undefined)).toBe('')
  })

  it('map rows: in the air, last seen in the air, on the ground at a field', () => {
    const base = { landedAt: null, landingInferred: false }
    expect(liveStatusText({ ...base, phase: 'airborne', seenAt: iso(3), altFt: 9175 }, NOW)).toBe(
      'In the air at 9,200 ft, 3 min ago',
    )
    expect(liveStatusText({ ...base, phase: 'airborne', seenAt: iso(40), altFt: 9175 }, NOW)).toBe(
      'Last seen in the air, 40 min ago',
    )
    const field = { code: 'KDAL', name: 'Dallas Love', nm: 0.3 }
    expect(
      liveStatusText({ ...base, phase: 'on_ground', seenAt: iso(12), nearestAirport: field }, NOW),
    ).toBe('On the ground at Dallas Love, 12 min ago')
    expect(
      liveStatusText(
        { phase: 'on_ground', seenAt: iso(2), landedAt: iso(62), landingInferred: false, nearestAirport: field },
        NOW,
      ),
    ).toBe('On the ground at Dallas Love, landed about 1 h ago')
    expect(
      liveStatusText({ phase: 'on_ground', seenAt: iso(14), landedAt: iso(14), landingInferred: true }, NOW),
    ).toBe('Probably landed about 15 min ago')
    expect(
      liveStatusText(
        { phase: 'on_ground', seenAt: iso(14), landedAt: iso(14), landingInferred: true, nearestAirport: field },
        NOW,
      ),
    ).toBe('Probably landed at Dallas Love about 15 min ago')
    expect(
      liveStatusText({ phase: 'on_ground', seenAt: iso(20), landedAt: null, landingInferred: true, nearestAirport: field }, NOW),
    ).toBe('Probably landed at Dallas Love, 20 min ago')
  })

  it('the footer: time in Zulu, requests left, and a pause when the feed pushes back', () => {
    expect(zuluClock('2026-12-27T18:42:10Z')).toBe('18:42Z')
    expect(zuluClock(null)).toBe('')
    expect(requestsLeftText({ used24h: 138, budget: 450 })).toBe('312 of 450 requests left today')
    expect(requestsLeftText({ used24h: 138, budget: 450, feedRemaining: 40 })).toBe('40 of 450 requests left today')
    expect(requestsLeftText({ used24h: 999, budget: 450 })).toBe('0 of 450 requests left today')
    expect(requestsLeftText(null)).toBe('')
    expect(feedPausedText({ used24h: 1, budget: 450, blockedUntil: iso(-10) }, NOW)).toBe(
      'Feed asked us to wait until 18:10Z',
    )
    expect(feedPausedText({ used24h: 1, budget: 450, blockedUntil: iso(5) }, NOW)).toBe('')
  })
})

describe('the bundled sample against the real directory', () => {
  const real = buildFinderIndex(packJson as unknown as DirectoryPack, seedJson as OwnerSeed)
  const tuples = sampleFleetTuples(sample as FeedResponseRaw, NOW)
  const live = joinLiveFleet(real, tuples, NOW)

  it('is labelled, and re-timed to now', () => {
    expect(SAMPLE_LABEL).toBe('Sample data')
    expect(tuples.length).toBeGreaterThanOrEqual(12)
    for (const t of tuples) expect(Math.abs(t[7] * 1000 - NOW)).toBeLessThanOrEqual(24 * 3600_000)
    expect(requestsLeftText(sampleFeedUsage(NOW))).toBe('312 of 450 requests left today')
  })

  it('joins the recorded aircraft to their operators', () => {
    const tails = new Set(live.map((a) => a.tail))
    expect(tails.has('N777ZM')).toBe(true)
    expect(tails.has('A9C-BAH')).toBe(false)
    const pa31 = live.find((a) => a.tail === 'N777ZM')!
    expect(pa31.phase).toBe('airborne')
    expect(pa31.cls).toBe('Twin piston')
  })

  it('shows every wording: in the air, landed, and probably landed', () => {
    expect(live.some((a) => a.phase === 'airborne')).toBe(true)
    expect(live.some((a) => a.phase === 'on_ground' && a.landedAt && !a.landingInferred)).toBe(true)
    const grounded = live.filter((a) => a.phase === 'on_ground')
    expect(grounded.every((a) => a.nearestAirport)).toBe(true)
  })

  it('makes a hint for a pickup near a sampled aircraft', () => {
    const hnl = lookupAirport('PHNL')!
    const hints = liveHintsForPickup(real, live, { code: 'PHNL', lat: hnl.lat, lon: hnl.lon }, NOW)
    expect(hints.size).toBeGreaterThan(0)
    for (const h of hints.values()) {
      expect(h.text.endsWith(NOT_A_PROMISE)).toBe(true)
      expect(h.nm).toBeLessThanOrEqual(150)
    }
  })
})
