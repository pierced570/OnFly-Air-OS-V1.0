/**
 * Free aircraft feed — the part that decides WHEN to ask the feed and what to
 * remember, with storage, the network and the clock passed in.
 *
 * Imports only `./adsbFeed.ts` (with the extension) so this file runs unchanged
 * in the server function; it is copied verbatim to
 * `supabase/functions/adsb-positions/feed/adsbFeedService.ts` and
 * `adsbFeedSync.test.ts` fails when the copies drift.
 *
 * How the cost stays near zero:
 *  - every tail has a floor (default 60 s): ten open screens watching the same
 *    aircraft still cost one request a minute, and all tails that are due go
 *    out together in ONE request;
 *  - the nationwide "who is where" picture is one request per sweep, because
 *    the feed accepts every charter aircraft type in a single call;
 *  - a daily allowance is enforced here and the feed's own remaining-requests
 *    header is honoured, with a share held back so live trips never lose out
 *    to sweeps.
 */

import {
  FEED_ATTRIBUTION,
  FEED_SOURCE,
  SWEEP_TYPE_CODES,
  applySighting,
  emptyTailState,
  feedDistanceNm,
  feedPointUrl,
  feedRegUrl,
  feedTypeUrl,
  normTail,
  parseFeedResponse,
  stateToFleetTuple,
  stateToPosition,
  type FeedPosition,
  type FeedResponseRaw,
  type FleetTuple,
  type Sighting,
  type TailState,
} from './adsbFeed.ts'

export type FeedCallKind = 'reg' | 'sweep' | 'point'

export type FeedCallLog = {
  at: string
  kind: FeedCallKind
  /** What was asked for, shortened (tail list, "all types", "41.0,-81.4"). */
  key: string
  ok: boolean
  status: number
  /** Aircraft that came back. */
  count: number
}

export type FeedLimits = {
  /** Requests the feed says are left in its 24 h window, when it said so. */
  remaining: number | null
  total: number | null
  /** When the feed last told us. */
  at: string | null
}

export type FeedFetchResult = {
  status: number
  body: FeedResponseRaw | null
  retryAfterS: number | null
  limitRemaining: number | null
  limitTotal: number | null
}

export type FeedFetch = (url: string) => Promise<FeedFetchResult>

export type FleetQuery = {
  /** Only rows seen at or after this. */
  sinceIso: string
  box?: { minLat: number; maxLat: number; minLon: number; maxLon: number }
}

/** Storage the service needs. The server backs it with Postgres; tests with a Map. */
export interface FeedStore {
  /**
   * Hand out the tails that have not been asked about for `minIntervalS`, and
   * mark them as being asked now so nobody else asks at the same moment.
   * Returns what was remembered about each claimed tail (empty state if new).
   */
  claimTails(tails: string[], minIntervalS: number): Promise<TailState[]>
  getTails(tails: string[]): Promise<TailState[]>
  saveTails(states: TailState[]): Promise<void>
  /** Tails being watched for a dispatched trip (watch_until in the future). */
  listWatch(nowIso: string): Promise<string[]>
  setWatch(tail: string, untilIso: string | null): Promise<void>
  /** Rows last seen in the air since `sinceIso` (for "did it land?" checks). */
  listAirborne(sinceIso: string): Promise<TailState[]>
  listFleet(q: FleetQuery): Promise<TailState[]>
  /** True for the first caller in each `minIntervalS` window of a named job. */
  claimSlot(slot: string, minIntervalS: number): Promise<boolean>
  getLimits(): Promise<FeedLimits>
  setLimits(limits: FeedLimits): Promise<void>
  getBlockedUntil(): Promise<string | null>
  setBlockedUntil(iso: string | null): Promise<void>
  getLastSweepAt(): Promise<string | null>
  setLastSweepAt(iso: string): Promise<void>
  logCall(entry: FeedCallLog): Promise<void>
  countCallsSince(iso: string): Promise<number>
}

export type FeedConfig = {
  /** Never ask about the same tail more often than this. */
  minIntervalS: number
  /** Nationwide sweep cadence. */
  sweepIntervalS: number
  /** Cadence for watched tails when no screen is open. */
  watchIntervalS: number
  /** Cadence for "everything near this airport" lookups. */
  pointIntervalS: number
  /** Our own cap on requests per rolling 24 h. */
  dailyBudget: number
  /** Share of the budget sweeps and area lookups may use; the rest is for live trips. */
  sweepShare: number
  /** How long a dispatched tail stays on the watch list. */
  watchHours: number
  /** How far back the fleet view looks. */
  fleetMaxAgeH: number
  /** Most tails in one registration request. */
  maxTailsPerRequest: number
  /** Is this tail in the operator directory (worth remembering from a sweep)? */
  isDirectoryTail(tail: string): boolean
}

