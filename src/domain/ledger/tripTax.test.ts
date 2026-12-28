import { describe, expect, it } from 'vitest'
import { TEST_TAX_RATES_2026, airSubtotalFromClientTotal, computeTax } from '@/domain/tax'
import { matchAircraftType } from '@/domain/typeAlias'
import {
  TRIP_TAX_PLACEMENT,
  indexTypeWeights,
  routeLeavesUs,
  taxWeightLbs,
  tripTax,
  type TripTaxInput,
} from './tripTax'

const RATES = TEST_TAX_RATES_2026

function input(over: Partial<TripTaxInput> = {}): TripTaxInput {
  return {
    client_price_cents: 850_000,
    aircraft_mtow_lbs: [10_100],
    payload_kind: 'cargo',
    route: 'KAAA → KBBB',
    rates: RATES,
    typed_cents: null,
    ...over,
  }
}

describe('trip tax', () => {
  it('sits inside the client price, as the pricing engine has it', () => {
    expect(TRIP_TAX_PLACEMENT).toBe('inside_client_price')
    // Air price plus tax is the client price again: nothing is added on top.
    const t = tripTax(input())
    const air = airSubtotalFromClientTotal(8_500, {
      payloadKind: 'cargo',
      legs: [{ international: false, segments: 1, paxCount: 1 }],
      aircraftMtowLbs: 10_100,
      rates: RATES,
    })
    expect(Math.round(air * 100) + (t.cents ?? 0)).toBe(850_000)
  })

  it('over the weight: shows the amount the pricing engine works out', () => {
    const t = tripTax(input())
    expect(t.kind).toBe('taxed')
    expect(t.cents).toBe(50_000)
    expect(t.rate_pct).toBe(6.25)
    expect(t.flagged).toBe(false)
    expect(t.typed).toBe(false)
    expect(t.label).toBe('$500.00')
    expect(t.detail).toContain('over 6,000 lb')
    expect(t.detail).toContain('cargo rate')

    // The same sum the pricing engine does, not a second formula.
    const base = {
      payloadKind: 'cargo' as const,
      legs: [{ international: false, segments: 1, paxCount: 1 }],
      aircraftMtowLbs: 10_100,
      rates: RATES,
    }
    const engine = computeTax({ ...base, airSubtotal: airSubtotalFromClientTotal(8_500, base) })
    expect(t.cents).toBe(Math.round(engine.total * 100))
  })

  it('at or under the weight: no tax, and says why', () => {
    for (const lbs of [5_500, 6_000]) {
      const t = tripTax(input({ aircraft_mtow_lbs: [lbs] }))
      expect(t.kind).toBe('under_weight')
      expect(t.cents).toBe(0)
      expect(t.label).toBe('No tax (under 6,000 lb)')
      expect(t.flagged).toBe(false)
    }
    expect(tripTax(input({ aircraft_mtow_lbs: [6_001] })).kind).toBe('taxed')
  })

  it('weight not known: flagged, never a silent zero', () => {
    const t = tripTax(input({ aircraft_mtow_lbs: [null] }))
    expect(t.kind).toBe('weight_unknown')
    expect(t.cents).toBeNull()
    expect(t.flagged).toBe(true)
    expect(t.label).toBe('Tax: aircraft weight not known')
    // No aircraft on the trip is the same gap.
    expect(tripTax(input({ aircraft_mtow_lbs: [] })).kind).toBe('weight_unknown')
  })

  it('a typed amount wins and is marked as typed, with the rule kept beside it', () => {
    const over = tripTax(input({ typed_cents: 42_000 }))
    expect(over).toMatchObject({ kind: 'typed', cents: 42_000, computed_cents: 50_000, typed: true, flagged: false })
    expect(over.label).toBe('$420.00 typed')
    expect(over.detail).toContain('$500.00')

    const unknown = tripTax(input({ aircraft_mtow_lbs: [null], typed_cents: 12_345 }))
    expect(unknown).toMatchObject({ kind: 'typed', cents: 12_345, computed_cents: null, flagged: false })

    // Typing zero is a real answer: "no tax on this one".
    const zero = tripTax(input({ typed_cents: 0 }))
    expect(zero).toMatchObject({ kind: 'typed', cents: 0, typed: true })
  })

  it('reads the weight line and the rate from the tax table, not from code', () => {
    const rates = RATES.map((r) =>
      r.code === 'FET_EXEMPT_MTOW' ? { ...r, flat_amount: 12_500 } : r.code === 'FET_CARGO' ? { ...r, rate_pct: 10 } : r,
    )
    const under = tripTax(input({ rates }))
    expect(under.kind).toBe('under_weight')
    expect(under.label).toBe('No tax (under 12,500 lb)')
    const taxed = tripTax(input({ rates, aircraft_mtow_lbs: [14_000], client_price_cents: 110_000 }))
    expect(taxed.cents).toBe(10_000)
    expect(taxed.rate_pct).toBe(10)
  })

  it('uses the passenger rate when the trip carried passengers', () => {
    const t = tripTax(input({ payload_kind: 'pax', client_price_cents: 1_000_000 }))
    expect(t.kind).toBe('taxed')
    expect(t.rate_pct).toBe(7.5)
    expect(t.detail).toContain('passenger rate')
    // Air price × 7.5% plus one segment fee, inside the price.
    const base = {
      payloadKind: 'pax' as const,
      legs: [{ international: false, segments: 1, paxCount: 1 }],
      aircraftMtowLbs: 10_100,
      rates: RATES,
    }
    const engine = computeTax({ ...base, airSubtotal: airSubtotalFromClientTotal(10_000, base) })
    expect(t.cents).toBe(Math.round(engine.total * 100))
  })

  it('falls back to the pricing default (cargo) when nothing says what was carried, and says so', () => {
    const t = tripTax(input({ payload_kind: null }))
    expect(t.cents).toBe(50_000)
    expect(t.detail).toContain('the pricing default')
  })

  it('two aircraft: taxed when both are over, none when both are under, flagged when they differ', () => {
    expect(tripTax(input({ aircraft_mtow_lbs: [10_100, 12_500] })).kind).toBe('taxed')
    expect(tripTax(input({ aircraft_mtow_lbs: [5_500, 5_990] })).kind).toBe('under_weight')
    const mixed = tripTax(input({ aircraft_mtow_lbs: [5_500, 10_100] }))
    expect(mixed).toMatchObject({ kind: 'mixed_weights', cents: null, flagged: true })
    expect(tripTax(input({ aircraft_mtow_lbs: [10_100, null] })).kind).toBe('weight_unknown')
  })

  it('a trip that leaves the US is flagged for a person', () => {
    const t = tripTax(input({ route: 'KAAA → CYYZ' }))
    expect(t).toMatchObject({ kind: 'international', cents: null, flagged: true })
    expect(routeLeavesUs('KAAA → KBBB')).toBe(false)
    expect(routeLeavesUs('KAAA -> PHNL')).toBe(false)
    expect(routeLeavesUs('KAAA → KBBB → MMMX')).toBe(true)
    // Free text is never guessed at.
    expect(routeLeavesUs('West field to Lake city')).toBe(false)
    expect(routeLeavesUs(null)).toBe(false)
  })

  it('no client price: nothing to work out, and nothing flagged', () => {
    const t = tripTax(input({ client_price_cents: 0 }))
    expect(t).toMatchObject({ kind: 'no_price', cents: null, flagged: false })
  })
})

