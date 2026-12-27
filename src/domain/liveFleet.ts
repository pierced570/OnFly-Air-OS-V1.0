/**
 * Live fleet — where the directory's aircraft were last seen, and what that
 * means for a booker with a pickup to cover.
 *
 * The server sweeps the free open-data feed (adsb.lol, ODbL) and hands back a
 * compact row per aircraft it has seen in the last day. This file joins those
 * rows to the operator directory, names the airport an aircraft is sitting at,
 * and writes the one-line hint a booker reads on an operator's card.
 *
 * One rule runs through all of it: a position says where an aircraft WAS SEEN.
 * It never says the aircraft is available. Every hint says so.
 *
 * Pure TypeScript: no I/O, no clock — the caller passes `nowMs`.
 */

import {
  compassPoint,
  feedBearingDeg,
  fleetTupleToSighting,
  type FleetTuple,
} from '@/domain/adsbFeed'
import { listAirports, lookupAirport, type AirportInfo } from '@/domain/airports'
import { haversineNm } from '@/domain/geo'
import {
  CLASS_SHORT,
  type AircraftClass,
  type FinderAircraft,
  type FinderIndex,
  type FinderOperator,
} from '@/domain/operatorDirectory'

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

/** Older than this, a sighting is yesterday's news and is not used. */
export const LIVE_MAX_AGE_H = 24
/** An aircraft on the ground this close to a field is "at" that field. */
export const AT_AIRPORT_MAX_NM = 6
/** A landing this recent is the best kind of hint: the crew is probably still there. */
export const FRESH_LANDING_H = 6
/** How far from the pickup an aircraft on the ground is still worth a mention. */
export const HINT_GROUND_MAX_NM = 150
/** Airborne aircraft move on quickly: only close ones, seen moments ago. */
export const HINT_AIR_MAX_NM = 75
export const HINT_AIR_MAX_AGE_MIN = 15
/** Past this, "in the air" becomes "last seen in the air". */
export const AIRBORNE_FRESH_MIN = 10

/** Said on every hint, in the owner's words. */
export const NOT_A_PROMISE = "Seen there, not a promise it's free."

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type LiveAirport = {
  /** Catalog ident, e.g. KDAL. */
  code: string
  /** Short spoken name, e.g. "Dallas Love". */
  name: string
  /** NM from the aircraft to the field. */
  nm: number
}

/** One directory aircraft, where it was last seen. */
export type LiveAircraft = {
  tail: string
  operatorKey: string
  operatorName: string
  cls: AircraftClass
  model: string
  lat: number
  lon: number
  altFt: number
  gsKt: number
  trackDeg: number | null
  phase: 'airborne' | 'on_ground'
  /** ISO time of the last sighting. */
  seenAt: string
  /** ISO time it landed where it now sits; null in the air or when not known. */
  landedAt: string | null
  /** True when nobody saw the landing: it went quiet low and slow. */
  landingInferred: boolean
  /** The field it is sitting at (on the ground only). */
  nearestAirport?: LiveAirport
}

/**
 * A ready-made line for an operator's card on the call list.
 * Consumed structurally by the ranking — do not rename fields.
 */
export type RankLiveHint = {
  tail: string
  /** NM from the pickup to where it was last seen. */
  nm: number
  phase: 'airborne' | 'on_ground'
  /** ISO. */
  seenAt: string
  landedAt: string | null
  landingInferred: boolean
  /** Ready-made card line. */
  text: string
}

// ---------------------------------------------------------------------------
// Nearest airport
// ---------------------------------------------------------------------------

/** Fields a charter aircraft is unlikely to be parked at; picked only as a last resort. */
const UNLIKELY_FIELD =
  /Heliport|Helipad|Seaplane|Gliderport|Balloonport|Ultralight|Air Force|AFB\b|Army|Naval|NAS\b|MCAS|Marine Corps|Coast Guard/i
const UNLIKELY_PENALTY_NM = 3

let grid: Map<string, AirportInfo[]> | null = null

function cellKey(lat: number, lon: number): string {
  return `${Math.floor(lat)}:${Math.floor(lon)}`
}

