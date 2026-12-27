import { describe, expect, it } from 'vitest'
import sample from '@/fixtures/adsb_feed_sample.json'
import {
  emptyTailState,
  fleetTupleToSighting,
  type FeedAircraftRaw,
  type FeedResponseRaw,
  type TailState,
} from './adsbFeed'
import {
  DEFAULT_FEED_CONFIG,
  feedFleet,
  feedPositions,
  feedSeed,
  feedSetWatch,
  feedSweep,
  feedTick,
  feedUsage,
  rowToState,
  stateToRow,
  type FeedCallLog,
  type FeedConfig,
  type FeedDeps,
  type FeedFetchResult,
  type FeedLimits,
  type FeedStore,
  type FleetQuery,
} from './adsbFeedService'

const T0 = Date.parse('2026-12-27T03:00:00Z')

/** In-memory stand-in for the database, with the same claiming rules. */
function memoryStore(clock: { ms: number }) {
  const rows = new Map<string, TailState>()
  const claimedAt = new Map<string, number>()
  const slots = new Map<string, number>()
  const calls: FeedCallLog[] = []
  let limits: FeedLimits = { remaining: null, total: null, at: null }
  let blockedUntil: string | null = null
  let lastSweepAt: string | null = null
  let saves = 0

  const store: FeedStore = {
    async claimTails(tails, minIntervalS) {
      const out: TailState[] = []
      for (const t of tails) {
        const last = claimedAt.get(t)
        if (last != null && clock.ms - last < minIntervalS * 1000) continue
        claimedAt.set(t, clock.ms)
        if (!rows.has(t)) rows.set(t, emptyTailState(t))
        out.push({ ...rows.get(t)! })
      }
      return out
    },
    async getTails(tails) {
      return tails.filter((t) => rows.has(t)).map((t) => ({ ...rows.get(t)! }))
    },
    async saveTails(states) {
      saves += states.length
      for (const s of states) {
        rows.set(s.tail, { ...s, watchUntil: rows.get(s.tail)?.watchUntil ?? null })
      }
    },
    async listWatch(nowIso) {
      return [...rows.values()]
        .filter((r) => r.watchUntil != null && r.watchUntil > nowIso)
        .map((r) => r.tail)
    },
    async setWatch(tail, untilIso) {
      rows.set(tail, { ...(rows.get(tail) ?? emptyTailState(tail)), watchUntil: untilIso })
    },
    async listAirborne(sinceIso) {
      return [...rows.values()]
        .filter((r) => r.onGround === false && r.seenAt != null && r.seenAt >= sinceIso)
        .map((r) => ({ ...r }))
    },
    async listFleet(q: FleetQuery) {
      return [...rows.values()]
        .filter((r) => r.seenAt != null && r.seenAt >= q.sinceIso)
        .filter(
          (r) =>
            !q.box ||
            (r.lat != null &&
              r.lon != null &&
              r.lat >= q.box.minLat &&
              r.lat <= q.box.maxLat &&
              r.lon >= q.box.minLon &&
              r.lon <= q.box.maxLon),
        )
        .map((r) => ({ ...r }))
    },
    async claimSlot(slot, minIntervalS) {
      const last = slots.get(slot)
      if (last != null && clock.ms - last < minIntervalS * 1000) return false
      slots.set(slot, clock.ms)
      return true
    },
    async getLimits() {
      return limits
    },
    async setLimits(l) {
      limits = l
    },
    async getBlockedUntil() {
      return blockedUntil
    },
    async setBlockedUntil(v) {
      blockedUntil = v
    },
    async getLastSweepAt() {
      return lastSweepAt
    },
    async setLastSweepAt(v) {
      lastSweepAt = v
    },
    async logCall(entry) {
      calls.push(entry)
    },
    async countCallsSince(sinceIso) {
      return calls.filter((c) => c.at >= sinceIso).length
    },
  }
  return { store, rows, calls, saves: () => saves }
}

type Reply = Partial<FeedFetchResult> & { ac?: FeedAircraftRaw[] }

