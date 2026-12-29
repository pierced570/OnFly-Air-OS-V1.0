/**
 * All Time Info — the automatic log of every request and trip.
 *
 * One row per request or trip, built from what the app already records on the
 * trip (its state, its events, its legs, its quotes). Nobody types anything
 * into this log. A moment that was never recorded is a blank, never a guess.
 *
 * Pure TypeScript: no React, no storage, no network. Every time in a row is a
 * UTC ISO string; local times are produced only for display and for the CSV.
 */

import { parseDims } from '@/domain/dimsParser'

/* ------------------------------------------------------------------ */
/* Event kinds this log reads. The first five are recorded for the log. */
/* ------------------------------------------------------------------ */

/** Where a request came from and when it was written down. */
export const MOMENT_REQUEST_LOGGED = 'request_logged'
/** A quote went to the client: when, the price and each option. */
export const MOMENT_QUOTE_SENT = 'quote_sent'
/** A job was booked straight from New job (no quote step). */
export const MOMENT_JOB_BOOKED = 'job_booked'
/** The flight feed gave an actual takeoff time. */
export const MOMENT_AIRBORNE = 'airborne_logged'
/** The flight feed gave an actual landing time. */
export const MOMENT_LANDED = 'landed_logged'

/** Every event kind the log needs when it reads trips from the database. */
export const LOG_EVENT_KINDS: readonly string[] = [
  MOMENT_REQUEST_LOGGED,
  MOMENT_QUOTE_SENT,
  MOMENT_JOB_BOOKED,
  MOMENT_AIRBORNE,
  MOMENT_LANDED,
  'state_transition',
  'trip_discarded',
  'created_from_request',
  'created_from_estimate',
  'quick_dispatch',
  'desk_scratch_spool',
  'hard_quote_sent',
  'hard_quote_accepted',
  'hard_quote_declined',
  'desk_approve_trip',
  'adsb_actual_applied',
  'one_tap_checkin',
]

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export type LogSource = 'portal' | 'new_job' | 'email' | ''

export type LogOutcome =
  | 'no_quote'
  | 'quoted'
  | 'booked'
  | 'flown'
  | 'delivered'
  | 'lost'
  | 'cancelled'
  | 'deleted'

/** What the outcome filter offers. Lost and cancelled sit together. */
export type LogOutcomeFilter =
  | 'all'
  | 'quoted'
  | 'booked'
  | 'flown'
  | 'delivered'
  | 'lost_cancelled'
  | 'deleted'
  | 'no_quote'

export type LogQuoteOption = {
  label: string
  price: number | null
  aircraft_type: string
}

export type LogQuote = {
  /** UTC ISO time the quote went out. */
  at: string
  /** The quoted price (the lowest option when there are several). */
  price: number | null
  options: LogQuoteOption[]
}

export type LogRow = {
  trip_id: string
  /** Trip code staff know it by (falls back to the trip number). */
  trip: string
  received_at: string
  source: LogSource
  client: string
  from: string
  to: string
  route: string
  people: number | null
  pieces: number | null
  weight_lb: number | null
  /** What moved, in the words written on the job. */
  cargo: string
  quotes: LogQuote[]
  quote_count: number
  /** Latest quote. */
  quote_sent_at: string
  quote_price: number | null
  outcome: LogOutcome
  outcome_reason: string
  booked_at: string
  operator: string
  aircraft_type: string
  tail: string
  airborne_at: string
  /** feed = the flight feed gave it; staff = the time staff marked the job under way. */
  airborne_from: 'feed' | 'staff' | ''
  landed_at: string
  delivered_at: string
  /** When the trip was lost, cancelled or deleted. */
  ended_at: string
  client_price: number | null
  operator_cost: number | null
  margin: number | null
  referral: string
  referral_id: string
  referral_percent: number | null
  /** The flat dollar fee agreed at booking, for a referrer on a flat fee. */
  referral_flat: number | null
  /** yyyy-mm-dd the trip flies (or was booked) — the month referrals count it in. */
  trip_date: string
}

type EventLike = {
  at: string
  kind: string
  actor?: string
  payload?: Record<string, unknown>
}

type LegLike = {
  type?: string
  origin?: string
  dest?: string
  est_start?: string | null
  est_end?: string | null
  actual_start?: string | null
  actual_end?: string | null
}

type OfferLike = {
  state: string
  operator_name?: string
  tail?: string
  type_name?: string | null
  price_net?: number | null
}

