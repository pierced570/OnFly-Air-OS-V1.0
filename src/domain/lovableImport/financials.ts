/**
 * The Lovable financials sheet → old-style financial records with ids that
 * stay the same from one export to the next, ready for the trip ledger.
 *
 * The sheet has no id column. A row is recognised by its PO, date and client
 * (date, client and route when it has no PO). When the live database already
 * holds that row, its id is reused, so the ledger rows made here are the same
 * ones the in-app "Bring in the old sheet" makes.
 *
 * Lovable's rule for a trip shared by two operators holds: the unsuffixed
 * columns are operator 1, the "Operator 2 …" columns are operator 2, and the
 * trip stays one row.
 */

import type { FinancialRecord, FinancialVendorLine } from '../financials'
import { financialRecordFromSheetRow } from '../ledger/importLegacy'
import { normalizePo } from '../ledger/poKey'
import { billFileOf, type BillFile } from './sheetBills'
import { cellOf, isYes, nameKey, parseDateIso, parseMoney, stableUuid, type CsvRow } from './util'

/**
 * How a sheet row is matched to a row already stored: by PO and flight date, or by date and
 * route when it has no PO. The client's name is left out on purpose — the new app tidies client
 * names after an import ("Acme" becomes "Acme Air"), so the same row would stop matching.
 * Mirrored by the SQL guard in statements.ts.
 */
export type FinancialMatch = {
  /** PO as written, trimmed, upper case. Empty when the row has none. */
  po: string
  date: string | null
  route_key: string
}

export type LiveFinancialKey = {
  id: string
  po: string | null
  date: string | null
  route: string | null
}

export type SheetRecord = {
  /** Line in the file (the header is line 1). */
  row: number
  record: FinancialRecord
  match: FinancialMatch
  /** 1 for the first sheet row with this match key, 2 for the next, and so on. */
  occurrence: number
  /**
   * True when no other row of the sheet carries this PO. Such a row counts as already stored
   * when its PO is stored under another date: the date was corrected, it is not a new trip.
   */
  po_once: boolean
  /** True when the id came from a row already in the live database. */
  already_stored: boolean
  two_operators: boolean
  /** The operator bills the row names, as they are called in the export's zip. */
  bills: BillFile[]
}

export type FinancialsParse = {
  records: SheetRecord[]
  rows: number
  skipped: Array<{ row: number; reason: string }>
  flags: string[]
  counts: { two_operators: number; no_po: number; bad_dates: number; repeated_rows: number }
}

export function financialMatchKey(m: FinancialMatch): string {
  return m.po ? `po:${m.po}|${m.date ?? ''}` : `nopo:${m.date ?? ''}|${m.route_key}`
}

function matchOfLive(row: LiveFinancialKey): FinancialMatch {
  return {
    po: (row.po ?? '').trim().toUpperCase(),
    date: row.date ? row.date.slice(0, 10) : null,
    route_key: nameKey(row.route),
  }
}

function withDate(row: CsvRow, iso: string | null): CsvRow {
  const next: CsvRow = { ...row }
  for (const k of Object.keys(next)) {
    if (k.trim().toLowerCase() === 'date') next[k] = iso ?? ''
  }
  return next
}

function secondOperatorLines(row: CsvRow, record: FinancialRecord): FinancialVendorLine[] {
  const base = {
    kind: 'aircraft' as const,
    pay_terms: record.pay_terms,
    vendor_bill_url: null,
    notes: null,
    flies_from_leg: null,
  }
  return [
    {
      ...base,
      id: `${record.id}-op1`,
      vendor_name: cellOf(row, 'Operator', 'Vendor'),
      tail_number: record.tail_number,
      aircraft_type: record.aircraft_type,
      amount: parseMoney(cellOf(row, 'Operator Paid', 'Operator Cost')) ?? 0,
      vendor_paid: isYes(cellOf(row, 'Operator Paid?')),
      bill_logged_in_qb: isYes(cellOf(row, 'Bill in QB?')),
      vendor_bill_verified: isYes(cellOf(row, 'Bill Verified?')),
      operator_slot: 1,
    },
    {
      ...base,
      id: `${record.id}-op2`,
      vendor_name: cellOf(row, 'Operator 2'),
      tail_number: cellOf(row, 'Operator 2 Tail') || null,
      aircraft_type: cellOf(row, 'Operator 2 Aircraft') || null,
      amount: parseMoney(cellOf(row, 'Operator 2 Paid')) ?? 0,
      vendor_paid: isYes(cellOf(row, 'Operator 2 Paid?')),
      bill_logged_in_qb: isYes(cellOf(row, 'Operator 2 Bill in QB?')),
      vendor_bill_verified: isYes(cellOf(row, 'Operator 2 Bill Verified?')),
      operator_slot: 2,
    },
  ]
}