function harness(over: Partial<FeedConfig> = {}) {
  const clock = { ms: T0 }
  const mem = memoryStore(clock)
  const urls: string[] = []
  let reply: (url: string) => Reply = () => ({ ac: [] })
  const deps: FeedDeps = {
    store: mem.store,
    now: () => clock.ms,
    config: {
      ...DEFAULT_FEED_CONFIG,
      isDirectoryTail: (t) => t.startsWith('N'),
      ...over,
    },
    async fetchJson(url) {
      urls.push(url)
      const r = reply(url)
      const status = r.status ?? 200
      return {
        status,
        body: status === 200 ? ({ ac: r.ac ?? [], now: clock.ms } as FeedResponseRaw) : null,
        retryAfterS: r.retryAfterS ?? null,
        limitRemaining: r.limitRemaining ?? null,
        limitTotal: r.limitTotal ?? null,
      }
    },
  }
  return {
    deps,
    ...mem,
    urls,
    clock,
    setReply(fn: (url: string) => Reply) {
      reply = fn
    },
    advance(seconds: number) {
      clock.ms += seconds * 1000
    },
  }
}

const flying = (r: string, over: Partial<FeedAircraftRaw> = {}): FeedAircraftRaw => ({
  r,
  t: 'PA31',
  lat: 40.9,
  lon: -81.44,
  alt_baro: 6000,
  gs: 190,
  baro_rate: 0,
  seen_pos: 0,
  ...over,
})

const parked = (r: string, lat = 40.9161, lon = -81.4422): FeedAircraftRaw => ({
  r,
  t: 'PA31',
  lat,
  lon,
  alt_baro: 'ground',
  gs: 0,
  seen_pos: 0,
})

