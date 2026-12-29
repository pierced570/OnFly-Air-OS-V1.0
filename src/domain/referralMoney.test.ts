import { describe, expect, it } from 'vitest'
import { TEST_TAX_RATES_2026 } from '@/domain/tax'
import {
  buildSheetRow,
  investorFeeCents,
  tripMarkId,
  type LedgerBundle,
  type SheetTrip,
  type TripMark,
} from '@/domain/ledger'
import { makeBundle, makeEvent, makeFunding, TEST_SETTINGS } from '@/domain/ledger/testKit'
import { referralMoneyByTrip, referralMoneyOf } from './referralMoney'
import { referralEarnedCents } from './referrals'

// Every trip here is made up. N100AA is over 6,000 lb, N200BB is under.
const WEIGHTS: Record<string, number> = { N100AA: 10_100, N200BB: 5_500 }

function rowOf(bundle: LedgerBundle, marks: TripMark[] = []) {
  return buildSheetRow(bundle, marks, {
    settings: TEST_SETTINGS,
    as_of: '2030-07-01',
    rates: TEST_TAX_RATES_2026,
    weightOf: (a) => (a.tail ? (WEIGHTS[a.tail] ?? null) : null),
    payloadOf: () => 'cargo',
  })
}

/** $8,500 price, $7,000 operator. */
function booked(tail: string | null, over: Partial<LedgerBundle> = {}): LedgerBundle {
  const b = makeBundle({
    trip: { trip_id: 'spine-1' },
    invoice: 850_000,
    operators: [{ operator_name: 'Acme Air Charter', tail, aircraft_type: null, final_cost_cents: 700_000 }],
  })
  return { ...b, fundings: [], events: [], ...over }
}

const feeOf = (bundle: LedgerBundle, funder_fee_cents: number) =>
  investorFeeCents({ bundle, money: { funder_fee_cents } as SheetTrip['money'] })

describe('take-home for a referral', () => {
  it('takes off the tax, the operator, the investor and card fees', () => {
    const b = booked('N100AA')
    b.fundings = [
      makeFunding(b.trip.id, {
        assignment_id: b.assignments[0]!.id,
        source: 'funder',
        amount_cents: 700_000,
        fee_bps: 100,
        fee_cents: null,
      }),
    ]
    b.events = [makeEvent(b.trip.id, 'processing_fee', 2_000)]
    // $8,500 holds $500 of tax. Less $7,000, less 1% of it, less $20.
    expect(referralMoneyOf(rowOf(b))).toMatchObject({
      ledger_trip_id: b.trip.id,
      tax_cents: 50_000,
      investor_fee_cents: 7_000,
      card_fee_cents: 2_000,
      take_home: { cents: 91_000, final: true },
      missing: [],
    })
  })

  it('names what is missing instead of counting it as nothing', () => {
    expect(referralMoneyOf(rowOf(booked(null))).missing).toEqual([
      'tax (aircraft weight not on file)',
      'who fronted the money',
    ])
    expect(referralMoneyOf(rowOf(booked('N200BB'))).missing).toEqual(['who fronted the money'])
  })

  it('says why the tax is not known when it is not the weight', () => {
    const abroad = booked('N100AA')
    abroad.trip.route = 'KAAA → MMMX'
    expect(referralMoneyOf(rowOf(abroad)).missing[0]).toBe('tax (international trip)')
    const noPrice = booked('N100AA', { invoice: null })
    expect(referralMoneyOf(rowOf(noPrice)).missing).toEqual(['client price', 'who fronted the money'])
  })

  it('takes a tax a person typed', () => {
    const b = booked(null)
    b.fundings = [makeFunding(b.trip.id, { assignment_id: null, source: 'own_cash' })]
    const typed: TripMark = {
      id: tripMarkId('tax_typed', b.trip.id),
      ledger_trip_id: b.trip.id,
      assignment_id: null,
      kind: 'tax_typed',
      amount_cents: 30_000,
      marked_on: '2030-06-20',
      note: null,
      marked_by: 'Desk',
      marked_at: null,
    }
    expect(referralMoneyOf(rowOf(b, [typed])).take_home).toEqual({ cents: 120_000, missing: [], final: true })
  })

  it('is looked up by the trip, not by its line on the sheet', () => {
    const b = booked('N200BB')
    const old = makeBundle({ trip: { trip_id: null } })
    const map = referralMoneyByTrip([rowOf(b), rowOf(old)])
    expect([...map.keys()]).toEqual(['spine-1'])
  })
})

describe("the investor's fee", () => {
  const two = () => {
    const b = makeBundle({
      operators: [
        { operator_name: 'Acme Air Charter', final_cost_cents: 500_000 },
        { operator_name: 'Blue Ridge Air', final_cost_cents: 200_000 },
      ],
    })
    return { ...b, fundings: [] as LedgerBundle['fundings'] }
  }

  it('is nothing when OnFly or a card paid, and unknown until someone says so', () => {
    const b = two()
    expect(feeOf(b, 0)).toBeNull()
    b.fundings = [makeFunding(b.trip.id, { assignment_id: null, source: 'undecided' })]
    expect(feeOf(b, 0)).toBeNull()
    b.fundings = [makeFunding(b.trip.id, { assignment_id: null, source: 'card' })]
    expect(feeOf(b, 0)).toBe(0)
  })

  it('waits for every operator that costs something', () => {
    const b = two()
    b.fundings = [makeFunding(b.trip.id, { assignment_id: b.assignments[0]!.id, source: 'funder' })]
    expect(feeOf(b, 5_000)).toBeNull()
    b.assignments[1]!.final_cost_cents = 0
    expect(feeOf(b, 5_000)).toBe(5_000)
  })
})

describe('Financials and Referrals', () => {
  it("show the same cut, worked out from today's take-home and not the amount saved at booking", () => {
    const b = booked('N100AA')
    b.fundings = [makeFunding(b.trip.id, { assignment_id: null, source: 'own_cash' })]
    b.referral = { id: 'r1', ledger_trip_id: b.trip.id, name: 'Dana Example', type: 'flat', amount_cents: 99_999 }
    const row = (terms: { percent: number | null; flat: number | null } | null) =>
      buildSheetRow(b, [], {
        settings: TEST_SETTINGS,
        as_of: '2030-07-01',
        rates: TEST_TAX_RATES_2026,
        weightOf: () => 10_100,
        payloadOf: () => 'cargo',
        referralTermsOf: () => terms,
      })
    // $8,500 less $500 tax less $7,000 is $1,000. Ten percent is $100.
    const ten = row({ percent: 10, flat: null })
    expect(ten.money.referral_cents).toBe(10_000)
    expect(ten.money.referral_cents).toBe(
      referralEarnedCents({
        share_mode: 'percent_margin',
        share_value: 10,
        take_home_cents: referralMoneyOf(ten).take_home.cents,
      }),
    )
    expect(row({ percent: null, flat: 250 }).money.referral_cents).toBe(25_000)
    // An old sheet trip with no terms on record keeps what the sheet said.
    expect(row(null).money.referral_cents).toBe(99_999)
  })
})
