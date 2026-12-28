import { describe, expect, it } from 'vitest'
import { jobPrice, type JobPriceInput } from './jobPrice'
import { TEST_TAX_RATES_2026 } from './tax'

const base: JobPriceInput = {
  client_price_cents: 850_000,
  operator_cost_cents: 700_000,
  aircraft_mtow_lbs: [10_100],
  payload_kind: 'cargo',
  route: 'KCAK → KMDW',
  ground: false,
  rates: TEST_TAX_RATES_2026,
}

describe('pricing a job', () => {
  it('takes the tax inside the price off what OnFly keeps', () => {
    const p = jobPrice(base)
    // $8,500 all-in holds $500 of 6.25% tax on $8,000 of air.
    expect(p.tax?.cents).toBe(50_000)
    expect(p.keep_cents).toBe(100_000)
  })

  it('adds the tax on top so the typed amount is kept whole', () => {
    const p = jobPrice({ ...base, client_price_cents: 800_000 })
    expect(p.with_tax_added_cents).toBe(850_000)
    expect(jobPrice({ ...base, client_price_cents: p.with_tax_added_cents! }).keep_cents).toBe(100_000)
  })

  it('has no tax at 6,000 lb or under, or on the ground', () => {
    const small = jobPrice({ ...base, aircraft_mtow_lbs: [5_500] })
    expect(small.tax?.kind).toBe('under_weight')
    expect(small).toMatchObject({ keep_cents: 150_000, tax_unknown: false, with_tax_added_cents: null })
    expect(jobPrice({ ...base, ground: true, aircraft_mtow_lbs: [] })).toMatchObject({
      tax: null,
      keep_cents: 150_000,
      tax_unknown: false,
    })
  })

  it('says so when the weight is not known, instead of assuming no tax', () => {
    const p = jobPrice({ ...base, aircraft_mtow_lbs: [null] })
    expect(p.tax_unknown).toBe(true)
    expect(p.with_tax_added_cents).toBeNull()
  })
})
