/**
 * Rate ask — a trip offer at a stated number. The dispatcher sends the route,
 * distance, flight time, aircraft class, timing and one all-in rate; the
 * operator answers yes or no.
 *
 * A rate ask is an ordinary trip offer: "yes" becomes a quote at the stated
 * rate, "no" becomes unavailable, and the award uses the normal accept flow.
 * Operators read "trip offer" — never any other word for it — and never see
 * another operator's name, answer or rate.
 *
 * Pure TypeScript. Times are UTC.
 */

import { isAssignableAircraftTail, normalizeAircraftTail } from '@/domain/aircraftTail'
import { haversineNm } from '@/domain/geo'

export type RateAskTerms = {
  /** "KCAK → KHPN" */
  route: string
  distance_nm: number
  /** Estimated flight time for the live legs, minutes. */
  flight_min: number
  aircraft_class: string
  /** Plain words: "ASAP", "27 Dec · 14:00Z". */
  when_label: string
  /** All-in amount paid to the operator, USD. */
  rate: number
}

export type RateAskAnswer = 'yes' | 'no'
export type RateAskChannel = 'sms' | 'email' | 'copied'

/** One prepared ask, keyed by the trip offer it rides on. */
export type RateAskRecord = RateAskTerms & {
  offer_id: string
  trip_id: string
  prepared_at: string
  sent_at: string | null
  sent_via: RateAskChannel[]
  answer: RateAskAnswer | null
  answered_at: string | null
  answer_tail: string | null
  answer_position_min: number | null
}

/**
 * open    — waiting for the operator
 * yes/no  — the operator answered
 * won     — the trip was awarded to this operator
 * covered — awarded to someone else ("thanks, covered")
 * closed  — the trip was cancelled or the link expired
 */
export type RateAskStatus = 'open' | 'yes' | 'no' | 'won' | 'covered' | 'closed'

const BOOKED_STATES = new Set([
  'booked',
  'in_progress',
  'delivered',
  'invoiced',
  'closed',
])
const DEAD_STATES = new Set(['cancelled', 'lost'])
const ASKABLE_STATES = new Set(['draft', 'routed', 'quoted_estimated', 'offers_out'])

/** Trips where a new rate ask can still be prepared. */
export function canPrepareRateAsk(tripState: string): boolean {
  return ASKABLE_STATES.has(tripState)
}

export function rateAskStatus(input: {
  offerState: string
  tripState: string
  answer: RateAskAnswer | null
}): RateAskStatus {
  if (input.offerState === 'selected') return 'won'
  if (input.offerState === 'stood_down') return 'covered'
  if (input.offerState === 'expired') return 'closed'
  if (BOOKED_STATES.has(input.tripState)) return 'covered'
  if (DEAD_STATES.has(input.tripState)) return 'closed'
  if (input.answer === 'no' || input.offerState === 'unavailable') return 'no'
  if (input.answer === 'yes' || input.offerState === 'quoted') return 'yes'
  return 'open'
}

/** Lowercase letters and digits only — the same rule the database uses. */
export function operatorNameKey(raw: string | null | undefined): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export function formatUsd(amount: number | null | undefined): string {
  if (amount == null || !Number.isFinite(amount)) return '—'
  const whole = Math.round(amount * 100) % 100 === 0
  return `$${amount.toLocaleString('en-US', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  })}`
}

export function formatNm(nm: number | null | undefined): string {
  if (nm == null || !Number.isFinite(nm) || nm <= 0) return '—'
  return `${Math.round(nm).toLocaleString('en-US')} NM`
}