describe('positions for live trips', () => {
  it('asks about every tail in one request', async () => {
    const h = harness()
    h.setReply(() => ({ ac: [flying('N1AA'), flying('N2BB')] }))
    const res = await feedPositions(h.deps, ['n1aa', 'N2BB', 'N3CC'])
    expect(h.urls).toEqual(['https://api.adsb.lol/v2/reg/N1AA,N2BB,N3CC'])
    expect(res.provider).toBe('adsblol')
    expect(res.positions.map((p) => p.phase)).toEqual(['airborne', 'airborne', 'no_data'])
  })

  it('ten screens watching the same aircraft cost one request a minute, not ten', async () => {
    const h = harness()
    h.setReply(() => ({ ac: [flying('N1AA')] }))
    for (let i = 0; i < 10; i++) await feedPositions(h.deps, ['N1AA'])
    expect(h.urls).toHaveLength(1)

    h.advance(59)
    await feedPositions(h.deps, ['N1AA'])
    expect(h.urls).toHaveLength(1)

    h.advance(2)
    await feedPositions(h.deps, ['N1AA'])
    expect(h.urls).toHaveLength(2)
  })

  it('a three-hour trip costs about 180 requests however many people watch', async () => {
    const h = harness({ dailyBudget: 1000 })
    h.setReply(() => ({ ac: [flying('N1AA')] }))
    for (let s = 0; s < 3 * 3600; s += 4) {
      await feedPositions(h.deps, ['N1AA']) // the desk refreshes every 4 seconds
      await feedPositions(h.deps, ['N1AA']) // and a client has the page open too
      h.advance(4)
    }
    expect(h.urls.length).toBeGreaterThanOrEqual(170)
    expect(h.urls.length).toBeLessThanOrEqual(181)
  })

  it('only asks about the tails that are due', async () => {
    const h = harness()
    h.setReply(() => ({ ac: [] }))
    await feedPositions(h.deps, ['N1AA'])
    h.advance(30)
    await feedPositions(h.deps, ['N1AA', 'N2BB'])
    expect(h.urls[1]).toBe('https://api.adsb.lol/v2/reg/N2BB')
  })

  it('works out a takeoff and a landing from successive looks', async () => {
    const h = harness()
    h.setReply(() => ({ ac: [parked('N1AA')] }))
    await feedPositions(h.deps, ['N1AA'])
    h.advance(61)
    h.setReply(() => ({ ac: [flying('N1AA', { alt_baro: 2500 })] }))
    const up = (await feedPositions(h.deps, ['N1AA'])).positions[0]!
    expect(up.phase).toBe('airborne')
    expect(up.feed.takeoffLat).toBeCloseTo(40.9161, 4)
    expect(up.feed.takeoffGapS).toBe(61)

    h.advance(61)
    h.setReply(() => ({ ac: [parked('N1AA', 39.9024, -84.2194)] }))
    const down = (await feedPositions(h.deps, ['N1AA'])).positions[0]!
    expect(down.phase).toBe('on_ground')
    expect(down.feed.landingLat).toBeCloseTo(39.9024, 4)
    expect(down.lastLandingAt).not.toBeNull()
  })

  it('a feed failure keeps what was remembered and is logged', async () => {
    const h = harness()
    h.setReply(() => ({ ac: [flying('N1AA')] }))
    await feedPositions(h.deps, ['N1AA'])
    h.advance(61)
    h.setReply(() => ({ status: 503 }))
    const res = await feedPositions(h.deps, ['N1AA'])
    expect(res.positions[0]!.phase).toBe('airborne')
    expect(res.positions[0]!.alt).toBe(6000)
    expect(h.calls.at(-1)).toMatchObject({ ok: false, status: 503, kind: 'reg' })
    // A failed look is not a look: the tail is not marked missing.
    expect(h.rows.get('N1AA')!.missingSince).toBeNull()
  })

  it('stops asking when the feed says too many requests, and resumes when told', async () => {
    const h = harness()
    h.setReply(() => ({ status: 429, retryAfterS: 600 }))
    await feedPositions(h.deps, ['N1AA'])
    expect(h.urls).toHaveLength(1)

    h.advance(120)
    await feedPositions(h.deps, ['N1AA'])
    expect(h.urls).toHaveLength(1) // still blocked

    h.advance(600)
    h.setReply(() => ({ ac: [flying('N1AA')] }))
    const res = await feedPositions(h.deps, ['N1AA'])
    expect(h.urls).toHaveLength(2)
    expect(res.positions[0]!.phase).toBe('airborne')
  })

  it('stops at the daily allowance', async () => {
    const h = harness({ dailyBudget: 3 })
    h.setReply(() => ({ ac: [] }))
    for (let i = 0; i < 6; i++) {
      await feedPositions(h.deps, ['N1AA'])
      h.advance(61)
    }
    expect(h.urls).toHaveLength(3)
    // A day later the allowance is back.
    h.advance(24 * 3600)
    await feedPositions(h.deps, ['N1AA'])
    expect(h.urls).toHaveLength(4)
  })

  it('believes the feed when it says nothing is left', async () => {
    const h = harness()
    h.setReply(() => ({ ac: [], limitRemaining: 0, limitTotal: 500 }))
    await feedPositions(h.deps, ['N1AA'])
    h.advance(61)
    await feedPositions(h.deps, ['N1AA'])
    expect(h.urls).toHaveLength(1)
    const usage = await feedUsage(h.deps)
    expect(usage.feedRemaining).toBe(0)
    expect(usage.feedLimit).toBe(500)
    expect(usage.used24h).toBe(1)
  })

  it('seeding never asks the feed', async () => {
    const h = harness()
    h.setReply(() => ({ ac: [flying('N1AA')] }))
    await feedPositions(h.deps, ['N1AA'])
    const res = await feedSeed(h.deps, ['N1AA', 'N9ZZ'])
    expect(h.urls).toHaveLength(1)
    expect(res.positions.map((p) => p.phase)).toEqual(['airborne', 'no_data'])
  })
})

