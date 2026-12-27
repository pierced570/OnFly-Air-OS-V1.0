/**
 * Operator home — what one operator may see on their private link: their open
 * trip offers, their jobs with step links, and a statement of flights flown.
 *
 * Everything here works on `OperatorSafeTrip`, a cut-down trip that carries no
 * client name or contact, no client price, and nothing about any other
 * operator. The database builds that shape for a live link; in dev it is cut
 * from the in-memory trips by `toOperatorSafeTrips`.
 *
 * Pure TypeScript. Times are UTC.
 */

import { isAssignableAircraftTail } from '@/domain/aircraftTail'
import { haversineNm } from '@/domain/geo'
import {
  estimateFlightMin,
  formatWhenUtc,
  operatorNameKey,
  rateAskStatus,
  type RateAskAnswer,
  type RateAskRecord,
  type RateAskStatus,
  type RateAskTerms,
} from '@/domain/rateAsk'

export type OperatorSafeLeg = {
  id: string
  seq: number
  type: string
  label: string
  status: string
  origin: string | null
  dest: string | null
  est_start: string | null
  est_end: string | null
  actual_start: string | null
  actual_end: string | null
  /** One-tap step link token; null once the job is finished. */
  step_token: string | null
}

export type OperatorSafeInvoice = {
  invoice_number: string
  amount: number | null
  due_date: string | null
  at: string
}

export type OperatorSafeAsk = RateAskTerms & {
  sent_at: string | null
  answer: RateAskAnswer | null
  answered_at: string | null
}

export type OperatorSafeOffer = {
  token: string
  state: string
  price_net: number | null
  ask: OperatorSafeAsk | null
}

export type OperatorSafeTrip = {
  id: string
  /** "T-1042" */
  label: string
  state: string
  lane: string
  when_label: string
  /** This operator's own trip offer on the trip, if any. */
  offer: OperatorSafeOffer | null
  /** True when this operator is the one flying it. */
  booked: boolean
  agreed_amount: number | null
  tail: string | null
  legs: OperatorSafeLeg[]
  invoices: OperatorSafeInvoice[]
}

// ---------------------------------------------------------------------------
// Dev / mock: cut the operator's slice out of in-memory trips
// ---------------------------------------------------------------------------

export type StatementTripLike = {
  id: string
  ref: number
  code?: string | null
  state: string
  lane: string
  ready_label?: string | null
  offers: Array<{
    id: string
    operator_name: string
    state: string
    magic_token: string
    price_net: number | null
    tail?: string | null
  }>
  legs: Array<{
    id: string
    seq: number
    type: string
    label: string
    status: string
    origin?: string | null
    dest?: string | null
    est_start: string | null
    est_end: string | null
    actual_start: string | null
    actual_end: string | null
    one_tap_token: string
  }>
  quick?: {
    operator_name?: string
    tail?: string
    vendor_cost?: number
    operator2?: { operator_name: string; tail: string; cost: number } | null
  } | null
  documents?: Array<{
    kind: string
    at: string
    meta?: Record<string, unknown> | null
  }> | null
}

const OFFER_RANK: Record<string, number> = {
  selected: 0,
  quoted: 1,
  available: 2,
  pinged: 3,
  unavailable: 4,
  stood_down: 5,
  expired: 6,
}

const JOB_STATES = new Set(['booked', 'in_progress', 'delivered', 'invoiced', 'closed'])
const LIVE_JOB_STATES = new Set(['booked', 'in_progress'])
const AIR_LEG_TYPES = new Set(['position', 'air_leg', 'offload'])

function cleanTail(raw: string | null | undefined): string | null {
  const t = String(raw ?? '').trim().toUpperCase()
  return t && isAssignableAircraftTail(t) ? t : null
}

function numOrNull(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v)
  return v != null && v !== '' && Number.isFinite(n) ? n : null
}

/**
 * The trips one operator is part of, cut down to what they may see.
 * Trips with no offer to them and no job for them are left out entirely.
 */