/** The parts of a trip the log reads. A trip store row fits this as it is. */
export type LogTripInput = {
  id: string
  ref?: number
  code?: string
  state: string
  lane?: string
  client_name?: string | null
  payload_summary?: string
  lost_reason?: string
  request_id?: string
  quick?: {
    client_name?: string
    operator_name?: string
    aircraft_type?: string
    tail?: string
    vendor_cost?: number
    client_price?: number
    referred_by?: string
    referral_id?: string | null
    notes?: string
    legs?: Array<{
      origin_icao?: string
      dest_icao?: string
      date?: string
      pax?: number
    }>
  } | null
  hard_quote?: {
    total?: number
    sent_at?: string
    client_decision?: 'accepted' | 'declined'
    accepted_at?: string
    options?: Array<{
      offer_id?: string
      label?: string
      client_total?: number
      type_name?: string | null
      operator_name?: string
      tail?: string | null
    }>
  } | null
  invoice?: { total?: number } | null
  offers?: OfferLike[]
  events?: EventLike[]
  eta_chain?: LegLike[]
  legs?: LegLike[]
  passengers?: unknown[]
  portal_cargo?: { dims?: string; total_weight_lbs?: number | '' } | null
  referral?: {
    id: string | null
    name: string
    share_amount?: number | null
    percent?: number | null
    flat?: number | null
  } | null
}

/** Facts about a trip that live beside it rather than on it. */
export type LogTripExtras = {
  /** When the trip row was first saved (database `created_at`). */
  created_at?: string | null
  /** Set when the trip was deleted from the desk. */
  discarded_at?: string | null
  /** The request this trip answers, when the app still has it. */
  request?: { source?: string; created_at?: string } | null
  /** Figures from the trip's Financials line, when there is one. */
  financial?: {
    client_price?: number | null
    operator_cost?: number | null
    referral_name?: string | null
  } | null
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

const BOOKED_OR_LATER = new Set([
  'booked',
  'in_progress',
  'delivered',
  'invoiced',
  'closed',
  'cancelled',
])

function ms(iso: string | null | undefined): number | null {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : null
}

/** A usable UTC ISO string, or '' when the value is not a time. */
function iso(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return ''
  const t = Date.parse(value)
  return Number.isFinite(t) ? new Date(t).toISOString() : ''
}

function money(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n) || n <= 0) return null
  return Math.round(n * 100) / 100
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function sortedEvents(events: EventLike[] | undefined): EventLike[] {
  return [...(events ?? [])].sort((a, b) => (ms(a.at) ?? 0) - (ms(b.at) ?? 0))
}

function firstOf(events: EventLike[], kinds: string[]): EventLike | null {
  const set = new Set(kinds)
  return events.find((e) => set.has(e.kind)) ?? null
}

function lastOf(events: EventLike[], kinds: string[]): EventLike | null {
  const set = new Set(kinds)
  for (let i = events.length - 1; i >= 0; i--) {
    if (set.has(events[i]!.kind)) return events[i]!
  }
  return null
}

function enteredState(events: EventLike[], state: string, pick: 'first' | 'last'): EventLike | null {
  const hits = events.filter(
    (e) => e.kind === 'state_transition' && String(e.payload?.to ?? '') === state,
  )
  if (!hits.length) return null
  return pick === 'first' ? hits[0]! : hits[hits.length - 1]!
}

function airLeg(trip: LogTripInput): LegLike | null {
  return (
    trip.eta_chain?.find((l) => l.type === 'air_leg') ??
    trip.legs?.find((l) => l.type === 'air_leg') ??
    null
  )
}

/** Split "KDAL→KAUS · KAUS→KHOU" into its first origin and last destination. */
export function routeEnds(lane: string): { from: string; to: string } {
  const legs = lane
    .split(/\s+·\s+|\s*;\s*/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (!legs.length) return { from: '', to: '' }
  const ends = (leg: string) => leg.split(/\s*(?:→|->|➝|\bto\b)\s*/i).map((p) => p.trim())
  const first = ends(legs[0]!)
  const last = ends(legs[legs.length - 1]!)
  return {
    from: first[0] ?? '',
    to: last.length > 1 ? (last[last.length - 1] ?? '') : '',
  }
}

/** Unique non-empty lines, in order — the same cargo line is often saved twice. */
function uniqueLines(parts: Array<string | undefined | null>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of parts) {
    for (const raw of String(part ?? '').split(/[;\n]+/)) {
      const line = raw.trim()
      const key = line.toLowerCase()
      if (!line || seen.has(key)) continue
      seen.add(key)
      out.push(line)
    }
  }
  return out
}

/** "2 skids", "3 pallets", "1 crate" — a count of things written in plain words. */
const PIECE_WORDS =
  /\b(\d{1,4})\s*(?:x\s*)?(?:skids?|pallets?|crates?|boxes|box|pieces?|pcs?|cartons?|drums?|totes?|cases?|bags?)\b/gi
/** "400 lb", "1,200 lbs", "180 kg" — a weight written in plain words. */
const WEIGHT_WORDS = /\b(\d[\d,]*(?:\.\d+)?)\s*(lbs?|pounds?|kgs?|kilograms?)\b(\s*(?:each|ea)\b)?/i
const LB_PER_KG = 2.20462

