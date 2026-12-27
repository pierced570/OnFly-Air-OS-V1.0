/**
 * Operator finder — answers "who do I call for this trip?".
 *
 * A ranked call list, a one-box lookup, and the data behind the map.
 * Pure TypeScript: the store hands in the directory, OnFly's call lists, the
 * ledger and the call log; nothing here does I/O, and nothing here contacts an
 * operator.
 *
 * Ranking, in order:
 *  1. Drop anyone who cannot do the trip (declined, will not carry people when
 *     people are flying, nothing but single-engine pistons for people).
 *  2. Operators on OnFly's own call list for the pickup airport, in list order.
 *  3. Approved / used before, then want-to-work-with, then new.
 *  4. Closest to the pickup.
 *  5. Cheapest aircraft class that fits.
 *  Anyone who did not answer the last two calls drops to the bottom of their
 *  group. Size limits are flagged, never used to hide an operator.
 */

import { haversineMiles, haversineNm } from '@/domain/geo'
import {
  AIRCRAFT_CLASSES,
  CLASS_SHORT,
  classOrder,
  isKnownToOnFly,
  normalizeOperatorAlias,
  resolveOperatorByName,
  statusTier,
  type AircraftClass,
  type FinderIndex,
  type FinderOperator,
} from '@/domain/operatorDirectory'

// ---------------------------------------------------------------------------
// Trip
// ---------------------------------------------------------------------------

export type FinderPlace = { code: string; lat: number; lon: number }

export type FinderTrip = {
  pickup: FinderPlace | null
  dropoff: FinderPlace | null
  /** Mechanics / passengers riding along. 0 = cargo only. */
  people: number
  weightLb: number | null
  /** Longest side of the largest piece, inches. */
  longestIn: number | null
}

/** Assumed weight per person with tools, for payload fit. */
export const PERSON_LB = 200

/**
 * Typical limits per class — planning figures for a quick fit check, not a
 * substitute for the operator's own numbers. Used to flag, never to exclude.
 */
export const CLASS_FIT: Record<
  AircraftClass,
  { seats: number; payloadLb: number; longestIn: number; legNm: number }
> = {
  'Single-engine piston': { seats: 3, payloadLb: 600, longestIn: 70, legNm: 500 },
  'Twin piston': { seats: 5, payloadLb: 1100, longestIn: 96, legNm: 900 },
  'Single-engine turboprop': { seats: 8, payloadLb: 2400, longestIn: 150, legNm: 1300 },
  'Twin turboprop': { seats: 8, payloadLb: 2600, longestIn: 140, legNm: 1500 },
  'Light jet': { seats: 6, payloadLb: 1500, longestIn: 80, legNm: 1600 },
  'Midsize jet': { seats: 8, payloadLb: 3000, longestIn: 110, legNm: 2500 },
  'Heavy jet': { seats: 12, payloadLb: 12000, longestIn: 300, legNm: 3500 },
  'Other prop': { seats: 0, payloadLb: 20000, longestIn: 400, legNm: 2000 },
}

export function tripNm(trip: FinderTrip): number | null {
  if (!trip.pickup || !trip.dropoff) return null
  return haversineNm(trip.pickup.lat, trip.pickup.lon, trip.dropoff.lat, trip.dropoff.lon)
}

function classFits(cls: AircraftClass, trip: FinderTrip, legNm: number | null): boolean {
  const fit = CLASS_FIT[cls]
  const needLb = trip.people * PERSON_LB + (trip.weightLb ?? 0)
  if (trip.people > fit.seats) return false
  if (needLb > fit.payloadLb) return false
  if (trip.longestIn != null && trip.longestIn > fit.longestIn) return false
  if (legNm != null && legNm > fit.legNm) return false
  return true
}

// ---------------------------------------------------------------------------
// Call log
// ---------------------------------------------------------------------------

export const CALL_RESULTS = ['quoted', 'no_answer', 'no_plane', 'wont_do'] as const
export type CallResult = (typeof CALL_RESULTS)[number]

export const CALL_RESULT_LABEL: Record<CallResult, string> = {
  quoted: 'Quoted',
  no_answer: 'No answer',
  no_plane: 'No plane',
  wont_do: 'Will not do it',
}

