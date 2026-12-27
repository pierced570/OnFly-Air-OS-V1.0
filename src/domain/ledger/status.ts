/**
 * Derived trip status.
 *
 *   Quoted › Booked › Flown › Operator invoiced › Operator paid ›
 *   Client paid › Funder repaid › Closed
 *
 * No step is ever typed or stored. Each one is worked out from facts: an
 * invoice exists, an operator's bill arrived, QuickBooks shows a payment
 * linked to the bill. Change the facts and the status follows.
 */

import {
  assignmentCostCents,
  kindConfirmed,
  operatorPaidByAssignment,
  totalOfKind,
  tripMoney,
} from './math'
import type { IsoDate, LedgerBundle, LedgerSettings } from './types'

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
  funder_repaid: 'Funder repaid',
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
 * `sheet` — only the old sheet's typed box says so; not yet confirmed.
 */
export type StepBasis = 'books' | 'sheet'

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
    const confirmed = kindConfirmed(events, 'operator_payment')
    operatorPaid = step(
      'operator_paid',
      'done',
      confirmed
        ? 'QuickBooks shows the bill payments'
        : 'Old sheet says paid; not yet matched in QuickBooks',
      confirmed ? 'books' : 'sheet',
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
    const confirmed = kindConfirmed(events, 'client_payment')
    clientPaid = step(
      'client_paid',
      'done',
      confirmed
        ? 'QuickBooks shows the payment on the invoice'
        : 'Old sheet says paid; not yet matched in QuickBooks',
      confirmed ? 'books' : 'sheet',
    )
  }

  // --- Funder repaid: only when a funder put money up.
  const funded = fundings.some((f) => f.source === 'funder' && f.amount_cents > 0)
  let funderRepaid: StatusStep
  if (!funded) {
    funderRepaid = step('funder_repaid', 'not_needed', 'No funder on this trip')
  } else if (money.funder_repaid_cents < money.funder_owed_cents) {
    funderRepaid = step(
      'funder_repaid',
      'todo',
      money.funder_repaid_cents > 0
        ? 'Funder is partly repaid'
        : 'Funder has not been repaid',
    )
  } else {
    const confirmed = kindConfirmed(events, 'funder_repayment')
    funderRepaid = step(
      'funder_repaid',
      'done',
      confirmed
        ? 'QuickBooks shows the repayment'
        : 'Old sheet says repaid; not yet matched in QuickBooks',
      confirmed ? 'books' : 'sheet',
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
        before.some((s) => s.basis === 'sheet') ? 'sheet' : 'books',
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
