/**
 * Trip money — the one definition of every number on the ledger.
 *
 *   total operator cost = sum of final operator invoices (less refunds)
 *   margin              = client invoiced − total operator cost
 *   funder fee          = fee % × amount the funder advanced
 *   owed to funder      = advance + fee
 *   net trip profit     = margin − funder fee − card/processing fees − referral
 *
 * Every screen, export and check calls `tripMoney`; nothing recomputes these.
 */

import { bpsOf, sumCents, type Bps, type Cents } from './money'
import type {
  Funding,
  LedgerBundle,
  LedgerSettings,
  MoneyEvent,
  MoneyEventKind,
  OperatorAssignment,
} from './types'

/** The cost that counts for an operator: the final invoice, else the quote. */
export function assignmentCostCents(a: OperatorAssignment): Cents {
  return a.final_cost_cents ?? a.quoted_cost_cents
}

/** Fee on one funding record. Only a funder charges one. */
export function fundingFeeCents(f: Funding, defaultBps: Bps): Cents {
  if (f.source !== 'funder') return 0
  if (f.fee_cents != null) return f.fee_cents
  return bpsOf(f.amount_cents, f.fee_bps ?? defaultBps)
}

/** Advance plus fee — what goes back to the funder. */
export function fundingOwedCents(f: Funding, defaultBps: Bps): Cents {
  if (f.source !== 'funder') return 0
  return f.amount_cents + fundingFeeCents(f, defaultBps)
}

/**
 * Money events that count. QuickBooks is the record: once QuickBooks shows
 * a payment of a given kind (for the same operator, where the payment is
 * tied to one), the old sheet's typed "paid" and any mark made by hand for
 * it are dropped rather than added on top.
 */
export function effectiveEvents(events: MoneyEvent[]): MoneyEvent[] {
  const scope = (e: MoneyEvent) => `${e.kind}|${e.assignment_id ?? ''}`
  const confirmed = new Set<string>()
  for (const e of events) {
    if (e.source === 'quickbooks') confirmed.add(scope(e))
  }
  return events.filter(
    (e) => e.source === 'quickbooks' || !confirmed.has(scope(e)),
  )
}

export function eventsOfKind(
  events: MoneyEvent[],
  kind: MoneyEventKind,
): MoneyEvent[] {
  return effectiveEvents(events).filter((e) => e.kind === kind)
}

export function totalOfKind(events: MoneyEvent[], kind: MoneyEventKind): Cents {
  return sumCents(eventsOfKind(events, kind).map((e) => e.amount_cents))
}

/** True when every event of this kind was read from QuickBooks. */
export function kindConfirmed(
  events: MoneyEvent[],
  kind: MoneyEventKind,
): boolean {
  const list = eventsOfKind(events, kind)
  return list.length > 0 && list.every((e) => e.source === 'quickbooks')
}

/**
 * How much of each operator's bill has been paid. Payments tied to an
 * operator count for that operator; payments tied only to the trip fill
 * whatever is still open, first operator first.
 */
export function operatorPaidByAssignment(
  assignments: OperatorAssignment[],
  events: MoneyEvent[],
): Map<string, Cents> {
  const paid = new Map<string, Cents>()
  for (const a of assignments) paid.set(a.id, 0)
  let pool = 0
  for (const e of eventsOfKind(events, 'operator_payment')) {
    if (e.assignment_id && paid.has(e.assignment_id)) {
      paid.set(e.assignment_id, (paid.get(e.assignment_id) ?? 0) + e.amount_cents)
    } else {
      pool += e.amount_cents
    }
  }
  const ordered = [...assignments].sort((a, b) => a.slot - b.slot)
  for (const a of ordered) {
    if (pool <= 0) break
    const open = assignmentCostCents(a) - (paid.get(a.id) ?? 0)
    if (open <= 0) continue
    const take = Math.min(open, pool)
    paid.set(a.id, (paid.get(a.id) ?? 0) + take)
    pool -= take
  }
  // Anything left over is an overpayment; show it on the first operator.
  if (pool > 0 && ordered[0]) {
    paid.set(ordered[0].id, (paid.get(ordered[0].id) ?? 0) + pool)
  }
  return paid
}