describe('the aircraft weight used for the tax question', () => {
  // Made-up fleet and type table.
  const fleet = [
    { tail: 'N100AA', type_name: 'King Air 90', mtow_lbs: 10_100 },
    { tail: 'N200BB', type_name: 'Cessna 310', mtow_lbs: null },
    { tail: 'N300CC', type_name: null, mtow_lbs: null },
  ]
  const types = indexTypeWeights([
    { type_name: 'Cessna 310', mtow_lbs: 5_500 },
    { type_name: 'C310', mtow_lbs: 5_500 },
    { type_name: 'King Air 90', mtow_lbs: 10_100 },
    { type_name: 'King Air 200', mtow_lbs: 12_500 },
    { type_name: 'Piper Seneca', mtow_lbs: 4_750 },
    { type_name: 'Piper Navajo', mtow_lbs: 6_500 },
    { type_name: 'Cheyenne', mtow_lbs: 9_000 },
    { type_name: 'Unweighed Twin', mtow_lbs: null },
  ])
  const weigh = (tail: string | null, aircraft_type: string | null) =>
    taxWeightLbs({ tail, aircraft_type, fleet, types, threshold_lbs: 6_000 })

  it('uses the weight on file for the tail first', () => {
    expect(weigh('N100AA', null)).toBe(10_100)
    expect(weigh('n100aa', 'Cessna 310')).toBe(10_100)
    expect(weigh('N-100 AA', null)).toBe(10_100)
  })

  it('falls back to the typical weight of the type, as written or as the tail is filed', () => {
    expect(weigh(null, 'Cessna 310')).toBe(5_500)
    expect(weigh(null, 'C310')).toBe(5_500)
    expect(weigh('N200BB', null)).toBe(5_500)
    expect(weigh('N999ZZ', 'KA90')).toBe(10_100)
  })

  it('a type written loosely is used only when every match gives the same answer', () => {
    // Both King Airs are over the line.
    expect(weigh(null, 'King Air')).toBe(10_100)
    // A Seneca is under it and a Navajo over: no guess.
    expect(weigh(null, 'Piper')).toBeNull()
  })

  it('is not known when nothing matches, or nothing is written', () => {
    expect(weigh(null, 'Mystery Jet 9')).toBeNull()
    expect(weigh(null, 'Unweighed Twin')).toBeNull()
    expect(weigh('N300CC', null)).toBeNull()
    expect(weigh(null, null)).toBeNull()
    expect(weigh(null, 'Ki')).toBeNull()
  })

  it('does not trust a near-miss spelling', () => {
    // The type resolver reads this as "probably a Cheyenne". Probably is not enough for tax.
    expect(matchAircraftType('Chyenne').kind).toBe('fuzzy')
    expect(weigh(null, 'Cheyenne')).toBe(9_000)
    expect(weigh(null, 'Chyenne')).toBeNull()
  })
})
