/**
 * Map tracked takeoff & landing stamps onto the trip ETA chain.
 * Pure TS — no React / Supabase. Only high-confidence *actual* off/on times
 * become chain actuals (estimates stay display-only).
 *
 * Two kinds of position arrive here. A flight-plan provider names the flight's
 * origin and destination itself. The free feed does not: its facts (where and
 * when the last takeoff and landing happened, and how closely they were
 * watched) are first matched to this trip's airports by `resolveFeedPosition`,
 * so a positioning flight is never taken for the live leg.
 */

import type { AdsbPosition } from '@/adapters/adsb'
import { resolveFeedPosition } from '@/domain/adsbFeedActuals'
import type { ActualUpdate, ChainLeg } from '@/domain/etaChain'

/** On-ground at dest this long → portal Delivered + trip_transition. */
export const DEST_GROUND_DELIVERED_MIN = 10

export type AdsbActualProposal = {
  /** Wheels-down at origin before the live leg (e.g. landed KCAK). */
  originArrivalAt: string | null
  /** Wheels-up for the live leg. */
  takeoffAt: string | null
  /** Wheels-down at destination. */
  destLandingAt: string | null
  originIcao: string | null
  destIcao: string | null
  /** Actual air time minutes when takeoff + landing known. */
  airTimeMin: number | null
  /** Minutes on ground at dest since landing. */
  groundTimeDestMin: number | null
  /** True when proposal used ADS-B actual_off / actual_on (not estimates). */
  fromActuals: boolean
}

export function destDwellComplete(
  landingAt: string | null | undefined,
  nowIso: string,
  min = DEST_GROUND_DELIVERED_MIN,
): boolean {
  const dwell = minutesBetween(landingAt ?? null, nowIso)
  return dwell != null && dwell >= min
}

export function normalizeIcao(code: string | null | undefined): string {
  return (code ?? '').trim().toUpperCase()
}

/** Match KCAK ↔ CAK, etc. */
export function icaoMatch(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const x = normalizeIcao(a)
  const y = normalizeIcao(b)
  if (!x || !y) return false
  if (x === y) return true
  const sx = x.length === 4 && x.startsWith('K') ? x.slice(1) : x
  const sy = y.length === 4 && y.startsWith('K') ? y.slice(1) : y
  return sx.length >= 3 && sx === sy
}

function parseIso(iso: string | null | undefined): number | null {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : null
}

function minutesBetween(a: string | null, b: string | null): number | null {
  const x = parseIso(a)
  const y = parseIso(b)
  if (x == null || y == null) return null
  return Math.max(0, Math.round((y - x) / 60_000))
}

/**
 * Derive client-facing ADS-B actuals for an air leg origin→dest.
 * Requires takeoffIsActual / landingIsActual === true: a provider's own
 * actual_off/on, or a free-feed takeoff/landing seen at one of this trip's
 * airports and watched closely enough to trust the time.
 */