/**
 * Pieces and weight from one line that gives no dimensions, read as written:
 * "1 crate 400 lb" is 1 piece and 400 lb, "2 skids 600 lb each" is 2 and 1,200.
 */
function plainCargo(line: string): { pieces: number; weight: number } {
  let pieces = 0
  for (const m of line.matchAll(PIECE_WORDS)) pieces += Number(m[1]) || 0
  let weight = 0
  const w = WEIGHT_WORDS.exec(line)
  if (w) {
    const n = Number(w[1]!.replace(/,/g, ''))
    const lb = /^k/i.test(w[2]!) ? n * LB_PER_KG : n
    weight = w[3] && pieces > 1 ? lb * pieces : lb
  }
  return { pieces, weight }
}

function whatMoved(trip: LogTripInput): {
  people: number | null
  pieces: number | null
  weight_lb: number | null
  cargo: string
} {
  const paxOnLegs = Math.max(0, ...(trip.quick?.legs ?? []).map((l) => Number(l.pax) || 0))
  const named = trip.passengers?.length ?? 0
  const people = Math.max(paxOnLegs, named) || null

  const lines = uniqueLines([trip.quick?.notes, trip.payload_summary, trip.portal_cargo?.dims])
  let pieces = 0
  let weight = 0
  // The lines that actually say what the cargo is (a size, a count or a weight).
  const described: string[] = []
  for (const line of lines) {
    const sized = parseDims(line).pieces
    if (sized.length) {
      // The dims parser gives the weight of one piece and how many there are.
      for (const p of sized) {
        const n = p.count > 0 ? p.count : 1
        pieces += n
        if (p.weight_lbs > 0) weight += p.weight_lbs * n
      }
      described.push(line)
    } else {
      const plain = plainCargo(line)
      pieces += plain.pieces
      weight += plain.weight
      if (plain.pieces || plain.weight) described.push(line)
    }
  }
  const portalWeight = Number(trip.portal_cargo?.total_weight_lbs)
  if (Number.isFinite(portalWeight) && portalWeight > 0) weight = portalWeight

  // A job booked straight from New job only carries a short label here
  // ("cargo · N100EX"), which says nothing about the load.
  const summary = text(trip.payload_summary)
  const label = /^(cargo|ground|\d+\s*pax)\s*·/i.test(summary)

  return {
    people,
    pieces: pieces || null,
    weight_lb: weight ? Math.round(weight) : null,
    cargo: described.join('; ') || (label ? '' : summary),
  }
}

function quoteOptionsFromPayload(raw: unknown): LogQuoteOption[] {
  if (!Array.isArray(raw)) return []
  return raw.map((o) => {
    const opt = (o ?? {}) as Record<string, unknown>
    return {
      label: text(opt.label),
      price: money(opt.client_total ?? opt.price),
      aircraft_type: text(opt.type_name ?? opt.aircraft_type),
    }
  })
}

/**
 * Every quote sent on a trip, oldest first.
 *
 * Reads the `quote_sent` moments (time, price and options). Quotes sent
 * before those were recorded only left a `hard_quote_sent` stamp with no
 * price, so the price is filled in only for the one still on the trip.
 */
export function quotesFromTrip(trip: LogTripInput): LogQuote[] {
  const events = sortedEvents(trip.events)
  const out: LogQuote[] = []
  const seenMoment = new Set<string>()

  // A price the desk locked in without sending it (the client said yes on
  // the phone) is not a quote that went out.
  const notSent: string[] = []
  const wentOut = (e: EventLike) =>
    e.payload?.to_client !== false && e.payload?.notify_client !== false

  for (const e of events) {
    if (e.kind !== MOMENT_QUOTE_SENT) continue
    const at = iso(e.payload?.sent_at) || iso(e.at)
    if (!at) continue
    if (!wentOut(e)) {
      notSent.push(at)
      continue
    }
    // The same moment can be on the trip twice: once from this device and
    // once read back from the database.
    const key = text(e.payload?.moment_id) || `${at.slice(0, 19)}|${String(e.payload?.total ?? '')}`
    if (seenMoment.has(key)) continue
    seenMoment.add(key)
    const options = quoteOptionsFromPayload(e.payload?.options)
    out.push({
      at,
      price: money(e.payload?.total) ?? lowestPrice(options),
      options,
    })
  }

  const near = (a: string, b: string) => Math.abs((ms(a) ?? 0) - (ms(b) ?? 0)) < 5_000
  const current = trip.hard_quote
  const currentAt = iso(current?.sent_at)
  const currentOptions: LogQuoteOption[] = (current?.options ?? []).map((o) => ({
    label: text(o.label),
    price: money(o.client_total),
    aircraft_type: text(o.type_name),
  }))

  for (const e of events) {
    if (e.kind !== 'hard_quote_sent') continue
    const at = iso(e.at)
    if (!at || out.some((q) => near(q.at, at))) continue
    if (!wentOut(e)) {
      notSent.push(at)
      continue
    }
    const isCurrent = Boolean(currentAt) && near(currentAt, at)
    out.push({
      at,
      price: isCurrent ? money(current?.total) : null,
      options: isCurrent ? currentOptions : [],
    })
  }

  if (
    currentAt &&
    !out.some((q) => near(q.at, currentAt)) &&
    !notSent.some((at) => near(at, currentAt))
  ) {
    out.push({ at: currentAt, price: money(current?.total), options: currentOptions })
  }

  return out.sort((a, b) => (ms(a.at) ?? 0) - (ms(b.at) ?? 0))
}