describe('the nationwide sweep', () => {
  it('is one request and keeps only directory and watched tails', async () => {
    const h = harness()
    await feedSetWatch(h.deps, 'C-GABC', true)
    h.setReply(() => ({
      ac: [flying('N1AA'), flying('C-GABC'), flying('G-XYZZ'), parked('N2BB')],
    }))
    const res = await feedSweep(h.deps)
    expect(res).toEqual({ ran: true, seen: 4, kept: 3 })
    expect(h.urls).toHaveLength(1)
    expect(h.urls[0]).toContain('/v2/type/PA31,')
    expect([...h.rows.keys()].sort()).toEqual(['C-GABC', 'N1AA', 'N2BB'])
    expect(h.calls[0]).toMatchObject({ kind: 'sweep', ok: true, count: 4 })
  })

  it('reads the real recorded reply', async () => {
    const h = harness()
    h.setReply(() => ({ ac: (sample as FeedResponseRaw).ac ?? [] }))
    const res = await feedSweep(h.deps)
    expect(res.seen).toBe(12)
    expect(res.kept).toBe(12)
    expect(h.rows.get('N777ZM')).toMatchObject({ typeCode: 'PA31', onGround: false })
    expect(h.rows.get('N44GJ')).toMatchObject({ onGround: true, altFt: 0 })
  })

  it('notices an aircraft that was flying low and is gone: probably landed', async () => {
    const h = harness()
    h.setReply(() => ({
      ac: [flying('N1AA', { alt_baro: 2400, baro_rate: -700, gs: 120 })],
    }))
    await feedSweep(h.deps)
    h.advance(300)
    h.setReply(() => ({ ac: [] }))
    await feedSweep(h.deps)
    expect(h.rows.get('N1AA')!.missingSince).not.toBeNull()
    expect(h.rows.get('N1AA')!.landingInferred).toBe(false) // only 5 minutes quiet

    h.advance(300)
    await feedSweep(h.deps)
    const row = h.rows.get('N1AA')!
    expect(row.landingInferred).toBe(true)
    expect(row.landingLat).toBeCloseTo(40.9, 4)
  })

  it('does not rewrite aircraft that are parked and have not moved', async () => {
    const h = harness()
    h.setReply(() => ({ ac: [parked('N1AA'), flying('N2BB')] }))
    await feedSweep(h.deps)
    const first = h.saves()
    h.advance(300)
    await feedSweep(h.deps)
    expect(h.saves() - first).toBe(1) // only the one that is flying
    h.advance(31 * 60)
    await feedSweep(h.deps)
    expect(h.saves() - first).toBe(3) // parked one refreshed after half an hour
  })

  it('a failed sweep changes nothing', async () => {
    const h = harness()
    h.setReply(() => ({ ac: [flying('N1AA', { alt_baro: 2000, baro_rate: -800 })] }))
    await feedSweep(h.deps)
    h.advance(600)
    h.setReply(() => ({ status: 500 }))
    expect(await feedSweep(h.deps)).toEqual({ ran: false, seen: 0, kept: 0 })
    expect(h.rows.get('N1AA')!.missingSince).toBeNull()
  })
})

describe('the background beat', () => {
  it('sweeps on its interval and polls watched tails on theirs', async () => {
    const h = harness()
    await feedSetWatch(h.deps, 'N1AA', true)
    h.setReply((url) => ({ ac: url.includes('/reg/') ? [flying('N1AA')] : [] }))

    // Fifteen minutes of three-minute beats.
    for (let i = 0; i < 6; i++) {
      await feedTick(h.deps)
      h.advance(180)
    }
    const reg = h.urls.filter((u) => u.includes('/v2/reg/'))
    const sweeps = h.urls.filter((u) => u.includes('/v2/type/'))
    expect(reg).toHaveLength(6)
    // Sweep is due every 300 s but the beat is every 180 s: at 0, 360, 720 s.
    expect(sweeps).toHaveLength(3)
  })

  it('a day of sweeps fits inside the free allowance with room for live trips', async () => {
    const h = harness()
    h.setReply(() => ({ ac: [] }))
    for (let i = 0; i < (24 * 3600) / 180; i++) {
      await feedTick(h.deps)
      h.advance(180)
    }
    const sweeps = h.urls.filter((u) => u.includes('/v2/type/')).length
    expect(sweeps).toBeGreaterThan(200)
    // Sweeps stop at three quarters of the allowance; the rest is for trips.
    expect(sweeps).toBeLessThanOrEqual(Math.ceil(DEFAULT_FEED_CONFIG.dailyBudget * 0.75))
  })

  it('sweeps stop early when the allowance runs low, lookups carry on', async () => {
    const h = harness({ dailyBudget: 8 })
    h.setReply(() => ({ ac: [] }))
    for (let i = 0; i < 10; i++) {
      await feedTick(h.deps)
      h.advance(301)
    }
    expect(h.urls.filter((u) => u.includes('/v2/type/'))).toHaveLength(6) // 75% of 8
    await feedPositions(h.deps, ['N1AA'])
    expect(h.urls.at(-1)).toContain('/v2/reg/N1AA')
  })

  it('stops watching when the watch runs out or is cleared', async () => {
    const h = harness()
    await feedSetWatch(h.deps, 'N1AA', true)
    await feedSetWatch(h.deps, 'N2BB', true)
    await feedSetWatch(h.deps, 'N2BB', false)
    h.setReply(() => ({ ac: [] }))
    await feedTick(h.deps)
    expect(h.urls.find((u) => u.includes('/reg/'))).toBe('https://api.adsb.lol/v2/reg/N1AA')

    h.advance(13 * 3600)
    const before = h.urls.filter((u) => u.includes('/reg/')).length
    await feedTick(h.deps)
    expect(h.urls.filter((u) => u.includes('/reg/')).length).toBe(before)
  })
})

