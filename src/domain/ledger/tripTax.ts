/**
 * The tax line on a trip.
 *
 * Federal excise tax on air transportation applies when the aircraft's
 * maximum takeoff weight is over the weight in the tax table (6,000 lb). This
 * file adds no rule and no rate of its own: whether the tax applies comes from
 * `fetAppliesAtMtow`, and the amount from the same two functions the pricing
 * engine uses (`airSubtotalFromClientTotal`, `computeTax`), with rates read
 * from the `tax_rates` table.
 *
 * Where the tax sits: INSIDE the client price. The pricing engine quotes one
 * all-in number ("all taxes and fees included") and works the air price and
 * the tax backwards from it, so the tax here is a part of the client price,
 * never an amount added on top.
 *
 * Never silently zero: when the weight is not known, when two aircraft fall
 * on different sides of the line, or when the trip leaves the country, the
 * line says so and waits for a person. A person can always type the amount;
 * a typed amount wins and is marked as typed.
 */

import { isUsTerritoryIcao } from '@/domain/awbFlag'
import {
  airSubtotalFromClientTotal,
  computeTax,
  fetAppliesAtMtow,
  fetExemptMtowThreshold,
  type TaxRateRow,
} from '@/domain/tax'
import { aircraftTypeLookupKey, matchAircraftType } from '@/domain/typeAlias'
import { formatCents, fromCents, toCents, type Cents } from './money'

/** The tax is a part of the client price. See the note at the top of this file. */
export const TRIP_TAX_PLACEMENT = 'inside_client_price' as const

/** The same thing, in the words the screens use. */
export const TRIP_TAX_PLACEMENT_NOTE = 'Inside the client price, not added on top.'

export type TripTaxPayload = 'cargo' | 'pax' | 'both'

/**
 * What the pricing engine assumes when nothing says what was carried
 * (`buildTripInvoiceLines` and the trip record both fall back to cargo).
 */
export const TRIP_TAX_DEFAULT_PAYLOAD: TripTaxPayload = 'cargo'

export type TripTaxKind =
  /** A person typed the amount. */
  | 'typed'
  /** Every aircraft is over the weight: tax applies, amount worked out. */
  | 'taxed'
  /** Every aircraft is at or under the weight: no tax. */
  | 'under_weight'
  /** An aircraft's weight is not known (or there is no aircraft on the trip). */
  | 'weight_unknown'
  /** Two aircraft, one over the weight and one not. */
  | 'mixed_weights'
  /** The route leaves the US: the domestic rule does not settle it. */
  | 'international'
  /** No client price yet, so nothing to work out. */
  | 'no_price'

export type TripTaxInput = {
  /** The client's all-in price. The tax is inside it. */
  client_price_cents: Cents
  /**
   * Maximum takeoff weight of each aircraft flying the trip, in pounds.
   * `null` = that aircraft's weight is not known. Empty = no aircraft.
   */
  aircraft_mtow_lbs: Array<number | null>
  /** What was carried. Null = not known: the pricing engine's default is used. */
  payload_kind: TripTaxPayload | null
  /** The route as written, e.g. "KAAA → KBBB". */
  route: string | null
  /** Rows of the `tax_rates` table. */
  rates: TaxRateRow[]
  /** The amount a person typed over the worked-out one. Null = none typed. */
  typed_cents: Cents | null
}

export type TripTax = {
  kind: TripTaxKind
  /** The tax to show and add up. Null when it is not known. */
  cents: Cents | null
  /** What the rule works out on its own. Null when it cannot. */
  computed_cents: Cents | null
  typed: boolean
  /** True when a person needs to look: the rule could not settle it and nothing is typed. */
  flagged: boolean
  /** The weight line from the tax table, in pounds. */
  threshold_lbs: number
  /** The percentage used, when a percentage was used. */
  rate_pct: number | null
  /** Short words for a table cell. */
  label: string
  /** One or two plain sentences for the side panel. */
  detail: string
}

function pounds(n: number): string {
  return `${Math.round(n).toLocaleString('en-US')} lb`
}

/**
 * True when the route is written as airport codes and one of them is outside
 * the US and its territories. Free text ("Dayton to Tulsa") is never guessed at.
 */
