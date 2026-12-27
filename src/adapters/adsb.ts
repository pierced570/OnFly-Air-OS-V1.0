/**
 * Aircraft-tracking adapter — mock or live via edge `adsb-positions`.
 *
 * Live, the server answers from the free open-data feed (adsb.lol, ODbL) unless
 * a paid provider is named outright in its secrets. Feed positions arrive with
 * `source: 'adsblol'` and a `feed` facts block; wherever one is shown, show
 * `FEED_ATTRIBUTION` next to it.
 *
 * The mock invents nothing: no position by default. With the sample switch on
 * (`localStorage['onfly.adsb.sample'] = '1'`) `fleet()` returns one recorded
 * feed reply, flagged `sample: true` so screens can label it "Sample data".
 * Secrets stay on the edge — never VITE_*.
 */

import { adapterMode } from '@/adapters/types'
import { isSupabaseConfigured, supabase } from '@/lib/supabase'
import sampleFeed from '@/fixtures/adsb_feed_sample.json'
import {
  FEED_ATTRIBUTION,
  FEED_SOURCE,
  feedDistanceNm,
  type FeedFacts,
  type FeedResponseRaw,
  type FleetTuple,
} from '@/domain/adsbFeed'
import { sampleFeedUsage, sampleFleetTuples } from '@/domain/adsbFeedSample'
import type { FeedUsage } from '@/domain/adsbFeedService'
import {
  mockTailFlightSnapshots,
  type TailFlightSnapshot,
} from '@/domain/tailFlightActivity'

export type { FeedUsage } from '@/domain/adsbFeedService'

/** Browser switch that turns the mock's sample fleet on (`'1'`). */
export const ADSB_SAMPLE_FLAG = 'onfly.adsb.sample'

export function isAdsbSampleOn(): boolean {
  try {
    return (
      typeof localStorage !== 'undefined' &&
      localStorage.getItem(ADSB_SAMPLE_FLAG) === '1'
    )
  } catch {
    return false
  }
}

export type AdsbPosition = {
  tail: string
  lat: number
  lon: number
  alt: number
  gs: number
  seenAt: string
  laddBlocked?: boolean
  /** Prefer FlightAware actual_off; may fall back to estimate — check takeoffIsActual. */
  lastTakeoffAt?: string | null
  /** Prefer FlightAware actual_on; may fall back to estimate — check landingIsActual. */
  lastLandingAt?: string | null
  /** True when lastTakeoffAt is AeroAPI actual_off (safe to commit to eta_chain). */
  takeoffIsActual?: boolean
  /** True when lastLandingAt is AeroAPI actual_on (safe to commit to eta_chain). */
  landingIsActual?: boolean
  originIcao?: string | null
  destinationIcao?: string | null
  phase?: 'airborne' | 'on_ground' | 'no_data'
  /** Recent / upcoming hops for this tail (FlightAware activity). */
  flights?: TailFlightSnapshot[]
  /**
   * Who supplied the position. `'adsblol'` = the free open-data feed: the
   * takeoff/landing flags above arrive false and are worked out in the app
   * from `feed` (see `resolveFeedPosition`), and `FEED_ATTRIBUTION` must be
   * shown with the position.
   */
  source?: string
  /** Free feed only: what was seen of the last takeoff and landing, and how closely. */
  feed?: FeedFacts
}

/** What to ask the fleet picture for. */
export type AdsbFleetRequest = {
  /** Narrow to aircraft last seen around this point. */
  center?: { lat: number; lon: number } | null
  radiusNm?: number | null
  /** Take one fresh look around `center` (the server limits how often). */
  refresh?: boolean
}

/** Last-seen positions of the aircraft in the operator directory. */
export type AdsbFleetResult = {
  fleet: FleetTuple[]
  /** When the server put the picture together. */
  asOf: string | null
  usage: FeedUsage | null
  provider: string | null
  /** Credit line to show with the positions (ODbL). */
  attribution: string | null
  /** True when these rows are the bundled sample, not a live feed. */
  sample: boolean
  /** Plain reason when there is no picture to show. */
  error: string | null
}

export type AdsbAlertResult = {
  ok: boolean
  tail: string
  enabled: boolean
  alertId?: string | null
  error?: string
}

export interface AdsbAdapter {
  /** Live or last-known positions for the given tails. */
  positions(
    tails: string[],
    opts?: {
      liveLock?: boolean
      originIcao?: string | null
      destIcao?: string | null
    },
  ): Promise<AdsbPosition[]>
  /** One-shot seed of last-known (cheap /flights/{ident} path when live). */
  seedLastKnown(tails: string[]): Promise<AdsbPosition[]>
  /** Register or remove movement alerts for a tail. */
  setMovementAlert(tail: string, enabled: boolean): Promise<AdsbAlertResult>
  /**
   * Where the directory's aircraft were last seen (free feed only). Tracking
   * says where an aircraft has been — never that it is available.
   */
  fleet(opts?: AdsbFleetRequest): Promise<AdsbFleetResult>
  /** Requests used against the daily allowance; null when there is no feed. */
  usage(): Promise<FeedUsage | null>
}

