/**
 * One trip at a glance — the few facts a dispatcher reads first, the single
 * next step for the trip's state, where it stands, and the money.
 *
 * Pure TypeScript. The Dispatch cards and the trip record both read from
 * here, so the two screens always say the same thing about a trip.
 * Staff only: money and operator names never go to the client portal.
 */

import { DateTime } from 'luxon'
import { parseDims, totalWeightLbs } from './dimsParser'
import { heaviestPiece } from './loadingPlan'
import type { TripState } from './stateMachine'
import { tripStateWords } from './tripStateWords'

// ---------------------------------------------------------------------------
// What the helpers read from a trip (the trip store row fits this shape)
// ---------------------------------------------------------------------------

type GlanceOffer = {
  id?: string
  state: string
  operator_name?: string | null
  tail?: string | null
  type_name?: string | null
  price_net?: number | null
}

type GlanceChainLeg = {
  type?: string | null
  est_start?: string | null
  est_end?: string | null
  from?: { icao?: string | null; tz?: string | null } | null
  to?: { icao?: string | null; tz?: string | null } | null
}

export type GlanceTrip = {
  state: TripState
  lane: string
  payload_summary?: string | null
  ready_label?: string | null
  promised_delivery?: string | null
  service_type?: string | null
  po_number?: string | null
  quick?: {
    service_type?: string | null
    cargo_only?: boolean
    operator_name?: string | null
    aircraft_type?: string | null
    tail?: string | null
    vendor_cost?: number | null
    client_price?: number | null
    po?: string | null
    notes?: string | null
    legs?: Array<{ pax?: number | null; pickup_time?: string | null }> | null
  } | null
  hard_quote?: {
    total?: number | null
    options?: Array<{
      offer_id?: string
      client_total?: number | null
      type_name?: string | null
      tail?: string | null
      operator_name?: string | null
    }> | null
  } | null
  offers?: GlanceOffer[] | null
  eta_chain?: GlanceChainLeg[] | null
  legs?: Array<{ origin?: string | null; dest?: string | null }> | null
  passengers?: unknown[] | null
  portal_cargo?: { dims?: string | null; total_weight_lbs?: number | '' | null } | null
}

const BOOKED_OR_LATER: ReadonlySet<TripState> = new Set<TripState>([
  'booked',
  'in_progress',
  'delivered',
  'invoiced',
  'closed',
])

function clean(v: string | null | undefined): string {
  return (v ?? '').trim()
}

// ---------------------------------------------------------------------------
// Route — the two airport codes for the header
// ---------------------------------------------------------------------------

export type TripRoute = {
  /** Pickup airport code, '' when the lane cannot be read. */
  from: string
  /** Delivery airport code, '' when the lane cannot be read. */
  to: string
  /** "Round trip", "3 legs" — null for a plain one-way. */
  note: string | null
  /** The lane as stored, shown when the codes cannot be read. */
  raw: string
}

const SEGMENT = /^([A-Z0-9]{3,4})\s*(?:→|->|–|—|-)\s*([A-Z0-9]{3,4})$/i

/** "KCAK→KHPN · KHPN→KCAK" → KCAK, KHPN, "Round trip". */
export function tripRoute(
  lane: string,
  legs?: Array<{ origin?: string | null; dest?: string | null }> | null,
): TripRoute {
  const raw = clean(lane)
  const segments = raw
    .split(/\s*·\s*/)
    .map((part) => part.trim().match(SEGMENT))
    .filter((m): m is RegExpMatchArray => Boolean(m))
    .map((m) => ({ from: m[1]!.toUpperCase(), to: m[2]!.toUpperCase() }))

  if (!segments.length) {
    // No readable lane — fall back to the first and last flown job step.
    const flown = (legs ?? [])
      .map((l) => ({ from: clean(l.origin).toUpperCase(), to: clean(l.dest).toUpperCase() }))
      .filter((l) => l.from && l.to && l.from !== l.to)
    if (!flown.length) return { from: '', to: '', note: null, raw }
    segments.push(...flown)
  }

  const first = segments[0]!
  const last = segments[segments.length - 1]!
  if (segments.length === 1) return { from: first.from, to: first.to, note: null, raw }
  if (last.to === first.from) return { from: first.from, to: first.to, note: 'Round trip', raw }
  return { from: first.from, to: last.to, note: `${segments.length} legs`, raw }
}

