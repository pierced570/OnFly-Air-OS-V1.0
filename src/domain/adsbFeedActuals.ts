/**
 * Free-feed facts → this trip's own takeoff and landing.
 *
 * The free feed knows where an aircraft is, not where it is going: there is no
 * flight plan, so its positions arrive with no origin, no destination and the
 * takeoff/landing flags switched off. Only the app knows the trip's airports.
 * This file decides, from WHERE the last takeoff and landing happened and HOW
 * CLOSELY they were watched, whether they are the trip's own — so the flight
 * that brings the aircraft to the pickup is never taken for the live leg.
 *
 * The answer is written into the same fields a flight-plan provider fills
 * (`originIcao`, `destinationIcao`, `takeoffIsActual`, `landingIsActual`), so
 * everything downstream reads one shape. Positions without a `feed` block are
 * returned untouched.
 *
 * Pure TypeScript.
 */

import type { AdsbPosition } from '@/adapters/adsb'
import { lookupAirport } from '@/domain/airports'
import { haversineNm } from '@/domain/geo'

/** A takeoff or landing this close to a trip airport happened at that airport. */
export const FEED_AIRPORT_MATCH_NM = 8
/** A landing nobody saw (the aircraft went quiet low and slow) must be closer. */
export const FEED_INFERRED_LANDING_NM = 6
/** A time is good enough to log only when we were not looking for at most this long. */
export const FEED_ACTUAL_MAX_GAP_S = 10 * 60
/** Older than this, a takeoff or landing is some earlier day's flying. */
export const FEED_FACT_MAX_AGE_H = 12
/** Past the pickup-to-destination distance by more than this, it is going elsewhere. */
const AWAY_MIN_NM = 25
const AWAY_SHARE = 0.15

export type FeedAirportLookup = (code: string) => { lat: number; lon: number } | null

export type FeedResolveOpts = {
  /** Pickup airport of the live leg. */
  airFromIcao?: string | null
  /** Destination airport of the live leg. */
  airToIcao?: string | null
  nowIso?: string
  /**
   * True while the trip itself still shows the aircraft on its way to the
   * pickup (positioning not finished, no wheels-up logged). A landing at the
   * destination whose takeoff nobody saw is then NOT assumed to have come from
   * the pickup — it may be the aircraft arriving at its own base first.
   */
  positioningPending?: boolean
  /** Airport coordinates; defaults to the app's airport catalog. */
  lookup?: FeedAirportLookup
}

type Side = 'from' | 'to'
type Point = { lat: number; lon: number }
type Fact = {
  at: string
  atMs: number
  lat: number | null
  lon: number | null
  gapS: number | null
  /** Inside the look-back window. */
  fresh: boolean
}

const defaultLookup: FeedAirportLookup = (code) => {
  const a = lookupAirport(code)
  return a ? { lat: a.lat, lon: a.lon } : null
}

