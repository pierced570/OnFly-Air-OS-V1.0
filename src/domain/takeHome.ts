/**
 * What OnFly takes home on a trip. The one definition of that number.
 *
 *   client price
 *   − federal excise tax (it sits inside the client price)
 *   − operator cost (every operator and vendor on the trip)
 *   − the investor's fee, when the investor fronted the money
 *   − card or processing fees
 *   = take-home
 *
 * In the owner's words: "After taxes, after everybody's paid, after paying our
 * investor, whatever our take home is. Not counting state taxes."
 *
 * A referrer's percentage is a percentage of this number, so the referral
 * itself is not taken off here. State and income taxes are never in it.
 *
 * Whole cents in, whole cents out. Pure: no React, no database.
 */

export type TakeHomeInput = {
  /** The client's all-in price. */
  client_price_cents: number
  /** What every operator and vendor on the trip costs, less refunds. */
  operator_cost_cents: number
  /**
   * The federal excise tax inside the client price. 0 when the aircraft is
   * 6,000 lb or under. Null when it is not known yet (the aircraft's weight is
   * not on file): the answer is then marked as not final, never quietly 0.
   */
  tax_cents: number | null
  /**
   * The investor's fee. 0 when OnFly paid with its own money. Null when nobody
   * has said yet who fronted the money.
   */
  investor_fee_cents: number | null
  processing_fee_cents?: number
}

export type TakeHomeGap = 'client_price' | 'operator_cost' | 'tax' | 'investor'

export type TakeHome = {
  /** The take-home with what is known so far. Can be negative. */
  cents: number
  /** What is still missing. Empty = this is the real number. */
  missing: TakeHomeGap[]
  final: boolean
}

export const TAKE_HOME_GAP_WORDS: Record<TakeHomeGap, string> = {
  client_price: 'client price',
  operator_cost: 'operator cost',
  tax: 'tax (aircraft weight not on file)',
  investor: 'who fronted the money',
}

const cents = (n: number | null | undefined) =>
  typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0

export function takeHome(input: TakeHomeInput): TakeHome {
  const missing: TakeHomeGap[] = []
  if (!(cents(input.client_price_cents) > 0)) missing.push('client_price')
  if (!(cents(input.operator_cost_cents) > 0)) missing.push('operator_cost')
  if (input.tax_cents == null) missing.push('tax')
  if (input.investor_fee_cents == null) missing.push('investor')
  return {
    cents:
      cents(input.client_price_cents) -
      cents(input.tax_cents) -
      cents(input.operator_cost_cents) -
      cents(input.investor_fee_cents) -
      cents(input.processing_fee_cents),
    missing,
    final: missing.length === 0,
  }
}
