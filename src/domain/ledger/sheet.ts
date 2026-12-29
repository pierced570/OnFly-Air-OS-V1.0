/**
 * The Financials sheet: one row per trip, the way the old sheet read.
 *
 *   Date · PO / trip · Client · Route · Operator · Aircraft / tail ·
 *   Client price · Tax · Operator cost · Margin · Client · Operator
 *
 * A view-model only. Money comes from `tripMoney`, the steps from
 * `deriveStatus`, the pay states from `payMarks` and the tax from `tripTax`.
 * This file adds the search, the filters, the sort, the totals line, the CSV
 * and the short "To pay" list.
 */

import { formatCents, fromCents, type Cents } from './money'
import {
  CLIENT_PAY_LABELS,
  OPERATOR_PAY_LABELS,
  clientPay,
  marksByTrip,
  operatorPays,
  tripOperatorState,
  typedTaxCents,
  withMarks,
  type ClientPay,
  type ClientPayState,
  type OperatorPay,
  type OperatorPayState,
  type TripMark,
} from './payMarks'
import { referralEarnedCents } from '@/domain/referrals'
import type { TaxRateRow } from '@/domain/tax'
import type { TripMoney } from './math'
import { tripTakeHome } from './tripTakeHome'
import { tripTax, type TripTax, type TripTaxPayload } from './tripTax'
import { buildTripRow, searchTripRows, type TripRow } from './tripView'
import type { IsoDate, LedgerBundle, LedgerSettings, LedgerTrip, OperatorAssignment } from './types'

export type SheetTrip = TripRow & {
  /** "2030-06", for the month filter. Null when the trip has no date. */
  month: string | null
  /** Every operator on the trip with where their bill stands, first operator first. */
  operators: OperatorPay[]
  /** "Turboprop · N100AA", one entry per aircraft on the trip. */
  aircraft: string[]
  price_cents: Cents
  tax: TripTax
  operator_cost_cents: Cents
  margin_cents: Cents
  client: ClientPay
  /** Paid only when every operator is. Null when the trip has no operator. */
  operator_state: OperatorPayState | null
  /** This trip's hand marks. */
  marks: TripMark[]
}

export type SheetInput = {
  bundles: LedgerBundle[]
  marks: TripMark[]
  settings: Pick<LedgerSettings, 'funder_fee_bps'>
  as_of: IsoDate
  /** Rows of the `tax_rates` table. */
  rates: TaxRateRow[]
  /** Maximum takeoff weight of an operator's aircraft, in pounds. Null = not known. */
  weightOf: (assignment: OperatorAssignment) => number | null
  /** What the trip carried, when the trip record says. Null = not known. */
  payloadOf: (trip: LedgerTrip) => TripTaxPayload | null
  /**
   * The referrer's terms on the trip record: a percentage of take-home or a
   * flat dollar fee. Null = none there, so the amount on the sheet stands.
   */
  referralTermsOf?: (trip: LedgerTrip) => { percent: number | null; flat: number | null } | null
}

function aircraftLabel(a: Pick<OperatorPay, 'aircraft_type' | 'tail'>): string {
  return [a.aircraft_type, a.tail].filter(Boolean).join(' · ')
}

export function buildSheetRow(
  stored: LedgerBundle,
  marks: TripMark[],
  input: Omit<SheetInput, 'bundles' | 'marks'>,
): SheetTrip {
  const base = buildTripRow(withMarks(stored, marks), input.settings, input.as_of)
  const operators = operatorPays(stored, marks)
  const client = clientPay(stored, marks)
  const flying = stored.assignments.filter((a) => a.kind === 'aircraft')
  const tax = tripTax({
    client_price_cents: base.money.invoiced_cents,
    aircraft_mtow_lbs: flying.map((a) => input.weightOf(a)),
    payload_kind: stored.trip.payload_kind ?? input.payloadOf(stored.trip),
    route: stored.trip.route,
    rates: input.rates,
    typed_cents: typedTaxCents(marks),
  })
  const money = moneyWithReferral({ ...base, tax }, input.referralTermsOf?.(stored.trip) ?? null)
  return {
    ...base,
    money,
    month: stored.trip.flight_date ? stored.trip.flight_date.slice(0, 7) : null,
    operators,
    aircraft: operators
      .filter((o) => o.kind === 'aircraft')
      .map(aircraftLabel)
      .filter(Boolean),
    price_cents: base.money.invoiced_cents,
    tax,
    operator_cost_cents: base.money.operator_cost_cents,
    margin_cents: base.money.margin_cents,
    client,
    operator_state: tripOperatorState(operators),
    marks,
  }
}

