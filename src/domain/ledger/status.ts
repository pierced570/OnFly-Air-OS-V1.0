/**
 * Derived trip status.
 *
 *   Quoted › Booked › Flown › Operator invoiced › Operator paid ›
 *   Client paid › Investor repaid › Closed
 *
 * No step is stored. Each one is worked out from facts: an invoice exists,
 * an operator's bill arrived, a payment is on record. A payment is on record
 * when QuickBooks shows it, when a person marked it paid by hand, or when the
 * old sheet said so. Change the facts and the status follows.
 */

import {
  assignmentCostCents,
  eventsOfKind,
  operatorPaidByAssignment,
  totalOfKind,
  tripMoney,
} from './math'
import type { IsoDate, LedgerBundle, LedgerSettings, MoneyEvent, MoneyEventKind } from './types'

export const STATUS_STEPS = [
  'quoted',
  'booked',
  'flown',
  'operator_invoiced',
  'operator_paid',
  'client_paid',
  'funder_repaid',
  'closed',
] as const

export type StatusStepId = (typeof STATUS_STEPS)[number]

export const STATUS_LABELS: Record<StatusStepId, string> = {
  quoted: 'Quoted',
  booked: 'Booked',
  flown: 'Flown',
  operator_invoiced: 'Operator invoiced',
  operator_paid: 'Operator paid',
  client_paid: 'Client paid',
  funder_repaid: 'Investor repaid',
  closed: 'Closed',
}

/** Short labels for the compact stepper. */
export const STATUS_SHORT: Record<StatusStepId, string> = {
  quoted: 'Quote',
  booked: 'Booked',
  flown: 'Flown',
  operator_invoiced: 'Op bill',
  operator_paid: 'Op paid',
  client_paid: 'Client paid',
  funder_repaid: 'Repaid',
  closed: 'Closed',
}

export type StepState = 'done' | 'todo' | 'not_needed'

/**
 * What a finished step rests on.
 * `books` — QuickBooks, a stored document, or the Trip spine.
 * `hand`  — a person marked it in the app.
 * `sheet` — only the old sheet's typed box says so; not yet confirmed.
 */
export type StepBasis = 'books' | 'hand' | 'sheet'

/**
 * What the payments of one kind rest on: QuickBooks when every one of them
 * was read from it, a person's mark when any was made by hand, otherwise the
 * old sheet. Null when there are none.
 */
export function paymentBasis(events: MoneyEvent[], kind: MoneyEventKind): StepBasis | null {
  const list = eventsOfKind(events, kind)
  if (!list.length) return null
  if (list.every((e) => e.source === 'quickbooks')) return 'books'
  return list.some((e) => e.source === 'manual') ? 'hand' : 'sheet'
}

/** "Marked paid by hand on 2030-06-20" — the day of the latest hand mark. */
function handMarked(events: MoneyEvent[], kind: MoneyEventKind, what: string): string {
  const days = eventsOfKind(events, kind)
    .filter((e) => e.source === 'manual' && e.occurred_on)
    .map((e) => e.occurred_on!)
    .sort()
  const last = days[days.length - 1]
  return last ? `Marked ${what} by hand on ${last}` : `Marked ${what} by hand`
}

export type StatusStep = {
  id: StatusStepId
  label: string
  state: StepState
  basis: StepBasis | null
  /** One plain sentence: the fact this step rests on, or what is missing. */
  because: string
}

export type DerivedStatus = {
  steps: StatusStep[]
  /** The furthest step reached with every earlier step complete. */
  stage: StatusStepId
  /** The first step still to do, or null when the trip is closed. */
  next: StatusStepId | null
  closed: boolean
  /** True when any finished step rests only on the old sheet. */
  has_unconfirmed: boolean
}

function step(
  id: StatusStepId,
  state: StepState,
  because: string,
  basis: StepBasis | null = state === 'done' ? 'books' : null,
): StatusStep {
  return { id, label: STATUS_LABELS[id], state, basis, because }
}

