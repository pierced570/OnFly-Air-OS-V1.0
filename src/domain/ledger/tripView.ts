/**
 * The trips table: one row per trip, with what is missing.
 *
 * A view-model only. Every number comes from `tripMoney` and every status
 * from `deriveStatus`; this file adds the plain-word list of gaps and the
 * search and filter the screen needs.
 */

import { fundingFor } from './payTerms'
import { assignmentCostCents, operatorPaidByAssignment, tripMoney, type TripMoney } from './math'
import { poFlagLabel } from './poKey'
import { deriveStatus, type DerivedStatus } from './status'
import type { IsoDate, LedgerBundle, LedgerSettings } from './types'

export type MissingCode =
  | 'po_needs_fixing'
  | 'no_operator'
  | 'no_operator_bill'
  | 'bill_no_pdf'
  | 'final_differs_from_bill'
  | 'no_client_invoice'
  | 'funding_not_chosen'
  | 'negative_margin'
  | 'not_confirmed'

export type MissingItem = {
  code: MissingCode
  /** Short plain words for a chip. */
  label: string
  /** `high` and `medium` need someone; `low` is for information. */
  severity: 'high' | 'medium' | 'low'
}

export type TripRow = {
  id: string
  bundle: LedgerBundle
  po_written: string
  client_name: string
  route: string | null
  flight_date: IsoDate | null
  operator_names: string[]
  tails: string[]
  money: TripMoney
  status: DerivedStatus
  missing: MissingItem[]
  /** True when something needs a person (any high or medium item). */
  needs_attention: boolean
  /** Lower-cased text the search runs over. */
  haystack: string
}

export function missingItems(
  bundle: LedgerBundle,
  money: TripMoney,
  status: DerivedStatus,
): MissingItem[] {
  const { trip, assignments, invoice } = bundle
  const out: MissingItem[] = []
  const many = assignments.length > 1
  const named = (label: string, name: string) =>
    many && name ? `${label} (${name})` : label

  if (!trip.po_key || trip.po_collision) {
    out.push({
      code: 'po_needs_fixing',
      label: trip.po_collision
        ? 'PO used by another trip'
        : (trip.po_flags.map(poFlagLabel)[0] ?? 'PO needs fixing'),
      severity: 'high',
    })
  }
  const booked = status.steps.find((s) => s.id === 'booked')?.state === 'done'
  const flown = status.steps.find((s) => s.id === 'flown')?.state === 'done'
  if (booked && assignments.length === 0) {
    out.push({ code: 'no_operator', label: 'No operator on the trip', severity: 'high' })
  }
  if (flown && assignments.length > 0 && (!invoice || invoice.amount_cents <= 0)) {
    out.push({ code: 'no_client_invoice', label: 'No client invoice', severity: 'high' })
  }
  const paid = operatorPaidByAssignment(assignments, bundle.events)
  for (const a of assignments) {
    if (a.final_cost_cents == null) {
      if (flown) {
        out.push({
          code: 'no_operator_bill',
          label: named('No operator bill', a.operator_name),
          severity: 'high',
        })
      }
    } else {
      if (!a.document_path) {
        // Still flagged on a closed trip, but only an open trip needs someone
        // to go and find the file.
        out.push({
          code: 'bill_no_pdf',
          label: named('Bill has no PDF', a.operator_name),
          severity: status.closed ? 'low' : 'medium',
        })
      }
      if (a.qb_bill_amount_cents != null && a.qb_bill_amount_cents !== a.final_cost_cents) {
        out.push({
          code: 'final_differs_from_bill',
          label: named('Final invoice differs from bill', a.operator_name),
          severity: 'high',
        })
      }
    }
    const open = assignmentCostCents(a) - (paid.get(a.id) ?? 0)
    if (open > 0 && (fundingFor(bundle, a.id)?.source ?? 'undecided') === 'undecided') {
      out.push({
        code: 'funding_not_chosen',
        label: named('Funding not chosen', a.operator_name),
        severity: 'medium',
      })
    }
  }
  if (money.invoiced_cents > 0 && assignments.length > 0 && money.margin_cents < 0) {
    out.push({ code: 'negative_margin', label: 'Margin is negative', severity: 'medium' })
  }
  if (status.has_unconfirmed) {
    out.push({
      code: 'not_confirmed',
      label: 'Paid per old sheet, not confirmed',
      severity: 'low',
    })
  }
  return out
}

export function buildTripRow(
  bundle: LedgerBundle,
  settings: Pick<LedgerSettings, 'funder_fee_bps'>,
  asOf: IsoDate,
): TripRow {
  const money = tripMoney(bundle, settings)
  const status = deriveStatus(bundle, settings, asOf)
  const missing = missingItems(bundle, money, status)
  const { trip, assignments } = bundle
  const operator_names = assignments.map((a) => a.operator_name).filter(Boolean)
  const tails = assignments.map((a) => a.tail ?? '').filter(Boolean)
  const invoiceNumbers = assignments.map((a) => a.operator_invoice_number ?? '')
  return {
    id: trip.id,
    bundle,
    po_written: trip.po_written,
    client_name: trip.client_name,
    route: trip.route,
    flight_date: trip.flight_date,
    operator_names,
    tails,
    money,
    status,
    missing,
    needs_attention: missing.some((m) => m.severity !== 'low'),
    haystack: [
      trip.po_written,
      trip.po_key ?? '',
      (trip.po_key ?? '').replace(/-/g, ''),
      trip.client_name,
      trip.route ?? '',
      ...operator_names,
      ...tails,
      ...tails.map((t) => t.replace(/[^A-Za-z0-9]/g, '')),
      ...invoiceNumbers,
    ]
      .join(' \u0001 ')
      .toLowerCase(),
  }
}

export function buildTripRows(
  bundles: LedgerBundle[],
  settings: Pick<LedgerSettings, 'funder_fee_bps'>,
  asOf: IsoDate,
): TripRow[] {
  return bundles
    .map((b) => buildTripRow(b, settings, asOf))
    .sort(
      (a, b) =>
        (b.flight_date ?? '').localeCompare(a.flight_date ?? '') ||
        b.po_written.localeCompare(a.po_written),
    )
}

export type TripFilter = 'all' | 'open' | 'attention' | 'closed'

export const TRIP_FILTERS: Array<{ id: TripFilter; label: string }> = [
  { id: 'open', label: 'Open' },
  { id: 'attention', label: 'Needs attention' },
  { id: 'closed', label: 'Closed' },
  { id: 'all', label: 'All' },
]

/** Search by PO, client, operator or tail. Every word typed must match. */
export function searchTripRows(rows: TripRow[], query: string): TripRow[] {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^#/, ''))
    .filter(Boolean)
  if (!words.length) return rows
  return rows.filter((row) => words.every((w) => row.haystack.includes(w)))
}

export function filterTripRows(rows: TripRow[], filter: TripFilter): TripRow[] {
  switch (filter) {
    case 'open':
      return rows.filter((r) => !r.status.closed)
    case 'attention':
      return rows.filter((r) => r.needs_attention)
    case 'closed':
      return rows.filter((r) => r.status.closed)
    default:
      return rows
  }
}

export function tripFilterCounts(rows: TripRow[]): Record<TripFilter, number> {
  return {
    all: rows.length,
    open: rows.filter((r) => !r.status.closed).length,
    attention: rows.filter((r) => r.needs_attention).length,
    closed: rows.filter((r) => r.status.closed).length,
  }
}
