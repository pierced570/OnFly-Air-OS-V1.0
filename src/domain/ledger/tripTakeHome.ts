/**
 * Take-home for one trip on the sheet. The sum itself is `takeHome` in
 * `@/domain/takeHome`; this only hands it the trip's numbers and puts what is
 * missing into words.
 */

import { TAKE_HOME_GAP_WORDS, takeHome, type TakeHome } from '@/domain/takeHome'
import type { Cents } from './money'
import { fundingFor } from './payTerms'
import type { SheetTrip } from './sheet'

export type TripTakeHome = TakeHome & {
  /** What is still missing, in a few words each. */
  missing_words: string[]
  /** Take-home less what the referrer gets. */
  after_referral_cents: Cents
}

/** Null while nobody has said who fronted the money for every operator. */
function investorFee({ bundle, money }: Pick<SheetTrip, 'bundle' | 'money'>): Cents | null {
  const undecided = (source: string | undefined) => !source || source === 'undecided'
  const open = bundle.assignments.length
    ? bundle.assignments.some((a) => undecided(fundingFor(bundle, a.id)?.source))
    : bundle.fundings.every((f) => undecided(f.source))
  return open ? null : money.funder_fee_cents
}

export function tripTakeHome(row: Pick<SheetTrip, 'bundle' | 'money' | 'tax'>): TripTakeHome {
  const { money, tax } = row
  const out = takeHome({
    client_price_cents: money.invoiced_cents,
    operator_cost_cents: money.operator_cost_cents,
    tax_cents: tax.cents,
    investor_fee_cents: investorFee(row),
    processing_fee_cents: money.processing_fees_cents,
  })
  const missing_words = out.missing
    // With no price there is nothing to work the tax out from: one gap, not two.
    .filter((gap) => !(gap === 'tax' && tax.kind === 'no_price'))
    .map((gap) =>
      gap === 'tax' && tax.kind === 'international'
        ? 'tax (international trip)'
        : gap === 'tax' && tax.kind === 'mixed_weights'
          ? 'tax (aircraft on both sides of the weight)'
          : TAKE_HOME_GAP_WORDS[gap],
    )
  return { ...out, missing_words, after_referral_cents: out.cents - money.referral_cents }
}