export function toOperatorSafeTrips(
  trips: StatementTripLike[],
  operatorName: string,
  records: RateAskRecord[] = [],
): OperatorSafeTrip[] {
  const key = operatorNameKey(operatorName)
  if (!key) return []
  const askByOffer = new Map(records.map((r) => [r.offer_id, r]))
  const out: OperatorSafeTrip[] = []

  for (const t of trips) {
    const mine = t.offers
      .filter((o) => operatorNameKey(o.operator_name) === key)
      .sort((a, b) => (OFFER_RANK[a.state] ?? 9) - (OFFER_RANK[b.state] ?? 9))[0]
    const quickMain = operatorNameKey(t.quick?.operator_name) === key
    const quickSecond = operatorNameKey(t.quick?.operator2?.operator_name) === key
    if (!mine && !quickMain && !quickSecond) continue

    const booked =
      JOB_STATES.has(t.state) &&
      (mine?.state === 'selected' || quickMain || quickSecond)

    let amount: number | null = null
    let tail: string | null = null
    if (booked) {
      if (quickSecond && !quickMain && mine?.state !== 'selected') {
        amount = numOrNull(t.quick?.operator2?.cost)
        tail = cleanTail(t.quick?.operator2?.tail)
      } else {
        amount =
          mine?.state === 'selected' && mine.price_net != null
            ? mine.price_net
            : numOrNull(t.quick?.vendor_cost)
        tail = cleanTail(mine?.tail) ?? cleanTail(t.quick?.tail)
      }
    }

    const hasAir = t.legs.some((l) => l.type === 'air_leg')
    const legs: OperatorSafeLeg[] = booked
      ? t.legs
          .filter((l) => !hasAir || AIR_LEG_TYPES.has(l.type))
          .map((l) => ({
            id: l.id,
            seq: l.seq,
            type: l.type,
            label: l.label,
            status: l.status,
            origin: l.origin ?? null,
            dest: l.dest ?? null,
            est_start: l.est_start,
            est_end: l.est_end,
            actual_start: l.actual_start,
            actual_end: l.actual_end,
            step_token:
              LIVE_JOB_STATES.has(t.state) &&
              l.one_tap_token &&
              !l.one_tap_token.startsWith('expired-')
                ? l.one_tap_token
                : null,
          }))
      : []

    const ask = mine ? askByOffer.get(mine.id) : undefined
    const invoices: OperatorSafeInvoice[] = booked
      ? (t.documents ?? [])
          .filter(
            (d) =>
              d.kind === 'operator_invoice' &&
              operatorNameKey(String(d.meta?.operator_name ?? '')) === key,
          )
          .map((d) => ({
            invoice_number: String(d.meta?.invoice_number ?? '').trim(),
            amount: numOrNull(d.meta?.amount),
            due_date: String(d.meta?.due_date ?? '').trim() || null,
            at: d.at,
          }))
      : []

    const firstStart = t.legs.find((l) => l.type === 'air_leg' && l.est_start)
      ?.est_start
    out.push({
      id: t.id,
      label: `T-${t.ref}`,
      state: t.state,
      lane: t.lane,
      when_label:
        formatWhenUtc(firstStart) || String(t.ready_label ?? '').trim() || '',
      offer: mine
        ? {
            token: mine.magic_token,
            state: mine.state,
            price_net: booked || ask ? mine.price_net : null,
            ask: ask
              ? {
                  route: ask.route,
                  distance_nm: ask.distance_nm,
                  flight_min: ask.flight_min,
                  aircraft_class: ask.aircraft_class,
                  when_label: ask.when_label,
                  rate: ask.rate,
                  sent_at: ask.sent_at,
                  answer: ask.answer,
                  answered_at: ask.answered_at,
                }
              : null,
          }
        : null,
      booked,
      agreed_amount: amount,
      tail,
      legs,
      invoices,
    })
  }
  return out
}

