/**
 * Live fleet store — where the directory's aircraft were last seen.
 *
 * One shared fetch however many screens use it. While at least one component
 * is subscribed and the tab is visible it refreshes at most every 5 minutes
 * (the server sweeps the feed about that often — asking sooner only repeats
 * the same answer and spends the daily allowance). With nobody subscribed, or
 * the tab hidden, it does nothing.
 *
 * A position says where an aircraft was seen. It never says the aircraft is
 * available — screens that show these must say so, and must show the feed's
 * credit line (`attribution`).
 *
 * Internal only: operator names and tails. Nothing here is shown to a client.
 */

import { useEffect, useSyncExternalStore } from 'react'
import {
  createAdsbAdapter,
  type AdsbFleetRequest,
  type AdsbFleetResult,
  type FeedUsage,
} from '@/adapters/adsb'
import type { FleetTuple } from '@/domain/adsbFeed'
import { joinLiveFleet, type LiveAircraft } from '@/domain/liveFleet'
import type { FinderIndex } from '@/domain/operatorDirectory'
import { getFinderIndex, subscribeOperatorFinder } from '@/lib/operatorFinderStore'

/** Never refresh the whole picture more often than this. */
export const LIVE_FLEET_REFRESH_MS = 5 * 60_000
/** A fresh look around one pickup: this radius, and not again for the same spot inside this long. */
export const NEAR_LOOK_RADIUS_NM = 250
export const NEAR_LOOK_REPEAT_MS = 5 * 60_000
/** Wait for the pickup to stop changing before spending a request on it. */
const NEAR_LOOK_SETTLE_MS = 1500

export type LiveFleetSnapshot = {
  /** Directory aircraft seen in the last day, joined to their operators. */
  aircraft: LiveAircraft[]
  /** When the server put the picture together (ISO), null before the first reply. */
  asOf: string | null
  /** Requests used against the daily allowance — show to staff only. */
  usage: FeedUsage | null
  /** Credit line that must be shown wherever these positions are. */
  attribution: string | null
  loading: boolean
  /** Plain reason when there is no picture; the last good picture stays. */
  error: string | null
  /** True when this is the bundled sample, not a live feed: label it "Sample data". */
  sample: boolean
}

export type LiveFleetDeps = {
  fetchFleet: (req?: AdsbFleetRequest) => Promise<AdsbFleetResult>
  getIndex: () => FinderIndex
  subscribeIndex: (fn: () => void) => () => void
  now: () => number
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
  isVisible: () => boolean
  onVisibility: (fn: () => void) => () => void
}

export type LiveFleetStore = {
  subscribe: (fn: () => void) => () => void
  getSnapshot: () => LiveFleetSnapshot
  /** One fresh look around a pickup (at most once per spot every few minutes). */
  lookNear: (center: { lat: number; lon: number }) => Promise<void>
  /** Ask again now, if the 5-minute floor allows. */
  refresh: () => Promise<void>
  subscriberCount: () => number
}

const EMPTY: LiveFleetSnapshot = {
  aircraft: [],
  asOf: null,
  usage: null,
  attribution: null,
  loading: false,
  error: null,
  sample: false,
}