export function deriveStatus(
  bundle: LedgerBundle,
  settings: Pick<LedgerSettings, 'funder_fee_bps'>,
  asOf: IsoDate,
): DerivedStatus {
  const { trip, assignments, invoice, fundings, events, referral } = bundle
  const money = tripMoney(bundle, settings)

  // --- Quoted: the trip is on the ledger at all.
  const quoted = step('quoted', 'done', 'Trip is on the ledger')

  // --- Booked: there is a client invoice, an operator, or a booking event.
  const booked = trip.booked_at
    ? step('booked', 'done', 'Booked on the trip record')
    : invoice
      ? step('booked', 'done', 'Client invoice exists')
      : assignments.length
        ? step('booked', 'done', 'An operator is assigned')
        : step('booked', 'todo', 'No operator and no client invoice yet')

  // --- Flown: the trip record says delivered, or the flight date has passed.
  const flown = trip.flown_at
    ? step('flown', 'done', 'Delivered on the trip record')
    : trip.flight_date && trip.flight_date < asOf
      ? step('flown', 'done', `Flight date ${trip.flight_date} has passed`)
      : step(
          'flown',
          'todo',
          trip.flight_date
            ? `Flies ${trip.flight_date}`
            : 'No flight date on the trip',
        )

  // --- Operator invoiced: every operator's final invoice is in.
  const costed = assignments.filter(
    (a) => assignmentCostCents(a) > 0 || a.operator_name.trim(),
  )
  const waiting = costed.filter((a) => a.final_cost_cents == null)
  let operatorInvoiced: StatusStep
  if (!costed.length) {
    operatorInvoiced = step('operator_invoiced', 'todo', 'No operator on this trip')
  } else if (waiting.length) {
    operatorInvoiced = step(
      'operator_invoiced',
      'todo',
      waiting.length === 1
        ? `Waiting on the invoice from ${waiting[0]!.operator_name || 'the operator'}`
        : `Waiting on ${waiting.length} operator invoices`,
    )
  } else {
    const documented = costed.every(
      (a) => a.document_path || a.operator_invoice_number || a.qb_bill_id,
    )
    operatorInvoiced = step(
      'operator_invoiced',
      'done',
      documented
        ? 'Every operator invoice is in'
        : 'Amounts from the old sheet; no invoice file on record',
      documented ? 'books' : 'sheet',
    )
  }

  // --- Operator paid: payments cover every operator's bill.
  const paidBy = operatorPaidByAssignment(costed, events)
  const unpaid = costed.filter(
    (a) => (paidBy.get(a.id) ?? 0) < assignmentCostCents(a),
  )
  let operatorPaid: StatusStep
  if (!costed.length) {
    operatorPaid = step('operator_paid', 'todo', 'No operator on this trip')
  } else if (unpaid.length) {
    operatorPaid = step(
      'operator_paid',
      'todo',
      unpaid.length === 1
        ? `${unpaid[0]!.operator_name || 'Operator'} is not paid in full`
        : `${unpaid.length} operators are not paid in full`,
    )
  } else {
    const basis = paymentBasis(events, 'operator_payment') ?? 'sheet'
    operatorPaid = step(
      'operator_paid',
      'done',
      basis === 'books'
        ? 'QuickBooks shows the bill payments'
        : basis === 'hand'
          ? handMarked(events, 'operator_payment', 'paid')
          : 'Old sheet says paid',
      basis,
    )
  }

  // --- Client paid: payments cover the invoice.
  let clientPaid: StatusStep
  if (!invoice || invoice.amount_cents <= 0) {
    clientPaid = step('client_paid', 'todo', 'No client invoice yet')
  } else if (money.client_paid_cents < invoice.amount_cents) {
    clientPaid = step(
      'client_paid',
      'todo',
      money.client_paid_cents > 0
        ? 'Client has paid part of the invoice'
        : 'Client has not paid',
    )
  } else {
    const basis = paymentBasis(events, 'client_payment') ?? 'sheet'
    clientPaid = step(
      'client_paid',
      'done',
      basis === 'books'
        ? 'QuickBooks shows the payment on the invoice'
        : basis === 'hand'
          ? handMarked(events, 'client_payment', 'paid')
          : 'Old sheet says paid',
      basis,
    )
  }

  // --- Investor repaid: only when an investor put money up.
  const funded = fundings.some((f) => f.source === 'funder' && f.amount_cents > 0)
  let funderRepaid: StatusStep
  if (!funded) {
    funderRepaid = step('funder_repaid', 'not_needed', 'No investor on this trip')
  } else if (money.funder_repaid_cents < money.funder_owed_cents) {
    funderRepaid = step(
      'funder_repaid',
      'todo',
      money.funder_repaid_cents > 0
        ? 'Investor is partly repaid'
        : 'Investor has not been repaid',
    )
  } else {
    const basis = paymentBasis(events, 'funder_repayment') ?? 'sheet'
    funderRepaid = step(
      'funder_repaid',
      'done',
      basis === 'books' ? 'QuickBooks shows the repayment' : 'Old sheet says repaid',
      basis,
    )
  }

  // --- Closed: nothing left to collect, pay, repay or pay out.
  const referralOpen =
    referral != null &&
    referral.amount_cents > 0 &&
    totalOfKind(events, 'referral_payout') < referral.amount_cents
  const before = [
    booked,
    flown,
    operatorInvoiced,
    operatorPaid,
    clientPaid,
    funderRepaid,
  ]
  const allDone = before.every((s) => s.state !== 'todo')
  const closed = allDone && !referralOpen
  const closedStep = closed
    ? step(
        'closed',
        'done',
        'Everything is collected, paid and repaid',
        before.some((s) => s.basis === 'sheet')
          ? 'sheet'
          : before.some((s) => s.basis === 'hand')
            ? 'hand'
            : 'books',
      )
    : step(
        'closed',
        'todo',
        allDone ? 'Referral has not been paid out' : 'Steps above are still open',
      )

  const steps = [quoted, ...before, closedStep]
  let stage: StatusStepId = 'quoted'
  for (const s of steps) {
    if (s.state === 'todo') break
    if (s.state === 'done') stage = s.id
  }
  const next = steps.find((s) => s.state === 'todo')?.id ?? null

  return {
    steps,
    stage,
    next,
    closed,
    has_unconfirmed: steps.some(
      (s) => s.state === 'done' && s.basis === 'sheet',
    ),
  }
}

/** One line for a table cell: "Waiting on: operator paid". */
export function statusHeadline(status: DerivedStatus): string {
  if (status.closed) return 'Closed'
  return status.next
    ? `Next: ${STATUS_LABELS[status.next].toLowerCase()}`
    : STATUS_LABELS[status.stage]
}