export const DEFAULT_FEED_CONFIG: Omit<FeedConfig, 'isDirectoryTail'> = {
  minIntervalS: 60,
  sweepIntervalS: 300,
  watchIntervalS: 180,
  pointIntervalS: 120,
  dailyBudget: 450,
  sweepShare: 0.75,
  watchHours: 12,
  fleetMaxAgeH: 24,
  maxTailsPerRequest: 60,
}

export type FeedDeps = {
  store: FeedStore
  fetchJson: FeedFetch
  now(): number
  config: FeedConfig
}

export type FeedUsage = {
  provider: typeof FEED_SOURCE
  attribution: string
  /** Requests we made in the last 24 h. */
  used24h: number
  budget: number
  /** What the feed itself says is left, when known. */
  feedRemaining: number | null
  feedLimit: number | null
  blockedUntil: string | null
  lastSweepAt: string | null
  sweepIntervalS: number
}

type Allowance = {
  used: number
  left: number
  blockedUntil: string | null
  limits: FeedLimits
}

const iso = (ms: number) => new Date(ms).toISOString()

async function allowance(deps: FeedDeps): Promise<Allowance> {
  const nowMs = deps.now()
  const [used, limits, blockedUntil] = await Promise.all([
    deps.store.countCallsSince(iso(nowMs - 24 * 3600_000)),
    deps.store.getLimits(),
    deps.store.getBlockedUntil(),
  ])
  const ours = deps.config.dailyBudget - used
  // Trust the feed's own count only while it is recent; it is per network
  // address and other callers can share ours.
  const limitsFresh =
    limits.at != null && nowMs - Date.parse(limits.at) < 30 * 60_000
  const theirs =
    limitsFresh && limits.remaining != null ? limits.remaining : Infinity
  const stillBlocked =
    blockedUntil != null && Date.parse(blockedUntil) > nowMs ? blockedUntil : null
  return {
    used,
    left: Math.max(0, Math.min(ours, theirs)),
    blockedUntil: stillBlocked,
    limits,
  }
}

/** Live-trip lookups may spend the whole allowance. */
function canLookUp(a: Allowance): boolean {
  return !a.blockedUntil && a.left > 0
}

/** Sweeps and area lookups stop early so live trips keep a reserve. */
function canSweep(a: Allowance, cfg: FeedConfig): boolean {
  if (a.blockedUntil) return false
  const reserve = Math.ceil(cfg.dailyBudget * (1 - cfg.sweepShare))
  return a.left > reserve
}

async function callFeed(
  deps: FeedDeps,
  kind: FeedCallKind,
  key: string,
  url: string,
): Promise<{ ok: boolean; sightings: Sighting[]; nowMs: number }> {
  const nowMs = deps.now()
  let res: FeedFetchResult
  try {
    res = await deps.fetchJson(url)
  } catch {
    res = {
      status: 0,
      body: null,
      retryAfterS: null,
      limitRemaining: null,
      limitTotal: null,
    }
  }
  const ok = res.status >= 200 && res.status < 300 && res.body != null
  const parsed = ok
    ? parseFeedResponse(res.body, nowMs)
    : { sightings: [] as Sighting[], total: 0, nowMs }

  await deps.store.logCall({
    at: iso(nowMs),
    kind,
    key: key.slice(0, 200),
    ok,
    status: res.status,
    count: parsed.sightings.length,
  })
  if (res.limitRemaining != null || res.limitTotal != null) {
    await deps.store.setLimits({
      remaining: res.limitRemaining,
      total: res.limitTotal,
      at: iso(nowMs),
    })
  }
  if (res.status === 429) {
    // The feed said stop. Wait as long as it asks (15 minutes if it did not say).
    const waitS = Math.max(60, res.retryAfterS ?? 15 * 60)
    await deps.store.setBlockedUntil(iso(nowMs + waitS * 1000))
  }
  return { ok, sightings: parsed.sightings, nowMs: parsed.nowMs }
}

function uniqueTails(tails: string[], max: number): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const t of tails) {
    const n = normTail(t)
    if (!n || seen.has(n)) continue
    seen.add(n)
    out.push(n)
    if (out.length >= max) break
  }
  return out
}