export function createLiveFleetStore(deps: LiveFleetDeps): LiveFleetStore {
  const listeners = new Set<() => void>()
  let tuples: FleetTuple[] = []
  let asOf: string | null = null
  let usage: FeedUsage | null = null
  let attribution: string | null = null
  let sample = false
  let error: string | null = null
  let loading = false

  let lastFetchAt: number | null = null
  let inFlight: Promise<void> | null = null
  let timer: unknown = null
  let offVisibility: (() => void) | null = null
  let offIndex: (() => void) | null = null
  const nearLooks = new Map<string, number>()

  let snapshot: LiveFleetSnapshot = EMPTY
  let joinedFor: { tuples: FleetTuple[]; index: FinderIndex } | null = null
  let dirty = false

  function emit(): void {
    dirty = true
    for (const l of listeners) l()
  }

  function getSnapshot(): LiveFleetSnapshot {
    const index = deps.getIndex()
    const rejoin = !joinedFor || joinedFor.tuples !== tuples || joinedFor.index !== index
    if (!rejoin && !dirty) return snapshot
    const aircraft = rejoin
      ? tuples.length
        ? joinLiveFleet(index, tuples, deps.now())
        : []
      : snapshot.aircraft
    joinedFor = { tuples, index }
    dirty = false
    snapshot = { aircraft, asOf, usage, attribution, loading, error, sample }
    return snapshot
  }

  function take(res: AdsbFleetResult, merge: boolean): void {
    if (res.error) {
      // Keep the last good picture; say why there is nothing newer.
      error = res.error
      if (res.usage) usage = res.usage
      return
    }
    error = null
    if (merge) {
      const byTail = new Map<string, FleetTuple>()
      for (const t of tuples) byTail.set(t[0], t)
      for (const t of res.fleet) {
        const prev = byTail.get(t[0])
        if (!prev || t[7] >= prev[7]) byTail.set(t[0], t)
      }
      tuples = [...byTail.values()]
    } else {
      tuples = res.fleet
      asOf = res.asOf
      sample = res.sample
    }
    if (res.usage) usage = res.usage
    if (res.attribution) attribution = res.attribution
    if (!merge && !res.attribution && !res.fleet.length) attribution = null
  }

  function clear(): void {
    if (timer != null) deps.clearTimer(timer)
    timer = null
  }

  function schedule(): void {
    clear()
    if (!listeners.size || !deps.isVisible()) return
    const due = (lastFetchAt ?? 0) + LIVE_FLEET_REFRESH_MS - deps.now()
    timer = deps.setTimer(() => {
      timer = null
      void ensureFresh()
    }, Math.max(1000, due))
  }

  function fetchAll(): Promise<void> {
    if (inFlight) return inFlight
    lastFetchAt = deps.now()
    loading = true
    emit()
    inFlight = deps
      .fetchFleet()
      .then((res) => take(res, false))
      .catch(() => {
        error = 'Live positions could not be loaded.'
      })
      .finally(() => {
        loading = false
        inFlight = null
        emit()
        schedule()
      })
    return inFlight
  }

  /** Fetch when due; otherwise just make sure the next beat is booked. */
  function ensureFresh(): Promise<void> {
    if (!listeners.size || !deps.isVisible()) {
      clear()
      return Promise.resolve()
    }
    if (inFlight) return inFlight
    const stale = lastFetchAt == null || deps.now() - lastFetchAt >= LIVE_FLEET_REFRESH_MS
    if (stale) return fetchAll()
    schedule()
    return Promise.resolve()
  }

  function start(): void {
    offVisibility = deps.onVisibility(() => {
      if (deps.isVisible()) void ensureFresh()
      else clear()
    })
    offIndex = deps.subscribeIndex(() => {
      // Operators relabelled or retired: the join changes, the positions do not.
      if (tuples.length) emit()
    })
    void ensureFresh()
  }

  function stop(): void {
    clear()
    offVisibility?.()
    offVisibility = null
    offIndex?.()
    offIndex = null
  }

  function subscribe(fn: () => void): () => void {
    listeners.add(fn)
    if (listeners.size === 1) start()
    return () => {
      if (!listeners.delete(fn)) return
      if (listeners.size === 0) stop()
    }
  }

  async function lookNear(center: { lat: number; lon: number }): Promise<void> {
    if (!Number.isFinite(center.lat) || !Number.isFinite(center.lon)) return
    if (!listeners.size || !deps.isVisible()) return
    // About 6 NM cells: two pickups at the same airport are one look.
    const key = `${center.lat.toFixed(1)}:${center.lon.toFixed(1)}`
    const last = nearLooks.get(key)
    const now = deps.now()
    if (last != null && now - last < NEAR_LOOK_REPEAT_MS) return
    nearLooks.set(key, now)
    try {
      const res = await deps.fetchFleet({
        center: { lat: center.lat, lon: center.lon },
        radiusNm: NEAR_LOOK_RADIUS_NM,
        refresh: true,
      })
      // A refused look changes nothing: the wider picture is still good.
      if (res.error) {
        if (res.usage) {
          usage = res.usage
          emit()
        }
        return
      }
      take(res, true)
      emit()
    } catch {
      /* the wider picture is still good */
    }
  }

  return {
    subscribe,
    getSnapshot,
    lookNear,
    refresh: ensureFresh,
    subscriberCount: () => listeners.size,
  }
}

// ---------------------------------------------------------------------------
// The app's one store
// ---------------------------------------------------------------------------

let shared: LiveFleetStore | null = null

function browserDeps(): LiveFleetDeps {
  const hasDoc = typeof document !== 'undefined'
  return {
    fetchFleet: (req) => createAdsbAdapter().fleet(req),
    getIndex: getFinderIndex,
    subscribeIndex: subscribeOperatorFinder,
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    isVisible: () => !hasDoc || document.visibilityState !== 'hidden',
    onVisibility: (fn) => {
      if (!hasDoc) return () => {}
      document.addEventListener('visibilitychange', fn)
      return () => document.removeEventListener('visibilitychange', fn)
    },
  }
}

export function liveFleetStore(): LiveFleetStore {
  if (!shared) shared = createLiveFleetStore(browserDeps())
  return shared
}

const noSubscribe = () => () => {}
const emptySnapshot = () => EMPTY

export type UseLiveFleetOpts = {
  /** false = do not fetch or keep the picture warm (default true). */
  enabled?: boolean
  /**
   * The pickup. When set, one fresh look is taken around it each time it
   * changes, so aircraft near the trip are as current as the feed allows.
   */
  near?: { lat: number; lon: number } | null
}

/**
 * Where the directory's aircraft were last seen. Any number of components can
 * call this; they share one fetch.
 *
 *   const { aircraft, asOf, usage, attribution, loading, error, sample } = useLiveFleet()
 *
 * Show `attribution` wherever a position from `aircraft` is on screen, label
 * the screen "Sample data" when `sample` is true, and show `usage` to staff only.
 */
export function useLiveFleet(opts?: UseLiveFleetOpts): LiveFleetSnapshot {
  const enabled = opts?.enabled !== false
  const store = liveFleetStore()
  const snap = useSyncExternalStore(
    enabled ? store.subscribe : noSubscribe,
    enabled ? store.getSnapshot : emptySnapshot,
    emptySnapshot,
  )

  const nearLat = opts?.near?.lat ?? null
  const nearLon = opts?.near?.lon ?? null
  useEffect(() => {
    if (!enabled || nearLat == null || nearLon == null) return
    const id = setTimeout(() => {
      void store.lookNear({ lat: nearLat, lon: nearLon })
    }, NEAR_LOOK_SETTLE_MS)
    return () => clearTimeout(id)
  }, [enabled, nearLat, nearLon, store])

  return snap
}

/** Tests only: drop the shared store so the next use builds a fresh one. */
export function __resetLiveFleetStoreForTests(): void {
  shared = null
}