function emptyFleet(error: string | null = null): AdsbFleetResult {
  return {
    fleet: [],
    asOf: null,
    usage: null,
    provider: null,
    attribution: null,
    sample: false,
    error,
  }
}

/**
 * No live source. Positions and seeds return no_data — callers may fill from
 * the base airport. Alert toggles succeed locally with a mock alert id.
 * The fleet picture is empty unless the sample switch is on.
 */
export class MockAdsbAdapter implements AdsbAdapter {
  async positions(
    tails: string[],
    opts?: {
      liveLock?: boolean
      originIcao?: string | null
      destIcao?: string | null
    },
  ): Promise<AdsbPosition[]> {
    return tails.map((tail) => ({
      ...noData(tail),
      flights: mockTailFlightSnapshots({
        tail,
        originIcao: opts?.originIcao,
        destIcao: opts?.destIcao,
      }),
    }))
  }

  async seedLastKnown(tails: string[]): Promise<AdsbPosition[]> {
    return tails.map((tail) => noData(tail))
  }

  async setMovementAlert(
    tail: string,
    enabled: boolean,
  ): Promise<AdsbAlertResult> {
    return {
      ok: true,
      tail: tail.toUpperCase(),
      enabled,
      alertId: enabled ? `mock-${tail.toUpperCase()}` : null,
    }
  }

  async fleet(opts?: AdsbFleetRequest): Promise<AdsbFleetResult> {
    if (!isAdsbSampleOn()) return emptyFleet()
    const nowMs = Date.now()
    let fleet = sampleFleetTuples(sampleFeed as FeedResponseRaw, nowMs)
    const c = opts?.center
    if (c && Number.isFinite(c.lat) && Number.isFinite(c.lon)) {
      const radius = Math.max(10, Math.min(2500, opts?.radiusNm ?? 250))
      fleet = fleet.filter((t) => feedDistanceNm(c.lat, c.lon, t[1], t[2]) <= radius)
    }
    return {
      fleet,
      asOf: new Date(nowMs).toISOString(),
      usage: sampleFeedUsage(nowMs),
      provider: FEED_SOURCE,
      attribution: FEED_ATTRIBUTION,
      sample: true,
      error: null,
    }
  }

  async usage(): Promise<FeedUsage | null> {
    return isAdsbSampleOn() ? sampleFeedUsage(Date.now()) : null
  }
}

/**
 * Live via edge function. On provider failure, returns no_data (flag, don't exclude).
 */
export class EdgeAdsbAdapter implements AdsbAdapter {
  async positions(
    tails: string[],
    opts?: { liveLock?: boolean },
  ): Promise<AdsbPosition[]> {
    return invokePositions({
      action: 'positions',
      tails,
      liveLock: opts?.liveLock === true,
    })
  }

  async seedLastKnown(tails: string[]): Promise<AdsbPosition[]> {
    return invokePositions({ action: 'seed', tails })
  }

  async setMovementAlert(
    tail: string,
    enabled: boolean,
  ): Promise<AdsbAlertResult> {
    if (!supabase || !isSupabaseConfigured) {
      return {
        ok: false,
        tail: tail.toUpperCase(),
        enabled,
        error: 'Supabase not configured',
      }
    }
    const { data, error } = await supabase.functions.invoke('adsb-positions', {
      body: { action: enabled ? 'alert_set' : 'alert_clear', tail },
    })
    if (error) {
      return {
        ok: false,
        tail: tail.toUpperCase(),
        enabled,
        error: error.message,
      }
    }
    const body = data as AdsbAlertResult & { error?: string } | null
    if (body?.error && !body.ok) {
      return {
        ok: false,
        tail: tail.toUpperCase(),
        enabled,
        error: body.error,
      }
    }
    return {
      ok: Boolean(body?.ok ?? true),
      tail: (body?.tail ?? tail).toUpperCase(),
      enabled,
      alertId: body?.alertId ?? null,
      error: body?.error,
    }
  }

