/**
 * A fresh copy of the financials sheet, chosen in the app by the signed-in
 * person → the ledger trips that are not in the ledger yet.
 *
 * Pure: the file's text and what is already held go in, the trips to add
 * come out. A trip the ledger already has is never touched.
 */

import { bundlesFromFinancialRecords } from '../ledger/importLegacy'
import type { LedgerBundle } from '../ledger/types'
import { detectExportKind } from './detect'
import { parseFinancialSheet, type LiveFinancialKey } from './financials'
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
  /** Things worth a look: rows with no date, no PO, and the like. */
  flags: string[]
}

export function planFreshSheet(
  csvText: string,
  held: { financials?: LiveFinancialKey[]; bundles?: LedgerBundle[] } = {},
  options: { own_cash_labels?: string[] } = {},
): FreshSheetPlan {
  const out: FreshSheetPlan = { error: null, rows: 0, add: [], already: 0, po_taken: 0, flags: [] }
  const rows = parseCsvRows(csvText)
  if (!rows.length || detectExportKind(rows[0]!) !== 'financials') {
    out.error =
      'That file is not the financials sheet. Choose the file from the Financials page export (the csv, or the zip that holds it).'
    return out
  }
  const sheet = parseFinancialSheet(objectsFromRows(rows[0]!, rows.slice(1)), held.financials ?? [])
  out.rows = sheet.rows
  out.flags = sheet.flags
  const bundles = bundlesFromFinancialRecords(
    sheet.records.map((r) => r.record),
    options.own_cash_labels?.length ? { own_cash_labels: options.own_cash_labels } : {},
  )

  const there = held.bundles ?? []
  const ids = new Set(there.map((b) => b.trip.id))
  const records = new Set(there.map((b) => b.trip.legacy_record_id).filter(Boolean))
  const keys = new Map<string, number>()
  const posHeldOnce = new Set<string>()
  for (const b of there) {
    // A trip whose PO, date or route a person changed is also known by how it came in.
    for (const key of new Set([ledgerMatchKey(b.trip), b.trip.match_key ?? ledgerMatchKey(b.trip)])) {
      keys.set(key, (keys.get(key) ?? 0) + 1)
    }
    if (b.trip.po_key && !b.trip.po_collision) posHeldOnce.add(b.trip.po_key)
  }

  for (const { bundle, key, occurrence } of ledgerItems(bundles)) {
    const t = bundle.trip
    const inLedger =
      ids.has(t.id) ||
      (t.legacy_record_id != null && records.has(t.legacy_record_id)) ||
      (keys.get(key) ?? 0) >= occurrence
    if (inLedger) out.already += 1
    else if (t.po_key && !t.po_collision && posHeldOnce.has(t.po_key)) out.po_taken += 1
    else out.add.push(bundle)
  }
  return out
}
