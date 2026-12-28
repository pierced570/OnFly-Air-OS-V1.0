/**
 * Import mapping: the old sheet → ledger entities.
 *
 * An old financial record (or a row of the sheet export) becomes one ledger
 * trip with its operator assignments, client invoice, funding, referral and
 * money events. A row with two operators becomes two assignments.
 *
 * The old sheet's typed boxes ("Client paid?", "Operator paid?") are kept as
 * money events marked `sheet_import` — shown, but never treated as confirmed
 * until QuickBooks shows the payment.
 */

import {
  ensureVendorLines,
  type FinancialRecord,
  type FinancialVendorLine,
} from '../financials'
import { addDays, payTermDays } from './payTerms'
import { parseCents, toCents, type Bps, type Cents } from './money'
import { findPoCollisions, normalizePo } from './poKey'
import type {
  CustomerInvoice,
  Funding,
  LedgerBundle,
  LedgerTrip,
  MoneyEvent,
  MoneyEventKind,
  OperatorAssignment,
  Referral,
} from './types'

export type IdKind = 'trip' | 'assignment' | 'invoice' | 'funding' | 'event' | 'referral'

/** Builds a stable id from what the row is and where it came from. */
export type IdFor = (kind: IdKind, seed: string) => string

export const defaultIdFor: IdFor = (kind, seed) => `${kind}:${seed}`

export type ImportOptions = {
  idFor?: IdFor
  /** "Funded by" values that mean the company's own money. */
  own_cash_labels?: string[]
}

export const DEFAULT_OWN_CASH_LABELS = ['OFA', 'OnFly', 'OnFly Air', 'Own cash', 'Cash', 'Company']

export type ParsedFundedBy =
  | { source: 'undecided' }
  | { source: 'own_cash' }
  | { source: 'card' }
  | { source: 'funder'; funder_name: string; fee_bps: Bps | null }

/**
 * Read the old "Funded by" cell. Nothing here knows a funder's name: any
 * label that is not the company's own money is a funder, named as written.
 */
export function parseFundedBy(
  label: string | null | undefined,
  ownCashLabels: string[] = DEFAULT_OWN_CASH_LABELS,
): ParsedFundedBy {
  const text = String(label ?? '').trim()
  if (!text || /await|pending|tbd|\?/i.test(text)) return { source: 'undecided' }
  const own = ownCashLabels.map((l) => l.trim().toLowerCase())
  if (own.includes(text.toLowerCase())) return { source: 'own_cash' }
  if (/^(?:credit\s+)?card$|amex|visa|mastercard/i.test(text)) return { source: 'card' }
  const pct = /(\d+(?:\.\d+)?)\s*%/.exec(text)
  const name = text
    .replace(/\(?\s*\d+(?:\.\d+)?\s*%\s*\)?/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return {
    source: 'funder',
    funder_name: name || text,
    fee_bps: pct ? Math.round(Number(pct[1]) * 100) : null,
  }
}

function isoDate(v: string | null | undefined): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v ?? '').trim())
  return m ? m[1]! : null
}

function text(v: string | null | undefined): string | null {
  const t = String(v ?? '').trim()
  return t || null
}

/** Where an old bill link points: a stored file path, or an outside link. */
function billDocument(url: string | null | undefined): { bucket: string | null; path: string | null } {
  const u = text(url)
  if (!u || /^(data:|blob:)/i.test(u)) return { bucket: null, path: null }
  return { bucket: null, path: u }
}

function lineHasBill(line: FinancialVendorLine): boolean {
  return Boolean(
    line.vendor_paid ||
      line.bill_logged_in_qb ||
      line.vendor_bill_verified ||
      text(line.vendor_bill_url),
  )
}