export type CallLogEntry = {
  id: string
  operatorKey: string
  /** ISO UTC. */
  at: string
  /** Who made the call. */
  by: string
  result: CallResult
  /** Operator's price when quoted. Internal — never shown to another operator. */
  price?: number | null
  note?: string
  pickup?: string
  dropoff?: string
  people?: number
}

export type CallSummary = {
  total: number
  last: CallLogEntry
  lastQuote: CallLogEntry | null
  /** Latest note on any call. */
  lastNote: string
  /** No-answers in a row, counting back from the most recent call. */
  noAnswerStreak: number
  /** True once anyone picked up — the number works. */
  everAnswered: boolean
}

/** A cold streak this long pushes an operator down the list. */
export const NO_ANSWER_PUSH_DOWN = 2

export function summarizeCalls(entries: CallLogEntry[]): Map<string, CallSummary> {
  const byOp = new Map<string, CallLogEntry[]>()
  for (const e of entries) {
    const list = byOp.get(e.operatorKey)
    if (list) list.push(e)
    else byOp.set(e.operatorKey, [e])
  }
  const out = new Map<string, CallSummary>()
  for (const [key, list] of byOp) {
    list.sort((a, b) => b.at.localeCompare(a.at))
    let streak = 0
    for (const e of list) {
      if (e.result !== 'no_answer') break
      streak++
    }
    out.set(key, {
      total: list.length,
      last: list[0]!,
      lastQuote: list.find((e) => e.result === 'quoted' && e.price != null) ?? null,
      lastNote: list.find((e) => e.note?.trim())?.note?.trim() ?? '',
      noAnswerStreak: streak,
      everAnswered: list.some((e) => e.result !== 'no_answer'),
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// Past prices (from the financial ledger)
// ---------------------------------------------------------------------------

export type LedgerRow = {
  vendor_name?: string | null
  vendor_amount?: number | null
  date_of_flight?: string | null
  route_text?: string | null
  aircraft_type?: string | null
}

export type PastTrip = {
  date: string
  amount: number
  route: string
  aircraftType: string
  /** Live-leg distance when both ends are known airports. */
  nm: number | null
}

export type PriceSummary = {
  trips: number
  last: PastTrip
  /** Median paid per live-leg NM, when at least three priced trips have a route. */
  typicalPerNm: number | null
  /** Most recent trips first, capped. */
  recent: PastTrip[]
}

export type AirportLookup = (code: string) => { lat: number; lon: number } | null

/** "KCAK → KHPN · KHPN → KCAK" → total NM over each leg. */
export function routeNm(route: string, lookup: AirportLookup): number | null {
  let total = 0
  let legs = 0
  for (const leg of route.split(/[·;|]/)) {
    const codes = leg.toUpperCase().match(/[A-Z0-9]{3,4}/g) ?? []
    for (let i = 0; i + 1 < codes.length; i++) {
      const a = lookup(codes[i]!)
      const b = lookup(codes[i + 1]!)
      if (!a || !b) return null
      total += haversineNm(a.lat, a.lon, b.lat, b.lon)
      legs++
    }
  }
  return legs ? total : null
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2
}

/** What OnFly has paid each operator, keyed by operator. */
export function buildPriceHistory(
  index: FinderIndex,
  ledger: LedgerRow[],
  lookup: AirportLookup,
): Map<string, PriceSummary> {
  const byOp = new Map<string, PastTrip[]>()
  const resolved = new Map<string, string | null>()
  for (const row of ledger) {
    const vendor = (row.vendor_name ?? '').trim()
    const amount = Number(row.vendor_amount)
    const date = (row.date_of_flight ?? '').trim()
    if (!vendor || !Number.isFinite(amount) || amount <= 0 || !date) continue
    let key = resolved.get(vendor)
    if (key === undefined) {
      key = resolveOperatorByName(index, vendor)?.key ?? null
      resolved.set(vendor, key)
    }
    if (!key) continue
    const route = (row.route_text ?? '').trim()
    const trip: PastTrip = {
      date,
      amount,
      route,
      aircraftType: (row.aircraft_type ?? '').trim(),
      nm: route ? routeNm(route, lookup) : null,
    }
    const list = byOp.get(key)
    if (list) list.push(trip)
    else byOp.set(key, [trip])
  }
  const out = new Map<string, PriceSummary>()
  for (const [key, trips] of byOp) {
    trips.sort((a, b) => b.date.localeCompare(a.date))
    const rates = trips
      .filter((t) => t.nm != null && t.nm >= 50)
      .map((t) => t.amount / t.nm!)
    out.set(key, {
      trips: trips.length,
      last: trips[0]!,
      typicalPerNm: rates.length >= 3 ? median(rates) : null,
      recent: trips.slice(0, 5),
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// This lane before — what the same route cost, and who flew it
// ---------------------------------------------------------------------------

export type LaneOperator = {
  operatorKey: string | null
  /** The name as the ledger has it when the operator is not in the directory. */
  name: string
  trips: number
  typical: number
  lastDate: string
}

export type LaneHistory = {
  /** True when both ends matched; false when it is every trip out of the pickup. */
  exact: boolean
  trips: number
  low: number
  high: number
  typical: number
  last: { date: string; amount: number; name: string; operatorKey: string | null; aircraftType: string }
  /** Most-used first. */
  operators: LaneOperator[]
}

/** KCAK and CAK are the same airport for matching ledger routes. */
function laneCode(code: string): string {
  const c = code.trim().toUpperCase()
  return c.length === 4 && c.startsWith('K') ? c.slice(1) : c
}

/**
 * Past trips on this lane from the ledger: pickup → drop-off when both are
 * given (any leg of the trip), otherwise every trip that started at the pickup.
 * Amounts are what OnFly paid the operator — never what the client paid.
 */
export function buildLaneHistory(
  index: FinderIndex,
  ledger: LedgerRow[],
  pickup: string,
  dropoff?: string | null,
): LaneHistory | null {
  const from = laneCode(pickup)
  const to = dropoff ? laneCode(dropoff) : null
  if (!from) return null
  type Hit = { date: string; amount: number; vendor: string; aircraftType: string }
  const hits: Hit[] = []
  for (const row of ledger) {
    const amount = Number(row.vendor_amount)
    const date = (row.date_of_flight ?? '').trim()
    const vendor = (row.vendor_name ?? '').trim()
    const route = (row.route_text ?? '').trim()
    if (!route || !date || !vendor || !Number.isFinite(amount) || amount <= 0) continue
    let match = false
    const legs = route.split(/[·;|]/)
    for (let li = 0; li < legs.length && !match; li++) {
      const codes = (legs[li]!.toUpperCase().match(/[A-Z0-9]{3,4}/g) ?? []).map(laneCode)
      if (to) {
        for (let i = 0; i + 1 < codes.length; i++) {
          if (codes[i] === from && codes[i + 1] === to) match = true
        }
      } else if (li === 0 && codes[0] === from) {
        match = true
      }
    }
    if (match) hits.push({ date, amount, vendor, aircraftType: (row.aircraft_type ?? '').trim() })
  }
  if (!hits.length) return null
  hits.sort((a, b) => b.date.localeCompare(a.date))
  const resolved = new Map<string, FinderOperator | null>()
  const opFor = (vendor: string) => {
    let op = resolved.get(vendor)
    if (op === undefined) {
      op = resolveOperatorByName(index, vendor)
      resolved.set(vendor, op)
    }
    return op
  }
  const groups = new Map<string, { op: FinderOperator | null; name: string; amounts: number[]; lastDate: string }>()
  for (const h of hits) {
    const op = opFor(h.vendor)
    const id = op ? op.key : `name:${normalizeOperatorAlias(h.vendor)}`
    const g = groups.get(id)
    if (g) g.amounts.push(h.amount)
    else groups.set(id, { op, name: op ? op.displayName : h.vendor, amounts: [h.amount], lastDate: h.date })
  }
  const amounts = hits.map((h) => h.amount)
  const lastOp = opFor(hits[0]!.vendor)
  return {
    exact: to != null,
    trips: hits.length,
    low: Math.min(...amounts),
    high: Math.max(...amounts),
    typical: median(amounts),
    last: {
      date: hits[0]!.date,
      amount: hits[0]!.amount,
      name: lastOp ? lastOp.displayName : hits[0]!.vendor,
      operatorKey: lastOp ? lastOp.key : null,
      aircraftType: hits[0]!.aircraftType,
    },
    operators: [...groups.values()]
      .map((g) => ({
        operatorKey: g.op ? g.op.key : null,
        name: g.name,
        trips: g.amounts.length,
        typical: median(g.amounts),
        lastDate: g.lastDate,
      }))
      .sort((a, b) => b.trips - a.trips || a.typical - b.typical),
  }
}

// ---------------------------------------------------------------------------
// OnFly's own call lists (per client + airport)
// ---------------------------------------------------------------------------

export type CallListEntryLike = {
  rank: number
  company_name: string
  contact_phone?: string
  company_phone?: string
  phone_24hr?: string
  call_out_time?: string
  operator_base_icao?: string
}

export type CallListLike = {
  client_name: string
  base_icao: string | null
  base_label?: string
  entries: CallListEntryLike[]
}

export type CallListInfo = {
  /** Best number to dial: 24-hr line first, then the contact line. */
  phone: string
  phone24: string
  callout: string
  /** Position on the call list for the trip's pickup airport, if there is one. */
  pickupRank: number | null
  pickupList: string
}

/** Join OnFly's call lists to the directory; note who is on the pickup's list. */
export function buildCallListInfo(
  index: FinderIndex,
  lists: CallListLike[],
  pickupCode: string | null,
): Map<string, CallListInfo> {
  const out = new Map<string, CallListInfo>()
  const pickup = (pickupCode ?? '').toUpperCase()
  for (const list of lists) {
    const isPickup = Boolean(pickup) && (list.base_icao ?? '').toUpperCase() === pickup
    for (const e of list.entries) {
      const op = resolveOperatorByName(index, e.company_name)
      if (!op) continue
      const phone24 = (e.phone_24hr ?? '').trim()
      const phone = phone24 || (e.contact_phone ?? '').trim() || (e.company_phone ?? '').trim()
      const cur = out.get(op.key)
      const next: CallListInfo = cur ?? {
        phone,
        phone24,
        callout: (e.call_out_time ?? '').trim(),
        pickupRank: null,
        pickupList: '',
      }
      if (!next.phone && phone) next.phone = phone
      if (!next.phone24 && phone24) next.phone24 = phone24
      if (!next.callout && e.call_out_time) next.callout = e.call_out_time.trim()
      if (isPickup && (next.pickupRank == null || e.rank < next.pickupRank)) {
        next.pickupRank = e.rank
        next.pickupList = `${list.client_name} ${pickup.replace(/^K/, '')}`.trim()
      }
      out.set(op.key, next)
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Ranked call list
// ---------------------------------------------------------------------------

export type FinderSort = 'recommended' | 'closest' | 'price'

export type RankOptions = {
  /** Farthest base to consider, NM from the pickup. */
  maxNm: number
  showHidden: boolean
  /** Limit to these classes; null/empty = any. */
  classes?: AircraftClass[] | null
  sort?: FinderSort
}

export type RankContext = {
  callLists?: Map<string, CallListInfo>
  calls?: Map<string, CallSummary>
  prices?: Map<string, PriceSummary>
}

export type RankedOperator = {
  operator: FinderOperator
  /** NM from the operator's base to the pickup. */
  nm: number
  /** Cheapest class they hold that fits the trip; null when no fleet is on file. */
  fitClass: AircraftClass | null
  /** True when even their biggest usable class looks too small or short-legged. */
  tooSmall: boolean
  /** Aircraft in the fitting class. */
  fitCount: number
  phone: string
  phoneSource: PhoneSource
  callout: string
  callList: CallListInfo | null
  calls: CallSummary | null
  price: PriceSummary | null
  /** Rough cost for this trip from their past $/NM, when known. */
  estimate: number | null
  /** Short "why they are here" lines for the card. */
  reasons: string[]
  /** Things to check before relying on them. */
  flags: string[]
}

export type CallListResult = {
  ranked: RankedOperator[]
  /** Operators left off, by reason — shown as a footnote, never silently. */
  left: {
    declined: number
    hidden: number
    wontCarryPeople: number
    noFittingAircraft: number
    tooFar: number
    noBaseOnFile: number
  }
}

export type PhoneSource = 'call list' | 'confirmed' | 'web, not confirmed' | ''

/**
 * Best number to dial: OnFly's own call list first, then the number on file.
 * A number counts as confirmed once it is marked so, or once anyone answered.
 */
export function operatorContact(
  op: FinderOperator,
  callList: CallListInfo | null,
  calls: CallSummary | null,
): { phone: string; phoneSource: PhoneSource; callout: string } {
  const listPhone = callList?.phone ?? ''
  const phone = listPhone || op.phone
  const phoneSource: PhoneSource = !phone
    ? ''
    : listPhone
      ? 'call list'
      : op.phoneConfirmed || calls?.everAnswered
        ? 'confirmed'
        : 'web, not confirmed'
  return { phone, phoneSource, callout: callList?.callout || op.callout }
}

function distanceBucket(nm: number): number {
  if (nm <= 75) return 0
  if (nm <= 150) return 1
  if (nm <= 250) return 2
  if (nm <= 400) return 3
  return 4
}

/** Classes this operator could put on the trip. */
function usableClasses(
  op: FinderOperator,
  trip: FinderTrip,
  only: AircraftClass[] | null | undefined,
): AircraftClass[] {
  return AIRCRAFT_CLASSES.filter((cls) => {
    if (!(op.classCounts[cls] ?? 0)) return false
    if (cls === 'Other prop') return false
    if (trip.people > 0 && cls === 'Single-engine piston') return false
    if (only?.length && !only.includes(cls)) return false
    return true
  })
}

export function rankCallList(
  index: FinderIndex,
  trip: FinderTrip,
  opts: RankOptions,
  ctx: RankContext = {},
): CallListResult {
  const left = {
    declined: 0,
    hidden: 0,
    wontCarryPeople: 0,
    noFittingAircraft: 0,
    tooFar: 0,
    noBaseOnFile: 0,
  }
  const ranked: RankedOperator[] = []
  if (!trip.pickup) return { ranked, left }
  const legNm = tripNm(trip)

  for (const op of index.operators) {
    if (!op.active) continue
    if (statusTier(op.status) === 9) {
      left.declined++
      continue
    }
    const callList = ctx.callLists?.get(op.key) ?? null
    const onPickupList = callList?.pickupRank != null
    if (op.hidden && !opts.showHidden && !isKnownToOnFly(op)) {
      left.hidden++
      continue
    }
    if (trip.people > 0 && op.carriesMechanics === 'No') {
      left.wontCarryPeople++
      continue
    }
    const usable = usableClasses(op, trip, opts.classes)
    // An operator OnFly already works with stays on the list even when the
    // directory holds no tails for them — the dispatcher just has to ask.
    const fleetUnknown = !op.aircraft.length && isKnownToOnFly(op) && !opts.classes?.length
    if (!usable.length && !fleetUnknown) {
      left.noFittingAircraft++
      continue
    }
    if (op.lat == null || op.lon == null) {
      left.noBaseOnFile++
      continue
    }
    const nm = haversineNm(op.lat, op.lon, trip.pickup.lat, trip.pickup.lon)
    if (nm > opts.maxNm && !onPickupList) {
      left.tooFar++
      continue
    }

    const fitting = usable.find((cls) => classFits(cls, trip, legNm))
    const fitClass = fitting ?? usable[usable.length - 1] ?? null
    const tooSmall = !fitting && fitClass != null
    const calls = ctx.calls?.get(op.key) ?? null
    const price = ctx.prices?.get(op.key) ?? null

    const { phone, phoneSource } = operatorContact(op, callList, calls)

    const reasons: string[] = []
    if (onPickupList) reasons.push(`#${callList!.pickupRank} on your ${callList!.pickupList} call list`)
    reasons.push(op.status === 'New' ? 'New — not used yet' : op.status)
    reasons.push(`${Math.round(nm)} NM from ${trip.pickup.code.replace(/^K/, '')}`)
    if (fitClass == null) reasons.push('Fleet not on file')
    else reasons.push(tooSmall ? `${CLASS_SHORT[fitClass]} — check it can do this trip` : `${CLASS_SHORT[fitClass]} fits`)

    const flags: string[] = []
    if (!op.baseConfirmed) flags.push('Base not confirmed')
    if (phoneSource === 'web, not confirmed') flags.push('Phone from the web — not confirmed')
    if (!phone) flags.push('No phone on file')
    if (statusTier(op.status) === 3) flags.push('Lead only — approve insurance and certificate before booking')
    if (trip.people > 0 && op.carriesMechanics === 'Unknown') flags.push('Ask if they carry mechanics')
    if ((calls?.noAnswerStreak ?? 0) >= NO_ANSWER_PUSH_DOWN) {
      flags.push(`No answer on the last ${calls!.noAnswerStreak} calls`)
    }
    if (tooSmall) flags.push('Check payload, door size and range with them')
    if (fitClass == null) flags.push('No aircraft on file — ask what they have')

    ranked.push({
      operator: op,
      nm,
      fitClass,
      tooSmall,
      fitCount: fitClass ? (op.classCounts[fitClass] ?? 0) : 0,
      phone,
      phoneSource,
      callout: callList?.callout || op.callout,
      callList,
      calls,
      price,
      estimate:
        price?.typicalPerNm != null && legNm != null
          ? Math.round((price.typicalPerNm * legNm) / 50) * 50
          : null,
      reasons,
      flags,
    })
  }

  const sort = opts.sort ?? 'recommended'
  const recommendedKey = (r: RankedOperator): number[] => {
    const onList = r.callList?.pickupRank != null
    return [
      onList ? 0 : statusTier(r.operator.status),
      (r.calls?.noAnswerStreak ?? 0) >= NO_ANSWER_PUSH_DOWN ? 1 : 0,
      onList ? r.callList!.pickupRank! : 0,
      r.tooSmall ? 1 : 0,
      distanceBucket(r.nm),
      r.fitClass ? classOrder(r.fitClass) : AIRCRAFT_CLASSES.length,
      r.nm,
    ]
  }
  const compareKeys = (a: number[], b: number[]): number => {
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return a[i]! - b[i]!
    }
    return 0
  }
  ranked.sort((a, b) => {
    if (sort === 'closest') return a.nm - b.nm
    if (sort === 'price') {
      const pa = a.estimate ?? a.price?.last.amount ?? Infinity
      const pb = b.estimate ?? b.price?.last.amount ?? Infinity
      if (pa !== pb) return pa - pb
    }
    return (
      compareKeys(recommendedKey(a), recommendedKey(b)) ||
      a.operator.displayName.localeCompare(b.operator.displayName)
    )
  })
  return { ranked, left }
}

// ---------------------------------------------------------------------------
// One-box lookup: tail, operator, model or city
// ---------------------------------------------------------------------------

export type SearchHit =
  | {
      kind: 'aircraft'
      score: number
      operator: FinderOperator
      tail: string
      model: string
      cls: AircraftClass
      check: string
    }
  | {
      kind: 'operator'
      score: number
      operator: FinderOperator
      /** Why it matched, e.g. "Also called Sonrise" or "3 × King Air 200". */
      matched: string
    }

function looksLikeTail(q: string): boolean {
  return /^N?\d[0-9A-Z]{0,5}$/i.test(q) || /^N\d/i.test(q)
}

export function searchDirectory(index: FinderIndex, rawQuery: string, limit = 40): SearchHit[] {
  const q = rawQuery.trim()
  if (q.length < 2) return []
  const upper = q.toUpperCase().replace(/[^A-Z0-9]/g, '')
  const lower = q.toLowerCase()
  const norm = normalizeOperatorAlias(q)
  const hits: SearchHit[] = []
  const tailish = looksLikeTail(upper)
  // A full tail (N + digits + letters) is never a model name.
  const modelish = q.length >= 3 && !/^N\d+[A-Z]{0,2}$/.test(upper)

  for (const op of index.operators) {
    // --- operator-level match
    let score = 0
    let matched = ''
    const names: [string, string][] = [
      [op.name, ''],
      [op.weCallThem, `Also called ${op.weCallThem}`],
      ...op.aliases.map((a): [string, string] => [a, `Also seen as ${a}`]),
    ]
    for (const [name, why] of names) {
      if (!name) continue
      const n = normalizeOperatorAlias(name)
      const l = name.toLowerCase()
      let s = 0
      if (norm && n === norm) s = 95
      else if (l.startsWith(lower)) s = 75
      else if (norm && n.split(' ').some((w) => w.startsWith(norm))) s = 62
      else if (l.includes(lower)) s = 50
      if (s > score) {
        score = s
        matched = why
      }
    }
    if (op.certificate && op.certificate === upper && score < 90) {
      score = 90
      matched = `Certificate ${op.certificate}`
    }
    if (!score && op.base && op.base.toLowerCase().includes(lower)) {
      score = 40
      matched = `Based ${op.base}`
    }
    if (!score && q.length >= 4 && op.faaOffice.toLowerCase().includes(lower)) {
      score = 25
      matched = `FAA office ${op.faaOffice}`
    }

    // --- aircraft-level match
    const modelCounts = new Map<string, number>()
    for (const ac of op.aircraft) {
      if (tailish) {
        const t = ac.tail
        const bare = upper.startsWith('N') ? upper : `N${upper}`
        const s =
          t === upper || t === bare
            ? 100
            : t.startsWith(upper) && upper.startsWith('N')
              ? 80
              : t.startsWith(bare)
                ? 55
                : 0
        if (s) {
          hits.push({
            kind: 'aircraft',
            score: s + (ac.active ? 0 : -5),
            operator: op,
            tail: t,
            model: ac.model,
            cls: ac.cls,
            check: ac.check,
          })
        }
      }
      // "727" is a model as well as the start of a tail number — match both.
      if (modelish && ac.active && ac.model.toLowerCase().includes(lower)) {
        modelCounts.set(ac.model, (modelCounts.get(ac.model) ?? 0) + 1)
      }
    }
    let byModel = false
    if (modelCounts.size && score < 60) {
      const total = [...modelCounts.values()].reduce((a, b) => a + b, 0)
      const [topModel] = [...modelCounts.entries()].sort((a, b) => b[1] - a[1])[0]!
      score = 60 + Math.min(9, total)
      matched = `${total} × ${modelCounts.size === 1 ? topModel : `${topModel} and similar`}`
      byModel = true
    }

    if (score) {
      // Operators OnFly already works with float up — to the top for a model
      // search ("who do we know with a King Air 200?").
      const bump = isKnownToOnFly(op) ? (byModel ? 12 : 3) : 0
      hits.push({ kind: 'operator', score: score + bump + (op.active ? 0 : -10), operator: op, matched })
    }
  }

  hits.sort(
    (a, b) =>
      b.score - a.score ||
      a.operator.displayName.localeCompare(b.operator.displayName) ||
      (a.kind === 'aircraft' && b.kind === 'aircraft' ? a.tail.localeCompare(b.tail) : 0),
  )
  return hits.slice(0, limit)
}

// ---------------------------------------------------------------------------
// Map data
// ---------------------------------------------------------------------------

/** Where an aircraft was last seen, when the dot is drawn there. */
export type MapDotLive = {
  phase: 'airborne' | 'on_ground'
  /** ISO time of the sighting. */
  seenAt: string
  /** ISO time it landed where it sits; null in the air or when not known. */
  landedAt: string | null
  /** Nobody saw the landing: it went quiet low and slow. */
  landingInferred: boolean
  altFt: number
  gsKt: number
  trackDeg: number | null
  /** The field it is sitting at (on the ground only). */
  airport: { code: string; name: string; nm: number } | null
}

export type MapDot = {
  tail: string
  cls: AircraftClass
  model: string
  operatorKey: string
  operatorName: string
  /** OnFly has used / approved / wants this operator. */
  known: boolean
  lat: number
  lon: number
  /**
   * Set when the dot is drawn where the aircraft was last seen (in the last
   * 24 hours). Absent = drawn at its operator's home base. Seen there is not
   * the same as available there.
   */
  live?: MapDotLive
}

/** A last-seen aircraft, as much of it as the map needs (see `LiveAircraft`). */
export type MapLiveAircraft = {
  tail: string
  operatorKey: string
  lat: number
  lon: number
  altFt: number
  gsKt: number
  trackDeg: number | null
  phase: 'airborne' | 'on_ground'
  seenAt: string
  landedAt: string | null
  landingInferred: boolean
  nearestAirport?: { code: string; name: string; nm: number }
}

/** A sighting older than this no longer moves a dot off its home base. */
export const MAP_LIVE_MAX_AGE_H = 24

const GOLDEN_ANGLE = 2.399963229728653

/**
 * One dot per aircraft. An aircraft seen in the last 24 hours (`opts.live`) is
 * drawn where it was seen; every other aircraft sits at its operator's base,
 * fanned out in a small spiral so a fleet of forty does not stack on a single
 * point.
 */
export function buildMapDots(
  index: FinderIndex,
  opts: {
    showHidden?: boolean
    live?: readonly MapLiveAircraft[] | null
    nowMs?: number
  } = {},
): MapDot[] {
  const dots: MapDot[] = []
  for (const op of index.operators) {
    if (!op.active || op.lat == null || op.lon == null) continue
    if (statusTier(op.status) === 9) continue
    const known = isKnownToOnFly(op)
    if (op.hidden && !opts.showHidden && !known) continue
    const lonScale = 1 / Math.max(0.3, Math.cos((op.lat * Math.PI) / 180))
    let i = 0
    for (const ac of op.aircraft) {
      if (!ac.active) continue
      const r = 0.012 * Math.sqrt(i)
      const a = i * GOLDEN_ANGLE
      dots.push({
        tail: ac.tail,
        cls: ac.cls,
        model: ac.model,
        operatorKey: op.key,
        operatorName: op.displayName,
        known,
        lat: op.lat + r * Math.sin(a),
        lon: op.lon + r * Math.cos(a) * lonScale,
      })
      i++
    }
  }
  return opts.live?.length ? placeLiveDots(dots, opts.live, opts.nowMs ?? Date.now()) : dots
}

/**
 * Move the dots of aircraft seen in the last 24 hours to where they were seen.
 * Dots with no recent sighting are returned untouched (same objects), at base.
 */
export function placeLiveDots(
  dots: MapDot[],
  live: readonly MapLiveAircraft[] | null | undefined,
  nowMs: number,
): MapDot[] {
  if (!live?.length) return dots
  const cutoff = nowMs - MAP_LIVE_MAX_AGE_H * 3600_000
  const seen = new Map<string, MapLiveAircraft>()
  for (const a of live) {
    const t = Date.parse(a.seenAt)
    if (!Number.isFinite(t) || t < cutoff) continue
    if (!Number.isFinite(a.lat) || !Number.isFinite(a.lon)) continue
    seen.set(`${a.tail.toUpperCase()}|${a.operatorKey}`, a)
  }
  if (!seen.size) return dots
  return dots.map((d) => {
    const a = seen.get(`${d.tail.toUpperCase()}|${d.operatorKey}`)
    if (!a) return d
    return {
      ...d,
      lat: a.lat,
      lon: a.lon,
      live: {
        phase: a.phase,
        seenAt: a.seenAt,
        landedAt: a.landedAt,
        landingInferred: a.landingInferred,
        altFt: a.altFt,
        gsKt: a.gsKt,
        trackDeg: a.trackDeg,
        airport: a.nearestAirport ?? null,
      },
    }
  })
}

export type NearbyDot = MapDot & { miles: number }

/** Aircraft within `miles` (statute) of a point, nearest first. */
export function dotsWithin(dots: MapDot[], lat: number, lon: number, miles = 50): NearbyDot[] {
  // Cheap box test first — 1° of latitude is ~69 statute miles.
  const dLat = miles / 69
  const dLon = miles / (69 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)))
  const out: NearbyDot[] = []
  for (const d of dots) {
    if (Math.abs(d.lat - lat) > dLat || Math.abs(d.lon - lon) > dLon) continue
    const m = haversineMiles(lat, lon, d.lat, d.lon)
    if (m <= miles) out.push({ ...d, miles: m })
  }
  return out.sort((a, b) => a.miles - b.miles)
}