export function proposeAdsbActuals(opts: {
  adsb: AdsbPosition | null | undefined
  airFromIcao?: string | null
  airToIcao?: string | null
  nowIso?: string
  /**
   * Free feed only: the trip still shows the aircraft on its way to the pickup
   * (see `feedPositioningPending`), so a landing at the destination whose
   * takeoff nobody saw is not assumed to be the live leg.
   */
  positioningPending?: boolean
}): AdsbActualProposal {
  const empty: AdsbActualProposal = {
    originArrivalAt: null,
    takeoffAt: null,
    destLandingAt: null,
    originIcao: normalizeIcao(opts.airFromIcao) || null,
    destIcao: normalizeIcao(opts.airToIcao) || null,
    airTimeMin: null,
    groundTimeDestMin: null,
    fromActuals: false,
  }
  // Free-feed positions carry facts, not a route: work the route out first.
  const fromFeed = Boolean(opts.adsb?.feed)
  const adsb = resolveFeedPosition(opts.adsb, {
    airFromIcao: opts.airFromIcao,
    airToIcao: opts.airToIcao,
    nowIso: opts.nowIso,
    positioningPending: opts.positioningPending,
  })
  if (!adsb) return empty
  // Allow actual_off/on even when position is blocked / no_data (LADD).
  if (
    adsb.phase === 'no_data' &&
    adsb.takeoffIsActual !== true &&
    adsb.landingIsActual !== true
  ) {
    return empty
  }

  const airFrom = opts.airFromIcao
  const airTo = opts.airToIcao
  const faOrigin = adsb.originIcao ?? null
  const faDest = adsb.destinationIcao ?? null
  const airborne = adsb.phase === 'airborne'
  const onGround = adsb.phase === 'on_ground'

  /** Last completed FA flight ended at pickup — not an unrelated airport. */
  const positioningIntoOrigin =
    icaoMatch(faDest, airFrom) && !icaoMatch(faDest, airTo)
  /** Current FA flight is the live origin → dest leg. */
  const liveRoute = icaoMatch(faOrigin, airFrom) && icaoMatch(faDest, airTo)

  const useOff =
    adsb.takeoffIsActual === true ? (adsb.lastTakeoffAt ?? null) : null
  const useOn =
    adsb.landingIsActual === true ? (adsb.lastLandingAt ?? null) : null

  let originArrivalAt: string | null = null
  let destLandingAt: string | null = null
  let takeoffAt: string | null = null

  // Stage 1→2: landing at pickup ICAO (on the ground there). Never treat a
  // positioning takeoff+landing as the dest arrival just because on ≥ off.
  if (positioningIntoOrigin && !airborne && (onGround || Boolean(useOn))) {
    originArrivalAt =
      useOn ??
      (adsb.landingIsActual === true ? adsb.lastLandingAt : null) ??
      // A provider's flight record ends at the pickup, so "seen there now" is a
      // fair arrival time. The free feed may only have noticed the aircraft
      // parked there long after it landed: no time is logged without one.
      (fromFeed ? null : adsb.seenAt) ??
      null
  }

  // Stage 2→3: wheels-up on the live origin → dest flight only.
  if (useOff && liveRoute && !positioningIntoOrigin) {
    takeoffAt = useOff
  }

  // Stage 3→4: actual wheels-down at dest ICAO on the live origin → dest flight.
  if (
    useOn &&
    !airborne &&
    icaoMatch(faDest, airTo) &&
    (liveRoute || (useOff && icaoMatch(faOrigin, airFrom)))
  ) {
    destLandingAt = useOn
  }

  // No ICAOs on the FA payload — fall back to actual off/on order.
  if (!faOrigin && !faDest && (useOff || useOn)) {
    takeoffAt = useOff
    if (useOn) {
      const onMs = parseIso(useOn)!
      const offMs = parseIso(useOff)
      if (offMs != null && onMs >= offMs) destLandingAt = useOn
      else originArrivalAt = useOn
    }
  }

  if (!originArrivalAt && !takeoffAt && !destLandingAt) return empty

  const nowIso = opts.nowIso ?? new Date().toISOString()
  const airTimeMin = minutesBetween(takeoffAt, destLandingAt)
  const groundTimeDestMin = destLandingAt
    ? minutesBetween(destLandingAt, nowIso)
    : null

  return {
    originArrivalAt,
    takeoffAt,
    destLandingAt,
    originIcao: normalizeIcao(airFrom) || normalizeIcao(faOrigin) || null,
    destIcao: normalizeIcao(airTo) || normalizeIcao(faDest) || null,
    airTimeMin,
    groundTimeDestMin,
    fromActuals: true,
  }
}

/**
 * Build eta_chain ActualUpdates from an ADS-B proposal (skip stamps already set).
 */
export function adsbUpdatesForChain(
  chain: ChainLeg[],
  proposal: AdsbActualProposal,
): ActualUpdate[] {
  if (!proposal.fromActuals) return []
  const air = chain.find((l) => l.type === 'air_leg')
  const position =
    chain.find((l) => l.type === 'position') ??
    chain.find((l) => l.duration_key === 'acft_ttp')
  const updates: ActualUpdate[] = []

  if (proposal.originArrivalAt && position && !position.actual_end) {
    const atOrigin =
      !air ||
      icaoMatch(position.to.icao, proposal.originIcao) ||
      icaoMatch(position.to.icao, air.from.icao)
    if (atOrigin) {
      updates.push({
        seq: position.seq,
        actual_end: proposal.originArrivalAt,
      })
    }
  }

  if (air) {
    const patch: ActualUpdate = { seq: air.seq }
    if (proposal.takeoffAt && !air.actual_start) {
      patch.actual_start = proposal.takeoffAt
    }
    if (proposal.destLandingAt && !air.actual_end) {
      patch.actual_end = proposal.destLandingAt
    }
    if (patch.actual_start || patch.actual_end) updates.push(patch)
  }

  return updates
}