export function routeLeavesUs(route: string | null | undefined): boolean {
  const parts = String(route ?? '')
    .toUpperCase()
    .split(/\s*(?:→|->|—|–|\/|,|>)\s*/)
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length < 2 || !parts.every((p) => /^[A-Z]{4}$/.test(p))) return false
  return parts.some((p) => !isUsTerritoryIcao(p))
}

type Rule = {
  kind: Exclude<TripTaxKind, 'typed'>
  computed_cents: Cents | null
  rate_pct: number | null
  label: string
  detail: string
}

function rule(input: TripTaxInput): Rule {
  const threshold = fetExemptMtowThreshold(input.rates)
  const limit = pounds(threshold)
  const none = { computed_cents: null, rate_pct: null }

  if (input.client_price_cents <= 0) {
    return { kind: 'no_price', ...none, label: '—', detail: 'No client price yet, so there is no tax to work out.' }
  }
  if (routeLeavesUs(input.route)) {
    return {
      kind: 'international',
      ...none,
      label: 'Tax: international trip',
      detail: 'This trip leaves the US, so the tax is not worked out here. Type the amount if there is one.',
    }
  }
  const weights = input.aircraft_mtow_lbs
  if (!weights.length || weights.some((w) => w == null)) {
    return {
      kind: 'weight_unknown',
      ...none,
      label: 'Tax: aircraft weight not known',
      detail: `Tax applies only when the aircraft is over ${limit}. The weight of this aircraft is not on file, so no tax is shown. Type the amount, or add the weight to the aircraft.`,
    }
  }
  const gates = weights.map((w) => fetAppliesAtMtow(w, input.rates))
  if (gates.every((g) => g.exempt)) {
    return {
      kind: 'under_weight',
      computed_cents: 0,
      rate_pct: null,
      label: `No tax (under ${limit})`,
      detail: `No tax: the aircraft is ${limit} or under.`,
    }
  }
  if (!gates.every((g) => g.applies)) {
    return {
      kind: 'mixed_weights',
      ...none,
      label: 'Tax: aircraft on both sides of the weight',
      detail: `One aircraft on this trip is over ${limit} and one is not, so the tax depends on how the price splits between them. Type the amount.`,
    }
  }

  // The pricing engine's own sum: one all-in price, the tax inside it.
  const payloadKind = input.payload_kind ?? TRIP_TAX_DEFAULT_PAYLOAD
  const base = {
    payloadKind,
    legs: [{ international: false, segments: 1, paxCount: 1 }],
    aircraftMtowLbs: Math.max(...(weights as number[])),
    rates: input.rates,
  }
  const air = airSubtotalFromClientTotal(fromCents(input.client_price_cents), base)
  const tax = computeTax({ ...base, airSubtotal: air })
  const cents = toCents(tax.total)
  const fet = tax.lines.find((l) => l.code === 'FET_CARGO' || l.code === 'FET_PAX')
  const rate =
    input.rates.find((r) => r.code === fet?.code)?.rate_pct ?? null
  const passenger = fet?.code === 'FET_PAX'
  const which = passenger ? 'passenger' : 'cargo'
  const assumed = input.payload_kind == null ? ', the pricing default' : ''
  return {
    kind: 'taxed',
    computed_cents: cents,
    rate_pct: rate,
    label: formatCents(cents),
    detail:
      `Aircraft over ${limit}. ` +
      (rate != null ? `${rate}% of the air price (${which} rate${assumed})` : `Worked out at the ${which} rate${assumed}`) +
      (passenger ? ', plus the passenger segment fee.' : '.'),
  }
}

export function tripTax(input: TripTaxInput): TripTax {
  const threshold = fetExemptMtowThreshold(input.rates)
  const r = rule(input)
  if (input.typed_cents != null) {
    const worked =
      r.computed_cents == null
        ? 'The rule could not work one out.'
        : r.kind === 'under_weight'
          ? `The rule says no tax (aircraft ${pounds(threshold)} or under).`
          : `The rule works out ${formatCents(r.computed_cents)}.`
    return {
      kind: 'typed',
      cents: input.typed_cents,
      computed_cents: r.computed_cents,
      typed: true,
      flagged: false,
      threshold_lbs: threshold,
      rate_pct: r.rate_pct,
      label: `${formatCents(input.typed_cents)} typed`,
      detail: `Typed by a person. ${worked}`,
    }
  }
  return {
    kind: r.kind,
    cents: r.computed_cents,
    computed_cents: r.computed_cents,
    typed: false,
    flagged: r.kind === 'weight_unknown' || r.kind === 'mixed_weights' || r.kind === 'international',
    threshold_lbs: threshold,
    rate_pct: r.rate_pct,
    label: r.label,
    detail: r.detail,
  }
}

