/**
 * Closed periods.
 *
 * Trips dated in a year whose return is filed, or in a month the checking
 * account is reconciled through, are not changed casually. The sheet shows
 * them locked; a person can unlock one trip with a typed reason, which goes
 * into that trip's Changes.
 *
 * The two dates live here. `ledger_settings` can move them later, never earlier.
 */

import type { IsoDate, LedgerSettings, LedgerTrip } from './types'

export const CLOSED_PERIODS = {
  /** The tax return is filed for trips dated on or before this. */
  filed_through: '2025-12-31',
  /** Checking is reconciled through this day. */
  reconciled_through: '2026-11-30',
} as const

export type PeriodDates = Pick<LedgerSettings, 'books_locked_through' | 'reconciled_through'>

export type TripLock = {
  /** The last closed day. */
  through: IsoDate
  /** A few plain words. */
  reason: string
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function dayWords(date: IsoDate): string {
  const [y, m, d] = date.split('-')
  return `${MONTHS[Number(m) - 1]} ${Number(d)}, ${y}`
}

const later = (a: IsoDate, b: IsoDate | null) => (b && b > a ? b : a)

/** The lock on a date, or null when that date is still open. No date = not locked. */
export function lockForDate(date: IsoDate | null | undefined, settings: PeriodDates): TripLock | null {
  if (!date) return null
  const day = date.slice(0, 10)
  const filed = later(CLOSED_PERIODS.filed_through, settings.books_locked_through)
  const reconciled = later(CLOSED_PERIODS.reconciled_through, settings.reconciled_through)
  const through = later(filed, reconciled)
  if (day <= filed) {
    const wholeYear = filed.endsWith('-12-31')
    return {
      through,
      reason: `The tax return is filed through ${wholeYear ? filed.slice(0, 4) : dayWords(filed)}.`,
    }
  }
  if (day <= reconciled) {
    return { through, reason: `Checking is reconciled through ${dayWords(reconciled)}.` }
  }
  return null
}

export function lockForTrip(trip: Pick<LedgerTrip, 'flight_date'>, settings: PeriodDates): TripLock | null {
  return lockForDate(trip.flight_date, settings)
}
