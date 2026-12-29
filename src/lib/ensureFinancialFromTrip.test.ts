import { beforeEach, describe, expect, it } from 'vitest'
import { addReferral, __resetReferralsForTests } from '@/lib/referralStore'
import {
  clearFinancialOverrides,
  getFinancial,
} from '@/lib/financialsStore'
import { ensureFinancialFromBookedTrip } from '@/lib/ensureFinancialFromTrip'
import type { TripStoreRow } from '@/lib/tripStore'

function stubTrip(partial: Partial<TripStoreRow> & { id: string }): TripStoreRow {
  return {
    ref: 1,
    state: 'booked',
    lane: 'KCAK → KMDW',
    payload_summary: 'cargo',
    ready_label: 'ASAP',
    candidates: [],
    offers: [],
    eta_chain: [],
    service_pattern: 'A2A',
    promised_delivery: null,
    eta_defaults_snapshot: {},
    thread_number: null,
    thread_disbanded_at: null,
    legs: [],
    participants: [],
    thread: [],
    documents: [],
    invoice: null,
    events: [],
    ...partial,
  } as TripStoreRow
}

describe('ensureFinancialFromBookedTrip', () => {
  beforeEach(() => {
    __resetReferralsForTests()
    clearFinancialOverrides()
  })

  it('seeds two aircraft operator lines from shared Quick Dispatch', () => {
    const trip = stubTrip({
      id: 'trip-shared-1',
      quick: {
        client_id: 'c1',
        client_name: 'Acme Air',
        po: 'PO #01000',
        timing: 'asap',
        roundtrip: false,
        cargo_only: true,
        operator_name: 'Op One',
        aircraft_type: 'Caravan',
        tail: 'N111AA',
        vendor_cost: 7000,
        client_price: 10000,
        pay_terms: 'Net 30',
        invoice_email: 'bill@acme.test',
        cc_emails: [],
        send_invoice: false,
        referred_by: '',
        referral_id: null,
        referral_share_amount: null,
        notes: '',
        operator2: {
          operator_name: 'Op Two',
          aircraft_type: 'King Air',
          tail: 'N222BB',
          cost: 3000,
        },
        flies_from_leg: 2,
        legs: [
          {
            origin_icao: 'KCAK',
            dest_icao: 'KMDW',
            date: '2026-12-07',
            pax: 0,
            repo_time: '',
            live_leg_time: '',
          },
          {
            origin_icao: 'KMDW',
            dest_icao: 'KORD',
            date: '2026-12-07',
            pax: 0,
            repo_time: '',
            live_leg_time: '',
          },
        ],
      },
    })

    const row = ensureFinancialFromBookedTrip(trip)
    expect(row.margin).toBe(3000)
    expect(row.vendor_amount).toBe(7000)
    const aircraft = row.vendor_lines.filter((l) => l.kind === 'aircraft')
    expect(aircraft).toHaveLength(2)
    expect(aircraft[0]?.vendor_name).toBe('Op One')
    expect(aircraft[0]?.amount).toBe(4000)
    expect(aircraft[0]?.operator_slot).toBe(1)
    expect(aircraft[1]?.vendor_name).toBe('Op Two')
    expect(aircraft[1]?.amount).toBe(3000)
    expect(aircraft[1]?.operator_slot).toBe(2)
    expect(aircraft[1]?.flies_from_leg).toBe(2)

    // Re-ensure must keep both aircraft slots (not wipe Op2).
    const again = ensureFinancialFromBookedTrip(trip)
    expect(again.vendor_lines.filter((l) => l.kind === 'aircraft')).toHaveLength(
      2,
    )
  })

  it('writes referral name + computed share onto ledger', () => {
    const person = addReferral({
      name: 'Casey Broker',
      share_mode: 'percent_margin',
      share_value: 10,
    })
    const trip = stubTrip({
      id: 'trip-ref-1',
      quick: {
        client_id: 'c1',
        client_name: 'Acme Air',
        po: 'PO #00999',
        timing: 'asap',
        roundtrip: false,
        cargo_only: true,
        operator_name: 'Sky Op',
        aircraft_type: 'Citation',
        tail: 'N123AB',
        vendor_cost: 9000,
        client_price: 10000,
        pay_terms: 'Net 30',
        invoice_email: 'bill@acme.test',
        cc_emails: [],
        send_invoice: false,
        referred_by: person.name,
        referral_id: person.id,
        referral_share_amount: null,
        notes: '',
        legs: [
          {
            origin_icao: 'KCAK',
            dest_icao: 'KMDW',
            date: '2026-07-20',
            pax: 0,
            repo_time: '',
            live_leg_time: '',
          },
        ],
      },
      referral: {
        id: person.id,
        name: person.name,
        share_amount: 100,
      },
    })

    const row = ensureFinancialFromBookedTrip(trip)
    expect(row.referral_name).toBe('Casey Broker')
    expect(row.referral_share_amount).toBe(100)
    expect(row.margin).toBe(1000)
    expect(getFinancial(row.id)?.referral_name).toBe('Casey Broker')
  })

  it('works the referral out on what is left after the tax inside the price', () => {
    const trip = stubTrip({
      id: 'trip-ref-2',
      candidates: [{ aircraft_id: 'a1', tail: 'N123AB', type_name: 'Citation', mtow_lbs: 10_000 }] as never,
      quick: {
        client_name: 'Acme Air',
        cargo_only: true,
        operator_name: 'Sky Op',
        aircraft_type: 'Citation',
        tail: 'N123AB',
        vendor_cost: 9000,
        client_price: 10625,
        pay_terms: 'Net 30',
        legs: [],
      } as never,
      referral: { id: null, name: 'Riley Sample', share_amount: null, percent: 10 },
    })
    const row = ensureFinancialFromBookedTrip(trip)
    // $10,625 holds $625 of tax, so $1,000 is left and 10% of it is $100.
    expect(row.tax_total).toBe(625)
    expect(row.referral_share_amount).toBe(100)

    const flat = ensureFinancialFromBookedTrip({
      ...trip,
      id: 'trip-ref-3',
      referral: { id: null, name: 'Riley Sample', share_amount: null, percent: null, flat: 250 },
    })
    expect(flat.referral_share_amount).toBe(250)
  })

  it('logs FET vs other tax on financials while client invoice stays all-in', () => {
    const trip = stubTrip({
      id: 'trip-tax-1',
      candidates: [
        {
          aircraft_id: 'a1',
          operator_id: 'o1',
          operator_name: 'Op',
          tail: 'N900XX',
          type_name: 'King Air 200',
          mtow_lbs: 12500,
          cost: 8000,
          price: 10000,
          chain: [],
          confidence: 1,
          needsInfo: [],
          bookingGated: false,
          reasoning: [],
          eta_end: new Date().toISOString(),
          circuit_nm: 300,
          rate_per_nm: 8,
          rate_source: 'assumption',
        },
      ],
      offers: [
        {
          id: 'off1',
          aircraft_id: 'a1',
          operator_name: 'Op',
          type_name: 'King Air 200',
          tail: 'N900XX',
          state: 'selected',
          price_net: 8000,
          magic_token: 'tok',
          bookingGated: false,
          needsInfo: [],
          contact_cell: '',
          contact_cell_is_mock: true,
          contact_email: '',
          quote_link_channel: 'email',
        } as unknown as TripStoreRow['offers'][number],
      ],
      hard_quote: {
        total: 10625,
        accept_token: 'acc',
        payload_kind: 'cargo',
        options: [
          {
            offer_id: 'off1',
            label: 'A',
            client_total: 10625,
            eta_end: null,
            fee_scope: null,
            type_name: 'King Air 200',
            time_to_position_min: 90,
            quick_turn_min: 40,
            live_leg_min: 75,
          },
        ],
      },
    })
    const row = ensureFinancialFromBookedTrip(trip)
    expect(row.client_invoiced_amount).toBe(10625)
    expect(row.client_subtotal_pre_tax).toBe(10000)
    expect(row.tax_total).toBe(625)
    expect(row.tax_breakdown.some((l) => l.code === 'FET_CARGO')).toBe(true)
  })
})