// ---------------------------------------------------------------------------
// The aircraft's weight

/** An aircraft the network knows by tail number. */
export type KnownAircraft = {
  tail?: string | null
  type_name?: string | null
  mtow_lbs?: number | null
}

/** A typical maximum takeoff weight for an aircraft type. */
export type KnownTypeWeight = {
  type_name?: string | null
  mtow_lbs?: number | null
}

function tailKey(tail: string | null | undefined): string {
  return String(tail ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
}

function finite(n: unknown): number | null {
  if (n == null || n === '') return null
  const v = Number(n)
  return Number.isFinite(v) && v > 0 ? v : null
}

/**
 * One weight that stands for several possible ones, when they all give the
 * same answer to "is it over the line?". Null when they do not agree.
 */
function agreedWeight(weights: number[], thresholdLbs: number): number | null {
  if (!weights.length) return null
  if (weights.every((w) => w > thresholdLbs)) return Math.min(...weights)
  if (weights.every((w) => w <= thresholdLbs)) return Math.max(...weights)
  return null
}

/** The type table, read once: each type with the name the app knows it by. */
export type TypeWeightIndex = Array<{
  /** The name with case, spaces and punctuation evened out. */
  key: string
  /** The type as the app knows it, when the name is one it is sure of. */
  canonical: string | null
  lbs: number
}>

/** A near-miss spelling is not trusted for tax, on either side of the lookup. */
function sureMatch(kind: string): boolean {
  return kind !== 'unknown' && kind !== 'fuzzy'
}

/** Read the type table once, so looking up many trips stays quick. */
export function indexTypeWeights(typeWeights: KnownTypeWeight[]): TypeWeightIndex {
  const out: TypeWeightIndex = []
  for (const t of typeWeights) {
    const name = String(t.type_name ?? '').trim()
    const lbs = finite(t.mtow_lbs)
    if (!name || lbs == null) continue
    const m = matchAircraftType(name)
    out.push({
      key: aircraftTypeLookupKey(name),
      canonical: sureMatch(m.kind) ? m.canonical : null,
      lbs,
    })
  }
  return out
}

/**
 * The weight to use for the tax question, in pounds, or null when it is not
 * known. In order: the weight on file for that tail; the typical weight for
 * the aircraft type as written; and, for a type written loosely ("King Air"),
 * the types it could be, but only when every one of them falls on the same
 * side of the line. A guess that could flip the answer is never made.
 */
export function taxWeightLbs(input: {
  tail: string | null
  aircraft_type: string | null
  fleet: KnownAircraft[]
  types: TypeWeightIndex
  threshold_lbs: number
}): number | null {
  const tail = tailKey(input.tail)
  const byTail = tail ? input.fleet.find((a) => tailKey(a.tail) === tail) : undefined
  const onFile = finite(byTail?.mtow_lbs)
  if (onFile != null) return onFile

  const typeName = input.aircraft_type?.trim() || byTail?.type_name?.trim() || ''
  if (!typeName || !input.types.length) return null

  // The type as the app knows it ("C310", "Cessna 310" and "310" are one type).
  const want = matchAircraftType(typeName)
  if (sureMatch(want.kind)) {
    const weight = agreedWeight(
      input.types.filter((t) => t.canonical === want.canonical).map((t) => t.lbs),
      input.threshold_lbs,
    )
    if (weight != null) return weight
  }

  // Written loosely: every type whose name holds it as whole words, if they all agree.
  const key = aircraftTypeLookupKey(typeName)
  if (key.length < 3) return null
  return agreedWeight(
    input.types.filter((t) => ` ${t.key} `.includes(` ${key} `)).map((t) => t.lbs),
    input.threshold_lbs,
  )
}