/**
 * The referrer's cut follows the trip's take-home as it stands now, not the
 * amount saved when the trip was booked, so it always matches Referrals.
 */
function moneyWithReferral(
  row: Pick<SheetTrip, 'bundle' | 'money' | 'tax'>,
  terms: { percent: number | null; flat: number | null } | null,
): TripMoney {
  if (!row.bundle.referral || (terms?.percent == null && terms?.flat == null)) return row.money
  const cents = referralEarnedCents({
    share_mode: terms.percent != null ? 'percent_margin' : 'flat',
    share_value: terms.percent ?? terms.flat ?? 0,
    take_home_cents: tripTakeHome(row).cents,
  })
  return {
    ...row.money,
    referral_cents: cents,
    net_profit_cents: row.money.net_profit_cents + row.money.referral_cents - cents,
  }
}

/** One row per trip, newest flight first. */
export function buildSheetRows(input: SheetInput): SheetTrip[] {
  const byTrip = marksByTrip(input.marks)
  return input.bundles
    .map((b) => buildSheetRow(b, byTrip.get(b.trip.id) ?? [], input))
    .sort(
      (a, b) =>
        (b.flight_date ?? '').localeCompare(a.flight_date ?? '') ||
        b.po_written.localeCompare(a.po_written),
    )
}

// ---------------------------------------------------------------------------
// Filters

export type SheetFilters = {
  /** Words typed in the search box. Every word must match. */
  query: string
  /** "2030-06", or null for every month. */
  month: string | null
  /** Only trips with an operator still to pay. */
  operator_needs_paying: boolean
  /** Only trips with a price the client has not paid in full. */
  client_not_paid: boolean
}

export const NO_SHEET_FILTERS: SheetFilters = {
  query: '',
  month: null,
  operator_needs_paying: false,
  client_not_paid: false,
}

export function operatorNeedsPaying(row: SheetTrip): boolean {
  return row.operator_state === 'needs_paying'
}

export function clientHasNotPaid(row: SheetTrip): boolean {
  return row.price_cents > 0 && row.client.state !== 'paid'
}

export function filterSheetRows(rows: SheetTrip[], filters: SheetFilters): SheetTrip[] {
  let out = searchTripRows(rows, filters.query) as SheetTrip[]
  if (filters.month) out = out.filter((r) => r.month === filters.month)
  if (filters.operator_needs_paying) out = out.filter(operatorNeedsPaying)
  if (filters.client_not_paid) out = out.filter(clientHasNotPaid)
  return out
}

