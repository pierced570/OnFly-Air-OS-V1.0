/**
 * Hand marks and the two plain pay states.
 *
 *   Client:    Not invoiced › Invoiced › Paid
 *   Operator:  Needs paying › Paid
 *
 * A hand mark is something a person set on a trip in the app: "the client was
 * invoiced", "the client paid", "this operator was paid", or a tax amount
 * typed over the worked-out one. Marks are app-only records. Nothing here is
 * sent to QuickBooks or to a bank.
 *
 * A paid mark counts as a payment (`withMarks`), so the money, the steps on
 * "Where it stands" and the pay states all move together. Each state also
 * says what it rests on: a mark made by hand, the old sheet, or QuickBooks.
 */

import { assignmentCostCents, eventsOfKind, operatorPaidByAssignment, totalOfKind } from './math'
import type { Cents } from './money'
import type {
  AssignmentKind,
  IsoDate,
  IsoInstant,
  LedgerBundle,
  MoneyEvent,
  MoneyEventKind,
} from './types'

export type TripMarkKind = 'client_invoiced' | 'client_paid' | 'operator_paid' | 'tax_typed'

export const TRIP_MARK_KINDS: readonly TripMarkKind[] = [
  'client_invoiced',
  'client_paid',
  'operator_paid',
  'tax_typed',
]

export type TripMark = {
  id: string
  ledger_trip_id: string
  /** The operator bill an "operator paid" mark is for. Null for the others. */
  assignment_id: string | null
  kind: TripMarkKind
  /**
   * `client_paid` / `operator_paid`: what was paid. `tax_typed`: the tax.
   * `client_invoiced`: the amount invoiced, for the record.
   */
  amount_cents: Cents
  /** The day it happened (a UTC calendar day). */
  marked_on: IsoDate
  note: string | null
  marked_by: string | null
  marked_at: IsoInstant | null
}

/** One mark per trip and kind (per operator for "operator paid"), so marking twice changes one row. */
export function tripMarkId(
  kind: TripMarkKind,
  ledgerTripId: string,
  assignmentId?: string | null,
): string {
  return `mark:${kind}:${ledgerTripId}${assignmentId ? `:${assignmentId}` : ''}`
}

export function marksByTrip(marks: TripMark[]): Map<string, TripMark[]> {
  const out = new Map<string, TripMark[]>()
  for (const m of marks) {
    const list = out.get(m.ledger_trip_id)
    if (list) list.push(m)
    else out.set(m.ledger_trip_id, [m])
  }
  return out
}

/** The tax a person typed for this trip, or null when nobody typed one. */
export function typedTaxCents(marks: TripMark[]): Cents | null {
  const mark = marks.find((m) => m.kind === 'tax_typed')
  return mark ? mark.amount_cents : null
}

const PAID_KINDS: Partial<Record<TripMarkKind, MoneyEventKind>> = {
  client_paid: 'client_payment',
  operator_paid: 'operator_payment',
}

/**
 * The trip with its "paid" marks counted as payments. The marks become money
 * events whose source is `manual`; the bundle that is stored never holds them.
 *
 * Safe to call on a bundle that already went through it: the hand-marked
 * payments are rebuilt from the marks, never added a second time.
 */
export function withMarks(bundle: LedgerBundle, marks: TripMark[]): LedgerBundle {
  const mine = marks.filter((m) => m.ledger_trip_id === bundle.trip.id)
  const stored = bundle.events.filter((e) => e.source !== 'manual')
  const hadMarks = stored.length !== bundle.events.length
  if (!mine.length) return hadMarks ? { ...bundle, events: stored } : bundle
  const known = new Set(bundle.assignments.map((a) => a.id))
  const events: MoneyEvent[] = []
  for (const m of mine) {
    const kind = PAID_KINDS[m.kind]
    if (!kind || m.amount_cents <= 0) continue
    events.push({
      id: m.id,
      ledger_trip_id: bundle.trip.id,
      // A mark for an operator no longer on the trip still counts for the trip.
      assignment_id: m.assignment_id && known.has(m.assignment_id) ? m.assignment_id : null,
      kind,
      amount_cents: m.amount_cents,
      occurred_on: m.marked_on,
      qb_txn_type: null,
      qb_txn_id: null,
      qb_txn_ref: null,
      account_name: null,
      party: m.marked_by,
      memo: m.note,
      source: 'manual',
    })
  }
  if (!events.length) return hadMarks ? { ...bundle, events: stored } : bundle
  return { ...bundle, events: [...stored, ...events] }
}

// ---------------------------------------------------------------------------
// Pay states

/** What a state rests on. */
export type PayBasis = 'hand' | 'sheet' | 'books' | 'sent'

export const PAY_BASIS_LABELS: Record<PayBasis, string> = {
  hand: 'marked by hand',
  sheet: 'per the old sheet',
  books: 'on the books',
  sent: 'emailed from the app',
}

function basisOf(events: MoneyEvent[]): PayBasis | null {
  if (!events.length) return null
  if (events.every((e) => e.source === 'quickbooks')) return 'books'
  return events.some((e) => e.source === 'manual') ? 'hand' : 'sheet'
}

function latestDay(events: MoneyEvent[]): IsoDate | null {
  const days = events.map((e) => e.occurred_on).filter((d): d is string => Boolean(d)).sort()
  return days[days.length - 1] ?? null
}

export type ClientPayState = 'not_invoiced' | 'invoiced' | 'paid'

export const CLIENT_PAY_LABELS: Record<ClientPayState, string> = {
  not_invoiced: 'Not invoiced',
  invoiced: 'Invoiced',
  paid: 'Paid',
}

