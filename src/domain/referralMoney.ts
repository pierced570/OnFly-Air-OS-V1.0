/**
 * What a referral percentage is taken from: the trip's take-home, read off
 * the Financials sheet.
 *
 * Nothing is worked out twice. The price, the operators' cost, the investor's
 * fee and the card fees come from `tripMoney`, the tax from `tripTax` (both
 * already on the sheet row), and the sum itself is `takeHome`. This file only
 * says which of those a person still has to settle.
 */

import { assignmentCostCents, fundingFor, type LedgerBundle, type SheetTrip } from '@/domain/ledger'
import { TAKE_HOME_GAP_WORDS, takeHome, type TakeHome } from '@/domain/takeHome'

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

/**
 * The investor's fee, or null while nobody has said whose money pays an
 * operator on the trip. A choice made for the whole trip counts for every
 * operator. An operator with no cost has nothing to fund.
 */
export function investorFeeCents(bundle: LedgerBundle, funderFeeCents: number): number | null {
  const costed = bundle.assignments.filter((a) => assignmentCostCents(a) > 0)
  // '' matches no operator, so it reads the choice made for the whole trip.
  const ids = costed.length ? costed.map((a) => a.id) : ['']
  const decided = ids.every((id) => (fundingFor(bundle, id)?.source ?? 'undecided') !== 'undecided')
  return decided ? funderFeeCents : null
}

function missingWords(row: SheetTrip, home: TakeHome): string[] {
  return home.missing.flatMap((gap) => {
    if (gap !== 'tax') return [TAKE_HOME_GAP_WORDS[gap]]
    // With no price there is no tax to ask about yet.
    if (row.tax.kind === 'no_price') return []
    if (row.tax.kind === 'international') return ['tax (international trip)']
    if (row.tax.kind === 'mixed_weights') return ['tax (aircraft over and under the weight)']
    return [TAKE_HOME_GAP_WORDS.tax]
  })
}

/** The take-home behind one line of the Financials sheet. */
export function referralMoneyOf(row: SheetTrip): ReferralMoney {
  const parts = {
    client_price_cents: row.price_cents,
    operator_cost_cents: row.operator_cost_cents,
    tax_cents: row.tax.cents,
    investor_fee_cents: investorFeeCents(row.bundle, row.money.funder_fee_cents),
    processing_fee_cents: row.money.processing_fees_cents,
  }
  const home = takeHome(parts)
  return {
    ledger_trip_id: row.id,
    price_cents: parts.client_price_cents,
    tax_cents: parts.tax_cents,
    operator_cost_cents: parts.operator_cost_cents,
    investor_fee_cents: parts.investor_fee_cents,
    card_fee_cents: parts.processing_fee_cents,
    take_home: home,
    missing: missingWords(row, home),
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