function lowestPrice(options: LogQuoteOption[]): number | null {
  const prices = options.map((o) => o.price).filter((p): p is number => p != null)
  return prices.length ? Math.min(...prices) : null
}

function sourceOf(
  trip: LogTripInput,
  events: EventLike[],
  extras: LogTripExtras | undefined,
): LogSource {
  const logged = firstOf(events, [MOMENT_REQUEST_LOGGED])
  const said = text(logged?.payload?.source)
  if (said === 'portal' || said === 'new_job' || said === 'email') return said
  if (extras?.request?.source === 'portal') return 'portal'
  if (firstOf(events, ['created_from_request'])) return 'portal'
  if (firstOf(events, ['quick_dispatch', 'desk_scratch_spool', 'created_from_estimate'])) {
    return 'new_job'
  }
  if (trip.quick) return 'new_job'
  return ''
}

/**
 * Whether pasted notes look like a forwarded email rather than call notes:
 * they carry an email header (From: with Subject: or Sent: / Date: / To:).
 */
export function looksLikeEmail(notes: string): boolean {
  const lines = notes.split(/\r?\n/).map((l) => l.trim())
  const has = (re: RegExp) => lines.some((l) => re.test(l))
  if (!has(/^from:\s*\S+/i)) return false
  return has(/^subject:\s*\S+/i) || has(/^(sent|date|to):\s*\S+/i)
}

/* ------------------------------------------------------------------ */
/* Row building                                                        */
/* ------------------------------------------------------------------ */

