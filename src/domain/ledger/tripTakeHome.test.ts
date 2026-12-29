/** Take-home on a trip. Names and amounts are made up. */
import { describe, expect, it } from 'vitest'
import { TEST_TAX_RATES_2026 } from '@/domain/tax'
import { buildSheetRow } from './sheet'
import { TEST_SETTINGS, makeBundle } from './testKit'
import { tripTakeHome } from './tripTakeHome'
import type { LedgerBundle } from './types'

function home(bundle: LedgerBundle, lbs: number | null = 12_500) {
  return tripTakeHome(
    buildSheetRow(bundle, [], {
      settings: TEST_SETTINGS,
      as_of: '2030-06-20',
      rates: TEST_TAX_RATES_2026,
      weightOf: () => lbs,
      payloadOf: () => 'cargo',
    }),
  )
}

describe('take-home on a trip', () => {
  it('is the price less tax, operators, the investor and card fees; the referral comes off after', () => {
    // 8,500.00 all in: air 8,000.00, tax 500.00. Operator 5,000.00 fronted at 1% = 50.00. Card fee 30.00.
    const out = home(
      makeBundle({
        invoice: 850_000,
        fundings: [{ source: 'funder', amount_cents: 500_000 }],
        events: [{ kind: 'processing_fee', amount: 3_000 }],
        referral: { amount_cents: 20_000 },
      }),
    )
    expect(out).toMatchObject({ final: true, missing_words: [], cents: 850_000 - 50_000 - 500_000 - 5_000 - 3_000 })
    expect(out.after_referral_cents).toBe(out.cents - 20_000)
  })

  it('says in a few words what is missing', () => {
    expect(home(makeBundle(), null).missing_words).toEqual(['tax (aircraft weight not on file)', 'who fronted the money'])
    expect(home(makeBundle({ fundings: [{ source: 'undecided' }] })).missing_words).toEqual(['who fronted the money'])
    expect(home(makeBundle({ trip: { route: 'KAAA → EGLL' }, fundings: [{ source: 'own_cash' }] })).missing_words).toEqual([
      'tax (international trip)',
    ])
    // With no price there is no tax to work out: one gap, not two.
    expect(home(makeBundle({ invoice: null, operators: [], fundings: [{ source: 'card' }] })).missing_words).toEqual([
      'client price',
      'operator cost',
    ])
  })

  it('needs an answer for every operator on a shared trip', () => {
    const b = makeBundle({ operators: [{}, { operator_name: 'Bluebird Aviation' }] })
    const own = (assignment_id: string) => ({
      ...makeBundle({ fundings: [{ source: 'own_cash' }] }).fundings[0]!,
      assignment_id,
    })
    const one = { ...b, fundings: [own(b.assignments[0]!.id)] }
    expect(home(one).missing).toEqual(['investor'])
    expect(home({ ...b, fundings: b.assignments.map((a) => own(a.id)) }).final).toBe(true)
  })
})
