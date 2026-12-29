/**
 * Create / update a financial_records row when a trip is booked.
 * Keeps OFA ledger on the Trip spine (no parallel books).
 */

import { buildTripInvoiceLines } from '@/domain/tripInvoiceBuild'
import { resolveAircraftMtowLbs } from '@/lib/resolveAircraftMtow'
import { computeReferralShareAmount, toCents } from '@/domain/referrals'
import { takeHome } from '@/domain/takeHome'
import {
  newVendorLine,
  sumVendorLineAmounts,
  type FinancialRecord,
  type FinancialVendorLine,
  type TaxBreakdownLine,
} from '@/domain/financials'
import { normalizeFliesFromLeg } from '@/domain/sharedTripOperators'
import { unifyAircraftType } from '@/lib/aircraftTypeCatalog'
import { getReferral, getReferralByName } from '@/lib/referralStore'
import { upsertFinancial, getFinancial } from '@/lib/financialsStore'
import { getTaxRates } from '@/lib/taxRatesStore'
import { payloadKindOf, type TripStoreRow } from '@/lib/tripStore'

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function agreed(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(Number(value)) ? Number(value) : null
}

function flightDateFromTrip(trip: TripStoreRow): string | null {
  const fromQuick = trip.quick?.legs?.[0]?.date
  if (fromQuick) return fromQuick
  const ready = trip.ready_label
  if (/^\d{4}-\d{2}-\d{2}/.test(ready)) return ready.slice(0, 10)
  return new Date().toISOString().slice(0, 10)
}

export function financialIdForTrip(tripId: string): string {
  return `trip-${tripId}`
}