export function parseFinancialSheet(rows: CsvRow[], live: LiveFinancialKey[] = []): FinancialsParse {
  const out: FinancialsParse = {
    records: [],
    rows: rows.length,
    skipped: [],
    flags: [],
    counts: { two_operators: 0, no_po: 0, bad_dates: 0, repeated_rows: 0 },
  }
  // Ids already stored, queued per match key: each is handed to one sheet row.
  const stored = new Map<string, string[]>()
  const storedByPo = new Map<string, string[]>()
  for (const row of live) {
    const match = matchOfLive(row)
    const key = financialMatchKey(match)
    stored.set(key, [...(stored.get(key) ?? []), row.id])
    if (match.po) storedByPo.set(match.po, [...(storedByPo.get(match.po) ?? []), row.id])
  }
  const seen = new Map<string, number>()
  const poRows = new Map<string, number>()
  for (const row of rows) {
    const po = cellOf(row, 'PO').toUpperCase()
    if (po) poRows.set(po, (poRows.get(po) ?? 0) + 1)
  }

  rows.forEach((row, i) => {
    const n = i + 2
    const client = cellOf(row, 'Client')
    const poText = cellOf(row, 'PO')
    const route = cellOf(row, 'Route')
    const dateText = cellOf(row, 'Date')
    if (!client && !poText && !route && !dateText) {
      out.skipped.push({ row: n, reason: 'empty row' })
      return
    }
    const date = parseDateIso(dateText)
    if (dateText && !date) {
      out.counts.bad_dates += 1
      out.flags.push(`Line ${n}: the date does not parse. The row is kept without a flight date.`)
    }
    const match: FinancialMatch = {
      po: poText.toUpperCase(),
      date,
      route_key: nameKey(route),
    }
    const poOnce = Boolean(match.po) && poRows.get(match.po) === 1
    const key = financialMatchKey(match)
    const occurrence = (seen.get(key) ?? 0) + 1
    seen.set(key, occurrence)
    if (occurrence > 1) out.counts.repeated_rows += 1

    // The same PO stored once under another date is this row with its date corrected.
    const underOtherDate = poOnce && storedByPo.get(match.po)?.length === 1 ? storedByPo.get(match.po)![0] : undefined
    const storedId = stored.get(key)?.shift() ?? underOtherDate
    const id = storedId ?? stableUuid('financial', `${key}#${occurrence}`)
    const built = financialRecordFromSheetRow(withDate(row, date), id)
    const record = built.record
    for (const message of built.flags) {
      // The date and PO get their own counts above and below.
      if (/no flight date|no usable PO/i.test(message)) continue
      out.flags.push(`Line ${n}: ${message}`)
    }
    if (!normalizePo(record.operator_po).key) out.counts.no_po += 1

    const due = parseDateIso(cellOf(row, 'Due Date'))
    if (due) record.due_date = due
    if (cellOf(row, 'Bill Verified?')) record.vendor_bill_verified = isYes(cellOf(row, 'Bill Verified?'))
    const payload = cellOf(row, 'Payload')
    if (payload) record.notes = `Payload: ${payload}`

    const two = Boolean(cellOf(row, 'Operator 2'))
    if (two) {
      const lines = secondOperatorLines(row, record)
      const total = lines.reduce((s, l) => s + l.amount, 0)
      record.vendor_lines = lines
      record.vendor_name = lines.map((l) => l.vendor_name).join(' + ')
      record.vendor_amount = Math.round(total * 100) / 100
      record.vendor_paid = lines.every((l) => l.vendor_paid)
      record.bill_logged_in_qb = lines.every((l) => l.bill_logged_in_qb)
      if (!cellOf(row, 'Margin')) {
        record.margin = Math.round((record.client_invoiced_amount - total) * 100) / 100
      }
      const stated = parseMoney(cellOf(row, 'Total Operator Cost'))
      if (stated != null && Math.abs(stated - total) > 0.01) {
        out.flags.push(`Line ${n}: the two operator costs do not add up to the total on the sheet.`)
      }
    }
    if (two || record.vendor_lines.length > 1) out.counts.two_operators += 1

    out.records.push({
      row: n,
      record,
      match,
      occurrence,
      po_once: poOnce,
      already_stored: Boolean(storedId),
      two_operators: two || record.vendor_lines.length > 1,
      bills: [
        billFileOf(cellOf(row, 'Vendor Bill File / Status'), 1),
        billFileOf(cellOf(row, 'Operator 2 Bill File / Status'), 2),
      ].filter((b): b is BillFile => b != null),
    })
  })
  return out
}