describe('the fleet picture for the finder', () => {
  it('runs the sweep when it is due and returns what is remembered', async () => {
    const h = harness()
    h.setReply(() => ({
      ac: [flying('N1AA', { lat: 41.0, lon: -81.5 }), parked('N2BB', 32.85, -96.85)],
    }))
    const all = await feedFleet(h.deps, {})
    expect(h.urls).toHaveLength(1)
    expect(all.fleet.map((t) => t[0]).sort()).toEqual(['N1AA', 'N2BB'])
    expect(all.usage.used24h).toBe(1)
    expect(all.usage.lastSweepAt).not.toBeNull()

    // Asked again straight away: nothing new is requested.
    await feedFleet(h.deps, {})
    expect(h.urls).toHaveLength(1)
  })

  it('narrows to a radius around the pickup', async () => {
    const h = harness()
    h.setReply(() => ({
      ac: [flying('N1AA', { lat: 41.0, lon: -81.5 }), parked('N2BB', 32.85, -96.85)],
    }))
    const near = await feedFleet(h.deps, {
      center: { lat: 40.9161, lon: -81.4422 },
      radiusNm: 100,
    })
    expect(near.fleet.map((t) => t[0])).toEqual(['N1AA'])
    expect(fleetTupleToSighting(near.fleet[0]!).phase).toBe('airborne')
  })

  it('a fresh look around the pickup is one request, at most every two minutes', async () => {
    const h = harness()
    h.setReply((url) => ({
      ac: url.includes('/point/') ? [flying('N3CC', { lat: 40.8, lon: -81.3 })] : [],
    }))
    const req = { center: { lat: 40.9161, lon: -81.4422 }, radiusNm: 250, refresh: true }
    const first = await feedFleet(h.deps, req)
    expect(h.urls.filter((u) => u.includes('/v2/point/40.9161/-81.4422/250'))).toHaveLength(1)
    expect(first.fleet.map((t) => t[0])).toEqual(['N3CC'])

    await feedFleet(h.deps, req)
    await feedFleet(h.deps, req)
    expect(h.urls.filter((u) => u.includes('/point/'))).toHaveLength(1)

    h.advance(121)
    await feedFleet(h.deps, req)
    expect(h.urls.filter((u) => u.includes('/point/'))).toHaveLength(2)
  })

  it('forgets aircraft not seen for a day', async () => {
    const h = harness()
    h.setReply(() => ({ ac: [parked('N1AA')] }))
    await feedFleet(h.deps, {})
    h.advance(25 * 3600)
    h.setReply(() => ({ ac: [] }))
    expect((await feedFleet(h.deps, {})).fleet).toEqual([])
  })
})

describe('database rows', () => {
  it('survive the round trip', () => {
    const state: TailState = {
      ...emptyTailState('N1AA'),
      typeCode: 'PA31',
      lat: 40.9,
      lon: -81.44,
      altFt: 6000.4,
      gsKt: 189.6,
      onGround: false,
      seenAt: '2026-12-27T03:00:00.000Z',
      checkedAt: '2026-12-27T03:00:01.000Z',
      landingInferred: true,
      landingAt: '2026-12-27T02:00:00.000Z',
    }
    const row = stateToRow(state)
    expect(row.alt_ft).toBe(6000)
    expect(row.gs_kt).toBe(190)
    expect('watch_until' in row).toBe(false)
    const back = rowToState({ ...row, watch_until: '2026-12-27T15:00:00+00:00' })
    expect(back.landingInferred).toBe(true)
    expect(back.seenAt).toBe('2026-12-27T03:00:00.000Z')
    expect(back.watchUntil).toBe('2026-12-27T15:00:00.000Z')
    expect(back.typeCode).toBe('PA31')
  })
})
