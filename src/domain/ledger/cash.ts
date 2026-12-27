/**
 * Cash view.
 *
 *   Reserve      = tax set-aside (a % of a month's profit)
 *                + operator bills we must pay ourselves in the next N days
 *   Free to use  = cash in the bank − reserve
 *
 * For each unpaid operator bill with no funding choice yet, the suggestion is
 * our own cash when "free to use" covers it (earliest due date first),
 * otherwise the funder — with the fee that choice saves or costs.
 *
 * A suggestion is only that. A person makes the funding choice.
 */

import {
  assignmentCostCents,
  eventsOfKind,
  operatorPaidByAssignment,
  totalOfKind,
  tripMoney,
} from './math'
import { bpsOf, sumCents, type Cents } from './money'
import {
  funderLabel,
  type Funding,
  type FundingSource,
  type IsoDate,
  type LedgerBundle,
  type LedgerSettings,
  type MoneyEvent,
  type OperatorAssignment,
} from './types'

const DAY_MS = 86_400_000

export function addDays(date: IsoDate, days: number): IsoDate {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10)
}

export function daysFrom(from: IsoDate, to: IsoDate): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS,
  )
}

function monthOf(date: IsoDate): string {
  return date.slice(0, 7)
}

function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`
}

/** "Net 30" → 30. Unknown terms → null. */
export function payTermDays(terms: string | null | undefined): number | null {
  const m = /(\d{1,3})/.exec(String(terms ?? ''))
  if (m) return Number(m[1])
  return /receipt|immediate|upon|prepa/i.test(String(terms ?? '')) ? 0 : null
}

/** When the client's invoice is due. */
export function receivableDueDate(bundle: LedgerBundle): IsoDate | null {
  const { invoice, trip } = bundle
  if (invoice?.due_date) return invoice.due_date
  if (trip.due_date) return trip.due_date
  const start = invoice?.issued_on ?? trip.flight_date
  const days = payTermDays(trip.pay_terms)
  return start && days != null ? addDays(start, days) : null
}

/** When an operator's bill is due. No date on record means it is due now. */
export function billDueDate(
  bundle: LedgerBundle,
  a: OperatorAssignment,
): IsoDate | null {
  return a.invoice_due_date ?? bundle.trip.flight_date
}

/** The funding choice for one operator bill, if anyone has made it. */
export function fundingFor(
  bundle: LedgerBundle,
  assignmentId: string,
): Funding | null {
  const own = bundle.fundings.find((f) => f.assignment_id === assignmentId)
  if (own) return own
  // One choice made for the whole trip covers every bill on it.
  return bundle.fundings.find((f) => f.assignment_id == null) ?? null
}

export type OpenBill = {
  ledger_trip_id: string
  assignment_id: string
  po_written: string
  client_name: string
  operator_name: string
  /** What is still unpaid. */
  amount_cents: Cents
  /** False while the amount is still the quote. */
  amount_is_final: boolean
  due_date: IsoDate | null
  /** Negative when overdue. Null when there is no date. */
  days_until_due: number | null
  /** The choice already made; `undecided` when nobody has chosen. */
  chosen: FundingSource
  chosen_funder: string | null
}

/** Every operator bill that is not paid in full. */
export function openBills(bundles: LedgerBundle[], asOf: IsoDate): OpenBill[] {
  const out: OpenBill[] = []
  for (const bundle of bundles) {
    const paid = operatorPaidByAssignment(bundle.assignments, bundle.events)
    for (const a of bundle.assignments) {
      const open = assignmentCostCents(a) - (paid.get(a.id) ?? 0)
      if (open <= 0) continue
      const due = billDueDate(bundle, a)
      const funding = fundingFor(bundle, a.id)
      out.push({
        ledger_trip_id: bundle.trip.id,
        assignment_id: a.id,
        po_written: bundle.trip.po_written,
        client_name: bundle.trip.client_name,
        operator_name: a.operator_name,
        amount_cents: open,
        amount_is_final: a.final_cost_cents != null,
        due_date: due,
        days_until_due: due ? daysFrom(asOf, due) : null,
        chosen: funding?.source ?? 'undecided',
        chosen_funder: funding?.source === 'funder' ? funding.funder_name : null,
      })
    }
  }
  return out.sort(
    (a, b) =>
      (a.due_date ?? '').localeCompare(b.due_date ?? '') ||
      a.po_written.localeCompare(b.po_written),
  )
}

export type Reserve = {
  /** Net profit of trips flown this calendar month so far. */
  this_month_profit_cents: Cents
  /** Net profit of trips flown last calendar month. */
  last_month_profit_cents: Cents
  /** The month the set-aside is based on: the higher of the two. */
  basis_month: string
  basis_profit_cents: Cents
  tax_set_aside_cents: Cents
  /** Operator bills we must pay from our own account inside the window. */
  payables_cents: Cents
  payables_count: number
  payables_days: number
  total_cents: Cents
}

/** Net trip profit for trips flown in a calendar month ("YYYY-MM"). */
export function monthProfitCents(
  bundles: LedgerBundle[],
  month: string,
  settings: Pick<LedgerSettings, 'funder_fee_bps'>,
): Cents {
  return sumCents(
    bundles
      .filter((b) => b.trip.flight_date?.startsWith(month))
      .map((b) => tripMoney(b, settings).net_profit_cents),
  )
}

export function computeReserve(
  bundles: LedgerBundle[],
  settings: LedgerSettings,
  asOf: IsoDate,
): Reserve {
  const month = monthOf(asOf)
  const last = previousMonth(month)
  const thisProfit = monthProfitCents(bundles, month, settings)
  const lastProfit = monthProfitCents(bundles, last, settings)
  // Early in a month there is little profit yet; last month's still stands.
  const useLast = lastProfit > thisProfit
  const basis = Math.max(0, useLast ? lastProfit : thisProfit)
  const tax = bpsOf(basis, settings.tax_set_aside_bps)

  const horizon = addDays(asOf, settings.payables_reserve_days)
  const ours = openBills(bundles, asOf).filter(
    (b) =>
      // A bill the funder or a card is paying does not need our cash.
      (b.chosen === 'own_cash' || b.chosen === 'undecided') &&
      (b.due_date == null || b.due_date <= horizon),
  )
  const payables = sumCents(ours.map((b) => b.amount_cents))
  return {
    this_month_profit_cents: thisProfit,
    last_month_profit_cents: lastProfit,
    basis_month: useLast ? last : month,
    basis_profit_cents: basis,
    tax_set_aside_cents: tax,
    payables_cents: payables,
    payables_count: ours.length,
    payables_days: settings.payables_reserve_days,
    total_cents: tax + payables,
  }
}

export type FundingSuggestion = OpenBill & {
  suggestion: 'own_cash' | 'funder' | null
  /** The funder's fee on this bill at the current rate. */
  funder_fee_cents: Cents
  /** Fee avoided when the suggestion is our own cash. */
  fee_saved_cents: Cents
  /** One plain sentence. */
  reason: string
}

export type CashView = {
  as_of: IsoDate
  /** Null when the bank balance is not known. */
  cash_balance_cents: Cents | null
  reserve: Reserve
  /** Cash minus the reserve. Null without a bank balance. */
  free_cents: Cents | null
  /** Unpaid bills with no funding choice yet, earliest due first. */
  suggestions: FundingSuggestion[]
  /** Unpaid bills where the choice is already made. */
  decided: OpenBill[]
  /** Fees avoided if every "own cash" suggestion is taken. */
  fee_saved_cents: Cents
  /** Fees still to pay on the bills suggested for the funder. */
  fee_cost_cents: Cents
  /** Funder fees on trips flown this calendar year. */
  funder_fees_ytd_cents: Cents
  funder_name: string
}

export function buildCashView(input: {
  bundles: LedgerBundle[]
  settings: LedgerSettings
  as_of: IsoDate
  cash_balance_cents: Cents | null
}): CashView {
  const { bundles, settings, as_of: asOf } = input
  const cash = input.cash_balance_cents
  const reserve = computeReserve(bundles, settings, asOf)
  const bills = openBills(bundles, asOf)
  const funder = funderLabel(settings)
  const free = cash == null ? null : cash - reserve.total_cents

  let left = free ?? 0
  const suggestions: FundingSuggestion[] = []
  for (const bill of bills.filter((b) => b.chosen === 'undecided')) {
    const fee = bpsOf(bill.amount_cents, settings.funder_fee_bps)
    if (cash == null) {
      suggestions.push({
        ...bill,
        suggestion: null,
        funder_fee_cents: fee,
        fee_saved_cents: 0,
        reason: 'Bank balance is not known, so there is no suggestion.',
      })
      continue
    }
    if (left >= bill.amount_cents) {
      left -= bill.amount_cents
      suggestions.push({
        ...bill,
        suggestion: 'own_cash',
        funder_fee_cents: fee,
        fee_saved_cents: fee,
        reason: 'Cash on hand covers this after the reserve.',
      })
    } else {
      suggestions.push({
        ...bill,
        suggestion: 'funder',
        funder_fee_cents: fee,
        fee_saved_cents: 0,
        reason:
          left > 0
            ? `Only part of this is covered after the reserve. Use ${funder}.`
            : `Cash on hand is inside the reserve. Use ${funder}.`,
      })
    }
  }

  const year = asOf.slice(0, 4)
  return {
    as_of: asOf,
    cash_balance_cents: cash,
    reserve,
    free_cents: free,
    suggestions,
    decided: bills.filter((b) => b.chosen !== 'undecided'),
    fee_saved_cents: sumCents(suggestions.map((s) => s.fee_saved_cents)),
    fee_cost_cents: sumCents(
      suggestions
        .filter((s) => s.suggestion === 'funder')
        .map((s) => s.funder_fee_cents),
    ),
    funder_fees_ytd_cents: sumCents(
      bundles
        .filter((b) => b.trip.flight_date?.startsWith(year))
        .map((b) => tripMoney(b, settings).funder_fee_cents),
    ),
    funder_name: funder,
  }
}

// ---------------------------------------------------------------------------
// Receivables

export type AgeBucket = 'not_due' | 'days_1_30' | 'days_31_60' | 'days_61_90' | 'over_90' | 'no_due_date'

export const AGE_BUCKETS: Array<{ id: AgeBucket; label: string }> = [
  { id: 'not_due', label: 'Not due yet' },
  { id: 'days_1_30', label: '1–30 days late' },
  { id: 'days_31_60', label: '31–60 days late' },
  { id: 'days_61_90', label: '61–90 days late' },
  { id: 'over_90', label: 'Over 90 days late' },
  { id: 'no_due_date', label: 'No due date' },
]

export type Reminder = {
  /** Days after the due date. 0 = on the due date. */
  offset_days: number
  date: IsoDate
  /** The date has arrived. */
  is_due: boolean
}

export type Receivable = {
  ledger_trip_id: string
  po_written: string
  client_name: string
  invoiced_cents: Cents
  paid_cents: Cents
  open_cents: Cents
  due_date: IsoDate | null
  /** Positive when late. */
  days_overdue: number | null
  bucket: AgeBucket
  reminders: Reminder[]
  /** The next reminder still to come, if any. */
  next_reminder_on: IsoDate | null
}

function bucketFor(daysOverdue: number | null): AgeBucket {
  if (daysOverdue == null) return 'no_due_date'
  if (daysOverdue <= 0) return 'not_due'
  if (daysOverdue <= 30) return 'days_1_30'
  if (daysOverdue <= 60) return 'days_31_60'
  if (daysOverdue <= 90) return 'days_61_90'
  return 'over_90'
}

export function reminderDates(
  due: IsoDate | null,
  offsets: number[],
  asOf: IsoDate,
): Reminder[] {
  if (!due) return []
  return offsets.map((offset) => {
    const date = addDays(due, offset)
    return { offset_days: offset, date, is_due: date <= asOf }
  })
}

export type ReceivablesAgeing = {
  rows: Receivable[]
  total_cents: Cents
  count: number
  buckets: Array<{ id: AgeBucket; label: string; total_cents: Cents; count: number }>
  /** Reminders whose date is today. */
  reminders_today: Receivable[]
}

export function receivablesAgeing(
  bundles: LedgerBundle[],
  settings: Pick<LedgerSettings, 'funder_fee_bps' | 'reminder_offsets_days'>,
  asOf: IsoDate,
): ReceivablesAgeing {
  const rows: Receivable[] = []
  for (const bundle of bundles) {
    const money = tripMoney(bundle, settings)
    if (money.receivable_cents <= 0) continue
    const due = receivableDueDate(bundle)
    const overdue = due ? daysFrom(due, asOf) : null
    const reminders = reminderDates(due, settings.reminder_offsets_days, asOf)
    rows.push({
      ledger_trip_id: bundle.trip.id,
      po_written: bundle.trip.po_written,
      client_name: bundle.trip.client_name,
      invoiced_cents: money.invoiced_cents,
      paid_cents: money.client_paid_cents,
      open_cents: money.receivable_cents,
      due_date: due,
      days_overdue: overdue,
      bucket: bucketFor(overdue),
      reminders,
      next_reminder_on: reminders.find((r) => r.date >= asOf)?.date ?? null,
    })
  }
  rows.sort(
    (a, b) =>
      (b.days_overdue ?? -Infinity) - (a.days_overdue ?? -Infinity) ||
      b.open_cents - a.open_cents,
  )
  return {
    rows,
    total_cents: sumCents(rows.map((r) => r.open_cents)),
    count: rows.length,
    buckets: AGE_BUCKETS.map((b) => {
      const inBucket = rows.filter((r) => r.bucket === b.id)
      return {
        ...b,
        total_cents: sumCents(inBucket.map((r) => r.open_cents)),
        count: inBucket.length,
      }
    }).filter((b) => b.count > 0 || b.id !== 'no_due_date'),
    reminders_today: rows.filter((r) => r.reminders.some((x) => x.date === asOf)),
  }
}

// ---------------------------------------------------------------------------
// Owner draws and vendor totals

export type OwnerDrawTotal = {
  partner: string
  total_cents: Cents
  count: number
  last_on: IsoDate | null
}

/** Money each partner has taken out this calendar year. */
export function ownerDrawsYtd(
  events: MoneyEvent[],
  asOf: IsoDate,
  partners: string[] = [],
): OwnerDrawTotal[] {
  const year = asOf.slice(0, 4)
  const totals = new Map<string, OwnerDrawTotal>()
  for (const partner of partners) {
    totals.set(partner, { partner, total_cents: 0, count: 0, last_on: null })
  }
  for (const e of events) {
    if (e.kind !== 'owner_draw') continue
    if (!e.occurred_on?.startsWith(year) || e.occurred_on > asOf) continue
    const partner = e.party?.trim() || 'Unnamed partner'
    const row = totals.get(partner) ?? { partner, total_cents: 0, count: 0, last_on: null }
    row.total_cents += e.amount_cents
    row.count += 1
    if (!row.last_on || e.occurred_on > row.last_on) row.last_on = e.occurred_on
    totals.set(partner, row)
  }
  return [...totals.values()].sort(
    (a, b) => b.total_cents - a.total_cents || a.partner.localeCompare(b.partner),
  )
}

export type VendorYearTotal = {
  operator_name: string
  paid_cents: Cents
  payments: number
  /** True when every payment counted was read from QuickBooks. */
  confirmed: boolean
}

/**
 * What each operator was paid in a calendar year — the figure a year-end
 * 1099 is built from. A payment with no date of its own (the old sheet never
 * recorded one) is counted in the year the trip flew, and marked unconfirmed.
 */
export function vendorPaidTotals(
  bundles: LedgerBundle[],
  year: string,
): VendorYearTotal[] {
  const totals = new Map<string, VendorYearTotal>()
  for (const bundle of bundles) {
    const byId = new Map(bundle.assignments.map((a) => [a.id, a]))
    const first = [...bundle.assignments].sort((a, b) => a.slot - b.slot)[0]
    for (const e of eventsOfKind(bundle.events, 'operator_payment')) {
      const when = e.occurred_on ?? bundle.trip.flight_date
      if (!when?.startsWith(year)) continue
      const a = (e.assignment_id ? byId.get(e.assignment_id) : undefined) ?? first
      const name = a?.operator_name.trim() || e.party?.trim() || 'Unnamed operator'
      const key = name.toLowerCase()
      const row = totals.get(key) ?? {
        operator_name: name,
        paid_cents: 0,
        payments: 0,
        confirmed: true,
      }
      row.paid_cents += e.amount_cents
      row.payments += 1
      if (e.source !== 'quickbooks' || !e.occurred_on) row.confirmed = false
      totals.set(key, row)
    }
  }
  return [...totals.values()].sort((a, b) => b.paid_cents - a.paid_cents)
}

/** Open balance with the funder across every trip: advances plus fees, less repayments. */
export function funderOpenBalance(
  bundles: LedgerBundle[],
  settings: Pick<LedgerSettings, 'funder_fee_bps'>,
): { principal_cents: Cents; with_fees_cents: Cents; repaid_cents: Cents } {
  let principal = 0
  let withFees = 0
  let repaid = 0
  for (const b of bundles) {
    const m = tripMoney(b, settings)
    principal += m.funder_principal_open_cents
    withFees += m.funder_balance_cents
    repaid += totalOfKind(b.events, 'funder_repayment')
  }
  return { principal_cents: principal, with_fees_cents: withFees, repaid_cents: repaid }
}