  async fleet(opts?: AdsbFleetRequest): Promise<AdsbFleetResult> {
    if (!supabase || !isSupabaseConfigured) {
      return emptyFleet('Live positions need the database connection.')
    }
    const c = opts?.center
    const center =
      c && Number.isFinite(c.lat) && Number.isFinite(c.lon)
        ? { lat: c.lat, lon: c.lon }
        : null
    const { data, error } = await supabase.functions.invoke('adsb-positions', {
      body: {
        action: 'fleet',
        center,
        radiusNm: opts?.radiusNm ?? null,
        refresh: opts?.refresh === true,
      },
    })
    if (error) {
      console.warn('[Adsb] fleet edge error', error.message)
      return emptyFleet('Live positions could not be loaded.')
    }
    const res = data as FleetReply | null
    if (res?.provider) lastProvider = res.provider
    if (res?.error) {
      console.warn('[Adsb] fleet', res.error)
      return emptyFleet('Live positions could not be loaded.')
    }
    if (res?.unsupported) {
      return {
        ...emptyFleet('The tracking provider in use has no fleet picture.'),
        provider: res.provider ?? null,
      }
    }
    return {
      fleet: (res?.fleet ?? []).filter(isFleetTuple),
      asOf: typeof res?.asOf === 'string' ? res.asOf : null,
      usage: isFeedUsage(res?.usage) ? res.usage : null,
      provider: res?.provider ?? null,
      attribution:
        res?.attribution ??
        (res?.provider === FEED_SOURCE ? FEED_ATTRIBUTION : null),
      sample: false,
      error: null,
    }
  }

  async usage(): Promise<FeedUsage | null> {
    if (!supabase || !isSupabaseConfigured) return null
    const { data, error } = await supabase.functions.invoke('adsb-positions', {
      body: { action: 'usage' },
    })
    if (error) {
      console.warn('[Adsb] usage edge error', error.message)
      return null
    }
    return isFeedUsage(data) ? data : null
  }
}

type FleetReply = {
  fleet?: unknown[]
  asOf?: string
  usage?: unknown
  provider?: string
  attribution?: string
  unsupported?: boolean
  error?: string
}

/** A fleet row must at least carry a tail, a position and a time to be drawn. */
function isFleetTuple(row: unknown): row is FleetTuple {
  if (!Array.isArray(row) || row.length < 8) return false
  return (
    typeof row[0] === 'string' &&
    row[0].length > 0 &&
    Number.isFinite(row[1]) &&
    Number.isFinite(row[2]) &&
    Number.isFinite(row[7])
  )
}

function isFeedUsage(v: unknown): v is FeedUsage {
  if (!v || typeof v !== 'object') return false
  const u = v as Partial<FeedUsage>
  return Number.isFinite(u.used24h) && Number.isFinite(u.budget)
}

/** Provider named in the server's last reply (`adsblol`, `flightaware`, `adsbx`). */
let lastProvider: string | null = null

/** Which tracking source the server last answered from; null before any reply. */
export function lastAdsbProvider(): string | null {
  return lastProvider
}

async function invokePositions(body: {
  action: 'positions' | 'seed'
  tails: string[]
  liveLock?: boolean
}): Promise<AdsbPosition[]> {
  const tails = body.tails.map((t) => t.toUpperCase())
  if (!tails.length) return []
  if (!supabase || !isSupabaseConfigured) {
    console.warn('[Adsb] real mode needs Supabase — returning no_data')
    return tails.map((tail) => noData(tail))
  }
  const { data, error } = await supabase.functions.invoke('adsb-positions', {
    body,
  })
  if (error) {
    console.warn('[Adsb] edge error', error.message)
    return tails.map((tail) => noData(tail))
  }
  const res = data as {
    positions?: AdsbPosition[]
    error?: string
    provider?: string
  } | null
  if (res?.provider) lastProvider = res.provider
  if (res?.error) {
    console.warn('[Adsb]', res.error)
    return tails.map((tail) => noData(tail))
  }
  // Feed replies carry `source` and `feed`; they are passed through untouched.
  const byTail = new Map(
    (res?.positions ?? []).map((p) => [p.tail.toUpperCase(), p]),
  )
  return tails.map((tail) => byTail.get(tail) ?? noData(tail))
}

function noData(tail: string): AdsbPosition {
  return {
    tail,
    lat: 0,
    lon: 0,
    alt: 0,
    gs: 0,
    seenAt: new Date(0).toISOString(),
    // Mock: no fix yet — not a LADD block (portal still uses ETA-inferred track).
    laddBlocked: false,
    lastTakeoffAt: null,
    lastLandingAt: null,
    takeoffIsActual: false,
    landingIsActual: false,
    originIcao: null,
    destinationIcao: null,
    phase: 'no_data',
  }
}

export function createAdsbAdapter(): AdsbAdapter {
  const mode = adapterMode('VITE_ADSB_ADAPTER', 'mock')
  if (mode === 'real') return new EdgeAdsbAdapter()
  return new MockAdsbAdapter()
}

export function isRealAdsbEnabled(): boolean {
  return adapterMode('VITE_ADSB_ADAPTER', 'mock') === 'real'
}

/** @deprecated alias — RapidAPI path retired in favor of EdgeAdsbAdapter */
export const RapidApiAdsbAdapter = EdgeAdsbAdapter
