/**
 * A fresh copy of the financials sheet, chosen in the app by the signed-in
 * person → the ledger trips that are not in the ledger yet, the operator bills
 * that are not on their trip yet, and the rows of the old sheet itself.
 *
 * Pure: the file's text and what is already held go in, what to add comes
 * out. A trip the ledger already has keeps every number and name it holds.
 */

import type { FinancialRecord } from '../financials'
import { bundlesFromFinancialRecords } from '../ledger/importLegacy'
import type { LedgerBundle } from '../ledger/types'
import { detectExportKind } from './detect'
import { parseFinancialSheet, type LiveFinancialKey } from './financials'
import { billsForTrip, type SheetBill } from './sheetBills'
import { ledgerItems, ledgerMatchKey } from './statements'
import { objectsFromRows, parseCsvRows } from './util'

export type FreshSheetPlan = {
  /** Why the file was refused, in plain words. Null when it was read. */
  error: string | null
  /** Rows in the file. */
  rows: number
  /** Trips to add to the ledger. */
  add: LedgerBundle[]
  /** Trips the ledger already holds. They are left exactly as they are. */
  already: number
  /** New trips left out because another ledger trip already carries their PO. */
  po_taken: number
  /** Operator bills to store: for the trips being added, and for trips here without one. */
  bills: SheetBill[]
  /** Bills whose operator already has one here. */
  bills_already: number
  /** Every row, as the old sheet keeps it. The next PO number is worked out from these. */
  records: FinancialRecord[]
  /** Things worth a look: rows with no date, no PO, and the like. */
  flags: string[]
}

export function planFreshSheet(
  csvText: string,
  held: { financials?: LiveFinancialKey[]; bundles?: LedgerBundle[] } = {},
  options: { own_cash_labels?: string[] } = {},
): FreshSheetPlan {
  const out: FreshSheetPlan = {
    error: null,
    rows: 0,
    add: [],
    already: 0,
    po_taken: 0,
    bills: [],
    bills_already: 0,
    records: [],
    flags: [],
  }
  const rows = parseCsvRows(csvText)
  if (!rows.length || detectExportKind(rows[0]!) !== 'financials') {
    out.error =
      'That file is not the financials sheet. Choose the file from the Financials page export (the csv, or the zip that holds it).'
    return out
  }
  const sheet = parseFinancialSheet(objectsFromRows(rows[0]!, rows.slice(1)), held.financials ?? [])
  out.rows = sheet.rows
  out.flags = sheet.flags
  out.records = sheet.records.map((r) => r.record)
  const billsOf = new Map(sheet.records.map((r) => [r.record.id, r.bills]))
  const bundles = bundlesFromFinancialRecords(
    out.records,
    options.own_cash_labels?.length ? { own_cash_labels: options.own_cash_labels } : {},
  )

  const there = held.bundles ?? []
  const byId = new Map(there.map((b) => [b.trip.id, b]))
  const byRecord = new Map(there.filter((b) => b.trip.legacy_record_id).map((b) => [b.trip.legacy_record_id!, b]))
  const byKey = new Map<string, LedgerBundle[]>()
  const posHeldOnce = new Set<string>()
  for (const b of there) {
    // A trip whose PO, date or route a person changed is also known by how it came in.
    for (const key of new Set([ledgerMatchKey(b.trip), b.trip.match_key ?? ledgerMatchKey(b.trip)])) {
      byKey.set(key, [...(byKey.get(key) ?? []), b])
    }
    if (b.trip.po_key && !b.trip.po_collision) posHeldOnce.add(b.trip.po_key)
  }

  for (const { bundle, key, occurrence } of ledgerItems(bundles)) {
    const t = bundle.trip
    const inLedger =
      byId.get(t.id) ??
      (t.legacy_record_id != null ? byRecord.get(t.legacy_record_id) : undefined) ??
      byKey.get(key)?.[occurrence - 1]
    if (!inLedger && t.po_key && !t.po_collision && posHeldOnce.has(t.po_key)) {
      out.po_taken += 1
      continue
    }
    if (inLedger) out.already += 1
    else out.add.push(bundle)
    const bills = billsForTrip(inLedger ?? bundle, billsOf.get(t.legacy_record_id ?? '') ?? [])
    out.bills.push(...bills.add)
    out.bills_already += bills.already
  }
  return out
}