export type TripMoney = {
  /** What the client was invoiced. */
  invoiced_cents: Cents
  /** Sum of operator invoices (quotes where the invoice has not arrived). */
  operator_invoices_cents: Cents
  /** Money operators sent back. */
  operator_refunds_cents: Cents
  /** Operator invoices less refunds. */
  operator_cost_cents: Cents
  /** False while any operator's cost is still a quote. */
  operator_cost_is_final: boolean
  margin_cents: Cents
  /** Margin as basis points of the invoice; null when nothing was invoiced. */
  margin_bps: Bps | null
  funder_advanced_cents: Cents
  funder_fee_cents: Cents
  /** Advance plus fee. */
  funder_owed_cents: Cents
  funder_repaid_cents: Cents
  /** Advance not yet repaid — what the liability account should show. */
  funder_principal_open_cents: Cents
  /** Advance plus fee not yet repaid. */
  funder_balance_cents: Cents
  processing_fees_cents: Cents
  referral_cents: Cents
  net_profit_cents: Cents
  client_paid_cents: Cents
  /** Invoiced and not yet paid. */
  receivable_cents: Cents
  operator_paid_cents: Cents
  /** Operator cost not yet paid. */
  payable_cents: Cents
}

export function tripMoney(
  bundle: LedgerBundle,
  settings: Pick<LedgerSettings, 'funder_fee_bps'>,
): TripMoney {
  const { assignments, invoice, fundings, events, referral } = bundle

  const invoiced = invoice?.amount_cents ?? 0
  const operatorInvoices = sumCents(assignments.map(assignmentCostCents))
  const refunds = totalOfKind(events, 'operator_refund')
  const operatorCost = operatorInvoices - refunds
  const margin = invoiced - operatorCost

  const funder = fundings.filter((f) => f.source === 'funder')
  const advanced = sumCents(funder.map((f) => f.amount_cents))
  const fee = sumCents(
    funder.map((f) => fundingFeeCents(f, settings.funder_fee_bps)),
  )
  const owed = advanced + fee
  const repaid = totalOfKind(events, 'funder_repayment')
  // Repayments clear the advance first, then the fee.
  const principalOpen = Math.max(0, advanced - repaid)
  const balance = Math.max(0, owed - repaid)

  const processing = totalOfKind(events, 'processing_fee')
  const referralCents = referral?.amount_cents ?? 0
  const clientPaid = totalOfKind(events, 'client_payment')
  const operatorPaid = totalOfKind(events, 'operator_payment')

  return {
    invoiced_cents: invoiced,
    operator_invoices_cents: operatorInvoices,
    operator_refunds_cents: refunds,
    operator_cost_cents: operatorCost,
    operator_cost_is_final:
      assignments.length > 0 &&
      assignments.every((a) => a.final_cost_cents != null),
    margin_cents: margin,
    margin_bps: invoiced > 0 ? Math.round((margin * 10_000) / invoiced) : null,
    funder_advanced_cents: advanced,
    funder_fee_cents: fee,
    funder_owed_cents: owed,
    funder_repaid_cents: repaid,
    funder_principal_open_cents: principalOpen,
    funder_balance_cents: balance,
    processing_fees_cents: processing,
    referral_cents: referralCents,
    net_profit_cents: margin - fee - processing - referralCents,
    client_paid_cents: clientPaid,
    receivable_cents: Math.max(0, invoiced - clientPaid),
    operator_paid_cents: operatorPaid,
    payable_cents: Math.max(0, operatorInvoices - operatorPaid),
  }
}

export type LedgerTotals = {
  trips: number
  invoiced_cents: Cents
  operator_cost_cents: Cents
  margin_cents: Cents
  net_profit_cents: Cents
  funder_fee_cents: Cents
  funder_principal_open_cents: Cents
  funder_balance_cents: Cents
  receivable_cents: Cents
  open_invoices: number
  payable_cents: Cents
}

/** Add up a set of trips — same numbers the rows show, never a second formula. */
export function ledgerTotals(
  bundles: LedgerBundle[],
  settings: Pick<LedgerSettings, 'funder_fee_bps'>,
): LedgerTotals {
  const totals: LedgerTotals = {
    trips: bundles.length,
    invoiced_cents: 0,
    operator_cost_cents: 0,
    margin_cents: 0,
    net_profit_cents: 0,
    funder_fee_cents: 0,
    funder_principal_open_cents: 0,
    funder_balance_cents: 0,
    receivable_cents: 0,
    open_invoices: 0,
    payable_cents: 0,
  }
  for (const b of bundles) {
    const m = tripMoney(b, settings)
    totals.invoiced_cents += m.invoiced_cents
    totals.operator_cost_cents += m.operator_cost_cents
    totals.margin_cents += m.margin_cents
    totals.net_profit_cents += m.net_profit_cents
    totals.funder_fee_cents += m.funder_fee_cents
    totals.funder_principal_open_cents += m.funder_principal_open_cents
    totals.funder_balance_cents += m.funder_balance_cents
    totals.receivable_cents += m.receivable_cents
    totals.payable_cents += m.payable_cents
    if (m.receivable_cents > 0) totals.open_invoices += 1
  }
  return totals
}
