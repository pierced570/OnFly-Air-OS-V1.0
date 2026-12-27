/**
 * Free open-data aircraft feed (adsb.lol, ODbL) — parsing and flight-phase logic.
 *
 * Pure TypeScript with NO imports, on purpose: this file is copied verbatim to
 * `supabase/functions/adsb-positions/feed/adsbFeed.ts` so the server function
 * and the app share one implementation. `adsbFeedSync.test.ts` fails when the
 * two copies drift.
 *
 * What the feed gives: where an aircraft is *right now* (position, altitude,
 * speed), nothing about its history or its flight plan. Takeoffs and landings
 * are therefore worked out here, by comparing one look with the next, and each
 * carries a "gap": how long we were not looking, so the caller can tell a time
 * that is good to the minute from one that is only "sometime in the last hour".
 */

/** Must be shown wherever feed positions are displayed (ODbL attribution). */
export const FEED_ATTRIBUTION = 'Aircraft positions: adsb.lol contributors (ODbL)'
export const FEED_SOURCE = 'adsblol'
export const FEED_BASE_URL = 'https://api.adsb.lol'

/** Below this ground speed an aircraft with no "ground" flag counts as parked/taxiing. */
export const GROUND_SPEED_MAX_KT = 35
/** A tail that vanished is only called "probably landed" after this long. */
export const LOST_LOW_MIN_MISSING_S = 6 * 60
/** Reappearing airborne this soon after an inferred landing means it never landed. */
export const INFERRED_LANDING_RETRACT_S = 15 * 60
/** Two ground positions further apart than this mean a flight happened in between. */
export const GROUND_HOP_MIN_NM = 5
/** A row that has not been seen for this long is "lost", not "airborne". */
export const AIRBORNE_STALE_S = 5 * 60

/** One aircraft as the feed returns it (readsb JSON). Only the fields we read. */
export type FeedAircraftRaw = {
  hex?: string
  r?: string
  t?: string
  flight?: string
  lat?: number
  lon?: number
  alt_baro?: number | string
  alt_geom?: number
  gs?: number
  track?: number
  true_heading?: number
  baro_rate?: number
  geom_rate?: number
  seen?: number
  seen_pos?: number
}

export type FeedResponseRaw = {
  ac?: FeedAircraftRaw[] | null
  now?: number
  total?: number
  msg?: string
}

/** One look at one aircraft. */
export type Sighting = {
  tail: string
  hex: string | null
  typeCode: string | null
  flight: string | null
  lat: number
  lon: number
  /** Feet; 0 when on the ground. */
  altFt: number
  gsKt: number
  trackDeg: number | null
  /** Feet per minute, negative when descending; null when the feed has none. */
  vertRateFpm: number | null
  onGround: boolean
  /** When the position was actually received (not when we asked). */
  seenAt: string
}

/** What we remember about a tail between looks. Mirrors `aircraft_sightings`. */
export type TailState = {
  tail: string
  hex: string | null
  typeCode: string | null
  flight: string | null
  lat: number | null
  lon: number | null
  altFt: number | null
  gsKt: number | null
  trackDeg: number | null
  vertRateFpm: number | null
  onGround: boolean | null
  seenAt: string | null
  /** Last time the feed was asked about this tail and could have answered. */
  checkedAt: string | null
  /** First look at which a previously seen tail was absent. */
  missingSince: string | null
  takeoffAt: string | null
  takeoffLat: number | null
  takeoffLon: number | null
  /** Seconds we were not looking before the takeoff was noticed. */
  takeoffGapS: number | null
  landingAt: string | null
  landingLat: number | null
  landingLon: number | null
  landingGapS: number | null
  /** True when the landing was never seen — the tail went quiet low and slow. */
  landingInferred: boolean
  /** Keep polling this tail until then even when no screen is open. */
  watchUntil: string | null
}

export type TailPhase =
  | 'airborne'
  | 'on_ground'
  | 'landed_inferred'
  | 'lost'
  | 'no_data'