// ---------------------------------------------------------------------------
// Facts row — when, what is moving, aircraft, operator
// ---------------------------------------------------------------------------

/** People on board. 0 for a cargo-only job. */
export function tripPeopleCount(trip: GlanceTrip): number {
  if (trip.quick?.cargo_only) return 0
  const fromLegs = Math.max(0, ...(trip.quick?.legs ?? []).map((l) => Number(l.pax) || 0))
  if (fromLegs > 0) return fromLegs
  const named = trip.passengers?.length ?? 0
  if (named > 0) return named
  const m = clean(trip.payload_summary).match(/(\d+)\s*(?:pax|passengers?|people|persons?|techs?)\b/i)
  return m ? Number(m[1]) : 0
}

function lb(n: number): string {
  return `${Math.round(n).toLocaleString('en-US')} lb`
}

/** "2 pieces · 800 lb", "400 lb" — null when nothing about the cargo is written down. */
export function tripCargoLine(trip: GlanceTrip): string | null {
  // The first place that lists pieces wins, so one crate written in two
  // places is not counted twice.
  const sources = [clean(trip.quick?.notes), clean(trip.portal_cargo?.dims), clean(trip.payload_summary)]
  for (const text of sources) {
    if (!text) continue
    const pieces = parseDims(text).pieces
    const count = pieces.reduce((n, p) => n + p.count, 0)
    if (count <= 0) continue
    const total = totalWeightLbs(pieces)
    const what = `${count} ${count === 1 ? 'piece' : 'pieces'}`
    return total > 0 ? `${what} · ${lb(total)}` : what
  }
  const portalTotal = Number(trip.portal_cargo?.total_weight_lbs)
  if (Number.isFinite(portalTotal) && portalTotal > 0) return lb(portalTotal)
  const heaviest = heaviestPiece({
    notes: sources.filter(Boolean).join('\n'),
    portalCargo: trip.portal_cargo ?? null,
  })
  if (heaviest.lb != null) return lb(heaviest.lb)
  return null
}

/** "2 people + 1 piece · 400 lb". Never blank. */
export function tripMovingLine(trip: GlanceTrip): string {
  const people = tripPeopleCount(trip)
  const cargo = tripCargoLine(trip)
  const parts: string[] = []
  if (people > 0) parts.push(`${people} ${people === 1 ? 'person' : 'people'}`)
  if (cargo) parts.push(cargo)
  if (parts.length) return parts.join(' + ')
  // Whatever was typed for the mission, without the tail that some rows carry.
  const first = clean(trip.payload_summary).split(/\s*·\s*/)[0] ?? ''
  if (trip.quick?.cargo_only || /^(cargo|ground)$/i.test(first)) return 'Cargo'
  return first || 'Not written down yet'
}

export type TripCarrier = {
  operator: string | null
  aircraftType: string | null
  tail: string | null
}

function realTail(tail: string | null | undefined): string | null {
  const t = clean(tail)
  return t && !/^TBD/i.test(t) ? t : null
}

/**
 * Who is flying it and in what. Before the trip is booked only a picked
 * operator counts — a pile of open quotes is not "the operator".
 */
export function tripCarrier(trip: GlanceTrip): TripCarrier {
  const offers = trip.offers ?? []
  const booked = BOOKED_OR_LATER.has(trip.state)
  const picked =
    offers.find((o) => o.state === 'selected') ??
    (booked ? offers.find((o) => o.state === 'quoted') : undefined)
  const option = booked
    ? (trip.hard_quote?.options?.find((o) => o.offer_id && o.offer_id === picked?.id) ??
      trip.hard_quote?.options?.[0])
    : undefined
  const quick = trip.quick
  return {
    operator: clean(picked?.operator_name) || clean(option?.operator_name) || clean(quick?.operator_name) || null,
    aircraftType: clean(picked?.type_name) || clean(option?.type_name) || clean(quick?.aircraft_type) || null,
    tail: realTail(picked?.tail) ?? realTail(option?.tail) ?? realTail(quick?.tail),
  }
}