/** Upsert ledger row from a booked trip (QD or accept). */
export function ensureFinancialFromBookedTrip(trip: TripStoreRow): FinancialRecord {
  const id = financialIdForTrip(trip.id)
  const existing = getFinancial(id)

  const clientPrice =
    trip.quick?.client_price ??
    trip.hard_quote?.total ??
    existing?.client_invoiced_amount ??
    0
  // quick.vendor_cost is the combined operator cost (op1 + optional op2).
  const combinedVendorCost =
    trip.quick?.vendor_cost != null
      ? Number(trip.quick.vendor_cost) || 0
      : (existing?.vendor_amount ?? 0)
  const margin = round2(Number(clientPrice) - Number(combinedVendorCost))

  const referralName =
    (trip.referral?.name || trip.quick?.referred_by || existing?.referral_name || '')
      .trim() || null
  const person =
    (trip.referral?.id ? getReferral(trip.referral.id) : undefined) ||
    (referralName ? getReferralByName(referralName) : undefined)

  const shareOverrideRaw =
    trip.referral?.share_amount ?? trip.quick?.referral_share_amount
  const shareOverride =
    shareOverrideRaw != null && Number.isFinite(Number(shareOverrideRaw))
      ? Number(shareOverrideRaw)
      : null

  const selected = trip.offers.find((o) => o.state === 'selected')
  const po =
    trip.quick?.po || trip.po_number || existing?.operator_po || null
  const aircraftType =
    unifyAircraftType(
      trip.quick?.aircraft_type ||
        selected?.type_name ||
        existing?.aircraft_type ||
        '',
    ) || null
  const tail =
    trip.quick?.tail || selected?.tail || existing?.tail_number || null
  const vendorName =
    trip.quick?.operator_name ||
    selected?.operator_name ||
    existing?.vendor_name ||
    null
  const payTerms = trip.quick?.pay_terms || existing?.pay_terms || 'Net 30'

  // Internal tax split for Financials (FET vs segment, etc.) — not on QBO lines.
  let client_subtotal_pre_tax: number | null =
    existing?.client_subtotal_pre_tax ?? null
  let tax_total = existing?.tax_total ?? 0
  let tax_breakdown: TaxBreakdownLine[] = existing?.tax_breakdown ?? []
  if (Number(clientPrice) > 0) {
    try {
      const mtow = resolveAircraftMtowLbs({
        selectedAircraftId: selected?.aircraft_id,
        tail,
        typeName: aircraftType,
        candidates: trip.candidates,
      })
      const payloadKind =
        trip.hard_quote?.payload_kind ??
        (trip.quick
          ? trip.quick.cargo_only
            ? 'cargo'
            : 'pax'
          : payloadKindOf(trip))
      const built = buildTripInvoiceLines({
        tripRef: trip.ref,
        lane: trip.lane,
        flightDate: flightDateFromTrip(trip),
        clientTotal: Number(clientPrice),
        aircraftType,
        tail,
        payloadKind,
        mtowLbs: mtow,
        rates: getTaxRates(),
      })
      client_subtotal_pre_tax = built.airAmount
      tax_total = built.taxTotal
      tax_breakdown = built.taxBreakdown.map((l) => ({
        code: l.code,
        amount: l.amount,
        note: l.note,
      }))
    } catch (e) {
      console.warn('[financials] tax breakdown compute failed', e)
      if (client_subtotal_pre_tax == null) {
        client_subtotal_pre_tax = Number(clientPrice) || null
      }
    }
  }

  // The terms agreed when the referrer was put on the trip win over whatever
  // the referrer list says today. Worked out before the investor's fee, which
  // nobody has decided at booking: Referrals has the final figure.
  const agreedPercent = agreed(trip.referral?.percent)
  const agreedFlat = agreed(trip.referral?.flat)
  const takeHomeSoFar = takeHome({
    client_price_cents: toCents(Number(clientPrice)),
    operator_cost_cents: toCents(Number(combinedVendorCost)),
    tax_cents: toCents(tax_total),
    investor_fee_cents: null,
  })
  const referral_share_amount = referralName
    ? computeReferralShareAmount({
        share_mode:
          agreedPercent != null ? 'percent_margin' : agreedFlat != null ? 'flat' : (person?.share_mode ?? 'flat'),
        share_value: agreedPercent ?? agreedFlat ?? person?.share_value ?? 0,
        take_home: takeHomeSoFar.cents / 100,
        override_amount: shareOverride,
      })
    : 0

  // Keep ground/FBO lines; upsert up to two aircraft operator slots.
  const priorLines = existing?.vendor_lines ?? []
  const nonAircraft = priorLines.filter((l) => l.kind !== 'aircraft')
  const priorAircraft = priorLines
    .filter((l) => l.kind === 'aircraft')
    .sort((a, b) => (a.operator_slot ?? 99) - (b.operator_slot ?? 99))
  const priorOp1 =
    priorAircraft.find((l) => l.operator_slot === 1) ?? priorAircraft[0]
  const priorOp2 =
    priorAircraft.find((l) => l.operator_slot === 2) ??
    (priorAircraft.length > 1 ? priorAircraft[1] : undefined)

  const op2Meta = trip.quick?.operator2 ?? null
  const op2Amount = op2Meta ? Number(op2Meta.cost) || 0 : 0
  const op1Amount = op2Meta
    ? round2(Number(combinedVendorCost) - op2Amount)
    : Number(combinedVendorCost) || priorOp1?.amount || 0
  const fliesFrom = normalizeFliesFromLeg(
    trip.quick?.flies_from_leg,
    trip.quick?.legs?.length ?? 0,
  )

  const aircraftLines: FinancialVendorLine[] = [
    newVendorLine({
      id: priorOp1?.id ?? `${id}-aircraft`,
      kind: 'aircraft',
      operator_slot: 1,
      vendor_name: vendorName ?? priorOp1?.vendor_name ?? '',
      tail_number: tail,
      aircraft_type: aircraftType,
      amount: op1Amount,
      pay_terms: payTerms,
      vendor_paid: priorOp1?.vendor_paid ?? existing?.vendor_paid ?? false,
      bill_logged_in_qb:
        priorOp1?.bill_logged_in_qb ?? existing?.bill_logged_in_qb ?? false,
      vendor_bill_url:
        priorOp1?.vendor_bill_url ?? existing?.vendor_bill_url ?? null,
      vendor_bill_verified:
        priorOp1?.vendor_bill_verified ??
        existing?.vendor_bill_verified ??
        false,
      notes: priorOp1?.notes ?? null,
      flies_from_leg: null,
    }),
  ]

  if (op2Meta || priorOp2) {
    const op2Name =
      op2Meta?.operator_name?.trim() || priorOp2?.vendor_name || ''
    const op2Type =
      unifyAircraftType(op2Meta?.aircraft_type || priorOp2?.aircraft_type || '') ||
      priorOp2?.aircraft_type ||
      null
    const op2Tail =
      (op2Meta?.tail || priorOp2?.tail_number || '').trim().toUpperCase() ||
      null
    aircraftLines.push(
      newVendorLine({
        id: priorOp2?.id ?? `${id}-aircraft-2`,
        kind: 'aircraft',
        operator_slot: 2,
        vendor_name: op2Name,
        tail_number: op2Tail,
        aircraft_type: op2Type,
        amount: op2Meta ? op2Amount : priorOp2?.amount || 0,
        pay_terms: payTerms,
        vendor_paid: priorOp2?.vendor_paid ?? false,
        bill_logged_in_qb: priorOp2?.bill_logged_in_qb ?? false,
        vendor_bill_url: priorOp2?.vendor_bill_url ?? null,
        vendor_bill_verified: priorOp2?.vendor_bill_verified ?? false,
        notes: priorOp2?.notes ?? null,
        flies_from_leg: fliesFrom ?? priorOp2?.flies_from_leg ?? null,
      }),
    )
  }

  const vendor_lines = [...aircraftLines, ...nonAircraft]

  const row: FinancialRecord = {
    id,
    is_legacy: false,
    source: trip.quick ? 'quick_dispatch' : 'live',
    date_of_flight: flightDateFromTrip(trip),
    operator_po: po,
    client_name:
      trip.quick?.client_name ||
      existing?.client_name ||
      null,
    route_text: trip.lane || existing?.route_text || null,
    aircraft_type: aircraftType,
    tail_number: tail,
    vendor_name: vendorName,
    pay_terms: payTerms,
    referral_name: referralName,
    referral_share_amount,
    client_subtotal_pre_tax:
      client_subtotal_pre_tax ?? (Number(clientPrice) || null),
    tax_total,
    tax_breakdown,
    client_invoiced_amount: Number(clientPrice) || 0,
    vendor_amount:
      sumVendorLineAmounts(vendor_lines) || Number(combinedVendorCost) || 0,
    margin,
    funded_by: existing?.funded_by ?? 'Jonny 1%',
    deposited_to: existing?.deposited_to ?? null,
    check_deposit_number: existing?.check_deposit_number ?? null,
    jonnys_profits: existing?.jonnys_profits ?? 0,
    jonny_invested: existing?.jonny_invested ?? 0,
    jonny_money_owed: existing?.jonny_money_owed ?? 0,
    jonny_money_returned: existing?.jonny_money_returned ?? 0,
    ofa_profit_per_trip: existing?.ofa_profit_per_trip ?? 0,
    was_it_paid: existing?.was_it_paid ?? false,
    vendor_paid: existing?.vendor_paid ?? false,
    investor_paid: existing?.investor_paid ?? false,
    has_ofa_seen_profit: existing?.has_ofa_seen_profit ?? false,
    bill_logged_in_qb: existing?.bill_logged_in_qb ?? false,
    referral_paid_out: existing?.referral_paid_out ?? false,
    vendor_bill_url: existing?.vendor_bill_url ?? null,
    vendor_bill_verified: existing?.vendor_bill_verified ?? false,
    notes: trip.quick?.notes || existing?.notes || null,
    vendor_lines,
    qb_invoice_id: existing?.qb_invoice_id,
    qb_invoice_number: existing?.qb_invoice_number,
    invoice_date: existing?.invoice_date,
    due_date: existing?.due_date,
    po_number: po || existing?.po_number,
  }

  upsertFinancial(row)
  return row
}