function airportGrid(): Map<string, AirportInfo[]> {
  if (grid) return grid
  const g = new Map<string, AirportInfo[]>()
  for (const a of listAirports()) {
    const k = cellKey(a.lat, a.lon)
    const row = g.get(k)
    if (row) row.push(a)
    else g.set(k, [a])
  }
  grid = g
  return g
}

const QUALIFIER =
  /\s+(International|Intercontinental|Regional|Municipal|Executive|National|Memorial|County|Metropolitan)$/i

/**
 * How people say an airport: "Dallas Love Field" → "Dallas Love",
 * "Akron Canton Regional Airport" → "Akron Canton".
 */
export function shortAirportName(name: string): string {
  let n = name.trim().replace(/\s+/g, ' ')
  const stripped = n.replace(/\s+(Airport|Airfield|Airpark|Field)$/i, '')
  if (stripped && stripped !== n) {
    n = stripped
    const bare = n.replace(QUALIFIER, '')
    if (bare) n = bare
  }
  return n || name.trim()
}

/**
 * What to call a field in a sentence. Most are fine by their own short name
 * ("Dallas Love", "Addison"). A field named after a person says nothing about
 * where it is, so those go by city and code: "Honolulu (HNL)", "Wichita (ICT)".
 */
export function spokenAirportName(a: Pick<AirportInfo, 'name' | 'city' | 'iata' | 'icao'>): string {
  const short = shortAirportName(a.name)
  const words = short.split(' ')
  const city = (a.city ?? '').split(',')[0]!.trim()
  const cityWords = city.toLowerCase().split(/[\s-]+/).filter(Boolean)
  const sharesCity = words.some((w) => cityWords.includes(w.toLowerCase()))
  if (words.length <= 2 || (words.length <= 3 && sharesCity)) return short
  if (!city) return short
  const code = a.iata || spokenCode(a.icao)
  return code ? `${city} (${code})` : city
}

/**
 * The airport nearest a point, by distance — for naming where an aircraft is
 * sitting. (The soft-quote picker's `nearestAirport` leans toward big fields;
 * this one does not, beyond passing over heliports and military ramps when a
 * civil field is about as close.)
 */
export function nearestAirportTo(
  lat: number,
  lon: number,
  maxNm = AT_AIRPORT_MAX_NM,
): LiveAirport | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  const g = airportGrid()
  const lat0 = Math.floor(lat)
  const lon0 = Math.floor(lon)
  let best: AirportInfo | null = null
  let bestNm = Infinity
  let bestScore = Infinity
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const row = g.get(`${lat0 + dy}:${lon0 + dx}`)
      if (!row) continue
      for (const a of row) {
        const nm = haversineNm(lat, lon, a.lat, a.lon)
        if (nm > maxNm) continue
        const score = nm + (UNLIKELY_FIELD.test(a.name) ? UNLIKELY_PENALTY_NM : 0)
        if (score < bestScore || (score === bestScore && a.icao < (best?.icao ?? ''))) {
          best = a
          bestNm = nm
          bestScore = score
        }
      }
    }
  }
  if (!best) return null
  return {
    code: best.icao,
    name: spokenAirportName(best),
    nm: Math.round(bestNm * 10) / 10,
  }
}

// ---------------------------------------------------------------------------
// Join to the directory
// ---------------------------------------------------------------------------

type TailOwner = { op: FinderOperator; ac: FinderAircraft }

const ownersCache = new WeakMap<FinderIndex, Map<string, TailOwner[]>>()

function tailOwners(index: FinderIndex): Map<string, TailOwner[]> {
  const hit = ownersCache.get(index)
  if (hit) return hit
  const map = new Map<string, TailOwner[]>()
  for (const op of index.operators) {
    if (!op.active) continue
    for (const ac of op.aircraft) {
      if (!ac.active) continue
      const key = ac.tail.toUpperCase()
      const row = map.get(key)
      if (row) row.push({ op, ac })
      else map.set(key, [{ op, ac }])
    }
  }
  ownersCache.set(index, map)
  return map
}

/**
 * Fleet rows from the server → directory aircraft with a last-seen position.
 * A tail that sits on two certificates comes back once per operator. Tails not
 * in the directory, retired aircraft and sightings older than a day are left out.
 */
