import { describe, expect, it } from 'vitest'
import type { AdsbFleetRequest, AdsbFleetResult } from '@/adapters/adsb'
import type { FleetTuple } from '@/domain/adsbFeed'
import { buildFinderIndex, type DirectoryPack, type FinderIndex } from '@/domain/operatorDirectory'
import {
  LIVE_FLEET_REFRESH_MS,
  createLiveFleetStore,
  type LiveFleetDeps,
} from './liveFleetStore'

const T0 = Date.parse('2026-12-27T18:00:00Z')
const MIN = 60_000

const pack: DirectoryPack = {
  version: 1,
  operators: [
    ['KSAA', 'Kansas Air Freight Inc', '135', 'Cargo', 0, 'Wichita, KS', 'Checked', 37.65, -97.43, 'Central', 'Wichita, KS', 40, 1],
  ],
  aircraft: [
    ['N310KS', 1, 'Cessna 310', 'KSAA', '', 1],
    ['N402KS', 1, 'Cessna 402', 'KSAA', '', 1],
  ],
}

function row(tail: string, lat: number, lon: number, seenMs: number): FleetTuple {
  return [tail, lat, lon, 0, 0, null, 'g', Math.round(seenMs / 1000), null, null, null, 'C310']
}

/** A store on a hand-cranked clock, with a feed that records what it was asked. */
function rig() {
  let now = T0
  let visible = true
  let index: FinderIndex = buildFinderIndex(pack)
  const indexListeners = new Set<() => void>()
  const visListeners = new Set<() => void>()
  const timers: Array<{ id: number; at: number; fn: () => void }> = []
  let nextId = 1
  const calls: Array<AdsbFleetRequest | undefined> = []
  let reply: (req?: AdsbFleetRequest) => AdsbFleetResult | Promise<AdsbFleetResult> = () =>
    ok([row('N310KS', 32.85, -96.85, now - MIN)])

  function ok(fleet: FleetTuple[], over: Partial<AdsbFleetResult> = {}): AdsbFleetResult {
    return {
      fleet,
      asOf: new Date(now).toISOString(),
      usage: {
        provider: 'adsblol',
        attribution: 'Aircraft positions: adsb.lol contributors (ODbL)',
        used24h: 138 + calls.length,
        budget: 450,
        feedRemaining: null,
        feedLimit: null,
        blockedUntil: null,
        lastSweepAt: null,
        sweepIntervalS: 300,
      },
      provider: 'adsblol',
      attribution: 'Aircraft positions: adsb.lol contributors (ODbL)',
      sample: false,
      error: null,
      ...over,
    }
  }

  const deps: LiveFleetDeps = {
    fetchFleet: async (req) => {
      calls.push(req)
      return reply(req)
    },
    getIndex: () => index,
    subscribeIndex: (fn) => {
      indexListeners.add(fn)
      return () => indexListeners.delete(fn)
    },
    now: () => now,
    setTimer: (fn, ms) => {
      const id = nextId++
      timers.push({ id, at: now + ms, fn })
      return id
    },
    clearTimer: (h) => {
      const i = timers.findIndex((t) => t.id === h)
      if (i >= 0) timers.splice(i, 1)
    },
    isVisible: () => visible,
    onVisibility: (fn) => {
      visListeners.add(fn)
      return () => visListeners.delete(fn)
    },
  }
  const store = createLiveFleetStore(deps)

  /** Let pending promises settle. */
  const settle = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  }
  /** Move the clock, firing timers that come due. */
  const advance = async (ms: number) => {
    const end = now + ms
    for (;;) {
      const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      timers.splice(timers.indexOf(due), 1)
      now = due.at
      due.fn()
      await settle()
    }
    now = end
    await settle()
  }

  return {
    store,
    calls,
    timers,
    ok,
    settle,
    advance,
    now: () => now,
    setReply: (fn: typeof reply) => {
      reply = fn
    },
    setVisible: (v: boolean) => {
      visible = v
      for (const l of Array.from(visListeners)) l()
    },
    swapIndex: () => {
      index = buildFinderIndex(pack, { KSAA: { weCallThem: 'Kansas Air' } })
      for (const l of Array.from(indexListeners)) l()
    },
    indexListeners,
    visListeners,
  }
}