/** One old financial record → one ledger bundle. */
export function bundleFromFinancialRecord(
  record: FinancialRecord,
  options: ImportOptions = {},
): LedgerBundle {
  const idFor = options.idFor ?? defaultIdFor
  const po = normalizePo(record.po_number ?? record.operator_po)
  const tripId = idFor('trip', record.id)
  const fromBooking = record.id.startsWith('trip-')
  const flightDate = isoDate(record.date_of_flight)
  const termDays = payTermDays(record.pay_terms)

  const trip: LedgerTrip = {
    id: tripId,
    trip_id: fromBooking ? record.id.slice('trip-'.length) : null,
    po_key: po.key,
    po_written: po.written,
    po_collision: false,
    po_flags: po.flags,
    client_name: text(record.client_name) ?? '',
    route: text(record.route_text),
    flight_date: flightDate,
    pay_terms: text(record.pay_terms),
    due_date:
      isoDate(record.due_date) ??
      (flightDate && termDays != null ? addDays(flightDate, termDays) : null),
    quoted_at: null,
    booked_at: null,
    flown_at: null,
    source: fromBooking ? 'booking' : 'sheet_import',
    legacy_record_id: record.id,
    notes: text(record.notes),
  }

  // --- Operators. Aircraft operators keep their slot; others follow.
  const lines = ensureVendorLines(record)
  const aircraft = lines
    .filter((l) => l.kind === 'aircraft')
    .sort((a, b) => (a.operator_slot ?? 99) - (b.operator_slot ?? 99))
  const ordered = [...aircraft, ...lines.filter((l) => l.kind !== 'aircraft')]
  const assignments: OperatorAssignment[] = ordered.map((line, index) => {
    const amount = toCents(line.amount)
    const doc = billDocument(line.vendor_bill_url)
    return {
      id: idFor('assignment', `${record.id}:${line.id}`),
      ledger_trip_id: tripId,
      slot: index + 1,
      kind: line.kind,
      operator_name: line.vendor_name?.trim() ?? '',
      operator_id: null,
      aircraft_type: text(line.aircraft_type),
      tail: text(line.tail_number),
      quoted_cost_cents: amount,
      // The amount is only "final" when something says a bill exists.
      final_cost_cents: lineHasBill(line) ? amount : null,
      operator_invoice_number: null,
      invoice_received_at: null,
      invoice_due_date: null,
      document_bucket: doc.bucket,
      document_path: doc.path,
      qb_bill_id: null,
      qb_bill_doc_number: null,
      qb_bill_amount_cents: null,
    }
  })
  const operatorCost = assignments.reduce((s, a) => s + a.quoted_cost_cents, 0)

  // --- Client invoice.
  const invoiced = toCents(record.client_invoiced_amount)
  const invoice: CustomerInvoice | null =
    invoiced > 0
      ? {
          id: idFor('invoice', record.id),
          ledger_trip_id: tripId,
          qb_invoice_id: text(record.qb_invoice_id),
          doc_number: text(record.qb_invoice_number),
          amount_cents: invoiced,
          issued_on: isoDate(record.invoice_date) ?? flightDate,
          due_date: trip.due_date,
        }
      : null

  // --- Funding. A booked trip's old-page "funded by" is only a default
  // label nobody chose; the choice for a booked trip is made in the ledger.
  const fundedBy: ParsedFundedBy = fromBooking
    ? { source: 'undecided' }
    : parseFundedBy(record.funded_by, options.own_cash_labels)
  const fundings: Funding[] = []
  let advanced = 0
  let recordedFee: Cents | null = null
  if (fundedBy.source !== 'undecided') {
    const invested = toCents(record.jonny_invested)
    const isFunder = fundedBy.source === 'funder'
    advanced = isFunder ? (invested > 0 ? invested : operatorCost) : operatorCost
    // Old rows carry the fee as it was written down; keep it as recorded.
    recordedFee =
      isFunder && !fromBooking && invested > 0 ? toCents(record.jonnys_profits) : null
    fundings.push({
      id: idFor('funding', record.id),
      ledger_trip_id: tripId,
      assignment_id: null,
      source: fundedBy.source,
      funder_name: isFunder ? fundedBy.funder_name : null,
      advance_ref: null,
      amount_cents: advanced,
      fee_bps: isFunder ? fundedBy.fee_bps : null,
      fee_cents: recordedFee,
      funded_on: null,
      decided_by: fromBooking ? null : 'old sheet',
      decided_at: null,
    })
  }

  // --- Money events from the old sheet's typed boxes. Unconfirmed.
  const events: MoneyEvent[] = []
  const sheetEvent = (
    kind: MoneyEventKind,
    seed: string,
    amount: Cents,
    extra: Partial<MoneyEvent> = {},
  ) => {
    if (amount <= 0) return
    events.push({
      id: idFor('event', `${record.id}:${seed}`),
      ledger_trip_id: tripId,
      assignment_id: null,
      kind,
      amount_cents: amount,
      occurred_on: null,
      qb_txn_type: null,
      qb_txn_id: null,
      qb_txn_ref: null,
      account_name: null,
      party: null,
      memo: null,
      source: 'sheet_import',
      ...extra,
    })
  }
  if (record.was_it_paid) {
    const ref = text(record.check_deposit_number)
    sheetEvent('client_payment', 'client', invoiced, {
      account_name: text(record.deposited_to),
      party: trip.client_name || null,
      memo: ref ? `Old sheet: client paid · ${ref}` : 'Old sheet: client paid',
    })
  }
  ordered.forEach((line, index) => {
    if (!line.vendor_paid) return
    const a = assignments[index]!
    sheetEvent('operator_payment', `operator:${line.id}`, a.quoted_cost_cents, {
      assignment_id: a.id,
      party: a.operator_name || null,
      memo: 'Old sheet: operator paid',
    })
  })
  if (fundedBy.source === 'funder') {
    const returned = toCents(record.jonny_money_returned)
    const owed = advanced + (recordedFee ?? 0)
    const repaid = returned > 0 ? returned : record.investor_paid ? owed : 0
    sheetEvent('funder_repayment', 'funder', repaid, {
      party: fundedBy.funder_name,
      memo: 'Old sheet: funder repaid',
    })
  }

  // --- Referral.
  const referralName = text(record.referral_name)
  const referralCents = toCents(record.referral_share_amount)
  const referral: Referral | null = referralName
    ? {
        id: idFor('referral', record.id),
        ledger_trip_id: tripId,
        name: referralName,
        type: 'other',
        amount_cents: referralCents,
      }
    : null
  if (referral && record.referral_paid_out) {
    sheetEvent('referral_payout', 'referral', referralCents, {
      party: referralName,
      memo: 'Old sheet: referral paid',
    })
  }

  return { trip, assignments, invoice, fundings, events, referral }
}