/** Build the log row for one trip. */
export function buildLogRow(trip: LogTripInput, extras?: LogTripExtras): LogRow {
  const events = sortedEvents(trip.events)
  const quick = trip.quick ?? null
  const air = airLeg(trip)

  /* Request ---------------------------------------------------------- */
  const logged = firstOf(events, [MOMENT_REQUEST_LOGGED])
  const receivedAt =
    iso(logged?.payload?.received_at) ||
    iso(extras?.request?.created_at) ||
    iso(logged?.at) ||
    iso(extras?.created_at) ||
    iso(events[0]?.at)

  /* Route ------------------------------------------------------------ */
  const quickLegs = quick?.legs ?? []
  const lane =
    text(trip.lane) ||
    quickLegs.map((l) => `${text(l.origin_icao) || '?'}→${text(l.dest_icao) || '?'}`).join(' · ')
  const ends = routeEnds(lane)
  const from = text(quickLegs[0]?.origin_icao) || ends.from || text(air?.origin)
  const to =
    text(quickLegs[quickLegs.length - 1]?.dest_icao) || ends.to || text(air?.dest)

  /* Quotes ----------------------------------------------------------- */
  const quotes = quotesFromTrip(trip)
  const latestQuote = quotes[quotes.length - 1] ?? null

  /* Booked ----------------------------------------------------------- */
  const everBooked =
    BOOKED_OR_LATER.has(trip.state) ||
    Boolean(enteredState(events, 'booked', 'first')) ||
    Boolean(firstOf(events, [MOMENT_JOB_BOOKED, 'quick_dispatch']))
  const bookedAt = everBooked
    ? iso(enteredState(events, 'booked', 'first')?.at) ||
      iso(firstOf(events, [MOMENT_JOB_BOOKED])?.at) ||
      iso(firstOf(events, ['quick_dispatch', 'desk_approve_trip', 'hard_quote_accepted'])?.at) ||
      iso(trip.hard_quote?.accepted_at)
    : ''

  /* Operator and aircraft -------------------------------------------- */
  const selected = (trip.offers ?? []).filter((o) => o.state === 'selected')
  const unique = (values: Array<string | null | undefined>) => [
    ...new Set(values.map((v) => text(v)).filter(Boolean)),
  ]
  const hqOptions = trip.hard_quote?.options ?? []
  const operator =
    text(quick?.operator_name) ||
    unique(selected.map((o) => o.operator_name)).join(' / ') ||
    unique(hqOptions.map((o) => o.operator_name)).join(' / ')
  const aircraftType =
    text(quick?.aircraft_type) ||
    unique(selected.map((o) => o.type_name)).join(' / ') ||
    unique(hqOptions.map((o) => o.type_name)).join(' / ')
  const tail =
    text(quick?.tail) ||
    unique(selected.map((o) => o.tail)).join(' / ') ||
    unique(hqOptions.map((o) => o.tail)).join(' / ')

  /* Airborne and landed ---------------------------------------------- */
  const feedUp = lastOf(events, [MOMENT_AIRBORNE])
  const feedDown = lastOf(events, [MOMENT_LANDED])
  const adsbUp = [...events]
    .reverse()
    .find((e) => e.kind === 'adsb_actual_applied' && iso(e.payload?.takeoff))
  const adsbDown = [...events]
    .reverse()
    .find((e) => e.kind === 'adsb_actual_applied' && iso(e.payload?.dest_landing))
  const feedTakeoff = iso(feedUp?.payload?.at) || iso(adsbUp?.payload?.takeoff)
  const feedLanding = iso(feedDown?.payload?.at) || iso(adsbDown?.payload?.dest_landing)
  const startedAt = iso(enteredState(events, 'in_progress', 'first')?.at)

  let airborneAt = ''
  let airborneFrom: LogRow['airborne_from'] = ''
  if (feedTakeoff) {
    airborneAt = feedTakeoff
    airborneFrom = 'feed'
  } else if (iso(air?.actual_start)) {
    airborneAt = iso(air?.actual_start)
  } else if (startedAt) {
    airborneAt = startedAt
    airborneFrom = 'staff'
  }
  const landedAt = feedLanding || iso(air?.actual_end)
  const deliveredAt = iso(enteredState(events, 'delivered', 'first')?.at)

  /* Outcome ---------------------------------------------------------- */
  const discardEvent = lastOf(events, ['trip_discarded'])
  const discardedAt = iso(extras?.discarded_at) || iso(discardEvent?.at)
  const deleted = Boolean(extras?.discarded_at) || Boolean(discardEvent)

  let outcome: LogOutcome
  let reason = ''
  let endedAt = ''
  if (deleted) {
    outcome = 'deleted'
    endedAt = discardedAt
    reason = text(discardEvent?.payload?.reason)
  } else if (trip.state === 'lost') {
    const ev = enteredState(events, 'lost', 'last')
    outcome = 'lost'
    endedAt = iso(ev?.at)
    reason =
      text(trip.lost_reason) ||
      text(ev?.payload?.reason) ||
      (trip.hard_quote?.client_decision === 'declined' ? 'Client declined the quote' : '')
  } else if (trip.state === 'cancelled') {
    const ev = enteredState(events, 'cancelled', 'last')
    outcome = 'cancelled'
    endedAt = iso(ev?.at)
    reason = text(ev?.payload?.reason)
  } else if (trip.state === 'delivered' || trip.state === 'invoiced' || trip.state === 'closed') {
    outcome = 'delivered'
  } else if (trip.state === 'in_progress') {
    outcome = 'flown'
  } else if (trip.state === 'booked') {
    // Still booked on the board, but a takeoff or landing was already recorded.
    outcome = airborneAt || landedAt ? 'flown' : 'booked'
  } else if (quotes.length > 0) {
    outcome = 'quoted'
    if (trip.hard_quote?.client_decision === 'declined') reason = 'Client declined the quote'
  } else {
    outcome = 'no_quote'
  }

  /* Money ------------------------------------------------------------ */
  const fin = extras?.financial ?? null
  let clientPrice: number | null = null
  let operatorCost: number | null = null
  if (everBooked) {
    clientPrice =
      money(fin?.client_price) ??
      money(quick?.client_price) ??
      money(trip.hard_quote?.total) ??
      money(trip.invoice?.total)
    operatorCost =
      money(fin?.operator_cost) ??
      money(quick?.vendor_cost) ??
      (selected.length === 1 ? money(selected[0]!.price_net) : null)
  }
  const margin =
    clientPrice != null && operatorCost != null
      ? Math.round((clientPrice - operatorCost) * 100) / 100
      : null

  /* Referral --------------------------------------------------------- */
  const referral =
    text(trip.referral?.name) || text(quick?.referred_by) || text(fin?.referral_name)
  const referralId = text(trip.referral?.id) || text(quick?.referral_id)
  const agreed = (v: number | null | undefined) =>
    v != null && Number.isFinite(Number(v)) ? Number(v) : null
  const referralPercent = agreed(trip.referral?.percent)
  const referralFlat = agreed(trip.referral?.flat)

  /* Trip date -------------------------------------------------------- */
  const tripDate =
    iso(air?.actual_start).slice(0, 10) ||
    iso(air?.est_start).slice(0, 10) ||
    (/^\d{4}-\d{2}-\d{2}/.test(text(quickLegs[0]?.date)) ? text(quickLegs[0]?.date).slice(0, 10) : '') ||
    bookedAt.slice(0, 10) ||
    receivedAt.slice(0, 10)

  const moved = whatMoved(trip)

  return {
    trip_id: trip.id,
    trip: text(trip.code) || (trip.ref != null ? `T-${trip.ref}` : ''),
    received_at: receivedAt,
    source: sourceOf(trip, events, extras),
    client: text(trip.client_name) || text(quick?.client_name),
    from,
    to,
    route: lane,
    people: moved.people,
    pieces: moved.pieces,
    weight_lb: moved.weight_lb,
    cargo: moved.cargo,
    quotes,
    quote_count: quotes.length,
    quote_sent_at: latestQuote?.at ?? '',
    quote_price: latestQuote?.price ?? null,
    outcome,
    outcome_reason: reason,
    booked_at: bookedAt,
    operator,
    aircraft_type: aircraftType,
    tail,
    airborne_at: airborneAt,
    airborne_from: airborneFrom,
    landed_at: landedAt,
    delivered_at: deliveredAt,
    ended_at: endedAt,
    client_price: clientPrice,
    operator_cost: operatorCost,
    margin,
    referral,
    referral_id: referralId,
    referral_percent: referralPercent,
    referral_flat: referralFlat,
    trip_date: tripDate,
  }
}

