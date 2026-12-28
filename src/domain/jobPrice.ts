/**
 * What a price means for OnFly while a job is being priced: the excise tax
 * inside it, and what is left to keep. Shown to the dispatcher only. The
 * client sees one all-in price.
 *
 * No sums of its own: the tax comes from `tripTax` and the rest from
 * `takeHome`, the same two the Financials sheet and referrals use.
 */

import { computeTax, type TaxRateRow } from '@/domain/tax'
import { fromCents, toCents } from '@/domain/ledger/money'
import { tripTax, type TripTax, type TripTaxPayload } from '@/domain/ledger/tripTax'
import { takeHome } from '@/domain/takeHome'

export type JobPriceInput = {
  client_price_cents: number
  operator_cost_cents: number
  /** Weight of each aircraft on the job, in pounds. Null = not on file. */
  aircraft_mtow_lbs: Array<number | null>
  payload_kind: TripTaxPayload
  /** "KAAA → KBBB" */
  route: string | null
  /** A van or truck job: the excise tax is on air transport only. */
  ground: boolean
  rates: TaxRateRow[]
}

export type JobPrice = {
  /** Null for a ground job. */
  tax: TripTax | null
  /** What OnFly keeps, before the investor's fee (nobody has chosen who fronts the money yet). */
  keep_cents: number
  /** True when the tax could not be worked out, so `keep_cents` may be too high. */
  tax_unknown: boolean
  /**
   * The typed price with the tax added on top, up to the next whole dollar.
   * Null when there is no tax to add.
   */
  with_tax_added_cents: number | null
}

export function jobPrice(input: JobPriceInput): JobPrice {
  const tax = input.ground
    ? null
    : tripTax({
        client_price_cents: input.client_price_cents,
        aircraft_mtow_lbs: input.aircraft_mtow_lbs,
        payload_kind: input.payload_kind,
        route: input.route,
        rates: input.rates,
        typed_cents: null,
      })
  const keep = takeHome({
    client_price_cents: input.client_price_cents,
    operator_cost_cents: input.operator_cost_cents,
    tax_cents: tax ? tax.cents : 0,
    investor_fee_cents: null,
  })
  let withTax: number | null = null
  if (tax?.kind === 'taxed') {
    const onTop = computeTax({
      payloadKind: input.payload_kind,
      legs: [{ international: false, segments: 1, paxCount: 1 }],
      aircraftMtowLbs: Math.max(...input.aircraft_mtow_lbs.map((w) => w ?? 0)),
      airSubtotal: fromCents(input.client_price_cents),
      rates: input.rates,
    }).total
    withTax = Math.ceil((input.client_price_cents + toCents(onTop)) / 100) * 100
  }
  return {
    tax,
    keep_cents: keep.cents,
    tax_unknown: tax != null && tax.cents == null,
    with_tax_added_cents: withTax,
  }
}