/**
 * Mark every trip whose PO key is shared with another trip. The key stays
 * on the record so the clash can be seen; it is just not trusted as a link.
 */
export function markPoCollisions(bundles: LedgerBundle[]): LedgerBundle[] {
  const audit = findPoCollisions(
    bundles.map((b) => ({ id: b.trip.id, po: b.trip.po_written })),
  )
  const clashing = new Set(audit.collisions.flatMap((c) => c.ids))
  return bundles.map((b) => {
    const collides = clashing.has(b.trip.id)
    if (collides === b.trip.po_collision) return b
    const flags = b.trip.po_flags.filter((f) => f !== 'collision')
    return {
      ...b,
      trip: {
        ...b.trip,
        po_collision: collides,
        po_flags: collides ? [...flags, 'collision'] : flags,
      },
    }
  })
}

/**
 * Funder names found on the trips, most used first. Names are data: they
 * come from the records, never from code.
 */
export function funderNamesFromBundles(bundles: LedgerBundle[]): string[] {
  const counts = new Map<string, number>()
  for (const b of bundles) {
    for (const f of b.fundings) {
      const name = f.source === 'funder' ? f.funder_name?.trim() : null
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name]) => name)
}

/** Old financial records → the ledger. */
export function bundlesFromFinancialRecords(
  records: FinancialRecord[],
  options: ImportOptions = {},
): LedgerBundle[] {
  return markPoCollisions(
    records.map((r) => bundleFromFinancialRecord(r, options)),
  )
}

// ---------------------------------------------------------------------------
// Sheet rows (the CSV export of the old sheet)

export type SheetRow = Record<string, string | null | undefined>

function cell(row: SheetRow, ...names: string[]): string {
  const keys = Object.keys(row)
  for (const name of names) {
    const want = name.toLowerCase()
    const key = keys.find((k) => k.trim().toLowerCase() === want)
    if (key && row[key] != null && String(row[key]).trim()) return String(row[key]).trim()
  }
  return ''
}

/** A column found by what its heading ends with, whoever the funder is. */
function cellEnding(row: SheetRow, ending: string): string {
  const want = ending.toLowerCase()
  const key = Object.keys(row).find((k) => k.trim().toLowerCase().endsWith(want))
  return key && row[key] != null ? String(row[key]).trim() : ''
}

function yes(v: string): boolean {
  return /^(y|yes|true|1|x|paid)$/i.test(v.trim())
}

function dollars(v: string): number {
  const cents = parseCents(v)
  return cents == null ? 0 : cents / 100
}

/** "Op A + Op B" → two names. Company names with "&" are left whole. */
function splitOperators(v: string): string[] {
  const parts = v
    .split(/\s+\+\s+|\s*;\s*|\s+\/\s+/)
    .map((p) => p.trim())
    .filter(Boolean)
  return parts.length ? parts : v.trim() ? [v.trim()] : []
}

function splitTails(v: string): string[] {
  return (v.toUpperCase().match(/\bN[1-9][0-9A-Z]{1,5}\b/g) ?? []).slice(0, 4)
}

function splitAmounts(v: string): number[] {
  return v
    .split(/\s+\+\s+|\s*;\s*/)
    .map((p) => dollars(p))
    .filter((n) => n > 0)
}

export type SheetRowImport = {
  record: FinancialRecord
  /** Things a person should look at. Never silently resolved. */
  flags: string[]
}