describe('one shared picture', () => {
  it('asks for nothing until a screen is using it', async () => {
    const r = rig()
    await r.advance(30 * MIN)
    expect(r.calls).toHaveLength(0)
    expect(r.store.getSnapshot().aircraft).toEqual([])
  })

  it('ten screens share one request', async () => {
    const r = rig()
    const offs = Array.from({ length: 10 }, () => r.store.subscribe(() => {}))
    await r.settle()
    expect(r.calls).toHaveLength(1)
    expect(r.calls[0]).toBeUndefined() // the whole picture, no fresh look
    expect(r.store.subscriberCount()).toBe(10)
    const snap = r.store.getSnapshot()
    expect(snap.aircraft.map((a) => a.tail)).toEqual(['N310KS'])
    expect(snap.aircraft[0]!.operatorName).toBe('Kansas Air Freight Inc')
    expect(snap.attribution).toBe('Aircraft positions: adsb.lol contributors (ODbL)')
    expect(snap.asOf).toBe(new Date(T0).toISOString())
    expect(snap.usage?.budget).toBe(450)
    expect(snap.sample).toBe(false)
    expect(snap.loading).toBe(false)
    for (const off of offs) off()
  })

  it('tells its screens when the picture arrives', async () => {
    const r = rig()
    let pings = 0
    r.store.subscribe(() => pings++)
    expect(r.store.getSnapshot().loading).toBe(true)
    await r.settle()
    expect(pings).toBeGreaterThanOrEqual(2) // loading, then loaded
    expect(r.store.getSnapshot().loading).toBe(false)
  })

  it('hands back the very same snapshot until something changes', async () => {
    const r = rig()
    r.store.subscribe(() => {})
    await r.settle()
    const a = r.store.getSnapshot()
    expect(r.store.getSnapshot()).toBe(a)
    expect(r.store.getSnapshot()).toBe(a)
  })
})

describe('how often it asks', () => {
  it('at most every five minutes while a screen is open', async () => {
    const r = rig()
    r.store.subscribe(() => {})
    await r.settle()
    await r.advance(4 * MIN + 59_000)
    expect(r.calls).toHaveLength(1)
    await r.advance(2000)
    expect(r.calls).toHaveLength(2)
    await r.advance(60 * MIN)
    // One hour more = twelve more, not hundreds.
    expect(r.calls).toHaveLength(14)
  })

  it('asking again by hand inside five minutes does nothing', async () => {
    const r = rig()
    r.store.subscribe(() => {})
    await r.settle()
    await r.store.refresh()
    await r.store.refresh()
    expect(r.calls).toHaveLength(1)
  })

  it('stops when the last screen closes', async () => {
    const r = rig()
    const off1 = r.store.subscribe(() => {})
    const off2 = r.store.subscribe(() => {})
    await r.settle()
    off1()
    await r.advance(6 * MIN)
    expect(r.calls).toHaveLength(2) // still one screen open
    off2()
    expect(r.timers).toHaveLength(0)
    expect(r.visListeners.size).toBe(0)
    expect(r.indexListeners.size).toBe(0)
    await r.advance(60 * MIN)
    expect(r.calls).toHaveLength(2)
  })

  it('reopening soon after reuses the picture; reopening later asks afresh', async () => {
    const r = rig()
    const off = r.store.subscribe(() => {})
    await r.settle()
    off()
    await r.advance(2 * MIN)
    const off2 = r.store.subscribe(() => {})
    await r.settle()
    expect(r.calls).toHaveLength(1)
    expect(r.store.getSnapshot().aircraft).toHaveLength(1)
    off2()
    await r.advance(10 * MIN)
    r.store.subscribe(() => {})
    await r.settle()
    expect(r.calls).toHaveLength(2)
  })

  it('does nothing while the tab is hidden, and catches up when it is shown', async () => {
    const r = rig()
    r.store.subscribe(() => {})
    await r.settle()
    r.setVisible(false)
    await r.advance(30 * MIN)
    expect(r.calls).toHaveLength(1)
    r.setVisible(true)
    await r.settle()
    expect(r.calls).toHaveLength(2)
    // Shown again a moment later: the picture is fresh, nothing is asked.
    r.setVisible(false)
    r.setVisible(true)
    await r.settle()
    expect(r.calls).toHaveLength(2)
  })

  it('a screen opened in a hidden tab waits until the tab is shown', async () => {
    const r = rig()
    r.setVisible(false)
    r.store.subscribe(() => {})
    await r.settle()
    expect(r.calls).toHaveLength(0)
    r.setVisible(true)
    await r.settle()
    expect(r.calls).toHaveLength(1)
  })
})