/** The months that have trips, newest first, for the month picker. */
export function sheetMonths(rows: SheetTrip[]): Array<{ month: string; trips: number }> {
  const counts = new Map<string, number>()
  for (const r of rows) {
    if (r.month) counts.set(r.month, (counts.get(r.month) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([month, trips]) => ({ month, trips }))
}

// ---------------------------------------------------------------------------
// Sort

export type SheetSortKey =
  | 'date'
  | 'po'
  | 'client'
  | 'route'
  | 'operator'
  | 'aircraft'
  | 'price'
  | 'tax'
  | 'cost'
  | 'margin'
  | 'client_state'
  | 'operator_state'

export type SheetSort = { key: SheetSortKey; dir: 'asc' | 'desc' }

export const DEFAULT_SHEET_SORT: SheetSort = { key: 'date', dir: 'desc' }

const CLIENT_ORDER: Record<ClientPayState, number> = { not_invoiced: 0, invoiced: 1, paid: 2 }

/** The value a column sorts by. Null sorts last, whichever way the column runs. */
function sortValue(row: SheetTrip, key: SheetSortKey): string | number | null {
  switch (key) {
    case 'date':
      return row.flight_date
    case 'po':
      return row.po_written.toLowerCase() || null
    case 'client':
      return row.client_name.toLowerCase() || null
    case 'route':
      return row.route?.toLowerCase() || null
    case 'operator':
      return row.operators[0]?.operator_name.toLowerCase() || null
    case 'aircraft':
      return row.aircraft[0]?.toLowerCase() || null
    case 'price':
      return row.price_cents
    case 'tax':
      return row.tax.cents
    case 'cost':
      return row.operator_cost_cents
    case 'margin':
      return row.margin_cents
    case 'client_state':
      return CLIENT_ORDER[row.client.state]
    case 'operator_state':
      return row.operator_state == null ? null : row.operator_state === 'paid' ? 1 : 0
  }
}

/** The first tap on a column sorts it this way; a second tap turns it round. */
export function firstSortDir(key: SheetSortKey): 'asc' | 'desc' {
  return key === 'date' || key === 'price' || key === 'tax' || key === 'cost' || key === 'margin'
    ? 'desc'
    : 'asc'
}

export function sortSheetRows(rows: SheetTrip[], sort: SheetSort): SheetTrip[] {
  const flip = sort.dir === 'asc' ? 1 : -1
  return rows
    .map((row, index) => ({ row, index, value: sortValue(row, sort.key) }))
    .sort((a, b) => {
      if (a.value == null || b.value == null) {
        if (a.value == null && b.value == null) return a.index - b.index
        return a.value == null ? 1 : -1
      }
      const cmp =
        typeof a.value === 'number' && typeof b.value === 'number'
          ? a.value - b.value
          : String(a.value).localeCompare(String(b.value))
      return cmp * flip || a.index - b.index
    })
    .map((x) => x.row)
}

// ---------------------------------------------------------------------------
// Totals

export type SheetTotals = {
  trips: number
  price_cents: Cents
  /** Tax added up over the trips where it is known. */
  tax_cents: Cents
  /** Trips whose tax needs a person (weight not known and the like). */
  tax_flagged: number
  operator_cost_cents: Cents
  margin_cents: Cents
  /** What clients still owe on these trips. */
  client_open_cents: Cents
  /** What operators are still owed on these trips. */
  operator_open_cents: Cents
}

/** Add up the rows shown. The same numbers the rows show, never a second formula. */
export function sheetTotals(rows: SheetTrip[]): SheetTotals {
  const t: SheetTotals = {
    trips: rows.length,
    price_cents: 0,
    tax_cents: 0,
    tax_flagged: 0,
    operator_cost_cents: 0,
    margin_cents: 0,
    client_open_cents: 0,
    operator_open_cents: 0,
  }
  for (const r of rows) {
    t.price_cents += r.price_cents
    t.tax_cents += r.tax.cents ?? 0
    if (r.tax.flagged) t.tax_flagged += 1
    t.operator_cost_cents += r.operator_cost_cents
    t.margin_cents += r.margin_cents
    t.client_open_cents += r.client.open_cents
    for (const o of r.operators) t.operator_open_cents += o.open_cents
  }
  return t
}

// ---------------------------------------------------------------------------
// To pay

export type ToPayItem = {
  ledger_trip_id: string
  assignment_id: string
  po_written: string
  client_name: string
  route: string | null
  flight_date: IsoDate | null
  operator_name: string
  /** What is still owed to this operator. 0 when no amount is known yet. */
  amount_cents: Cents
  /** True once the operator's own invoice has arrived; false while the amount is the quote. */
  invoice_in: boolean
}

/**
 * Every operator still to be paid, oldest flight first. One with no amount
 * yet has nothing to pay so far: it stays on the list, after the others.
 */
export function toPayList(rows: SheetTrip[]): ToPayItem[] {
  const out: ToPayItem[] = []
  for (const r of rows) {
    for (const o of r.operators) {
      if (o.state !== 'needs_paying') continue
      out.push({
        ledger_trip_id: r.id,
        assignment_id: o.assignment_id,
        po_written: r.po_written,
        client_name: r.client_name,
        route: r.route,
        flight_date: r.flight_date,
        operator_name: o.operator_name,
        amount_cents: o.open_cents,
        invoice_in: o.invoice_in,
      })
    }
  }
  return out.sort(
    (a, b) =>
      Number(a.amount_cents <= 0) - Number(b.amount_cents <= 0) ||
      // Trips with no date go last: there is nothing to say they are due.
      (a.flight_date ?? '9999').localeCompare(b.flight_date ?? '9999') ||
      a.po_written.localeCompare(b.po_written) ||
      a.operator_name.localeCompare(b.operator_name),
  )
}

// ---------------------------------------------------------------------------
// CSV

export const SHEET_CSV_COLUMNS = [
  'Date',
  'PO / trip',
  'Client',
  'Route',
  'Operator',
  'Aircraft / tail',
  'Client price',
  'Tax',
  'Tax note',
  'Operator cost',
  'Margin',
  'Client',
  'Operator',
  'Referral',
  'Referral amount',
] as const

function csvText(value: string): string {
  // A cell that starts like a formula is opened as one by a spreadsheet; keep it text.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

function csvMoney(cents: Cents | null): string {
  return cents == null ? '' : fromCents(cents).toFixed(2)
}

/** How one operator's state reads when a trip has two: "Acme Air: Paid". */
function operatorStateText(row: SheetTrip): string {
  if (!row.operators.length) return ''
  if (row.operators.length === 1) return OPERATOR_PAY_LABELS[row.operators[0]!.state]
  return row.operators
    .map((o) => `${o.operator_name || 'Operator'}: ${OPERATOR_PAY_LABELS[o.state]}`)
    .join('; ')
}

/** The rows shown, as a CSV a spreadsheet opens. Amounts are plain numbers. */
export function sheetCsv(rows: SheetTrip[]): string {
  const lines = [SHEET_CSV_COLUMNS.map(csvText).join(',')]
  for (const r of rows) {
    const referral = r.bundle.referral
    lines.push(
      [
        csvText(r.flight_date ?? ''),
        csvText(r.po_written),
        csvText(r.client_name),
        csvText(r.route ?? ''),
        csvText(r.operators.map((o) => o.operator_name).filter(Boolean).join('; ')),
        csvText(r.aircraft.join('; ')),
        csvMoney(r.price_cents),
        csvMoney(r.tax.cents),
        csvText(
          r.tax.typed
            ? 'Typed'
            : r.tax.kind === 'taxed' || r.tax.kind === 'no_price'
              ? ''
              : r.tax.label,
        ),
        csvMoney(r.operator_cost_cents),
        csvMoney(r.margin_cents),
        csvText(CLIENT_PAY_LABELS[r.client.state]),
        csvText(operatorStateText(r)),
        csvText(referral?.name ?? ''),
        csvMoney(referral ? r.money.referral_cents : null),
      ].join(','),
    )
  }
  return `${lines.join('\r\n')}\r\n`
}

/** "financials-2030-06.csv" — says which month the file holds, when one is chosen. */
export function sheetCsvFileName(filters: Pick<SheetFilters, 'month'>, asOf: IsoDate): string {
  return `financials-${filters.month ?? asOf}.csv`
}

/** "12 trips · client price $84,000.00 · …" — the quiet line under the table. */
export function sheetTotalsLine(t: SheetTotals): string {
  const parts = [
    `${t.trips} ${t.trips === 1 ? 'trip' : 'trips'}`,
    `client price ${formatCents(t.price_cents)}`,
    `tax ${formatCents(t.tax_cents)}`,
    `operator cost ${formatCents(t.operator_cost_cents)}`,
    `margin ${formatCents(t.margin_cents)}`,
  ]
  return parts.join(' · ')
}