export function emptyTailState(tail: string): TailState {
  return {
    tail: normTail(tail),
    hex: null,
    typeCode: null,
    flight: null,
    lat: null,
    lon: null,
    altFt: null,
    gsKt: null,
    trackDeg: null,
    vertRateFpm: null,
    onGround: null,
    seenAt: null,
    checkedAt: null,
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
    watchUntil: null,
  }
}

export function normTail(tail: string): string {
  return String(tail ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function ms(iso: string | null | undefined): number | null {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : null
}

function secondsBetween(a: string | null, b: string | null): number | null {
  const x = ms(a)
  const y = ms(b)
  if (x == null || y == null) return null
  return Math.max(0, Math.round((y - x) / 1000))
}

/** Great-circle distance in nautical miles. */
export function feedDistanceNm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 3440.065
  const toRad = Math.PI / 180
  const dLat = (lat2 - lat1) * toRad
  const dLon = (lon2 - lon1) * toRad
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)))
}

/** Initial bearing from point 1 to point 2, degrees 0–360. */
export function feedBearingDeg(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = Math.PI / 180
  const y = Math.sin((lon2 - lon1) * toRad) * Math.cos(lat2 * toRad)
  const x =
    Math.cos(lat1 * toRad) * Math.sin(lat2 * toRad) -
    Math.sin(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.cos((lon2 - lon1) * toRad)
  return ((Math.atan2(y, x) / toRad) + 360) % 360
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']

export function compassPoint(deg: number): string {
  return COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]!
}

/**
 * Turn one raw feed record into a sighting. Records with no registration or no
 * position are dropped — there is nothing to plot or remember.
 */
export function toSighting(raw: FeedAircraftRaw, nowMs: number): Sighting | null {
  const tail = normTail(raw.r ?? '')
  const lat = num(raw.lat)
  const lon = num(raw.lon)
  if (!tail || lat == null || lon == null) return null
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null

  const gs = num(raw.gs)
  const altNum = num(raw.alt_baro) ?? num(raw.alt_geom)
  const flaggedGround = raw.alt_baro === 'ground'
  // Aircraft without a weight-on-wheels switch report field elevation and a
  // crawl instead of "ground"; treat a crawl as on the ground.
  const onGround = flaggedGround || (gs != null && gs < GROUND_SPEED_MAX_KT)
  const seenSec = Math.max(0, num(raw.seen_pos) ?? num(raw.seen) ?? 0)

  return {
    tail,
    hex: raw.hex ? String(raw.hex).trim().toLowerCase() : null,
    typeCode: raw.t ? String(raw.t).trim().toUpperCase() : null,
    flight: raw.flight ? String(raw.flight).trim() || null : null,
    lat,
    lon,
    altFt: onGround ? 0 : Math.max(0, Math.round(altNum ?? 0)),
    gsKt: Math.max(0, Math.round(gs ?? 0)),
    trackDeg: num(raw.track) ?? num(raw.true_heading),
    vertRateFpm: num(raw.baro_rate) ?? num(raw.geom_rate),
    onGround,
    seenAt: new Date(nowMs - seenSec * 1000).toISOString(),
  }
}

/** Parse a whole feed reply. `fallbackNowMs` is used when the reply has no clock. */
export function parseFeedResponse(
  body: FeedResponseRaw | null | undefined,
  fallbackNowMs: number,
): { sightings: Sighting[]; total: number; nowMs: number } {
  const nowMs = num(body?.now) ?? fallbackNowMs
  const out = new Map<string, Sighting>()
  for (const raw of body?.ac ?? []) {
    const s = toSighting(raw, nowMs)
    if (!s) continue
    // The same airframe can appear twice (two receivers' views); keep the freshest.
    const prev = out.get(s.tail)
    if (!prev || prev.seenAt < s.seenAt) out.set(s.tail, s)
  }
  return {
    sightings: [...out.values()],
    total: num(body?.total) ?? out.size,
    nowMs,
  }
}

/** Was the last thing we saw of this tail consistent with being about to land? */
function lastSeenLowAndSlowing(prev: TailState): boolean {
  const alt = prev.altFt ?? 0
  const rate = prev.vertRateFpm
  const gs = prev.gsKt ?? 0
  if (alt <= 3000) return true
  if (rate != null && rate <= -250 && alt < 10_000) return true
  if (alt < 5000 && gs < 110 && (rate == null || rate <= 0)) return true
  return false
}

function withPosition(next: TailState, s: Sighting): void {
  next.hex = s.hex ?? next.hex
  next.typeCode = s.typeCode ?? next.typeCode
  next.flight = s.flight ?? next.flight
  next.lat = s.lat
  next.lon = s.lon
  next.altFt = s.altFt
  next.gsKt = s.gsKt
  next.trackDeg = s.trackDeg
  next.vertRateFpm = s.vertRateFpm
  next.onGround = s.onGround
  next.seenAt = s.seenAt
  next.missingSince = null
}

/**
 * Fold one look into what we remember about a tail.
 *
 * `sighting` is null when the feed was asked about this tail (or swept its
 * aircraft type) and it was not there. `checkedAt` is when we asked.
 */
export function applySighting(
  prev: TailState | null | undefined,
  sighting: Sighting | null,
  checkedAt: string,
): TailState {
  const base: TailState = prev
    ? { ...prev }
    : emptyTailState(sighting?.tail ?? '')
  const next: TailState = { ...base, checkedAt }

  // ── Not there this time ────────────────────────────────────────────────
  if (!sighting) {
    if (!base.seenAt) return next // never seen: nothing to conclude
    if (!base.missingSince) next.missingSince = checkedAt
    const alreadyInferred =
      base.landingInferred &&
      base.landingAt != null &&
      base.seenAt != null &&
      base.landingAt >= base.seenAt
    if (base.onGround === false && !alreadyInferred) {
      const quietS = secondsBetween(base.seenAt, checkedAt) ?? 0
      if (quietS >= LOST_LOW_MIN_MISSING_S && lastSeenLowAndSlowing(base)) {
        next.landingAt = base.seenAt
        next.landingLat = base.lat
        next.landingLon = base.lon
        next.landingGapS = quietS
        next.landingInferred = true
      }
    }
    return next
  }

  // ── Stale reply (older than what we already have): keep the newer facts ──
  if (base.seenAt && sighting.seenAt < base.seenAt) return next

  const wasSeen = base.seenAt != null
  const wasGround = base.onGround === true
  const wasAir = base.onGround === false
  const wasMissing = base.missingSince != null
  const inferredAfterLastSeen =
    base.landingInferred &&
    base.landingAt != null &&
    base.seenAt != null &&
    base.landingAt >= base.seenAt

  if (!wasSeen) {
    withPosition(next, sighting)
    return next
  }

  if (!sighting.onGround) {
    // ── Airborne now ─────────────────────────────────────────────────────
    if (wasGround) {
      // Left the ground since the last look. `checkedAt` of the last look is
      // the latest moment we know it was still down.
      next.takeoffAt = sighting.seenAt
      next.takeoffLat = base.lat
      next.takeoffLon = base.lon
      next.takeoffGapS = secondsBetween(base.checkedAt ?? base.seenAt, sighting.seenAt)
    } else if (wasAir && inferredAfterLastSeen) {
      const sinceQuiet = secondsBetween(base.seenAt, sighting.seenAt) ?? 0
      if (sinceQuiet <= INFERRED_LANDING_RETRACT_S) {
        // It was a coverage hole, not a landing — take the guess back.
        next.landingAt = null
        next.landingLat = null
        next.landingLon = null
        next.landingGapS = null
        next.landingInferred = false
      } else {
        // Long enough to have landed and left again from where it went quiet.
        next.takeoffAt = sighting.seenAt
        next.takeoffLat = base.landingLat
        next.takeoffLon = base.landingLon
        next.takeoffGapS = secondsBetween(base.landingAt, sighting.seenAt)
      }
    }
    withPosition(next, sighting)
    return next
  }

  // ── On the ground now ──────────────────────────────────────────────────
  if (wasAir) {
    if (inferredAfterLastSeen) {
      // The guess is confirmed; keep its time, pin it to where it really is.
      next.landingLat = sighting.lat
      next.landingLon = sighting.lon
      next.landingInferred = false
    } else {
      // Landed between the last airborne position and now. When it simply
      // dropped off coverage on approach, the first missed look is the better
      // time; when we watched it all the way down, use the first ground fix.
      const landedAt =
        wasMissing && base.missingSince && base.missingSince < sighting.seenAt
          ? base.missingSince
          : sighting.seenAt
      next.landingAt = landedAt
      next.landingLat = sighting.lat
      next.landingLon = sighting.lon
      next.landingGapS = secondsBetween(base.seenAt, sighting.seenAt)
      next.landingInferred = false
    }
  } else if (
    wasGround &&
    base.lat != null &&
    base.lon != null &&
    feedDistanceNm(base.lat, base.lon, sighting.lat, sighting.lon) >= GROUND_HOP_MIN_NM
  ) {
    // Parked somewhere else than last time: it flew while we were not looking.
    next.landingAt = sighting.seenAt
    next.landingLat = sighting.lat
    next.landingLon = sighting.lon
    next.landingGapS = secondsBetween(base.seenAt, sighting.seenAt)
    next.landingInferred = false
    next.takeoffAt = null
    next.takeoffLat = null
    next.takeoffLon = null
    next.takeoffGapS = null
  }
  withPosition(next, sighting)
  return next
}

/** Where a tail stands right now, given what we remember. */
export function tailPhase(state: TailState | null | undefined, nowMs: number): TailPhase {
  if (!state?.seenAt) return 'no_data'
  if (state.onGround === true) return 'on_ground'
  if (
    state.landingInferred &&
    state.landingAt != null &&
    state.landingAt >= state.seenAt
  ) {
    return 'landed_inferred'
  }
  const seenMs = ms(state.seenAt) ?? 0
  if (nowMs - seenMs <= AIRBORNE_STALE_S * 1000) return 'airborne'
  return 'lost'
}

/** The facts block sent to the app alongside a position. */
export type FeedFacts = {
  phase: TailPhase
  typeCode: string | null
  flight: string | null
  trackDeg: number | null
  vertRateFpm: number | null
  missingSince: string | null
  takeoffAt: string | null
  takeoffLat: number | null
  takeoffLon: number | null
  takeoffGapS: number | null
  landingAt: string | null
  landingLat: number | null
  landingLon: number | null
  landingGapS: number | null
  landingInferred: boolean
}

/** Shape the app's tracking adapter already speaks (`AdsbPosition`), plus `feed`. */
export type FeedPosition = {
  tail: string
  lat: number
  lon: number
  alt: number
  gs: number
  seenAt: string
  laddBlocked: boolean
  lastTakeoffAt: string | null
  lastLandingAt: string | null
  takeoffIsActual: boolean
  landingIsActual: boolean
  originIcao: string | null
  destinationIcao: string | null
  phase: 'airborne' | 'on_ground' | 'no_data'
  source: typeof FEED_SOURCE
  feed: FeedFacts
}

export function stateToPosition(state: TailState, nowMs: number): FeedPosition {
  const phase = tailPhase(state, nowMs)
  const has = state.seenAt != null && state.lat != null && state.lon != null
  // The takeoff/landing are left "not actual" here on purpose: only the app
  // knows the trip's airports, and it decides whether these facts are the
  // trip's own takeoff and landing (see resolveFeedPosition).
  return {
    tail: state.tail,
    lat: has ? state.lat! : 0,
    lon: has ? state.lon! : 0,
    alt: has ? (state.altFt ?? 0) : 0,
    gs: has ? (state.gsKt ?? 0) : 0,
    seenAt: state.seenAt ?? new Date(0).toISOString(),
    laddBlocked: false,
    lastTakeoffAt: state.takeoffAt,
    lastLandingAt: state.landingAt,
    takeoffIsActual: false,
    landingIsActual: false,
    originIcao: null,
    destinationIcao: null,
    phase:
      phase === 'no_data'
        ? 'no_data'
        : phase === 'on_ground' || phase === 'landed_inferred'
          ? 'on_ground'
          : 'airborne',
    source: FEED_SOURCE,
    feed: {
      phase,
      typeCode: state.typeCode,
      flight: state.flight,
      trackDeg: state.trackDeg,
      vertRateFpm: state.vertRateFpm,
      missingSince: state.missingSince,
      takeoffAt: state.takeoffAt,
      takeoffLat: state.takeoffLat,
      takeoffLon: state.takeoffLon,
      takeoffGapS: state.takeoffGapS,
      landingAt: state.landingAt,
      landingLat: state.landingLat,
      landingLon: state.landingLon,
      landingGapS: state.landingGapS,
      landingInferred: state.landingInferred,
    },
  }
}

/**
 * Compact row for the nationwide "where is everyone" view:
 * [tail, lat, lon, altFt, gsKt, trackDeg|null, phaseCode, seenAtEpochS,
 *  landingAtEpochS|null, landingLat|null, landingLon|null, typeCode|null]
 * phaseCode: a = airborne, g = on ground, i = landed (inferred), l = lost.
 */
export type FleetTuple = [
  string,
  number,
  number,
  number,
  number,
  number | null,
  'a' | 'g' | 'i' | 'l',
  number,
  number | null,
  number | null,
  number | null,
  string | null,
]

const PHASE_CODE: Record<Exclude<TailPhase, 'no_data'>, FleetTuple[6]> = {
  airborne: 'a',
  on_ground: 'g',
  landed_inferred: 'i',
  lost: 'l',
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000

export function stateToFleetTuple(state: TailState, nowMs: number): FleetTuple | null {
  const phase = tailPhase(state, nowMs)
  if (phase === 'no_data' || state.lat == null || state.lon == null) return null
  const landMs = ms(state.landingAt)
  return [
    state.tail,
    round4(state.lat),
    round4(state.lon),
    state.altFt ?? 0,
    state.gsKt ?? 0,
    state.trackDeg == null ? null : Math.round(state.trackDeg),
    PHASE_CODE[phase],
    Math.round((ms(state.seenAt) ?? 0) / 1000),
    landMs == null ? null : Math.round(landMs / 1000),
    state.landingLat == null ? null : round4(state.landingLat),
    state.landingLon == null ? null : round4(state.landingLon),
    state.typeCode,
  ]
}

/** What the app works with after unpacking a fleet tuple. */
export type FleetSighting = {
  tail: string
  lat: number
  lon: number
  altFt: number
  gsKt: number
  trackDeg: number | null
  phase: Exclude<TailPhase, 'no_data'>
  seenAt: string
  landingAt: string | null
  landingLat: number | null
  landingLon: number | null
  typeCode: string | null
}

const PHASE_FROM_CODE: Record<FleetTuple[6], FleetSighting['phase']> = {
  a: 'airborne',
  g: 'on_ground',
  i: 'landed_inferred',
  l: 'lost',
}

export function fleetTupleToSighting(t: FleetTuple): FleetSighting {
  return {
    tail: t[0],
    lat: t[1],
    lon: t[2],
    altFt: t[3],
    gsKt: t[4],
    trackDeg: t[5],
    phase: PHASE_FROM_CODE[t[6]] ?? 'lost',
    seenAt: new Date(t[7] * 1000).toISOString(),
    landingAt: t[8] == null ? null : new Date(t[8] * 1000).toISOString(),
    landingLat: t[9],
    landingLon: t[10],
    typeCode: t[11],
  }
}

/**
 * Aircraft types worth sweeping: the piston twins and singles, turboprops and
 * jets that Part 135 operators fly. One request to the feed covers all of
 * them at once (verified 2026-12-27: 170 codes, about 1,100 aircraft back).
 * Airliner types are left out — they would only add noise.
 */
export const SWEEP_TYPE_CODES: readonly string[] = [
  // Piston twins and working singles
  'PA31', 'C310', 'C340', 'C402', 'C414', 'C421', 'BE58', 'BE55', 'AEST', 'PA34',
  'PA23', 'PA27', 'PA30', 'PA44', 'PA60', 'BE76', 'C303', 'C337', 'P68', 'BN2P',
  'PA32', 'PA46', 'C206', 'C207', 'C210', 'BE36', 'BE35', 'SR22', 'C182', 'BE60',
  'C404', 'AC50', 'AC68', 'BE18', 'DHC2', 'DHC3', 'BE50', 'C320', 'C335', 'BE95',
  'P212', 'P06T', 'DA42', 'DA62',
  // Turboprops, including the freight types
  'C208', 'PC12', 'TBM7', 'TBM8', 'TBM9', 'BE9L', 'BE9T', 'BE20', 'B350', 'BE30',
  'BE99', 'B190', 'SW3', 'SW4', 'PAY1', 'PAY2', 'PAY3', 'PAY4', 'P46T', 'C441',
  'C425', 'MU2', 'AC90', 'AC95', 'DHC6', 'E110', 'E120', 'SF34', 'AT43', 'AT72',
  'SH36', 'SH33', 'D228', 'D328', 'BE10', 'P180', 'KODI', 'C212', 'DH8A', 'DH8B',
  'DH8C', 'CVLT', 'DC3', 'F27', 'C408', 'DH2T', 'DH3T', 'PC6T', 'EPIC', 'M600',
  // Light, midsize and heavy jets
  'C25A', 'C25B', 'C25C', 'C25M', 'C510', 'C525', 'C501', 'C500', 'C550', 'C551',
  'C560', 'C56X', 'S550', 'C650', 'C680', 'C68A', 'C700', 'C750', 'LJ24', 'LJ25',
  'LJ31', 'LJ35', 'LJ36', 'LJ40', 'LJ45', 'LJ55', 'LJ60', 'LJ70', 'LJ75', 'BE40',
  'PRM1', 'E50P', 'E55P', 'E545', 'E550', 'E135', 'E35L', 'E145', 'EA50', 'HDJT',
  'SF50', 'PC24', 'H25A', 'H25B', 'H25C', 'HA4T', 'G150', 'G280', 'GALX', 'ASTR',
  'WW24', 'FA10', 'FA20', 'FA50', 'F2TH', 'F900', 'FA7X', 'FA8X', 'CL30', 'CL35',
  'CL60', 'GLEX', 'GL5T', 'GL7T', 'GLF2', 'GLF3', 'GLF4', 'GLF5', 'GLF6', 'GA5C',
  'GA6C', 'GA7C', 'GA8C', 'MU30', 'SBR1', 'CRJ2', 'FA6X', 'G159',
]

/** Feed URL for a list of registrations (one request, many tails). */
export function feedRegUrl(tails: string[]): string {
  return `${FEED_BASE_URL}/v2/reg/${tails.map(normTail).filter(Boolean).join(',')}`
}

/** Feed URL for a list of aircraft type codes (one request, many types). */
export function feedTypeUrl(codes: readonly string[]): string {
  return `${FEED_BASE_URL}/v2/type/${codes.join(',')}`
}

/** Feed URL for everything within `radiusNm` (max 250) of a point. */
export function feedPointUrl(lat: number, lon: number, radiusNm: number): string {
  const r = Math.max(1, Math.min(250, Math.round(radiusNm)))
  return `${FEED_BASE_URL}/v2/point/${lat.toFixed(4)}/${lon.toFixed(4)}/${r}`
}