/** Ask the feed about claimed tails (one request per `maxTailsPerRequest`). */
async function refreshClaimed(deps: FeedDeps, claimed: TailState[]): Promise<void> {
  const size = Math.max(1, deps.config.maxTailsPerRequest)
  for (let i = 0; i < claimed.length; i += size) {
    const chunk = claimed.slice(i, i + size)
    const tails = chunk.map((s) => s.tail)
    const res = await callFeed(deps, 'reg', tails.join(','), feedRegUrl(tails))
    if (!res.ok) return // remembered facts stay as they were
    const checkedAt = iso(deps.now())
    const byTail = new Map(res.sightings.map((s) => [s.tail, s]))
    await deps.store.saveTails(
      chunk.map((prev) => applySighting(prev, byTail.get(prev.tail) ?? null, checkedAt)),
    )
  }
}

/**
 * Positions for the tails a screen is showing. Asks the feed only about tails
 * whose last look is older than the floor, all in one request.
 */
export async function feedPositions(
  deps: FeedDeps,
  tails: string[],
): Promise<{ positions: FeedPosition[]; provider: typeof FEED_SOURCE }> {
  const wanted = uniqueTails(tails, 40)
  if (!wanted.length) return { positions: [], provider: FEED_SOURCE }

  const a = await allowance(deps)
  if (canLookUp(a)) {
    const claimed = await deps.store.claimTails(wanted, deps.config.minIntervalS)
    if (claimed.length) await refreshClaimed(deps, claimed)
  }
  return { positions: await storedPositions(deps, wanted), provider: FEED_SOURCE }
}

/** Last remembered positions only — never asks the feed. */
export async function feedSeed(
  deps: FeedDeps,
  tails: string[],
): Promise<{ positions: FeedPosition[]; provider: typeof FEED_SOURCE }> {
  const wanted = uniqueTails(tails, 400)
  return { positions: await storedPositions(deps, wanted), provider: FEED_SOURCE }
}

async function storedPositions(deps: FeedDeps, tails: string[]): Promise<FeedPosition[]> {
  const nowMs = deps.now()
  const rows = await deps.store.getTails(tails)
  const byTail = new Map(rows.map((r) => [r.tail, r]))
  return tails.map((t) => stateToPosition(byTail.get(t) ?? emptyTailState(t), nowMs))
}

/** Start or stop watching a dispatched tail while no screen is open. */
export async function feedSetWatch(
  deps: FeedDeps,
  tail: string,
  enabled: boolean,
): Promise<{ ok: boolean; tail: string; enabled: boolean; alertId: string | null }> {
  const t = normTail(tail)
  if (!t) return { ok: false, tail: t, enabled, alertId: null }
  const until = enabled
    ? iso(deps.now() + deps.config.watchHours * 3600_000)
    : null
  await deps.store.setWatch(t, until)
  return { ok: true, tail: t, enabled, alertId: enabled ? `watch-${t}` : null }
}

/** Parked aircraft that have not moved are rewritten at most this often. */
const PARKED_REWRITE_S = 30 * 60

function worthSaving(prev: TailState | undefined, next: TailState, s: Sighting): boolean {
  if (!prev || !prev.seenAt || prev.lat == null || prev.lon == null) return true
  if (!s.onGround || prev.onGround !== true) return true
  if (prev.missingSince) return true
  if (next.landingAt !== prev.landingAt || next.takeoffAt !== prev.takeoffAt) return true
  if (feedDistanceNm(prev.lat, prev.lon, s.lat, s.lon) > 0.2) return true
  return Date.parse(s.seenAt) - Date.parse(prev.seenAt) > PARKED_REWRITE_S * 1000
}

async function getTailsChunked(store: FeedStore, tails: string[]): Promise<TailState[]> {
  const out: TailState[] = []
  for (let i = 0; i < tails.length; i += 200) {
    out.push(...(await store.getTails(tails.slice(i, i + 200))))
  }
  return out
}

async function saveChunked(store: FeedStore, states: TailState[]): Promise<void> {
  for (let i = 0; i < states.length; i += 200) {
    await store.saveTails(states.slice(i, i + 200))
  }
}

/**
 * One nationwide look: every charter aircraft type in a single request, kept
 * only for tails in the operator directory or on the watch list. Tails that
 * were in the air last time and are not there now are checked for a landing.
 */