export type TripWhen = {
  /** "ASAP", "Wed, Dec 30 · 2:30 PM". */
  ready: string
  /** "Due Mon 1:28 AM CST" in the delivery airport's own time. Null when unknown. */
  due: string | null
}

/** Ready time in plain words, plus when it is due at the far end (local there). */
export function tripWhen(trip: GlanceTrip): TripWhen {
  let ready = clean(trip.ready_label) || 'Not set'
  if (/^\d{4}-\d{2}-\d{2}$/.test(ready)) {
    const day = DateTime.fromISO(ready, { zone: 'utc' })
    if (day.isValid) {
      ready = day.toFormat('ccc, LLL d')
      const pickup = clean(trip.quick?.legs?.[0]?.pickup_time)
      const time = /^\d{1,2}:\d{2}$/.test(pickup) ? DateTime.fromFormat(pickup, 'H:mm') : null
      if (time?.isValid) ready += ` · ${time.toFormat('h:mm a')}`
    }
  } else if (/^scheduled$/i.test(ready)) {
    ready = 'Scheduled'
  }

  const chain = trip.eta_chain ?? []
  const lastLeg = chain[chain.length - 1]
  const dueIso = clean(trip.promised_delivery) || clean(lastLeg?.est_end)
  let due: string | null = null
  if (dueIso) {
    const zone = clean(lastLeg?.to?.tz) || clean(lastLeg?.from?.tz) || 'UTC'
    const at = DateTime.fromISO(dueIso, { zone: 'utc' }).setZone(zone)
    if (at.isValid) due = `Due ${at.toFormat('ccc h:mm a ZZZZ')}`
  }
  return { ready, due }
}

// ---------------------------------------------------------------------------
// Where it stands — the thin strip of steps
// ---------------------------------------------------------------------------

export const STANDING_STEPS = ['Quote', 'Booked', 'In progress', 'Delivered', 'Invoiced', 'Closed'] as const

const STANDING_INDEX: Record<TripState, number> = {
  draft: 0,
  routed: 0,
  quoted_estimated: 0,
  offers_out: 0,
  quoted_hard: 0,
  booked: 1,
  in_progress: 2,
  delivered: 3,
  invoiced: 4,
  closed: 5,
  lost: -1,
  cancelled: -1,
}

export type TripStanding = {
  steps: readonly string[]
  /** Index of the current step; -1 when the trip left the line (lost, cancelled). */
  index: number
  /** The current step in plain words: "Waiting on operators", "Booked". */
  label: string
  /** True for lost and cancelled trips. */
  off: boolean
}

export function tripStanding(state: TripState): TripStanding {
  const index = STANDING_INDEX[state] ?? 0
  return { steps: STANDING_STEPS, index, label: tripStateWords(state), off: index < 0 }
}

// ---------------------------------------------------------------------------
// Money — client price, operator cost, margin (staff only)
// ---------------------------------------------------------------------------

export type TripMoney = {
  client: number | null
  operator: number | null
  margin: number | null
}

function positive(n: number | null | undefined): number | null {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null
}

export function tripMoney(trip: GlanceTrip): TripMoney {
  const offers = trip.offers ?? []
  const picked = offers.find((o) => o.state === 'selected')
  const option =
    trip.hard_quote?.options?.find((o) => o.offer_id && o.offer_id === picked?.id) ??
    trip.hard_quote?.options?.[0]
  const client =
    positive(trip.quick?.client_price) ?? positive(option?.client_total) ?? positive(trip.hard_quote?.total)
  const operator = positive(trip.quick?.vendor_cost) ?? positive(picked?.price_net)
  return {
    client,
    operator,
    margin: client != null && operator != null ? client - operator : null,
  }
}