/** Defensive parse of the database's answer into `OperatorSafeTrip[]`. */
export function parseOperatorSafeTrips(raw: unknown): OperatorSafeTrip[] {
  if (!Array.isArray(raw)) return []
  const str = (v: unknown) => (v == null ? '' : String(v))
  const strOrNull = (v: unknown) => (v == null || v === '' ? null : String(v))
  const out: OperatorSafeTrip[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const id = str(r.id)
    if (!id) continue
    const offerRaw =
      r.offer && typeof r.offer === 'object'
        ? (r.offer as Record<string, unknown>)
        : null
    const askRaw =
      offerRaw?.ask && typeof offerRaw.ask === 'object'
        ? (offerRaw.ask as Record<string, unknown>)
        : null
    const answer = str(askRaw?.answer)
    out.push({
      id,
      label: str(r.label) || 'Trip',
      state: str(r.state),
      lane: str(r.lane),
      when_label: str(r.when_label),
      offer:
        offerRaw && str(offerRaw.token)
          ? {
              token: str(offerRaw.token),
              state: str(offerRaw.state),
              price_net: numOrNull(offerRaw.price_net),
              ask:
                askRaw && numOrNull(askRaw.rate) != null
                  ? {
                      route: str(askRaw.route),
                      distance_nm: numOrNull(askRaw.distance_nm) ?? 0,
                      flight_min: numOrNull(askRaw.flight_min) ?? 0,
                      aircraft_class: str(askRaw.aircraft_class),
                      when_label: str(askRaw.when_label),
                      rate: numOrNull(askRaw.rate) ?? 0,
                      sent_at: strOrNull(askRaw.sent_at),
                      answer: answer === 'yes' || answer === 'no' ? answer : null,
                      answered_at: strOrNull(askRaw.answered_at),
                    }
                  : null,
            }
          : null,
      booked: r.booked === true,
      agreed_amount: numOrNull(r.agreed_amount),
      tail: cleanTail(strOrNull(r.tail)),
      legs: (Array.isArray(r.legs) ? r.legs : [])
        .filter((l): l is Record<string, unknown> => Boolean(l) && typeof l === 'object')
        .map((l) => ({
          id: str(l.id),
          seq: numOrNull(l.seq) ?? 0,
          type: str(l.type),
          label: str(l.label),
          status: str(l.status) || 'pending',
          origin: strOrNull(l.origin),
          dest: strOrNull(l.dest),
          est_start: strOrNull(l.est_start),
          est_end: strOrNull(l.est_end),
          actual_start: strOrNull(l.actual_start),
          actual_end: strOrNull(l.actual_end),
          step_token: strOrNull(l.step_token),
        }))
        .sort((a, b) => a.seq - b.seq),
      invoices: (Array.isArray(r.invoices) ? r.invoices : [])
        .filter((d): d is Record<string, unknown> => Boolean(d) && typeof d === 'object')
        .map((d) => ({
          invoice_number: str(d.invoice_number),
          amount: numOrNull(d.amount),
          due_date: strOrNull(d.due_date),
          at: str(d.at),
        })),
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// The home view
// ---------------------------------------------------------------------------

export type OperatorAskCard = RateAskTerms & {
  token: string
  trip_label: string
  status: RateAskStatus
}

export type OperatorOfferCard = {
  token: string
  trip_label: string
  lane: string
  when_label: string
  /** "Answer needed" | "You said available" | "Quote sent" */
  status_label: string
}

export type OperatorJobStep = {
  id: string
  label: string
  status: 'done' | 'active' | 'pending'
  token: string | null
}

export type OperatorJobCard = {
  trip_id: string
  trip_label: string
  lane: string
  when_label: string
  tail: string | null
  status: 'upcoming' | 'in_progress'
  steps: OperatorJobStep[]
  /** The step to tap next, if its link is still live. */
  next_step: OperatorJobStep | null
}

export type OperatorStatementRow = {
  trip_id: string
  trip_label: string
  /** yyyy-mm-dd, UTC */
  date: string
  route: string
  tail: string | null
  distance_nm: number | null
  est_min: number | null
  actual_min: number | null
  amount: number | null
  invoice_in: boolean
  invoice_number: string | null
}

export type OperatorStatementMonth = {
  /** yyyy-mm */
  key: string
  /** "December 2026" */
  label: string
  flights: number
  total_amount: number
  total_nm: number
  invoices_missing: number
  rows: OperatorStatementRow[]
}

export type OperatorHomeView = {
  asks: OperatorAskCard[]
  offers: OperatorOfferCard[]
  jobs: OperatorJobCard[]
  statement: OperatorStatementMonth[]
}

export type StatementAirportLookup = (
  code: string,
) => { lat: number; lon: number } | null

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

const FLOWN_STATES = new Set(['delivered', 'invoiced', 'closed'])
const OPEN_OFFER_TRIP_STATES = new Set([
  'draft',
  'routed',
  'quoted_estimated',
  'offers_out',
  'quoted_hard',
])

function minutesBetween(a: string | null, b: string | null): number | null {
  const s = Date.parse(String(a ?? ''))
  const e = Date.parse(String(b ?? ''))
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return null
  return Math.round((e - s) / 60000)
}

/** True when both times are set and less than a minute apart. */
function sameMinute(a: string | null, b: string | null): boolean {
  const s = Date.parse(String(a ?? ''))
  const e = Date.parse(String(b ?? ''))
  return Number.isFinite(s) && Number.isFinite(e) && Math.abs(e - s) < 60000
}

function stepStatus(raw: string): OperatorJobStep['status'] {
  return raw === 'done' ? 'done' : raw === 'active' ? 'active' : 'pending'
}

function legRoute(legs: OperatorSafeLeg[], fallback: string): string {
  const parts: string[] = []
  let last = ''
  for (const l of legs) {
    if (!l.origin || !l.dest) continue
    if (l.origin === last) parts[parts.length - 1] += ` → ${l.dest}`
    else parts.push(`${l.origin} → ${l.dest}`)
    last = l.dest
  }
  return parts.join(' · ') || fallback
}

/** One finished job as a statement line. */
export function statementRowFor(
  trip: OperatorSafeTrip,
  lookup: StatementAirportLookup,
): OperatorStatementRow {
  const air = trip.legs.filter((l) => l.type === 'air_leg')
  const ask = trip.offer?.ask ?? null
  let nm: number | null = air.length ? 0 : null
  let plan: number | null = air.length ? 0 : null
  let actual: number | null = null
  for (const l of air) {
    const a = l.origin ? lookup(l.origin) : null
    const b = l.dest ? lookup(l.dest) : null
    if (nm != null && a && b) nm += haversineNm(a.lat, a.lon, b.lat, b.lon)
    else nm = null

    // Checking a step in re-times the plan around what really happened, so a
    // plan that ends exactly when the leg was logged is no longer an estimate.
    const e = minutesBetween(l.est_start, l.est_end)
    const retimed = sameMinute(l.est_end, l.actual_end)
    if (plan != null && e != null && !retimed) plan += e
    else plan = null

    // A one-tap check-in stamps start and end together, so the real start is
    // when the step before it was logged.
    const before = trip.legs
      .filter((p) => p.seq < l.seq && p.actual_end)
      .sort((x, y) => y.seq - x.seq)[0]
    const ownStart = minutesBetween(l.actual_start, l.actual_end)
    const fromPrev = before ? minutesBetween(before.actual_end, l.actual_end) : null
    const flown = ownStart ?? fromPrev
    if (flown != null) actual = (actual ?? 0) + flown
  }

  const lastDone = [...trip.legs]
    .filter((l) => l.actual_end)
    .sort((x, y) => String(y.actual_end).localeCompare(String(x.actual_end)))[0]
  const dateIso =
    lastDone?.actual_end ??
    air[0]?.est_start ??
    trip.legs[0]?.est_start ??
    trip.invoices[0]?.at ??
    ''
  const invoice = trip.invoices[trip.invoices.length - 1] ?? null

  // Distance: measured between the airports; the figure in the trip offer
  // stands in until the airport list has loaded or when a code is unknown.
  const measuredNm = nm != null && nm > 0 ? Math.round(nm) : null
  const distanceNm =
    measuredNm ?? (ask && ask.distance_nm > 0 ? Math.round(ask.distance_nm) : null)
  // Estimated time: what the trip offer said, else the plan if it still
  // stands, else worked out from the distance.
  const est =
    ask && ask.flight_min > 0
      ? Math.round(ask.flight_min)
      : plan != null && plan > 0
        ? plan
        : estimateFlightMin(distanceNm, ask?.aircraft_class)

  return {
    trip_id: trip.id,
    trip_label: trip.label,
    date: /^\d{4}-\d{2}-\d{2}/.test(dateIso)
      ? new Date(dateIso).toISOString().slice(0, 10)
      : '',
    route: legRoute(air, trip.lane),
    tail: trip.tail,
    distance_nm: distanceNm,
    est_min: est,
    actual_min: actual,
    amount: trip.agreed_amount,
    invoice_in: Boolean(invoice),
    invoice_number: invoice?.invoice_number || null,
  }
}

export function buildOperatorHome(
  trips: OperatorSafeTrip[],
  lookup: StatementAirportLookup,
): OperatorHomeView {
  const asks: OperatorAskCard[] = []
  const offers: OperatorOfferCard[] = []
  const jobs: OperatorJobCard[] = []
  const rows: OperatorStatementRow[] = []

  for (const t of trips) {
    if (t.booked) {
      if (FLOWN_STATES.has(t.state)) {
        rows.push(statementRowFor(t, lookup))
        continue
      }
      if (t.state === 'booked' || t.state === 'in_progress') {
        const steps: OperatorJobStep[] = t.legs.map((l) => ({
          id: l.id,
          label: l.label,
          status: stepStatus(l.status),
          token: l.step_token,
        }))
        const next =
          steps.find((s) => s.status === 'active' && s.token) ??
          steps.find((s) => s.status === 'pending' && s.token) ??
          null
        jobs.push({
          trip_id: t.id,
          trip_label: t.label,
          lane: legRoute(
            t.legs.filter((l) => l.type === 'air_leg'),
            t.lane,
          ),
          when_label: t.when_label,
          tail: t.tail,
          status:
            t.state === 'in_progress' || steps.some((s) => s.status === 'done')
              ? 'in_progress'
              : 'upcoming',
          steps,
          next_step: next,
        })
      }
      continue
    }

    const o = t.offer
    if (!o) continue
    if (o.ask) {
      const status = rateAskStatus({
        offerState: o.state,
        tripState: t.state,
        answer: o.ask.answer,
      })
      // Open asks, and a "yes" still waiting on dispatch. The rest is history.
      if (status === 'open' || status === 'yes') {
        asks.push({
          token: o.token,
          trip_label: t.label,
          status,
          route: o.ask.route,
          distance_nm: o.ask.distance_nm,
          flight_min: o.ask.flight_min,
          aircraft_class: o.ask.aircraft_class,
          when_label: o.ask.when_label,
          rate: o.ask.rate,
        })
      }
      continue
    }
    if (!OPEN_OFFER_TRIP_STATES.has(t.state)) continue
    if (o.state === 'pinged' || o.state === 'available' || o.state === 'quoted') {
      offers.push({
        token: o.token,
        trip_label: t.label,
        lane: t.lane,
        when_label: t.when_label,
        status_label:
          o.state === 'pinged'
            ? 'Answer needed'
            : o.state === 'available'
              ? 'You said available'
              : 'Quote sent',
      })
    }
  }

  asks.sort(
    (a, b) =>
      (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) ||
      a.trip_label.localeCompare(b.trip_label),
  )
  jobs.sort(
    (a, b) =>
      (a.status === 'in_progress' ? 0 : 1) - (b.status === 'in_progress' ? 0 : 1) ||
      a.trip_label.localeCompare(b.trip_label),
  )

  rows.sort((a, b) => b.date.localeCompare(a.date))
  const months = new Map<string, OperatorStatementMonth>()
  for (const r of rows) {
    const key = r.date ? r.date.slice(0, 7) : 'undated'
    let m = months.get(key)
    if (!m) {
      const [y, mo] = key.split('-')
      m = {
        key,
        label:
          key === 'undated'
            ? 'No date'
            : `${MONTH_NAMES[Number(mo) - 1] ?? ''} ${y}`.trim(),
        flights: 0,
        total_amount: 0,
        total_nm: 0,
        invoices_missing: 0,
        rows: [],
      }
      months.set(key, m)
    }
    m.rows.push(r)
    m.flights += 1
    m.total_amount += r.amount ?? 0
    m.total_nm += r.distance_nm ?? 0
    if (!r.invoice_in) m.invoices_missing += 1
  }

  return {
    asks,
    offers,
    jobs,
    statement: [...months.values()].sort((a, b) => b.key.localeCompare(a.key)),
  }
}

// ---------------------------------------------------------------------------
// Invoice upload
// ---------------------------------------------------------------------------

export const OPERATOR_INVOICE_MAX_BYTES = 10 * 1024 * 1024
export const OPERATOR_INVOICE_DOC_KIND = 'operator_invoice'

/** File types the trip documents store accepts (see the trip-docs bucket). */
export const OPERATOR_INVOICE_FILE_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
]

export type OperatorInvoiceDraft = {
  hasFile: boolean
  fileType?: string
  fileSize?: number
  invoice_number: string
  amount: string | number
  /** yyyy-mm-dd */
  due_date: string
}

export type OperatorInvoiceErrors = Partial<
  Record<'file' | 'invoice_number' | 'amount' | 'due_date', string>
>

export type OperatorInvoiceValue = {
  invoice_number: string
  amount: number
  due_date: string
}

export function validateOperatorInvoice(draft: OperatorInvoiceDraft): {
  ok: boolean
  errors: OperatorInvoiceErrors
  value: OperatorInvoiceValue
} {
  const errors: OperatorInvoiceErrors = {}
  const type = String(draft.fileType ?? '').toLowerCase()
  if (!draft.hasFile) {
    errors.file = 'Add the invoice as a PDF or a photo.'
  } else if (!OPERATOR_INVOICE_FILE_TYPES.includes(type)) {
    errors.file = 'Use a PDF, or a JPG or PNG photo.'
  } else if ((draft.fileSize ?? 0) > OPERATOR_INVOICE_MAX_BYTES) {
    errors.file = 'That file is over 10 MB. Send a smaller one.'
  }
  const number = String(draft.invoice_number ?? '').replace(/\s+/g, ' ').trim()
  if (!number) errors.invoice_number = 'Enter your invoice number.'
  const amount = Number(String(draft.amount ?? '').replace(/[$,\s]/g, ''))
  if (!Number.isFinite(amount) || amount <= 0) {
    errors.amount = 'Enter the invoice amount.'
  }
  const due = String(draft.due_date ?? '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || !Number.isFinite(Date.parse(due))) {
    errors.due_date = 'Pick the due date.'
  }
  return {
    ok: Object.keys(errors).length === 0,
    errors,
    value: {
      invoice_number: number.slice(0, 60),
      amount: Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0,
      due_date: due,
    },
  }
}

/** What goes in the trip document's meta — the finance inbox reads this. */
export function operatorInvoiceMeta(input: {
  operatorName: string
  value: OperatorInvoiceValue
  fileName?: string
}): Record<string, unknown> {
  return {
    operator_name: input.operatorName,
    invoice_number: input.value.invoice_number,
    amount: input.value.amount,
    due_date: input.value.due_date,
    file_name: input.fileName ?? '',
    submitted_via: 'operator_app',
  }
}

/** Default due date: thirty days out, as yyyy-mm-dd (UTC). */
export function defaultInvoiceDueDate(now: Date): string {
  return new Date(now.getTime() + 30 * 86400000).toISOString().slice(0, 10)
}
