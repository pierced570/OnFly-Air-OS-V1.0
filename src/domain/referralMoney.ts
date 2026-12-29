/**
 * What a referral percentage is taken from: the trip's take-home, read off
 * the Financials sheet.
 *
 * Nothing is worked out twice: the sum, the investor's fee and what is still
 * missing all come from `tripTakeHome`, the same as the Financials panel.
 */

import { investorFeeCents, tripTakeHome, type SheetTrip } from '@/domain/ledger'
import type { TakeHome } from '@/domain/takeHome'

export type ReferralMoney = {
  /** The trip on the Financials sheet, for the link to it. */
  ledger_trip_id: string
  price_cents: number
  /** Null = not known yet. */
  tax_cents: number | null
  operator_cost_cents: number
  /** Null = nobody has said yet who fronted the money. */
  investor_fee_cents: number | null
  card_fee_cents: number
  take_home: TakeHome
  /** What is still missing, in plain words. Empty = final. */
  missing: string[]
}

/** The take-home behind one line of the Financials sheet. */
export function referralMoneyOf(row: SheetTrip): ReferralMoney {
  const { missing_words, after_referral_cents: _after, ...home } = tripTakeHome(row)
  return {
    ledger_trip_id: row.id,
    price_cents: row.price_cents,
    tax_cents: row.tax.cents,
    operator_cost_cents: row.operator_cost_cents,
    investor_fee_cents: investorFeeCents(row),
    card_fee_cents: row.money.processing_fees_cents,
    take_home: home,
    missing: missing_words,
  }
}

/** The same for every booked trip on the sheet, by the trip's own id. */
export function referralMoneyByTrip(rows: readonly SheetTrip[]): Map<string, ReferralMoney> {
  const out = new Map<string, ReferralMoney>()
  for (const row of rows) {
    const tripId = row.bundle.trip.trip_id
    if (tripId && !out.has(tripId)) out.set(tripId, referralMoneyOf(row))
  }
  return out
}