export function joinLiveFleet(
  index: FinderIndex,
  fleet: readonly FleetTuple[],
  nowMs: number,
): LiveAircraft[] {
  const owners = tailOwners(index)
  const cutoff = nowMs - LIVE_MAX_AGE_H * 3600_000
  /** Freshest row per tail — a merged picture can carry the same tail twice. */
  const freshest = new Map<string, FleetTuple>()
  for (const row of fleet) {
    const tail = String(row[0] ?? '').toUpperCase()
    if (!tail || !owners.has(tail)) continue
    const prev = freshest.get(tail)
    if (!prev || row[7] > prev[7]) freshest.set(tail, row)
  }

  const out: LiveAircraft[] = []
  for (const [tail, row] of freshest) {
    const s = fleetTupleToSighting(row)
    const seenMs = Date.parse(s.seenAt)
    if (!Number.isFinite(seenMs) || seenMs < cutoff) continue
    if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue
    if (s.lat === 0 && s.lon === 0) continue

    const onGround = s.phase === 'on_ground' || s.phase === 'landed_inferred'
    let landedAt: string | null = null
    if (onGround && s.landingAt) {
      // Only when the landing on record is the one that put it where it sits.
      const sameSpot =
        s.landingLat == null ||
        s.landingLon == null ||
        haversineNm(s.lat, s.lon, s.landingLat, s.landingLon) <= 3
      const landedMs = Date.parse(s.landingAt)
      if (sameSpot && Number.isFinite(landedMs) && landedMs >= cutoff) {
        landedAt = s.landingAt
      }
    }
    const airport = onGround ? nearestAirportTo(s.lat, s.lon) : null

    for (const { op, ac } of owners.get(tail) ?? []) {
      const a: LiveAircraft = {
        tail: ac.tail,
        operatorKey: op.key,
        operatorName: op.displayName,
        cls: ac.cls,
        model: ac.model,
        lat: s.lat,
        lon: s.lon,
        altFt: s.altFt,
        gsKt: s.gsKt,
        trackDeg: s.trackDeg,
        phase: onGround ? 'on_ground' : 'airborne',
        seenAt: s.seenAt,
        landedAt,
        landingInferred: s.phase === 'landed_inferred',
      }
      if (airport) a.nearestAirport = airport
      out.push(a)
    }
  }
  return out.sort((x, y) => x.tail.localeCompare(y.tail) || x.operatorKey.localeCompare(y.operatorKey))
}

// ---------------------------------------------------------------------------
// Wording
// ---------------------------------------------------------------------------

function minutesAgo(iso: string, nowMs: number): number {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return 0
  return Math.max(0, Math.round((nowMs - t) / 60_000))
}

/** "just now", "12 min ago", "3 h ago" — exact, for a position that is minutes old. */
export function agoShort(iso: string, nowMs: number): string {
  const min = minutesAgo(iso, nowMs)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  return `${h} h ago`
}

/** "about 25 min ago", "about 1 h ago" — rounded, the way it would be said. */
export function agoAbout(iso: string, nowMs: number): string {
  const min = minutesAgo(iso, nowMs)
  if (min < 2) return 'just now'
  if (min < 10) return `about ${min} min ago`
  if (min < 53) return `about ${Math.round(min / 5) * 5} min ago`
  return `about ${Math.max(1, Math.round(min / 60))} h ago`
}

/** Airport code the way a US dispatcher says it: KCAK → CAK, PHNL stays. */
export function spokenCode(code: string): string {
  const c = code.trim().toUpperCase()
  return c.length === 4 && c.startsWith('K') ? c.slice(1) : c
}

function sameAirport(a: string, b: string): boolean {
  if (!a || !b) return false
  if (spokenCode(a) === spokenCode(b)) return true
  const x = lookupAirport(a)
  const y = lookupAirport(b)
  return Boolean(x && y && x.icao === y.icao)
}

/** "Wichita, KS" → "normally Wichita"; "Teterboro, NJ area" → "normally around Teterboro". */
export function normallyText(op: Pick<FinderOperator, 'base' | 'baseConfirmed'> | undefined): string {
  const base = (op?.base ?? '').trim()
  if (!base) return ''
  const rough = /\barea\b/i.test(base) || op?.baseConfirmed === false
  const city = base
    .replace(/\([^)]*\)/g, ' ')
    .split(',')[0]!
    .replace(/\barea\b/i, '')
    .trim()
  if (!city) return ''
  return rough ? `normally around ${city}` : `normally ${city}`
}

