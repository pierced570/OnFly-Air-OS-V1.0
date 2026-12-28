/**
 * Pay terms, due dates and the funding choice.
 *
 * Small helpers the rest of the ledger leans on: day arithmetic in UTC,
 * reading "Net 30", when a client's invoice is due, and who was chosen to put
 * up the money for an operator bill.
 */

import type { Funding, IsoDate, LedgerBundle } from './types'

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