/* ------------------------------------------------------------------ */
/* Words                                                               */
/* ------------------------------------------------------------------ */

export function outcomeLabel(outcome: LogOutcome): string {
  switch (outcome) {
    case 'no_quote':
      return 'No quote yet'
    case 'quoted':
      return 'Quoted, not booked'
    case 'booked':
      return 'Booked'
    case 'flown':
      return 'Flown'
    case 'delivered':
      return 'Delivered'
    case 'lost':
      return 'Lost'
    case 'cancelled':
      return 'Cancelled'
    case 'deleted':
      return 'Deleted'
  }
}

/** The outcome with its reason, when one was recorded: "Lost: client went by truck". */
export function outcomeWords(row: Pick<LogRow, 'outcome' | 'outcome_reason'>): string {
  const label = outcomeLabel(row.outcome)
  return row.outcome_reason ? `${label}: ${row.outcome_reason}` : label
}

export function sourceLabel(source: LogSource): string {
  if (source === 'portal') return 'Portal'
  if (source === 'new_job') return 'Phone / New job'
  if (source === 'email') return 'Email'
  return ''
}

export function airborneFromLabel(from: LogRow['airborne_from']): string {
  if (from === 'feed') return 'Flight feed'
  if (from === 'staff') return 'Staff marked'
  return ''
}

export const OUTCOME_FILTERS: ReadonlyArray<{ id: LogOutcomeFilter; label: string }> = [
  { id: 'all', label: 'All outcomes' },
  { id: 'quoted', label: 'Quoted, not booked' },
  { id: 'booked', label: 'Booked' },
  { id: 'flown', label: 'Flown' },
  { id: 'delivered', label: 'Delivered' },
  { id: 'lost_cancelled', label: 'Lost or cancelled' },
  { id: 'deleted', label: 'Deleted' },
  { id: 'no_quote', label: 'No quote yet' },
]

/* ------------------------------------------------------------------ */
/* Local time                                                          */
/* ------------------------------------------------------------------ */

function zoneParts(isoUtc: string, timeZone: string): Record<string, string> | null {
  const t = ms(isoUtc)
  if (t == null) return null
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(t))
    const out: Record<string, string> = {}
    for (const p of parts) out[p.type] = p.value
    return out
  } catch {
    return null
  }
}