/** "$6,100" — "—" when there is no number yet. */
export function moneyWords(n: number | null): string {
  if (n == null) return '—'
  const whole = Math.round(n)
  return `${whole < 0 ? '-' : ''}$${Math.abs(whole).toLocaleString('en-US')}`
}

// ---------------------------------------------------------------------------
// The one next step
// ---------------------------------------------------------------------------

export type TripStepKind =
  | 'find_operator'
  | 'send_offers'
  | 'add_quote'
  | 'price_quotes'
  | 'approve'
  | 'plan_loading'
  | 'send_paperwork'
  | 'start_tracking'
  | 'mark_delivered'
  | 'open_tracking'
  | 'mark_invoiced'
  | 'close'

export type TripStep = { kind: TripStepKind; label: string }

export type TripNextStep = {
  /** The single most likely next action. Null when the trip is finished. */
  primary: TripStep | null
  /** At most one quieter action beside it. */
  secondary: TripStep | null
}

export type NextStepInput = {
  state: TripState
  offers?: Array<{ state: string; price_net?: number | null }> | null
  events?: Array<{ kind: string }> | null
  invoice?: unknown | null
  /** False when a heavy piece still has no loading plan at one end. */
  loadingOk?: boolean
  /** True when customer emails are on hold (ground job without broker authority). */
  sendsHeld?: boolean
}

function step(kind: TripStepKind, label: string): TripStep {
  return { kind, label }
}

function hasQuote(o: { state: string }): boolean {
  return o.state === 'quoted' || o.state === 'selected'
}

export function tripNextStep(input: NextStepInput): TripNextStep {
  const offers = input.offers ?? []
  const kinds = new Set((input.events ?? []).map((e) => e.kind))

  switch (input.state) {
    case 'draft':
    case 'routed':
    case 'quoted_estimated':
      return { primary: step('find_operator', 'Find an operator'), secondary: null }

    case 'offers_out':
      // A quote is in — the trip has moved on to pricing it for the client.
      if (offers.some(hasQuote)) {
        return { primary: step('price_quotes', 'Compare & price for client'), secondary: null }
      }
      if (!offers.length) return { primary: step('send_offers', 'Send to operators'), secondary: null }
      return {
        primary: step('add_quote', 'Add a quote'),
        secondary: step('send_offers', 'Send to more operators'),
      }

    case 'quoted_hard':
      return offers.some((o) => hasQuote(o) && o.price_net != null)
        ? { primary: step('approve', 'Approve trip'), secondary: step('price_quotes', 'Compare & price quotes') }
        : { primary: step('price_quotes', 'Compare & price quotes'), secondary: null }

    case 'booked': {
      const invoiceSent = kinds.has('invoice_emailed')
      const etaSent = kinds.has('eta_sheet_sent')
      const canSend = !input.sendsHeld
      const paperwork = step(
        'send_paperwork',
        invoiceSent ? 'Send ETA sheet' : etaSent ? 'Send invoice' : 'Send invoice and ETA sheet',
      )
      const paperworkLeft = canSend && !(invoiceSent && etaSent)
      if (input.loadingOk === false) {
        return { primary: step('plan_loading', 'Plan the loading'), secondary: paperworkLeft ? paperwork : null }
      }
      if (canSend && !invoiceSent && !etaSent) {
        return { primary: paperwork, secondary: step('start_tracking', 'Start live tracking') }
      }
      return { primary: step('start_tracking', 'Start live tracking'), secondary: paperworkLeft ? paperwork : null }
    }

    case 'in_progress':
      return {
        primary: step('mark_delivered', 'Mark delivered'),
        secondary: step('open_tracking', 'Open live tracking'),
      }

    case 'delivered':
      // Sent already, or billed some other way: one tap says so.
      return kinds.has('invoice_emailed') || input.sendsHeld
        ? { primary: step('mark_invoiced', 'Mark invoiced'), secondary: null }
        : { primary: step('send_paperwork', 'Send invoice'), secondary: step('mark_invoiced', 'Mark invoiced') }

    case 'invoiced':
      return { primary: step('close', 'Close trip'), secondary: null }

    default:
      return { primary: null, secondary: null }
  }
}