export async function feedSweep(
  deps: FeedDeps,
): Promise<{ ran: boolean; seen: number; kept: number }> {
  const res = await callFeed(deps, 'sweep', 'all types', feedTypeUrl(SWEEP_TYPE_CODES))
  if (!res.ok) return { ran: false, seen: 0, kept: 0 }

  const nowMs = deps.now()
  const checkedAt = iso(nowMs)
  const watch = new Set(await deps.store.listWatch(checkedAt))
  const keep = res.sightings.filter(
    (s) => deps.config.isDirectoryTail(s.tail) || watch.has(s.tail),
  )
  const keptTails = new Set(keep.map((s) => s.tail))
  const prevRows = await getTailsChunked(deps.store, [...keptTails])
  const prevByTail = new Map(prevRows.map((r) => [r.tail, r]))

  const changed: TailState[] = []
  for (const s of keep) {
    const prev = prevByTail.get(s.tail)
    const next = applySighting(prev ?? null, s, checkedAt)
    if (worthSaving(prev, next, s)) changed.push(next)
  }

  // Tails last seen flying (within two hours) that this look did not find.
  const swept = new Set(SWEEP_TYPE_CODES)
  const flying = await deps.store.listAirborne(iso(nowMs - 2 * 3600_000))
  for (const prev of flying) {
    if (keptTails.has(prev.tail)) continue
    if (!prev.typeCode || !swept.has(prev.typeCode)) continue
    const next = applySighting(prev, null, checkedAt)
    if (
      next.missingSince !== prev.missingSince ||
      next.landingAt !== prev.landingAt
    ) {
      changed.push(next)
    }
  }

  await saveChunked(deps.store, changed)
  await deps.store.setLastSweepAt(checkedAt)
  return { ran: true, seen: res.sightings.length, kept: keep.length }
}

async function sweepIfDue(deps: FeedDeps): Promise<boolean> {
  const a = await allowance(deps)
  if (!canSweep(a, deps.config)) return false
  if (!(await deps.store.claimSlot('sweep', deps.config.sweepIntervalS))) return false
  return (await feedSweep(deps)).ran
}

/**
 * The background beat (every few minutes): look at watched tails, then run the
 * nationwide sweep when it is due.
 */
export async function feedTick(
  deps: FeedDeps,
): Promise<{ watched: number; swept: boolean }> {
  let watched = 0
  const a = await allowance(deps)
  if (canLookUp(a)) {
    const watch = await deps.store.listWatch(iso(deps.now()))
    if (watch.length) {
      const claimed = await deps.store.claimTails(watch, deps.config.watchIntervalS)
      watched = claimed.length
      if (claimed.length) await refreshClaimed(deps, claimed)
    }
  }
  const swept = await sweepIfDue(deps)
  return { watched, swept }
}

export async function feedUsage(deps: FeedDeps): Promise<FeedUsage> {
  const a = await allowance(deps)
  return {
    provider: FEED_SOURCE,
    attribution: FEED_ATTRIBUTION,
    used24h: a.used,
    budget: deps.config.dailyBudget,
    feedRemaining: a.limits.remaining,
    feedLimit: a.limits.total,
    blockedUntil: a.blockedUntil,
    lastSweepAt: await deps.store.getLastSweepAt(),
    sweepIntervalS: deps.config.sweepIntervalS,
  }
}

export type FleetRequest = {
  center?: { lat: number; lon: number } | null
  radiusNm?: number | null
  /** Ask the feed for a fresh look around `center` (rate-limited). */
  refresh?: boolean
}

export type FleetResult = {
  fleet: FleetTuple[]
  asOf: string
  usage: FeedUsage
}

function boxAround(lat: number, lon: number, radiusNm: number) {
  const dLat = radiusNm / 60
  const dLon = radiusNm / (60 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)))
  return {
    minLat: lat - dLat,
    maxLat: lat + dLat,
    minLon: lon - dLon,
    maxLon: lon + dLon,
  }
}

/**
 * Last-seen positions of directory aircraft — everywhere, or around a point.
 * Runs the sweep first when it is due, and with `refresh` takes one fresh
 * look around the point (everything within 250 NM in a single request).
 */
