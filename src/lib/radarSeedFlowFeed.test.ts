/**
 * Radar against the free open-data feed's replies: a "seed" only reads what
 * the server remembers, and a tail it has never seen comes back not blocked
 * but nowhere (0/0, no data).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const feed = vi.hoisted(() => ({
  real: true,
  provider: 'adsblol' as string | null,
  stored: new Map<string, Record<string, unknown>>(),
  live: new Map<string, Record<string, unknown>>(),
  seedCalls: [] as string[][],
  positionCalls: [] as string[][],
}))

vi.mock('@/adapters/adsb', () => {
  const nothing = (tail: string) => ({
    tail,
    lat: 0,
    lon: 0,
    alt: 0,
    gs: 0,
    seenAt: new Date(0).toISOString(),
    laddBlocked: false,
    lastTakeoffAt: null,
    lastLandingAt: null,
    phase: 'no_data' as const,
    source: 'adsblol',
  })
  return {
    isRealAdsbEnabled: () => feed.real,
    lastAdsbProvider: () => feed.provider,
    createAdsbAdapter: () => ({
      seedLastKnown: async (tails: string[]) => {
        feed.seedCalls.push(tails)
        return tails.map((t) => feed.stored.get(t) ?? nothing(t))
      },
      positions: async (tails: string[]) => {
        feed.positionCalls.push(tails)
        return tails.map((t) => feed.live.get(t) ?? feed.stored.get(t) ?? nothing(t))
      },
      setMovementAlert: async (tail: string, enabled: boolean) => ({
        ok: true,
        tail,
        enabled,
        alertId: enabled ? `watch-${tail}` : null,
      }),
    }),
  }
})

import { lookupRadarTail, seedRadarLastKnown } from './radarSeedFlow'
import { _resetRadarTracksForTests, getRadarTrack } from './radarTrackingStore'
import { syncWatchedFromFleet } from './watchedTailsStore'

function seenAt(tail: string, over: Record<string, unknown> = {}) {
  return {
    tail,
    lat: 32.8448,
    lon: -96.8477,
    alt: 0,
    gs: 0,
    seenAt: '2026-12-27T17:40:00.000Z',
    laddBlocked: false,
    lastTakeoffAt: null,
    lastLandingAt: '2026-12-27T17:05:00.000Z',
    phase: 'on_ground' as const,
    source: 'adsblol',
    ...over,
  }
}

describe('Radar on the free feed', () => {
  beforeEach(() => {
    _resetRadarTracksForTests()
    syncWatchedFromFleet([])
    syncWatchedFromFleet([
      { tail: 'N310KS', type_name: 'C310', operator_name: 'Kansas Air', operator_id: 'op1', base_icao: 'KICT' },
      { tail: 'N402KS', type_name: 'C402', operator_name: 'Kansas Air', operator_id: 'op1', base_icao: 'KICT' },
    ])
    feed.real = true
    feed.provider = 'adsblol'
    feed.stored.clear()
    feed.live.clear()
    feed.seedCalls.length = 0
    feed.positionCalls.length = 0
  })

  it('counts a tail the feed has never seen as "no data", not as seeded', async () => {
    feed.stored.set('N310KS', seenAt('N310KS'))
    const res = await seedRadarLastKnown(['N310KS', 'N402KS'])
    expect(res).toMatchObject({ requested: 2, seeded: 1, noData: 1 })
    expect(res.summary.seeded).toBe(1)
    expect(getRadarTrack('N310KS')?.lastKnown).toMatchObject({ lat: 32.8448, phase: 'on_ground' })
    // Never seen: recorded as no data, and never parked at base as if it were there.
    expect(getRadarTrack('N402KS')?.lastKnown).toMatchObject({ lat: 0, lon: 0, phase: 'no_data' })
    // A group poll reads what is remembered and asks the feed for nothing.
    expect(feed.positionCalls).toHaveLength(0)
  })

  it('a later "never seen" does not wipe the place it was last seen', async () => {
    feed.stored.set('N310KS', seenAt('N310KS'))
    await seedRadarLastKnown(['N310KS'])
    feed.stored.clear()
    const res = await seedRadarLastKnown(['N310KS'])
    expect(res.noData).toBe(1)
    expect(getRadarTrack('N310KS')?.lastKnown?.lat).toBe(32.8448)
  })

  it('looking up one tail asks the feed once, so an unseen tail still gets an answer', async () => {
    feed.live.set(
      'N402KS',
      seenAt('N402KS', { lat: 40.9161, lon: -81.4422, alt: 6500, gs: 180, phase: 'airborne', seenAt: '2026-12-27T17:59:00.000Z' }),
    )
    const hit = await lookupRadarTail('402ks')
    expect(feed.seedCalls).toEqual([['N402KS']])
    expect(feed.positionCalls).toEqual([['N402KS']])
    expect(hit.tail).toBe('N402KS')
    expect(hit.known).toMatchObject({ lat: 40.9161, phase: 'airborne', alt: 6500 })
    expect(hit.inNetwork).toBe(true)
  })

  it('the live ask replaces an older remembered place with the newer one', async () => {
    feed.stored.set('N310KS', seenAt('N310KS'))
    feed.live.set('N310KS', seenAt('N310KS', { lat: 33.2, lon: -97.1, seenAt: '2026-12-27T18:00:00.000Z' }))
    const hit = await lookupRadarTail('N310KS')
    expect(hit.known?.lat).toBe(33.2)
  })

  it('when the feed still has nothing, the lookup says so and keeps what it had', async () => {
    const hit = await lookupRadarTail('N402KS')
    expect(feed.positionCalls).toHaveLength(1)
    expect(hit.known).toMatchObject({ phase: 'no_data', lat: 0, lon: 0 })
    expect(hit.error).toBeUndefined()
  })

  it('a paid provider answers the first ask and is never asked twice', async () => {
    feed.provider = 'flightaware'
    feed.stored.set('N310KS', seenAt('N310KS', { source: 'flightaware' }))
    const hit = await lookupRadarTail('N310KS')
    expect(feed.seedCalls).toHaveLength(1)
    expect(feed.positionCalls).toHaveLength(0)
    expect(hit.known?.lat).toBe(32.8448)
  })

  it('with tracking not connected nothing extra is asked', async () => {
    feed.real = false
    await lookupRadarTail('N310KS')
    expect(feed.positionCalls).toHaveLength(0)
  })
})