function aircraftLabel(a: LiveAircraft, op: FinderOperator | undefined): string {
  const what = a.model.trim() || CLASS_SHORT[a.cls]
  const where = normallyText(op)
  return `${a.tail} (${[what, where].filter(Boolean).join(', ')})`
}

function nmText(nm: number): string {
  return `${Math.max(1, Math.round(nm))} NM`
}

/** The line a booker reads. Always ends with the "not a promise" sentence. */
export function liveHintText(
  a: LiveAircraft,
  op: FinderOperator | undefined,
  pickup: { code: string; lat: number; lon: number },
  nowMs: number,
): string {
  const who = aircraftLabel(a, op)
  const nm = haversineNm(pickup.lat, pickup.lon, a.lat, a.lon)

  if (a.phase === 'airborne') {
    const code = spokenCode(pickup.code) || 'your pickup'
    const when = agoShort(a.seenAt, nowMs)
    const seen = minutesAgo(a.seenAt, nowMs) > AIRBORNE_FRESH_MIN ? 'last seen in the air' : 'in the air'
    const where =
      nm < 3
        ? `over ${code}`
        : `${nmText(nm)} ${compassPoint(feedBearingDeg(pickup.lat, pickup.lon, a.lat, a.lon))} of ${code}`
    return `${who} ${seen} ${where}, ${when}. ${NOT_A_PROMISE}`
  }

  const field = a.nearestAirport
  const atPickup = field ? sameAirport(field.code, pickup.code) : nm <= 2
  const distance = atPickup ? 'at your pickup airport' : `${nmText(nm)} from your pickup`
  const at = field ? ` at ${field.name}` : ''
  if (a.landedAt) {
    const verb = a.landingInferred ? 'probably landed' : 'landed'
    return `${who} ${verb}${at} ${agoAbout(a.landedAt, nowMs)} — ${distance}. ${NOT_A_PROMISE}`
  }
  if (a.landingInferred) {
    return `${who} probably landed${at}, last seen ${agoAbout(a.seenAt, nowMs)} — ${distance}. ${NOT_A_PROMISE}`
  }
  return `${who} on the ground${at}, seen ${agoAbout(a.seenAt, nowMs)} — ${distance}. ${NOT_A_PROMISE}`
}

/**
 * Short status for a map row: "In the air at 9,200 ft, 3 min ago", "On the
 * ground at Dallas Love, landed about 1 h ago", "Probably landed at Dallas
 * Love about 15 min ago" (nobody saw that landing).
 */
export function liveStatusText(
  a: Pick<LiveAircraft, 'phase' | 'seenAt' | 'landedAt' | 'landingInferred'> & {
    nearestAirport?: LiveAirport | null
    altFt?: number | null
  },
  nowMs: number,
): string {
  if (a.phase === 'airborne') {
    const stale = minutesAgo(a.seenAt, nowMs) > AIRBORNE_FRESH_MIN
    const alt =
      !stale && a.altFt != null && a.altFt >= 500
        ? ` at ${(Math.round(a.altFt / 100) * 100).toLocaleString('en-US')} ft`
        : ''
    return `${stale ? 'Last seen in the air' : 'In the air'}${alt}, ${agoShort(a.seenAt, nowMs)}`
  }
  const at = a.nearestAirport ? ` at ${a.nearestAirport.name}` : ''
  if (a.landedAt) {
    return a.landingInferred
      ? `Probably landed${at} ${agoAbout(a.landedAt, nowMs)}`
      : `On the ground${at}, landed ${agoAbout(a.landedAt, nowMs)}`
  }
  return `${a.landingInferred ? 'Probably landed' : 'On the ground'}${at}, ${agoShort(a.seenAt, nowMs)}`
}

// ---------------------------------------------------------------------------
// Hints for a pickup
// ---------------------------------------------------------------------------