export async function feedFleet(deps: FeedDeps, req: FleetRequest): Promise<FleetResult> {
  const center =
    req.center &&
    Number.isFinite(req.center.lat) &&
    Number.isFinite(req.center.lon)
      ? req.center
      : null
  const radiusNm = Math.max(10, Math.min(2500, req.radiusNm ?? 250))

  await sweepIfDue(deps)

  if (center && req.refresh) {
    const a = await allowance(deps)
    const slot = `point:${Math.round(center.lat)},${Math.round(center.lon)}`
    if (canSweep(a, deps.config) && (await deps.store.claimSlot(slot, deps.config.pointIntervalS))) {
      const res = await callFeed(
        deps,
        'point',
        `${center.lat.toFixed(2)},${center.lon.toFixed(2)}`,
        feedPointUrl(center.lat, center.lon, Math.min(250, radiusNm)),
      )
      if (res.ok) {
        const checkedAt = iso(deps.now())
        const watch = new Set(await deps.store.listWatch(checkedAt))
        const keep = res.sightings.filter(
          (s) => deps.config.isDirectoryTail(s.tail) || watch.has(s.tail),
        )
        const prevRows = await getTailsChunked(deps.store, keep.map((s) => s.tail))
        const prevByTail = new Map(prevRows.map((r) => [r.tail, r]))
        const changed: TailState[] = []
        for (const s of keep) {
          const prev = prevByTail.get(s.tail)
          const next = applySighting(prev ?? null, s, checkedAt)
          if (worthSaving(prev, next, s)) changed.push(next)
        }
        await saveChunked(deps.store, changed)
      }
    }
  }

  const nowMs = deps.now()
  const rows = await deps.store.listFleet({
    sinceIso: iso(nowMs - deps.config.fleetMaxAgeH * 3600_000),
    box: center ? boxAround(center.lat, center.lon, radiusNm) : undefined,
  })
  const fleet: FleetTuple[] = []
  for (const row of rows) {
    if (center && row.lat != null && row.lon != null) {
      if (feedDistanceNm(center.lat, center.lon, row.lat, row.lon) > radiusNm) continue
    }
    const t = stateToFleetTuple(row, nowMs)
    if (t) fleet.push(t)
  }
  return { fleet, asOf: iso(nowMs), usage: await feedUsage(deps) }
}

// ── Row mapping (Postgres `aircraft_sightings` ⇄ TailState) ─────────────────

export type SightingRow = {
  tail: string
  hex: string | null
  type_code: string | null
  flight: string | null
  lat: number | null
  lon: number | null
  alt_ft: number | null
  gs_kt: number | null
  track_deg: number | null
  vert_rate_fpm: number | null
  on_ground: boolean | null
  seen_at: string | null
  checked_at: string | null
  missing_since: string | null
  takeoff_at: string | null
  takeoff_lat: number | null
  takeoff_lon: number | null
  takeoff_gap_s: number | null
  landing_at: string | null
  landing_lat: number | null
  landing_lon: number | null
  landing_gap_s: number | null
  landing_inferred: boolean | null
  watch_until?: string | null
}

const isoOrNull = (v: string | null | undefined) => {
  if (!v) return null
  const t = Date.parse(v)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

export function rowToState(row: SightingRow): TailState {
  return {
    tail: normTail(row.tail),
    hex: row.hex ?? null,
    typeCode: row.type_code ?? null,
    flight: row.flight ?? null,
    lat: row.lat ?? null,
    lon: row.lon ?? null,
    altFt: row.alt_ft ?? null,
    gsKt: row.gs_kt ?? null,
    trackDeg: row.track_deg ?? null,
    vertRateFpm: row.vert_rate_fpm ?? null,
    onGround: row.on_ground ?? null,
    seenAt: isoOrNull(row.seen_at),
    checkedAt: isoOrNull(row.checked_at),
    missingSince: isoOrNull(row.missing_since),
    takeoffAt: isoOrNull(row.takeoff_at),
    takeoffLat: row.takeoff_lat ?? null,
    takeoffLon: row.takeoff_lon ?? null,
    takeoffGapS: row.takeoff_gap_s ?? null,
    landingAt: isoOrNull(row.landing_at),
    landingLat: row.landing_lat ?? null,
    landingLon: row.landing_lon ?? null,
    landingGapS: row.landing_gap_s ?? null,
    landingInferred: row.landing_inferred === true,
    watchUntil: isoOrNull(row.watch_until),
  }
}

/** Columns written on save. `watch_until` is left out: only setWatch changes it. */
export function stateToRow(state: TailState): SightingRow {
  return {
    tail: state.tail,
    hex: state.hex,
    type_code: state.typeCode,
    flight: state.flight,
    lat: state.lat,
    lon: state.lon,
    alt_ft: state.altFt == null ? null : Math.round(state.altFt),
    gs_kt: state.gsKt == null ? null : Math.round(state.gsKt),
    track_deg: state.trackDeg,
    vert_rate_fpm: state.vertRateFpm == null ? null : Math.round(state.vertRateFpm),
    on_ground: state.onGround,
    seen_at: state.seenAt,
    checked_at: state.checkedAt,
    missing_since: state.missingSince,
    takeoff_at: state.takeoffAt,
    takeoff_lat: state.takeoffLat,
    takeoff_lon: state.takeoffLon,
    takeoff_gap_s: state.takeoffGapS,
    landing_at: state.landingAt,
    landing_lat: state.landingLat,
    landing_lon: state.landingLon,
    landing_gap_s: state.landingGapS,
    landing_inferred: state.landingInferred,
  }
}