/** "2026-03-09 14:05" in the given time zone ('' when there is no time). */
export function localStamp(isoUtc: string, timeZone: string): string {
  const p = zoneParts(isoUtc, timeZone)
  if (!p) return ''
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`
}

/** "2026-03-09 19:05" in UTC ('' when there is no time). */
export function utcStamp(isoUtc: string): string {
  const t = ms(isoUtc)
  if (t == null) return ''
  return new Date(t).toISOString().slice(0, 16).replace('T', ' ')
}

/** The local calendar day (yyyy-mm-dd) a UTC time falls on. */
export function localDay(isoUtc: string, timeZone: string): string {
  return localStamp(isoUtc, timeZone).slice(0, 10)
}

/** First and last day (yyyy-mm-dd) of the month a day falls in. */
export function monthRange(day: string): { from: string; to: string } {
  const m = /^(\d{4})-(\d{2})/.exec(day)
  if (!m) return { from: '', to: '' }
  const year = Number(m[1])
  const month = Number(m[2])
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const mm = String(month).padStart(2, '0')
  return { from: `${year}-${mm}-01`, to: `${year}-${mm}-${String(last).padStart(2, '0')}` }
}

/* ------------------------------------------------------------------ */
/* Filters and sorting                                                 */
/* ------------------------------------------------------------------ */

export type LogFilter = {
  /** First local day to include (yyyy-mm-dd). Blank = no start. */
  from?: string
  /** Last local day to include (yyyy-mm-dd). Blank = no end. */
  to?: string
  outcome?: LogOutcomeFilter
  client?: string
  operator?: string
  search?: string
  /** IANA time zone the date range is read in. */
  timeZone: string
}

/** The time a row is filed under: when the request came in, else the next thing known. */
export function rowTime(row: LogRow): string {
  return (
    row.received_at ||
    row.quote_sent_at ||
    row.booked_at ||
    row.airborne_at ||
    row.delivered_at ||
    row.ended_at
  )
}

/**
 * A quote went out and the job never booked. That is a quote still waiting,
 * and also one whose trip was later marked lost or deleted — both are "quotes
 * that went out and did not book".
 */
export function quotedNotBooked(row: Pick<LogRow, 'outcome' | 'quote_count' | 'booked_at'>): boolean {
  if (row.outcome === 'quoted') return true
  if (row.quote_count === 0 || row.booked_at) return false
  return row.outcome === 'lost' || row.outcome === 'deleted'
}

export function matchesOutcome(
  row: Pick<LogRow, 'outcome' | 'quote_count' | 'booked_at'>,
  filter: LogOutcomeFilter | undefined,
): boolean {
  if (!filter || filter === 'all') return true
  if (filter === 'quoted') return quotedNotBooked(row)
  if (filter === 'lost_cancelled') return row.outcome === 'lost' || row.outcome === 'cancelled'
  return row.outcome === filter
}

function searchText(row: LogRow): string {
  return [
    row.trip,
    row.client,
    row.from,
    row.to,
    row.route,
    row.cargo,
    row.operator,
    row.aircraft_type,
    row.tail,
    row.referral,
    row.outcome_reason,
    outcomeLabel(row.outcome),
    sourceLabel(row.source),
  ]
    .join(' ')
    .toLowerCase()
}

/** The rows a set of filters leaves. A row with no time at all is never hidden by the dates. */
export function filterLogRows(rows: readonly LogRow[], filter: LogFilter): LogRow[] {
  const words = (filter.search ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const client = (filter.client ?? '').trim().toLowerCase()
  const operator = (filter.operator ?? '').trim().toLowerCase()
  return rows.filter((row) => {
    if (!matchesOutcome(row, filter.outcome)) return false
    if (client && row.client.trim().toLowerCase() !== client) return false
    if (operator && !row.operator.toLowerCase().split(' / ').includes(operator)) return false
    const at = rowTime(row)
    if (at && (filter.from || filter.to)) {
      const day = localDay(at, filter.timeZone)
      if (filter.from && day < filter.from) return false
      if (filter.to && day > filter.to) return false
    }
    if (words.length) {
      const hay = searchText(row)
      if (!words.every((w) => hay.includes(w))) return false
    }
    return true
  })
}

/** Names for the client and operator pickers, A to Z. */
export function distinctValues(rows: readonly LogRow[], key: 'client' | 'operator'): string[] {
  const seen = new Map<string, string>()
  for (const row of rows) {
    const values = key === 'operator' ? row.operator.split(' / ') : [row.client]
    for (const v of values) {
      const name = v.trim()
      if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name)
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b))
}

export type LogColumnKind = 'text' | 'time' | 'money' | 'number'

export type LogColumn = {
  key: LogSortKey
  label: string
  kind: LogColumnKind
}

export type LogSortKey =
  | 'received_at'
  | 'source'
  | 'trip'
  | 'client'
  | 'from'
  | 'to'
  | 'people'
  | 'pieces'
  | 'weight_lb'
  | 'quote_sent_at'
  | 'quote_price'
  | 'outcome'
  | 'booked_at'
  | 'operator'
  | 'aircraft_type'
  | 'tail'
  | 'airborne_at'
  | 'landed_at'
  | 'delivered_at'
  | 'client_price'
  | 'operator_cost'
  | 'margin'
  | 'referral'

/** The table's columns, left to right. */
export const LOG_COLUMNS: readonly LogColumn[] = [
  { key: 'received_at', label: 'Request received', kind: 'time' },
  { key: 'source', label: 'Came from', kind: 'text' },
  { key: 'trip', label: 'Trip', kind: 'text' },
  { key: 'client', label: 'Client', kind: 'text' },
  { key: 'from', label: 'From', kind: 'text' },
  { key: 'to', label: 'To', kind: 'text' },
  { key: 'people', label: 'People', kind: 'number' },
  { key: 'pieces', label: 'Pieces', kind: 'number' },
  { key: 'weight_lb', label: 'Weight lb', kind: 'number' },
  { key: 'quote_sent_at', label: 'Quote sent', kind: 'time' },
  { key: 'quote_price', label: 'Quote price', kind: 'money' },
  { key: 'outcome', label: 'Outcome', kind: 'text' },
  { key: 'booked_at', label: 'Booked', kind: 'time' },
  { key: 'operator', label: 'Operator', kind: 'text' },
  { key: 'aircraft_type', label: 'Aircraft', kind: 'text' },
  { key: 'tail', label: 'Tail', kind: 'text' },
  { key: 'airborne_at', label: 'Airborne', kind: 'time' },
  { key: 'landed_at', label: 'Landed', kind: 'time' },
  { key: 'delivered_at', label: 'Delivered', kind: 'time' },
  { key: 'client_price', label: 'Client price', kind: 'money' },
  { key: 'operator_cost', label: 'Operator cost', kind: 'money' },
  { key: 'margin', label: 'Margin', kind: 'money' },
  { key: 'referral', label: 'Referral', kind: 'text' },
]

function sortValue(row: LogRow, key: LogSortKey): string | number | null {
  if (key === 'outcome') return outcomeWords(row)
  if (key === 'source') return sourceLabel(row.source)
  const v = row[key]
  if (typeof v === 'number') return v
  if (v == null || v === '') return null
  return String(v)
}

/** Sort by any column. Blanks always sink to the bottom, whichever way the sort runs. */
export function sortLogRows(
  rows: readonly LogRow[],
  key: LogSortKey,
  dir: 'asc' | 'desc',
): LogRow[] {
  const sign = dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    const x = sortValue(a, key)
    const y = sortValue(b, key)
    if (x == null && y == null) return 0
    if (x == null) return 1
    if (y == null) return -1
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * sign
    return String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' }) * sign
  })
}

/* ------------------------------------------------------------------ */
/* CSV                                                                 */
/* ------------------------------------------------------------------ */

function csvCell(value: string): string {
  // A leading =, +, - or @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(value) && !/^-?\d+(\.\d+)?$/.test(value) ? `'${value}` : value
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

function amount(n: number | null): string {
  return n == null ? '' : n.toFixed(2)
}

function count(n: number | null): string {
  return n == null ? '' : String(n)
}

function usd(n: number | null): string {
  if (n == null) return 'price not recorded'
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
}

/** Every quote on one line: "2026-03-09 19:05 UTC $18,500 (Option A King Air 350 $18,500)". */
export function quotesSummary(quotes: readonly LogQuote[]): string {
  return quotes
    .map((q) => {
      const options = q.options
        .map((o) => [o.label, o.aircraft_type, o.price != null ? usd(o.price) : ''].filter(Boolean).join(' '))
        .filter(Boolean)
      const tail = options.length ? ` (${options.join('; ')})` : ''
      return `${utcStamp(q.at)} UTC ${usd(q.price)}${tail}`
    })
    .join(' | ')
}

export const CSV_HEADERS: readonly string[] = [
  'Trip',
  'Request received (UTC)',
  'Request received (local time)',
  'Came from',
  'Client',
  'From',
  'To',
  'Route',
  'People',
  'Pieces',
  'Weight (lb)',
  'What moved',
  'Quotes sent',
  'Latest quote sent (UTC)',
  'Latest quote sent (local time)',
  'Latest quote price (USD)',
  'All quotes',
  'Outcome',
  'Reason',
  'Booked (UTC)',
  'Booked (local time)',
  'Operator',
  'Aircraft type',
  'Tail',
  'Airborne (UTC)',
  'Airborne (local time)',
  'Airborne time from',
  'Landed (UTC)',
  'Landed (local time)',
  'Delivered (UTC)',
  'Delivered (local time)',
  'Client price (USD)',
  'Operator cost (USD)',
  'Margin (USD)',
  'Referral',
  'Local time zone',
]

/** The CSV for exactly the rows given, in the order given. */
export function logRowsToCsv(rows: readonly LogRow[], timeZone: string): string {
  const lines = [CSV_HEADERS.map(csvCell).join(',')]
  for (const r of rows) {
    const cells = [
      r.trip,
      utcStamp(r.received_at),
      localStamp(r.received_at, timeZone),
      sourceLabel(r.source),
      r.client,
      r.from,
      r.to,
      r.route,
      count(r.people),
      count(r.pieces),
      count(r.weight_lb),
      r.cargo,
      String(r.quote_count),
      utcStamp(r.quote_sent_at),
      localStamp(r.quote_sent_at, timeZone),
      amount(r.quote_price),
      quotesSummary(r.quotes),
      outcomeLabel(r.outcome),
      r.outcome_reason,
      utcStamp(r.booked_at),
      localStamp(r.booked_at, timeZone),
      r.operator,
      r.aircraft_type,
      r.tail,
      utcStamp(r.airborne_at),
      localStamp(r.airborne_at, timeZone),
      airborneFromLabel(r.airborne_from),
      utcStamp(r.landed_at),
      localStamp(r.landed_at, timeZone),
      utcStamp(r.delivered_at),
      localStamp(r.delivered_at, timeZone),
      amount(r.client_price),
      amount(r.operator_cost),
      amount(r.margin),
      r.referral,
      timeZone,
    ]
    lines.push(cells.map(csvCell).join(','))
  }
  return lines.join('\r\n') + '\r\n'
}