/** "3 asked · 1 quoted · 1 unavailable" — who has been asked so far. */
export function operatorsAskedLine(offers: Array<{ state: string }> | null | undefined): string {
  const rows = offers ?? []
  if (!rows.length) return 'Nobody asked yet'
  const count = (states: string[]) => rows.filter((o) => states.includes(o.state)).length
  const quoted = count(['quoted', 'selected'])
  const yes = count(['available'])
  const no = count(['unavailable', 'expired'])
  const parts = [`${rows.length} asked`]
  if (quoted) parts.push(`${quoted} quoted`)
  if (yes) parts.push(`${yes} said yes`)
  if (no) parts.push(`${no} unavailable`)
  return parts.join(' · ')
}

// ---------------------------------------------------------------------------
// One-line summaries for the folded sections
// ---------------------------------------------------------------------------

/** Client messages on the portal chat that nobody at OnFly has answered yet. */
export function clientMessagesWaiting(chat: Array<{ role: string }> | null | undefined): number {
  const rows = chat ?? []
  let n = 0
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i]!.role !== 'client') break
    n++
  }
  return n
}

/** Crew / driver / FBO texts on the trip thread since dispatch last wrote. */
export function threadMessagesWaiting(
  thread: Array<{ from: string; channel: string }> | null | undefined,
): number {
  const rows = thread ?? []
  let n = 0
  for (let i = rows.length - 1; i >= 0; i--) {
    const m = rows[i]!
    if (m.channel === 'web' || /dispatch|onfly/i.test(m.from)) break
    n++
  }
  return n
}

export type SectionLine = {
  summary: string
  /** Short flag for the row when it needs attention; null when it does not. */
  flag: string | null
}

export function messagesLine(input: {
  chat?: Array<{ role: string }> | null
  thread?: Array<{ from: string; channel: string }> | null
}): SectionLine {
  const total = (input.chat?.length ?? 0) + (input.thread?.length ?? 0)
  const fresh = clientMessagesWaiting(input.chat) + threadMessagesWaiting(input.thread)
  if (fresh > 0) return { summary: `${fresh} new`, flag: `${fresh} new` }
  if (!total) return { summary: 'No messages yet', flag: null }
  return { summary: `${total} ${total === 1 ? 'message' : 'messages'}`, flag: null }
}

const DELIVERED: ReadonlySet<TripState> = new Set<TripState>(['delivered', 'invoiced', 'closed'])

export function documentsLine(input: {
  state: TripState
  documents: number
  /** Real proofs of delivery (photo + recipient), not older text-only stubs. */
  proofs: number
}): SectionLine {
  const files = `${input.documents} ${input.documents === 1 ? 'file' : 'files'}`
  if (input.proofs > 0) return { summary: `${files} · proof of delivery on file`, flag: null }
  if (DELIVERED.has(input.state)) {
    return { summary: `${files} · no proof of delivery`, flag: 'Proof of delivery missing' }
  }
  return { summary: files, flag: null }
}

export function loadingLine(gate: {
  required: boolean
  ok: boolean
  heaviest: { lb: number | null }
  missing: readonly string[]
}): SectionLine {
  if (!gate.required) return { summary: 'No piece over 150 lb', flag: null }
  const piece = gate.heaviest.lb != null ? `${lb(gate.heaviest.lb)} piece` : 'Heavy piece'
  if (gate.ok) return { summary: `${piece} · both ends planned`, flag: null }
  const where = gate.missing.length === 2 ? 'both ends' : gate.missing[0] === 'pickup' ? 'pickup' : 'drop-off'
  return { summary: `${piece} · ${where} still to plan`, flag: 'Needed before it goes out' }
}

/** "3 notes", "1 person" — with a fallback for none. */
export function countWords(n: number, one: string, many: string, none: string): string {
  if (n <= 0) return none
  return `${n} ${n === 1 ? one : many}`
}