/** 95 → "1 h 35 min", 40 → "40 min". */
export function formatFlightTime(min: number | null | undefined): string {
  if (min == null || !Number.isFinite(min) || min <= 0) return '—'
  const m = Math.round(min)
  const h = Math.floor(m / 60)
  const rest = m % 60
  if (!h) return `${rest} min`
  return rest ? `${h} h ${rest} min` : `${h} h`
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

/** "27 Dec · 14:00Z" */
export function formatWhenUtc(iso: string | null | undefined): string {
  const ms = Date.parse(String(iso ?? ''))
  if (!Number.isFinite(ms)) return ''
  const d = new Date(ms)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} · ${hh}:${mm}Z`
}

// ---------------------------------------------------------------------------
// Prefill from the trip
// ---------------------------------------------------------------------------

/** Typical block speed by class, knots. Used only to pre-fill flight time. */
const CLASS_KTS: Record<string, number> = {
  'Single-engine piston': 150,
  'Twin piston': 175,
  'Single-engine turboprop': 240,
  'Twin turboprop': 260,
  'Light jet': 380,
  'Midsize jet': 430,
  'Heavy jet': 460,
  'Other prop': 200,
}
const DEFAULT_KTS = 250
/** Taxi, climb and approach on top of cruise. */
const BLOCK_PAD_MIN = 12

/** Flight time for a distance, rounded to five minutes. */
export function estimateFlightMin(
  distanceNm: number | null | undefined,
  aircraftClass?: string | null,
): number | null {
  if (distanceNm == null || !Number.isFinite(distanceNm) || distanceNm <= 0) {
    return null
  }
  const kts = CLASS_KTS[String(aircraftClass ?? '')] ?? DEFAULT_KTS
  const raw = (distanceNm / kts) * 60 + BLOCK_PAD_MIN
  return Math.max(5, Math.round(raw / 5) * 5)
}

/** Distance × what this operator was paid per NM before, to the nearest $50. */
export function suggestRate(
  distanceNm: number | null | undefined,
  perNm: number | null | undefined,
): number | null {
  if (
    distanceNm == null ||
    perNm == null ||
    !Number.isFinite(distanceNm) ||
    !Number.isFinite(perNm) ||
    distanceNm <= 0 ||
    perNm <= 0
  ) {
    return null
  }
  return Math.max(50, Math.round((distanceNm * perNm) / 50) * 50)
}

export type AskAirportLookup = (code: string) => { lat: number; lon: number } | null

export type AskTripLike = {
  lane?: string | null
  ready_label?: string | null
  legs?: Array<{
    type: string
    origin?: string | null
    dest?: string | null
    est_start?: string | null
    est_end?: string | null
  }> | null
  eta_chain?: Array<{
    type: string
    distance_nm?: number | null
    duration_min?: number | null
  }> | null
}

export type AskFacts = {
  route: string
  distance_nm: number | null
  flight_min: number | null
  when_label: string
}

function chainRoute(pairs: Array<[string, string]>): string {
  const parts: string[] = []
  let last = ''
  for (const [from, to] of pairs) {
    if (from === last) {
      parts[parts.length - 1] += ` → ${to}`
    } else {
      parts.push(`${from} → ${to}`)
    }
    last = to
  }
  return parts.join(' · ')
}

function lanePairs(lane: string): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const part of lane.split(/[·;|]/)) {
    const codes = part.toUpperCase().match(/[A-Z0-9]{3,4}/g) ?? []
    for (let i = 0; i + 1 < codes.length; i++) {
      out.push([codes[i]!, codes[i + 1]!])
    }
  }
  return out
}

/**
 * Route, distance, flight time and timing for the ask, read from the trip's
 * live legs. Anything unknown comes back null so the dispatcher types it.
 */
export function askFactsFromTrip(
  trip: AskTripLike,
  lookup: AskAirportLookup,
  aircraftClass?: string | null,
): AskFacts {
  const airLegs = (trip.legs ?? []).filter(
    (l) => l.type === 'air_leg' && l.origin && l.dest,
  )
  let pairs: Array<[string, string]> = airLegs.map((l) => [
    String(l.origin).toUpperCase(),
    String(l.dest).toUpperCase(),
  ])
  if (!pairs.length && trip.lane) pairs = lanePairs(trip.lane)

  const chainAir = (trip.eta_chain ?? []).filter((l) => l.type === 'air_leg')
  const chainNm = chainAir.reduce((s, l) => s + (Number(l.distance_nm) || 0), 0)
  const chainMin = chainAir.reduce((s, l) => s + (Number(l.duration_min) || 0), 0)

  let distance: number | null = null
  if (chainAir.length && chainAir.every((l) => Number(l.distance_nm) > 0)) {
    distance = chainNm
  } else if (pairs.length) {
    let total = 0
    let known = true
    for (const [from, to] of pairs) {
      const a = lookup(from)
      const b = lookup(to)
      if (!a || !b) {
        known = false
        break
      }
      total += haversineNm(a.lat, a.lon, b.lat, b.lon)
    }
    distance = known && total > 0 ? total : null
  }
  if (distance != null) distance = Math.round(distance)

  const flight =
    chainAir.length && chainMin > 0
      ? Math.round(chainMin)
      : estimateFlightMin(distance, aircraftClass)

  const firstStart = airLegs.find((l) => l.est_start)?.est_start
  const when =
    formatWhenUtc(firstStart) || String(trip.ready_label ?? '').trim() || 'ASAP'

  return {
    route: chainRoute(pairs) || String(trip.lane ?? '').trim(),
    distance_nm: distance,
    flight_min: flight,
    when_label: when,
  }
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export type RateAskTermErrors = Partial<Record<keyof RateAskTerms, string>>

export function validateRateAskTerms(input: {
  route?: string
  distance_nm?: number | string | null
  flight_min?: number | string | null
  aircraft_class?: string
  when_label?: string
  rate?: number | string | null
}): { ok: boolean; errors: RateAskTermErrors; value: RateAskTerms } {
  const errors: RateAskTermErrors = {}
  const route = String(input.route ?? '').replace(/\s+/g, ' ').trim()
  const distance = Number(input.distance_nm)
  const flight = Number(input.flight_min)
  const rate = Number(String(input.rate ?? '').replace(/[$,\s]/g, ''))
  const cls = String(input.aircraft_class ?? '').trim()
  const when = String(input.when_label ?? '').replace(/\s+/g, ' ').trim()

  if (!route) errors.route = 'Add the route'
  if (!Number.isFinite(distance) || distance <= 0) {
    errors.distance_nm = 'Add the distance in NM'
  }
  if (!Number.isFinite(flight) || flight <= 0) {
    errors.flight_min = 'Add the flight time'
  }
  if (!cls) errors.aircraft_class = 'Pick the aircraft class'
  if (!when) errors.when_label = 'Say when'
  if (!Number.isFinite(rate) || rate <= 0) errors.rate = 'Add the rate'

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    value: {
      route: route.slice(0, 120),
      distance_nm: Number.isFinite(distance) ? Math.round(distance) : 0,
      flight_min: Number.isFinite(flight) ? Math.round(flight) : 0,
      aircraft_class: cls.slice(0, 60),
      when_label: when.slice(0, 80),
      rate: Number.isFinite(rate) ? Math.round(rate * 100) / 100 : 0,
    },
  }
}

export const RATE_ASK_POSITION_CHOICES = [30, 60, 90, 120, 180, 240] as const
const MAX_POSITION_MIN = 48 * 60

/** "30 min", "1 h 30 min" */
export function formatPositionMin(min: number | null | undefined): string {
  return min === 0 ? 'now' : formatFlightTime(min)
}

/** "at pickup in 1 h" / "at pickup now"; '' when not given. */
export function positionPhrase(min: number | null | undefined): string {
  if (min == null || !Number.isFinite(min) || min < 0) return ''
  return min === 0 ? 'at pickup now' : `at pickup in ${formatFlightTime(min)}`
}

export type RateAskAnswerErrors = { tail?: string; position_min?: string }

/** Both fields are optional — an empty answer is a valid "yes". */
export function validateRateAskAnswer(input: {
  tail?: string | null
  position_min?: number | string | null
}): {
  ok: boolean
  errors: RateAskAnswerErrors
  value: { tail: string | null; position_min: number | null }
} {
  const errors: RateAskAnswerErrors = {}
  let tail: string | null = null
  const rawTail = String(input.tail ?? '').trim()
  if (rawTail) {
    const norm = normalizeAircraftTail(rawTail)
    if (isAssignableAircraftTail(norm)) tail = norm
    else errors.tail = 'Enter the tail like N123AB, or leave it blank'
  }
  let position: number | null = null
  const rawPos = input.position_min
  if (rawPos != null && String(rawPos).trim() !== '') {
    const n = Number(rawPos)
    if (Number.isFinite(n) && n >= 0 && n <= MAX_POSITION_MIN) {
      position = Math.round(n)
    } else {
      errors.position_min = 'Enter minutes, or leave it blank'
    }
  }
  return {
    ok: Object.keys(errors).length === 0,
    errors,
    value: { tail, position_min: position },
  }
}

// ---------------------------------------------------------------------------
// What an answer does to the trip offer
// ---------------------------------------------------------------------------

export type RateAskOfferPatch = {
  state: 'quoted' | 'unavailable'
  replied_at: string
  price_net?: number
  type_name?: string
  tail?: string
  time_to_position_min?: number
}

/**
 * "Yes" is a quote at the stated rate, so the normal award works on it.
 * "No" marks the operator unavailable. Nothing else on the offer moves.
 */
export function rateAskOfferPatch(input: {
  record: Pick<RateAskRecord, 'rate' | 'aircraft_class'>
  answer: RateAskAnswer
  at: string
  tail: string | null
  position_min: number | null
  currentTypeName?: string | null
}): RateAskOfferPatch {
  if (input.answer === 'no') {
    return { state: 'unavailable', replied_at: input.at }
  }
  const patch: RateAskOfferPatch = {
    state: 'quoted',
    replied_at: input.at,
    price_net: input.record.rate,
  }
  if (!String(input.currentTypeName ?? '').trim()) {
    patch.type_name = input.record.aircraft_class
  }
  if (input.tail) patch.tail = input.tail
  if (input.position_min != null) patch.time_to_position_min = input.position_min
  return patch
}

// ---------------------------------------------------------------------------
// Operator's view — one ask, nothing about anyone else
// ---------------------------------------------------------------------------

export type RateAskOperatorView = RateAskTerms & {
  token: string
  trip_label: string
  status: RateAskStatus
  answered_at: string | null
  answer_tail: string | null
  answer_position_min: number | null
}

export function rateAskOperatorView(input: {
  token: string
  tripLabel: string
  tripState: string
  offerState: string
  record: RateAskRecord
}): RateAskOperatorView {
  const r = input.record
  return {
    token: input.token,
    trip_label: input.tripLabel,
    status: rateAskStatus({
      offerState: input.offerState,
      tripState: input.tripState,
      answer: r.answer,
    }),
    route: r.route,
    distance_nm: r.distance_nm,
    flight_min: r.flight_min,
    aircraft_class: r.aircraft_class,
    when_label: r.when_label,
    rate: r.rate,
    answered_at: r.answered_at,
    answer_tail: r.answer_tail,
    answer_position_min: r.answer_position_min,
  }
}

// ---------------------------------------------------------------------------
// Messages the dispatcher sends — prepared here, sent only on a tap
// ---------------------------------------------------------------------------

export function rateAskLinkUrl(token: string, base: string): string {
  return `${base.replace(/\/+$/, '')}/ask/${token}`
}

function factsLine(t: RateAskTerms): string {
  return [
    t.route,
    formatNm(t.distance_nm),
    `about ${formatFlightTime(t.flight_min)}`,
    t.aircraft_class,
    t.when_label,
  ]
    .filter(Boolean)
    .join(', ')
}

export function rateAskSmsBody(terms: RateAskTerms, link: string): string {
  return (
    `OnFly trip offer: ${factsLine(terms)}. ` +
    `Rate ${formatUsd(terms.rate)} all-in. ` +
    `Are you available at that number? Answer yes or no: ${link}`
  )
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function rateAskEmail(
  terms: RateAskTerms,
  link: string,
): { subject: string; text: string; html: string } {
  const subject = `OnFly trip offer — ${terms.route} at ${formatUsd(terms.rate)}`
  const rows: Array<[string, string]> = [
    ['Route', terms.route],
    ['Distance', formatNm(terms.distance_nm)],
    ['Flight time', `about ${formatFlightTime(terms.flight_min)}`],
    ['Aircraft', terms.aircraft_class],
    ['When', terms.when_label],
    ['Rate', `${formatUsd(terms.rate)} all-in`],
  ]
  const text = [
    'OnFly has a trip offer for you.',
    '',
    ...rows.map(([k, v]) => `${k}: ${v}`),
    '',
    'Are you available at that number? Answer yes or no here:',
    link,
    '',
    'OnFly Air dispatch',
  ].join('\n')
  const html =
    `<p>OnFly has a trip offer for you.</p>` +
    `<table cellpadding="4" cellspacing="0">` +
    rows
      .map(
        ([k, v]) =>
          `<tr><td style="color:#666">${escapeHtml(k)}</td><td><strong>${escapeHtml(v)}</strong></td></tr>`,
      )
      .join('') +
    `</table>` +
    `<p>Are you available at that number?</p>` +
    `<p><a href="${escapeHtml(link)}">Answer yes or no</a></p>` +
    `<p>OnFly Air dispatch</p>`
  return { subject, text, html }
}

// ---------------------------------------------------------------------------
// Dispatcher's list
// ---------------------------------------------------------------------------

export type RateAskOfferLike = {
  id: string
  operator_name: string
  state: string
  magic_token: string
  contact_cell?: string | null
  contact_email?: string | null
  tail?: string | null
  time_to_position_min?: number | null
}

export type RateAskDeskRow = {
  offer_id: string
  operator_name: string
  token: string
  status: RateAskStatus
  record: RateAskRecord
  contact_cell: string
  contact_email: string
  tail: string | null
  position_min: number | null
  /** The operator said yes and the trip is still open — it can be awarded. */
  can_award: boolean
  /** Still waiting — the message can be sent, or sent again. */
  can_send: boolean
}

const STATUS_ORDER: Record<RateAskStatus, number> = {
  won: 0,
  yes: 1,
  open: 2,
  no: 3,
  covered: 4,
  closed: 5,
}

export function rateAskDeskRows(
  trip: { id: string; state: string; offers: RateAskOfferLike[] },
  records: RateAskRecord[],
): RateAskDeskRow[] {
  const byOffer = new Map(records.map((r) => [r.offer_id, r]))
  const rows: RateAskDeskRow[] = []
  for (const o of trip.offers) {
    const record = byOffer.get(o.id)
    if (!record) continue
    const status = rateAskStatus({
      offerState: o.state,
      tripState: trip.state,
      answer: record.answer,
    })
    const tail = record.answer_tail ?? (isAssignableAircraftTail(o.tail) ? o.tail! : null)
    rows.push({
      offer_id: o.id,
      operator_name: o.operator_name,
      token: o.magic_token,
      status,
      record,
      contact_cell: String(o.contact_cell ?? '').trim(),
      contact_email: String(o.contact_email ?? '').trim(),
      tail,
      position_min: record.answer_position_min ?? null,
      can_award: status === 'yes' && canPrepareRateAsk(trip.state),
      can_send: status === 'open',
    })
  }
  return rows.sort(
    (a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
      a.record.rate - b.record.rate ||
      a.operator_name.localeCompare(b.operator_name),
  )
}

export const RATE_ASK_STATUS_LABEL: Record<RateAskStatus, string> = {
  open: 'Waiting',
  yes: 'Yes, available',
  no: 'No',
  won: 'Awarded',
  covered: 'Covered',
  closed: 'Closed',
}