describe('when the feed has nothing to give', () => {
  it('keeps the last good picture and says why there is nothing newer', async () => {
    const r = rig()
    r.store.subscribe(() => {})
    await r.settle()
    r.setReply(() => r.ok([], { error: 'Live positions could not be loaded.' }))
    await r.advance(5 * MIN)
    const snap = r.store.getSnapshot()
    expect(snap.error).toBe('Live positions could not be loaded.')
    expect(snap.aircraft).toHaveLength(1)
    // And it does not hammer: the next try is five minutes on.
    await r.advance(4 * MIN)
    expect(r.calls).toHaveLength(2)
    r.setReply(() => r.ok([row('N402KS', 33, -97, r.now())]))
    await r.advance(MIN)
    expect(r.store.getSnapshot().error).toBeNull()
    expect(r.store.getSnapshot().aircraft.map((a) => a.tail)).toEqual(['N402KS'])
  })

  it('a request that blows up is treated the same way', async () => {
    const r = rig()
    r.setReply(() => Promise.reject(new Error('offline')))
    r.store.subscribe(() => {})
    await r.settle()
    const snap = r.store.getSnapshot()
    expect(snap.error).toBe('Live positions could not be loaded.')
    expect(snap.loading).toBe(false)
    expect(snap.aircraft).toEqual([])
  })

  it('no live source at all: empty, no credit line, no error', async () => {
    const r = rig()
    r.setReply(() => ({
      fleet: [],
      asOf: null,
      usage: null,
      provider: null,
      attribution: null,
      sample: false,
      error: null,
    }))
    r.store.subscribe(() => {})
    await r.settle()
    expect(r.store.getSnapshot()).toMatchObject({
      aircraft: [],
      asOf: null,
      attribution: null,
      error: null,
      sample: false,
    })
  })

  it('passes the "sample data" flag through', async () => {
    const r = rig()
    r.setReply(() => r.ok([row('N310KS', 32.85, -96.85, r.now())], { sample: true }))
    r.store.subscribe(() => {})
    await r.settle()
    expect(r.store.getSnapshot().sample).toBe(true)
  })
})

describe('a fresh look around the pickup', () => {
  it('is one request per spot, and fresher rows win', async () => {
    const r = rig()
    r.store.subscribe(() => {})
    await r.settle()
    r.setReply((req) =>
      req?.center
        ? r.ok([row('N310KS', 32.9, -96.9, r.now()), row('N402KS', 33.1, -96.7, r.now())])
        : r.ok([row('N310KS', 32.85, -96.85, r.now() - MIN)]),
    )
    await r.store.lookNear({ lat: 32.8448, lon: -96.8477 })
    expect(r.calls).toHaveLength(2)
    expect(r.calls[1]).toEqual({
      center: { lat: 32.8448, lon: -96.8477 },
      radiusNm: 250,
      refresh: true,
    })
    const snap = r.store.getSnapshot()
    expect(snap.aircraft.map((a) => a.tail)).toEqual(['N310KS', 'N402KS'])
    expect(snap.aircraft[0]!.lat).toBe(32.9)

    // Same airport again, and a pickup a mile away: no new request.
    await r.store.lookNear({ lat: 32.8448, lon: -96.8477 })
    await r.store.lookNear({ lat: 32.846, lon: -96.849 })
    expect(r.calls).toHaveLength(2)
    // A different airport is a new look.
    await r.store.lookNear({ lat: 40.9161, lon: -81.4422 })
    expect(r.calls).toHaveLength(3)
    // The same spot again once five minutes have gone by.
    await r.advance(5 * MIN + 1000)
    const before = r.calls.length
    await r.store.lookNear({ lat: 32.8448, lon: -96.8477 })
    expect(r.calls.length).toBe(before + 1)
  })

  it('an older row from the look does not replace a newer one', async () => {
    const r = rig()
    r.store.subscribe(() => {})
    await r.settle()
    r.setReply(() => r.ok([row('N310KS', 10, 10, r.now() - 30 * MIN)]))
    await r.store.lookNear({ lat: 32.8448, lon: -96.8477 })
    expect(r.store.getSnapshot().aircraft[0]!.lat).toBe(32.85)
  })

  it('a refused look leaves the picture alone', async () => {
    const r = rig()
    r.store.subscribe(() => {})
    await r.settle()
    r.setReply(() => r.ok([], { error: 'nope' }))
    await r.store.lookNear({ lat: 32.8448, lon: -96.8477 })
    const snap = r.store.getSnapshot()
    expect(snap.error).toBeNull()
    expect(snap.aircraft).toHaveLength(1)
  })

  it('is not taken when no screen is open or the spot is nonsense', async () => {
    const r = rig()
    await r.store.lookNear({ lat: 32.8448, lon: -96.8477 })
    expect(r.calls).toHaveLength(0)
    r.store.subscribe(() => {})
    await r.settle()
    await r.store.lookNear({ lat: Number.NaN, lon: 0 })
    expect(r.calls).toHaveLength(1)
  })
})

describe('the directory changing underneath', () => {
  it('re-joins the same positions and tells its screens', async () => {
    const r = rig()
    let pings = 0
    r.store.subscribe(() => pings++)
    await r.settle()
    const before = r.store.getSnapshot()
    pings = 0
    r.swapIndex()
    expect(pings).toBe(1)
    const after = r.store.getSnapshot()
    expect(after).not.toBe(before)
    expect(after.aircraft[0]!.operatorName).toBe('Kansas Air')
    expect(r.calls).toHaveLength(1) // no new request for a relabel
  })
})

describe('the refresh floor', () => {
  it('is five minutes', () => {
    expect(LIVE_FLEET_REFRESH_MS).toBe(300_000)
  })
})
