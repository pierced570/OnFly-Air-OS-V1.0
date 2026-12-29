/**
 * The operator bills that come in the zip with the financials sheet.
 *
 * Each sheet row names its bill file ("vendor_bills/…pdf") or says the bill
 * is missing. This works out which operator on which ledger trip each file
 * belongs to. Pure: it names files, it does not open them.
 */

import type { LedgerBundle } from '../ledger/types'

/** Private storage for operator bills: staff with the Financials section only. */
export const OPERATOR_BILLS_BUCKET = 'operator-bills'

const MIME: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  heic: 'image/heic',
  heif: 'image/heif',
}

/** A bill a sheet row names. */
export type BillFile = {
  /** Which operator on the trip: 1, or 2 on a trip two operators flew. */
  slot: 1 | 2
  /** The file as the sheet calls it. */
  file: string
}

/** A bill file and the operator it belongs to. */
export type SheetBill = {
  ledger_trip_id: string
  assignment_id: string
  /** PO as written, for messages. */
  po: string | null
  file: string
  mime: string
  /** Where it is stored. The same bill always gets the same place, so sending it twice stores it once. */
  path: string
}

function extensionOf(file: string): string {
  return /\.([a-z0-9]+)$/i.exec(file.trim())?.[1]?.toLowerCase() ?? ''
}

/** A cell of the bill column → the file it names. "MISSING BILL" and the like → null. */
export function billFileOf(cell: string, slot: 1 | 2): BillFile | null {
  const file = cell.trim()
  return MIME[extensionOf(file)] ? { slot, file } : null
}

/** The file's own name, whatever folder the zip or the sheet puts it in. */
export function billBaseName(file: string): string {
  return file.split(/[\\/]/).pop()!.trim()
}

export function billStoragePath(assignmentId: string, file: string): string {
  const ext = extensionOf(file)
  const safe = assignmentId.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return `sheet/${safe}.${ext === 'jpeg' ? 'jpg' : ext}`
}

/** The bills to put on one ledger trip, and how many of them are on it already. */
export function billsForTrip(bundle: LedgerBundle, bills: BillFile[]): { add: SheetBill[]; already: number } {
  const add: SheetBill[] = []
  let already = 0
  if (bundle.trip.deleted_at) return { add, already }
  const flying = bundle.assignments.filter((a) => a.kind === 'aircraft').sort((a, b) => a.slot - b.slot)
  for (const bill of bills) {
    const operator = flying[bill.slot - 1]
    if (!operator) continue
    // A bill a person already put there is never swapped.
    if (operator.document_path) {
      already += 1
      continue
    }
    add.push({
      ledger_trip_id: bundle.trip.id,
      assignment_id: operator.id,
      po: bundle.trip.po_written,
      file: bill.file,
      mime: MIME[extensionOf(bill.file)]!,
      path: billStoragePath(operator.id, bill.file),
    })
  }
  return { add, already }
}