/**
 * One row of the old sheet export → an old-style financial record.
 * A row naming two operators becomes two vendor lines (two assignments).
 */
export function financialRecordFromSheetRow(row: SheetRow, id: string): SheetRowImport {
  const flags: string[] = []
  const names = splitOperators(cell(row, 'Operator', 'Vendor'))
  const tails = splitTails(cell(row, 'Tail', 'Tail Number'))
  const amountCell = cell(row, 'Operator Paid', 'Operator Cost', 'Vendor Amount')
  const amounts = splitAmounts(amountCell)
  const total = amounts.reduce((s, n) => s + n, 0)
  const operatorPaid = yes(cell(row, 'Operator Paid?'))
  const billInQb = yes(cell(row, 'Bill in QB?'))
  const payTerms = cell(row, 'Pay Terms') || null
  const aircraftType = cell(row, 'Aircraft', 'Aircraft Type') || null

  if (names.length > 1 && amounts.length !== names.length) {
    flags.push(
      `Row names ${names.length} operators but one cost. The whole cost is on the first operator — split it.`,
    )
  }

  const vendor_lines: FinancialVendorLine[] =
    names.length > 1
      ? names.map((name, i) => ({
          id: `${id}-op${i + 1}`,
          kind: 'aircraft' as const,
          vendor_name: name,
          tail_number: tails[i] ?? null,
          aircraft_type: aircraftType,
          amount:
            amounts.length === names.length ? amounts[i]! : i === 0 ? total : 0,
          pay_terms: payTerms,
          vendor_paid: operatorPaid,
          bill_logged_in_qb: billInQb,
          vendor_bill_url: null,
          vendor_bill_verified: false,
          notes: null,
          operator_slot: i < 2 ? ((i + 1) as 1 | 2) : null,
          flies_from_leg: null,
        }))
      : []

  const source = cell(row, 'Source')
  const invoiced = dollars(cell(row, 'Client Invoiced'))
  const record: FinancialRecord = {
    id,
    is_legacy: !/live/i.test(source),
    source: source ? source.toLowerCase() : 'legacy',
    date_of_flight: isoDate(cell(row, 'Date')),
    operator_po: cell(row, 'PO') || null,
    client_name: cell(row, 'Client') || null,
    route_text: cell(row, 'Route') || null,
    aircraft_type: aircraftType,
    tail_number: tails[0] ?? (cell(row, 'Tail') || null),
    vendor_name: names.join(' + ') || null,
    pay_terms: payTerms,
    referral_name: cell(row, 'Referral') || null,
    client_subtotal_pre_tax: null,
    tax_total: 0,
    tax_breakdown: [],
    client_invoiced_amount: invoiced,
    vendor_amount: total,
    margin: dollars(cell(row, 'Margin')) || Math.round((invoiced - total) * 100) / 100,
    referral_share_amount: 0,
    funded_by: cell(row, 'Funded By') || null,
    deposited_to: cell(row, 'Deposited To') || null,
    check_deposit_number: cell(row, 'Check/Deposit #') || null,
    jonnys_profits: dollars(cellEnding(row, 'Profits')),
    jonny_invested: dollars(cellEnding(row, 'Invested')),
    jonny_money_owed: dollars(cellEnding(row, 'Owed')),
    jonny_money_returned: dollars(cellEnding(row, 'Returned')),
    ofa_profit_per_trip: 0,
    was_it_paid: yes(cell(row, 'Client Paid?')),
    vendor_paid: operatorPaid,
    investor_paid: yes(cell(row, 'Investor Paid?')),
    has_ofa_seen_profit: yes(cell(row, 'OnFly Paid?')),
    bill_logged_in_qb: billInQb,
    referral_paid_out: yes(cell(row, 'Referral Paid?')),
    vendor_bill_url: null,
    vendor_bill_verified: false,
    notes: null,
    vendor_lines,
  }
  if (!record.date_of_flight) flags.push('Row has no flight date.')
  if (!normalizePo(record.operator_po).key) flags.push('Row has no usable PO.')
  return { record, flags }
}

/** Sheet rows → the ledger, with everything a person should look at. */
export function bundlesFromSheetRows(
  rows: SheetRow[],
  options: ImportOptions & { idPrefix?: string } = {},
): { bundles: LedgerBundle[]; flags: Array<{ row: number; message: string }> } {
  const flags: Array<{ row: number; message: string }> = []
  const records = rows.map((row, i) => {
    const out = financialRecordFromSheetRow(row, `${options.idPrefix ?? 'sheet'}-${i + 1}`)
    for (const message of out.flags) flags.push({ row: i + 1, message })
    return out.record
  })
  return { bundles: bundlesFromFinancialRecords(records, options), flags }
}