export type ClientPay = {
  state: ClientPayState
  /** What the state rests on. Null while not invoiced. */
  basis: PayBasis | null
  /** The client's price for the trip. */
  price_cents: Cents
  paid_cents: Cents
  /** What the client still owes. */
  open_cents: Cents
  invoiced_on: IsoDate | null
  paid_on: IsoDate | null
  /** The hand marks behind the state, when there are any. They can be taken back. */
  invoiced_mark: TripMark | null
  paid_mark: TripMark | null
}

/**
 * Where the client stands. `marks` are this trip's hand marks; the payments
 * they stand for are counted here, so pass the stored bundle, not one that
 * already went through `withMarks`.
 */
export function clientPay(stored: LedgerBundle, marks: TripMark[]): ClientPay {
  const mine = marks.filter((m) => m.ledger_trip_id === stored.trip.id)
  const bundle = withMarks(stored, mine)
  const { invoice, trip } = bundle
  const price = invoice?.amount_cents ?? 0
  const payments = eventsOfKind(bundle.events, 'client_payment')
  const paid = totalOfKind(bundle.events, 'client_payment')
  const invoicedMark = mine.find((m) => m.kind === 'client_invoiced') ?? null
  const paidMark = mine.find((m) => m.kind === 'client_paid') ?? null

  // An invoice is known to exist when it has a number, when a person said it
  // went out, or when the trip came from the old sheet's "client invoiced" column.
  const numbered = Boolean(invoice && (invoice.qb_invoice_id || invoice.doc_number))
  const invoicedBasis: PayBasis | null = numbered
    ? // A number with no QuickBooks record behind it is the app's own invoice.
      invoice?.qb_invoice_id || trip.source !== 'booking'
      ? 'books'
      : 'sent'
    : invoicedMark
      ? 'hand'
      : trip.source === 'sheet_import' && price > 0
        ? 'sheet'
        : null
  const invoicedOn = invoicedMark?.marked_on ?? (invoicedBasis ? (invoice?.issued_on ?? null) : null)

  const base = {
    price_cents: price,
    paid_cents: paid,
    open_cents: Math.max(0, price - paid),
    invoiced_on: invoicedOn,
    invoiced_mark: invoicedMark,
    paid_mark: paidMark,
  }
  if (price > 0 && paid >= price) {
    return { ...base, state: 'paid', basis: basisOf(payments), paid_on: latestDay(payments) }
  }
  if (invoicedBasis) return { ...base, state: 'invoiced', basis: invoicedBasis, paid_on: null }
  return { ...base, state: 'not_invoiced', basis: null, paid_on: null }
}

export type OperatorPayState = 'needs_paying' | 'paid'

export const OPERATOR_PAY_LABELS: Record<OperatorPayState, string> = {
  needs_paying: 'Needs paying',
  paid: 'Paid',
}

export type OperatorPay = {
  assignment_id: string
  slot: number
  kind: AssignmentKind
  operator_name: string
  aircraft_type: string | null
  tail: string | null
  /** The operator's invoice when it is in, else the quote. */
  cost_cents: Cents
  /** True once the operator's own invoice is in; false while the cost is the quote. */
  invoice_in: boolean
  paid_cents: Cents
  open_cents: Cents
  state: OperatorPayState
  /** What "paid" rests on. Null while the operator needs paying. */
  basis: PayBasis | null
  paid_on: IsoDate | null
  /** The hand mark behind "paid", when there is one. It can be taken back. */
  mark: TripMark | null
}

/** Where each operator on the trip stands, first operator first. Pass the stored bundle. */
export function operatorPays(stored: LedgerBundle, marks: TripMark[]): OperatorPay[] {
  const mine = marks.filter((m) => m.ledger_trip_id === stored.trip.id)
  const bundle = withMarks(stored, mine)
  const paidBy = operatorPaidByAssignment(bundle.assignments, bundle.events)
  const payments = eventsOfKind(bundle.events, 'operator_payment')
  return [...bundle.assignments]
    .sort((a, b) => a.slot - b.slot)
    .map((a) => {
      const cost = assignmentCostCents(a)
      const paid = paidBy.get(a.id) ?? 0
      const mark =
        mine.find((m) => m.kind === 'operator_paid' && m.assignment_id === a.id) ?? null
      const own = payments.filter((e) => e.assignment_id === a.id)
      // Payments tied only to the trip are shared out; they speak for every operator.
      const behind = own.length ? own : payments.filter((e) => !e.assignment_id)
      // With no amount yet there is nothing to cover: only a person's mark says "paid".
      // An old sheet row that came in settled at $0 (a cancelled or mistyped trip) owes nothing.
      const settledAtZero = stored.trip.source === 'sheet_import' && a.final_cost_cents === 0
      const isPaid = cost > 0 ? paid >= cost : mark != null || settledAtZero
      return {
        assignment_id: a.id,
        slot: a.slot,
        kind: a.kind,
        operator_name: a.operator_name,
        aircraft_type: a.aircraft_type,
        tail: a.tail,
        cost_cents: cost,
        invoice_in: a.final_cost_cents != null,
        paid_cents: paid,
        open_cents: Math.max(0, cost - paid),
        state: isPaid ? 'paid' : 'needs_paying',
        basis: isPaid ? (mark && cost <= 0 ? 'hand' : (basisOf(behind) ?? 'sheet')) : null,
        paid_on: isPaid ? (mark?.marked_on ?? latestDay(behind)) : null,
        mark,
      }
    })
}

/** One state for the whole trip: paid only when every operator is. Null with no operator. */
export function tripOperatorState(pays: OperatorPay[]): OperatorPayState | null {
  if (!pays.length) return null
  return pays.every((p) => p.state === 'paid') ? 'paid' : 'needs_paying'
}