/** Lower is more useful to someone trying to cover a pickup. */
function hintTier(a: LiveAircraft, nm: number, nowMs: number, maxNm: number): number | null {
  const seenMin = minutesAgo(a.seenAt, nowMs)
  if (seenMin > LIVE_MAX_AGE_H * 60) return null
  if (a.phase === 'on_ground') {
    if (nm > maxNm) return null
    const landedMin = a.landedAt ? minutesAgo(a.landedAt, nowMs) : null
    return landedMin != null && landedMin <= FRESH_LANDING_H * 60 ? 0 : 1
  }
  if (nm > Math.min(maxNm, HINT_AIR_MAX_NM)) return null
  if (seenMin > HINT_AIR_MAX_AGE_MIN) return null
  return 2
}

/**
 * For each operator, the one aircraft most useful to mention for this pickup:
 * on the ground nearby and landed in the last few hours first, then on the
 * ground nearby, then in the air close by. Nearest wins inside each group.
 * Operators with nothing near the pickup are simply absent.
 *
 * `index` is the operator directory (`getFinderIndex()`), `live` the joined
 * fleet (`useLiveFleet().aircraft`). Keyed by operator key.
 */
export function liveHintsForPickup(
  index: FinderIndex,
  live: readonly LiveAircraft[],
  pickup: { code: string; lat: number; lon: number },
  nowMs: number,
  opts: { maxNm?: number } = {},
): Map<string, RankLiveHint> {
  const out = new Map<string, RankLiveHint>()
  if (!Number.isFinite(pickup.lat) || !Number.isFinite(pickup.lon)) return out
  const maxNm = opts.maxNm ?? HINT_GROUND_MAX_NM

  type Pick = { a: LiveAircraft; nm: number; tier: number; seenMs: number }
  const best = new Map<string, Pick>()
  for (const a of live) {
    const nm = haversineNm(pickup.lat, pickup.lon, a.lat, a.lon)
    const tier = hintTier(a, nm, nowMs, maxNm)
    if (tier == null) continue
    const cand: Pick = { a, nm, tier, seenMs: Date.parse(a.seenAt) || 0 }
    const prev = best.get(a.operatorKey)
    if (
      !prev ||
      cand.tier < prev.tier ||
      (cand.tier === prev.tier &&
        (cand.nm < prev.nm - 0.05 ||
          (Math.abs(cand.nm - prev.nm) <= 0.05 &&
            (cand.seenMs > prev.seenMs ||
              (cand.seenMs === prev.seenMs && cand.a.tail < prev.a.tail)))))
    ) {
      best.set(a.operatorKey, cand)
    }
  }

  for (const [key, { a, nm }] of best) {
    out.set(key, {
      tail: a.tail,
      nm: Math.round(nm * 10) / 10,
      phase: a.phase,
      seenAt: a.seenAt,
      landedAt: a.landedAt,
      landingInferred: a.landingInferred,
      text: liveHintText(a, index.byKey.get(key), pickup, nowMs),
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// Footer wording (attribution line, staff usage)
// ---------------------------------------------------------------------------

/** "18:42Z" — UTC, the way the rest of the dispatch screens show time. */
export function zuluClock(iso: string | null | undefined): string {
  if (!iso) return ''
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  return `${new Date(t).toISOString().slice(11, 16)}Z`
}

export type FeedUsageLike = {
  used24h: number
  budget: number
  feedRemaining?: number | null
  blockedUntil?: string | null
}

/** "312 of 450 requests left today" — staff only. */
export function requestsLeftText(usage: FeedUsageLike | null | undefined): string {
  if (!usage || !Number.isFinite(usage.budget) || usage.budget <= 0) return ''
  let left = Math.max(0, Math.round(usage.budget - usage.used24h))
  if (usage.feedRemaining != null && Number.isFinite(usage.feedRemaining)) {
    left = Math.min(left, Math.max(0, Math.round(usage.feedRemaining)))
  }
  return `${left.toLocaleString('en-US')} of ${Math.round(usage.budget).toLocaleString('en-US')} requests left today`
}

/** "Feed asked us to wait until 18:50Z" when it has pushed back; else ''. */
export function feedPausedText(usage: FeedUsageLike | null | undefined, nowMs: number): string {
  const until = usage?.blockedUntil ? Date.parse(usage.blockedUntil) : NaN
  if (!Number.isFinite(until) || until <= nowMs) return ''
  return `Feed asked us to wait until ${zuluClock(usage!.blockedUntil)}`
}
