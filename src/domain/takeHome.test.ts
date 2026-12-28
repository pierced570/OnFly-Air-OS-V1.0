import { describe, expect, it } from 'vitest'
import { takeHome } from './takeHome'

describe('take-home', () => {
  it('is what is left after tax, the operator and the investor', () => {
    // $8,500 price with $500 tax inside, $7,000 operator, $70 investor fee.
    expect(
      takeHome({
        client_price_cents: 850_000,
        operator_cost_cents: 700_000,
        tax_cents: 50_000,
        investor_fee_cents: 7_000,
      }),
    ).toEqual({ cents: 93_000, missing: [], final: true })
  })

  it('takes card fees off too, and can go below zero', () => {
    const t = takeHome({
      client_price_cents: 100_000,
      operator_cost_cents: 99_000,
      tax_cents: 0,
      investor_fee_cents: 0,
      processing_fee_cents: 3_000,
    })
    expect(t.cents).toBe(-2_000)
    expect(t.final).toBe(true)
  })

  it('says what is missing instead of treating it as zero', () => {
    const t = takeHome({
      client_price_cents: 850_000,
      operator_cost_cents: 700_000,
      tax_cents: null,
      investor_fee_cents: null,
    })
    expect(t).toEqual({ cents: 150_000, missing: ['tax', 'investor'], final: false })
    expect(takeHome({ client_price_cents: 0, operator_cost_cents: 0, tax_cents: 0, investor_fee_cents: 0 }).missing).toEqual([
      'client_price',
      'operator_cost',
    ])
  })
})