function fin(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function code(raw: string | null | undefined): string | null {
  const c = (raw ?? '').trim().toUpperCase()
  return c || null
}

function toFact(
  at: string | null | undefined,
  lat: unknown,
  lon: unknown,
  gapS: unknown,
  nowMs: number,
): Fact | null {
  if (!at) return null
  const atMs = Date.parse(at)
  if (!Number.isFinite(atMs)) return null
  return {
    at,
    atMs,
    lat: fin(lat),
    lon: fin(lon),
    gapS: fin(gapS),
    fresh: nowMs - atMs <= FEED_FACT_MAX_AGE_H * 3600_000,
  }
}

function watchedClosely(f: Fact): boolean {
  return f.gapS != null && f.gapS <= FEED_ACTUAL_MAX_GAP_S
}

/** Which trip airport a point is at, if either. The nearer one wins. */
function sideOf(
  lat: number | null,
  lon: number | null,
  from: Point | null,
  to: Point | null,
  maxNm: number,
): Side | null {
  if (lat == null || lon == null) return null
  const dFrom = from ? haversineNm(lat, lon, from.lat, from.lon) : Infinity
  const dTo = to ? haversineNm(lat, lon, to.lat, to.lon) : Infinity
  if (dFrom > maxNm && dTo > maxNm) return null
  return dFrom <= dTo ? 'from' : 'to'
}

/** Further from the destination than the whole leg is long: not flying this leg. */
function headedAway(adsb: AdsbPosition, from: Point | null, to: Point | null): boolean {
  if (!from || !to) return false
  if (adsb.lat === 0 && adsb.lon === 0) return false
  const leg = haversineNm(from.lat, from.lon, to.lat, to.lon)
  const left = haversineNm(adsb.lat, adsb.lon, to.lat, to.lon)
  return left > leg + Math.max(AWAY_MIN_NM, leg * AWAY_SHARE)
}

/**
 * Work out, for one trip, what a free-feed position's takeoff and landing mean.
 *
 * Rules:
 *  - a takeoff or landing counts for a trip airport only within 8 NM of it; a
 *    landing nobody saw ("probably landed") only within 6 NM;
 *  - a time is "actual" (safe to log on the trip) only when it happened at a
 *    trip airport — a takeoff at the pickup, a landing at either — AND we were
 *    not looking for 10 minutes at most;
 *  - a landing older than the takeoff is an earlier flight and is dropped;
 *  - nothing older than 12 hours is used;
 *  - in the air after a takeoff from the pickup, it is taken to be on its way to
 *    the destination — unless it was last seen flying away from it;
 *  - a landing at the destination whose takeoff nobody saw is taken to have come
 *    from the pickup, unless the takeoff is known to have been somewhere else or
 *    the trip still shows the aircraft on its way to the pickup.
 */
export function resolveFeedPosition<T extends AdsbPosition | null | undefined>(
  adsb: T,
  opts: FeedResolveOpts = {},
): T {
  if (!adsb || !adsb.feed) return adsb
  const f = adsb.feed
  const lookup = opts.lookup ?? defaultLookup
  const parsedNow = opts.nowIso ? Date.parse(opts.nowIso) : NaN
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now()

  const fromCode = code(opts.airFromIcao)
  const toCode = code(opts.airToIcao)
  const from = fromCode ? lookup(fromCode) : null
  const to = toCode ? lookup(toCode) : null
  const codeOf = (s: Side | null) => (s === 'from' ? fromCode : s === 'to' ? toCode : null)

  const airborne = adsb.phase === 'airborne'
  const off = toFact(f.takeoffAt, f.takeoffLat, f.takeoffLon, f.takeoffGapS, nowMs)
  let on = toFact(f.landingAt, f.landingLat, f.landingLon, f.landingGapS, nowMs)
  // A landing before the takeoff ended an earlier flight; so did any landing
  // on record while the aircraft is back in the air, and anything from an
  // earlier day.
  if (on && off && on.atMs < off.atMs) on = null
  if (on && (!on.fresh || airborne)) on = null

  const offSide = off ? sideOf(off.lat, off.lon, from, to, FEED_AIRPORT_MATCH_NM) : null
  const onSide = on
    ? sideOf(
        on.lat,
        on.lon,
        from,
        to,
        f.landingInferred ? FEED_INFERRED_LANDING_NM : FEED_AIRPORT_MATCH_NM,
      )
    : null
  const offPlaceKnown = off != null && off.lat != null && off.lon != null

  let originIcao: string | null = null
  let destinationIcao: string | null = null
  let takeoffIsActual = false
  let landingIsActual = false

  if (on) {
    // A finished flight, from where it took off to where it came down.
    destinationIcao = codeOf(onSide)
    if (offPlaceKnown) originIcao = codeOf(offSide)
    else if (onSide === 'to' && !opts.positioningPending) originIcao = fromCode
    landingIsActual = onSide != null && watchedClosely(on)
    takeoffIsActual =
      off != null && off.fresh && offSide === 'from' && watchedClosely(off)
  } else if (off && off.fresh) {
    // Up, and not seen down since.
    originIcao = codeOf(offSide)
    if (offSide === 'from' && airborne && !headedAway(adsb, from, to)) {
      destinationIcao = toCode
    }
    takeoffIsActual = offSide === 'from' && watchedClosely(off)
  }

  if (!on && adsb.phase === 'on_ground') {
    // Sitting somewhere with no landing time we can use: say where, not when.
    const here = sideOf(adsb.lat, adsb.lon, from, to, FEED_AIRPORT_MATCH_NM)
    if (here) destinationIcao = codeOf(here)
  }

  return {
    ...adsb,
    originIcao,
    destinationIcao,
    lastTakeoffAt: off && off.fresh ? off.at : null,
    lastLandingAt: on ? on.at : null,
    takeoffIsActual,
    landingIsActual,
  }
}

/** True when a position came from the free feed (its facts need resolving). */
export function isFeedPosition(adsb: AdsbPosition | null | undefined): boolean {
  return Boolean(adsb?.feed)
}

type LegStamps = {
  type?: string | null
  duration_key?: string | null
  actual_start?: string | null
  actual_end?: string | null
}

/**
 * True while a trip's own record still has the aircraft on its way to the
 * pickup: there is a positioning leg with no arrival logged, and no wheels-up
 * on the live leg. Pass it to `resolveFeedPosition` as `positioningPending`.
 */
export function feedPositioningPending(chain: LegStamps[]): boolean {
  const position = chain.find(
    (l) => l.type === 'position' || l.duration_key === 'acft_ttp',
  )
  if (!position || position.actual_end) return false
  const air = chain.find((l) => l.type === 'air_leg')
  return !air?.actual_start
}
