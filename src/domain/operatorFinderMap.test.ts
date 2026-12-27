import { describe, expect, it } from 'vitest'
import sample from '@/fixtures/adsb_feed_sample.json'
import packJson from '@/fixtures/operator_directory.json'
import seedJson from '@/fixtures/operator_owner_seed.json'
import type { FeedResponseRaw } from '@/domain/adsbFeed'
import { sampleFleetTuples } from '@/domain/adsbFeedSample'
import { joinLiveFleet, type LiveAircraft } from '@/domain/liveFleet'
import { buildFinderIndex, type DirectoryPack, type OwnerSeed } from '@/domain/operatorDirectory'
import {
  buildMapDots,
  dotsWithin,
  placeLiveDots,
  type MapLiveAircraft,
} from '@/domain/operatorFinder'

const NOW = Date.parse('2026-12-27T18:00:00Z')
const iso = (min: number) => new Date(NOW - min * 60_000).toISOString()

const pack: DirectoryPack = {
  version: 1,
  operators: [
    ['KSAA', 'Kansas Air Freight Inc', '135', 'Cargo', 0, 'Wichita, KS', 'Checked', 37.65, -97.43, 'Central', 'Wichita, KS', 40, 1],
    ['TXAA', 'Lone Star Jets', '135', 'Likely VIP', 1, 'Dallas, TX', 'Checked', 32.84, -96.85, 'Southwest', 'Dallas, TX', 12, 1],
  ],
  aircraft: [
    ['N310KS', 1, 'Cessna 310', 'KSAA', '', 1],
    ['N402KS', 1, 'Cessna 402', 'KSAA', '', 1],
    ['N560TX', 4, 'Citation V', 'TXAA', '', 1],
  ],
}
const index = buildFinderIndex(pack)

function seen(over: Partial<MapLiveAircraft> = {}): MapLiveAircraft {
  return {
    tail: 'N310KS',
    operatorKey: 'KSAA',
    lat: 32.8448,
    lon: -96.8477,
    altFt: 0,
    gsKt: 0,
    trackDeg: null,
    phase: 'on_ground',
    seenAt: iso(5),
    landedAt: iso(62),
    landingInferred: false,
    nearestAirport: { code: 'KDAL', name: 'Dallas Love', nm: 0.2 },
    ...over,
  }
}

describe('map dots with last-seen positions', () => {
  const base = buildMapDots(index)

  it('with nothing seen, every aircraft sits at its base, as before', () => {
    expect(base).toHaveLength(2) // the hidden VIP operator is left out by default
    expect(base.every((d) => d.live === undefined)).toBe(true)
    expect(buildMapDots(index, { live: [] })).toEqual(base)
    expect(buildMapDots(index, { live: null })).toEqual(base)
    for (const d of base) expect(Math.abs(d.lat - 37.65)).toBeLessThan(0.05)
  })

  it('an aircraft seen in the last 24 hours is drawn where it was seen', () => {
    const dots = buildMapDots(index, { live: [seen()], nowMs: NOW })
    const moved = dots.find((d) => d.tail === 'N310KS')!
    expect(moved.lat).toBe(32.8448)
    expect(moved.lon).toBe(-96.8477)
    expect(moved.live).toEqual({
      phase: 'on_ground',
      seenAt: iso(5),
      landedAt: iso(62),
      landingInferred: false,
      altFt: 0,
      gsKt: 0,
      trackDeg: null,
      airport: { code: 'KDAL', name: 'Dallas Love', nm: 0.2 },
    })
    // Its stablemate was not seen: still at base, untouched.
    const home = dots.find((d) => d.tail === 'N402KS')!
    expect(home.live).toBeUndefined()
    expect(home).toEqual(base.find((d) => d.tail === 'N402KS'))
    const placed = placeLiveDots(base, [seen()], NOW)
    expect(placed.find((d) => d.tail === 'N402KS')).toBe(base.find((d) => d.tail === 'N402KS'))
    expect(Math.abs(home.lat - 37.65)).toBeLessThan(0.05)
    // Everything else about the dot is as it was.
    expect(moved).toMatchObject({ cls: 'Twin piston', model: 'Cessna 310', operatorName: 'Kansas Air Freight Inc' })
  })

  it('carries heading and height for an aircraft in the air', () => {
    const dots = placeLiveDots(
      base,
      [seen({ phase: 'airborne', altFt: 9175, gsKt: 198, trackDeg: 109, landedAt: null, nearestAirport: undefined })],
      NOW,
    )
    const d = dots.find((x) => x.tail === 'N310KS')!
    expect(d.live).toMatchObject({ phase: 'airborne', altFt: 9175, gsKt: 198, trackDeg: 109, airport: null })
  })

  it('a sighting older than a day leaves the dot at base', () => {
    const dots = placeLiveDots(base, [seen({ seenAt: iso(25 * 60) })], NOW)
    expect(dots).toBe(base)
    const edge = placeLiveDots(base, [seen({ seenAt: iso(23 * 60) })], NOW)
    expect(edge.find((d) => d.tail === 'N310KS')!.live).toBeDefined()
  })

  it('ignores sightings of aircraft that are not on the map', () => {
    // Hidden operator: its dot is not drawn, so its sighting moves nothing.
    const dots = placeLiveDots(base, [seen({ tail: 'N560TX', operatorKey: 'TXAA' })], NOW)
    expect(dots.every((d) => d.live === undefined)).toBe(true)
    // Shown with "show hidden", it moves like any other.
    const all = buildMapDots(index, {
      showHidden: true,
      live: [seen({ tail: 'N560TX', operatorKey: 'TXAA', lat: 40, lon: -100 })],
      nowMs: NOW,
    })
    expect(all.find((d) => d.tail === 'N560TX')!.lat).toBe(40)
  })

  it('the 50-mile list follows the aircraft, not its base', () => {
    const dots = buildMapDots(index, { live: [seen()], nowMs: NOW })
    const nearDallas = dotsWithin(dots, 32.8448, -96.8477, 50)
    expect(nearDallas.map((d) => d.tail)).toEqual(['N310KS'])
    expect(nearDallas[0]!.live?.airport?.name).toBe('Dallas Love')
    const nearWichita = dotsWithin(dots, 37.65, -97.43, 50)
    expect(nearWichita.map((d) => d.tail)).toEqual(['N402KS'])
  })

  it('takes the joined live fleet as it comes', () => {
    const real = buildFinderIndex(packJson as unknown as DirectoryPack, seedJson as OwnerSeed)
    const live: LiveAircraft[] = joinLiveFleet(
      real,
      sampleFleetTuples(sample as FeedResponseRaw, NOW),
      NOW,
    )
    const dots = buildMapDots(real, { showHidden: true, live, nowMs: NOW })
    const moved = dots.filter((d) => d.live)
    expect(moved.length).toBeGreaterThanOrEqual(8)
    const pa31 = moved.find((d) => d.tail === 'N777ZM')!
    expect(pa31.live?.phase).toBe('airborne')
    expect(pa31.lat).toBeCloseTo(34.7287, 3)
    // Same number of dots either way: sightings move dots, they never add any.
    expect(dots).toHaveLength(buildMapDots(real, { showHidden: true }).length)
  })
})
