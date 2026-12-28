import { beforeEach, describe, expect, it } from 'vitest'
import {
  MOMENT_JOB_BOOKED,
  MOMENT_QUOTE_SENT,
  MOMENT_REQUEST_LOGGED,
} from '@/domain/allTimeInfo'
import { bundleFromFinancialRecord, buildSheetRows, DEFAULT_LEDGER_SETTINGS, type Funding } from '@/domain/ledger'
import { referralMoneyByTrip } from '@/domain/referralMoney'
import { buildReferralMonth } from '@/domain/referrals'
import { TEST_TAX_RATES_2026 } from '@/domain/tax'
import { emptyTripRequestDraft, newLeg } from '@/domain/tripRequest'
import {
  __resetAllTimeForTests,
  listAllTimeRows,
  recordTripDiscarded,
} from '@/lib/allTimeInfoStore'
import { addDeskOperator } from '@/lib/deskOperatorSearch'
import { requestQuotesForNewJob } from '@/lib/newJobFlow'
import { selectOffersAndHardQuote, submitDeskManualQuote } from '@/lib/offerFlow'
import { connectPortalRequestToSpine } from '@/lib/portalRequestConnect'
import { ensureFinancialFromBookedTrip } from '@/lib/ensureFinancialFromTrip'
import { __resetReferralsForTests, addReferral, listReferrals, updateReferral } from '@/lib/referralStore'
import { submitTripRequest } from '@/lib/requestStore'
import {
  __resetTripsForTests,
  createQuickDispatchTrip,
  deleteTrip,
  getTrip,
  safeTransitionTrip,
} from '@/lib/tripStore'

// All names, tails and prices here are made up.

function awardNow(referralId: string | null, referredBy = '') {
  return createQuickDispatchTrip({
    client_id: 'client-acme',
    client_name: 'Acme MRO',
    po: '1001',
    timing: 'asap',
    roundtrip: false,
    cargo_only: true,
    operator_name: 'Sample Air One',
    aircraft_type: 'King Air 350',
    tail: 'N100EX',
    vendor_cost: 8000,
    client_price: 11000,
    pay_terms: 'Net 30',
    invoice_email: 'ap@acme.test',
    cc_emails: [],
    send_invoice: false,
    referred_by: referredBy,
    referral_id: referralId,
    referral_share_amount: null,
    request_source: 'new_job',
    notes: '2 skids 48x40x36 @ 600ea',
    legs: [
      { origin_icao: 'KCAK', dest_icao: 'KMDW', date: '', pax: 0, repo_time: '2h', live_leg_time: '1h' },
    ],
  })
}

const rowFor = (tripId: string) => listAllTimeRows().find((r) => r.trip_id === tripId)

describe('All Time Info — rows come from the trips, nobody types them', () => {
  beforeEach(() => {
    __resetTripsForTests()
    __resetReferralsForTests()
    __resetAllTimeForTests()
  })

  it('a job booked from New job is logged with where it came from, the price and the referrer', () => {
    const jordan = addReferral({ name: 'Jordan Example', share_mode: 'percent_margin', share_value: 8 })
    const trip = awardNow(jordan.id, jordan.name)

    const kinds = getTrip(trip.id)!.events.map((e) => e.kind)
    expect(kinds).toContain(MOMENT_REQUEST_LOGGED)
    expect(kinds).toContain(MOMENT_JOB_BOOKED)
    // The percentage agreed at booking is saved on the trip.
    expect(getTrip(trip.id)!.referral).toMatchObject({ id: jordan.id, name: 'Jordan Example', percent: 8 })

    const row = rowFor(trip.id)!
    expect(row.source).toBe('new_job')
    expect(row.received_at).not.toBe('')
    expect(row.outcome).toBe('booked')
    expect(row.booked_at).not.toBe('')
    expect(row.client).toBe('Acme MRO')
    expect(row.from).toBe('KCAK')
    expect(row.to).toBe('KMDW')
    expect(row.pieces).toBe(2)
    expect(row.weight_lb).toBe(1200)
    expect(row.operator).toBe('Sample Air One')
    expect(row.aircraft_type).toBe('King Air 350')
    expect(row.tail).toBe('N100EX')
    expect(row.client_price).toBe(11000)
    expect(row.operator_cost).toBe(8000)
    expect(row.margin).toBe(3000)
    expect(row.referral).toBe('Jordan Example')
    expect(row.referral_percent).toBe(8)
    // Booked straight away: no quote went to the client, so none is shown.
    expect(row.quote_count).toBe(0)

    // The same row feeds the referrer's month, with the take-home from the
    // trip's own line on the Financials sheet.
    const bundle = bundleFromFinancialRecord(ensureFinancialFromBookedTrip(getTrip(trip.id)!))
    const monthWith = (fundings: Funding[]) =>
      buildReferralMonth({
        people: listReferrals(),
        rows: listAllTimeRows(),
        money: referralMoneyByTrip(
          buildSheetRows({
            bundles: [{ ...bundle, fundings }],
            marks: [],
            settings: DEFAULT_LEDGER_SETTINGS,
            as_of: '2026-12-31',
            rates: TEST_TAX_RATES_2026,
            weightOf: () => 5_500,
            payloadOf: () => 'cargo',
          }),
        ),
        month: row.trip_date.slice(0, 7),
        paid: [],
      }).referrers[0]!

    // Booked, and nobody has said who fronted the money: not final, not $0.
    const waiting = monthWith([])
    expect(waiting.name).toBe('Jordan Example')
    expect(waiting).toMatchObject({ month_cents: 0, not_final: 1 })
    expect(waiting.lines[0]!.note).toBe('Not final: who fronted the money')

    // The investor put up the $8,000 at 1%: 8% of $11,000 - $8,000 - $80.
    const funded = monthWith([
      {
        id: 'fund-1',
        ledger_trip_id: bundle.trip.id,
        assignment_id: bundle.assignments[0]!.id,
        source: 'funder',
        funder_name: 'Harbor Capital',
        advance_ref: null,
        amount_cents: 800_000,
        fee_bps: 100,
        fee_cents: null,
        funded_on: null,
        decided_by: null,
        decided_at: null,
      },
    ])
    expect(funded).toMatchObject({ month_cents: 23360, not_final: 0 })
  })

  it('a flat fee agreed at booking stays on the trip when the terms change later', () => {
    const casey = addReferral({ name: 'Casey Placeholder', share_mode: 'flat', share_value: 250 })
    const trip = awardNow(casey.id, casey.name)
    expect(getTrip(trip.id)!.referral).toMatchObject({ percent: null, flat: 250, share_amount: 250 })
    updateReferral(casey.id, { share_mode: 'percent_margin', share_value: 8 })
    const row = rowFor(trip.id)!
    expect(row.referral_flat).toBe(250)
    const month = buildReferralMonth({
      people: listReferrals(),
      rows: listAllTimeRows(),
      money: new Map(),
      month: row.trip_date.slice(0, 7),
      paid: [],
    })
    expect(month.referrers[0]!).toMatchObject({ month_cents: 25000, terms: '8% of take-home' })
  })

  it('a job sent out for quotes shows as quoted, not booked, once a quote goes to the client', async () => {
    const riley = addReferral({ name: 'Riley Sample', share_mode: 'percent_margin', share_value: 5 })
    const operator = addDeskOperator({
      name: 'Sample Air Two',
      base_icao: 'KCAK',
      contact_email: 'ops@sampleairtwo.test',
    })
    const trip = await requestQuotesForNewJob({
      client_id: 'client-north',
      client_name: 'Northfield Parts',
      service_type: 'air_cargo',
      timing: 'asap',
      roundtrip: false,
      legs: [{ origin_icao: 'KDAL', dest_icao: 'KAUS', date: '', pax: 0 }],
      notes: '1 crate 400 lb',
      operators: [operator],
      referral: { id: riley.id, name: riley.name, percent: 5 },
      request_source: 'email',
      request_received_at: '2026-03-12T13:58:00.000Z',
    })

    const waiting = rowFor(trip.id)!
    expect(waiting.source).toBe('email')
    expect(waiting.received_at).toBe('2026-03-12T13:58:00.000Z')
    expect(waiting.outcome).toBe('no_quote')
    expect(waiting.referral).toBe('Riley Sample')
    expect(waiting.referral_percent).toBe(5)
    expect(waiting.client_price).toBeNull()

    const offer = getTrip(trip.id)!.offers[0]!
    await submitDeskManualQuote(trip.id, offer.id, {
      type_name: 'Pilatus PC-12',
      tail: 'N200EX',
      time_to_position_min: 45,
      live_leg_min: 70,
      price_net: 3900,
      wait_ok: false,
      max_wait_hrs: null,
      fee_scope: 'aircraft_and_fees',
    })
    await selectOffersAndHardQuote(trip.id, [offer.id], { [offer.id]: 5200 }, ['buyer@northfield.test'])

    expect(getTrip(trip.id)!.events.filter((e) => e.kind === MOMENT_QUOTE_SENT)).toHaveLength(1)
    const quoted = rowFor(trip.id)!
    expect(quoted.outcome).toBe('quoted')
    expect(quoted.quote_count).toBe(1)
    expect(quoted.quote_price).toBe(5200)
    expect(quoted.quote_sent_at).not.toBe('')
    expect(quoted.quotes[0]!.options[0]).toMatchObject({ aircraft_type: 'Pilatus PC-12', price: 5200 })
    // Not booked, so it earns the referrer nothing and claims no price.
    expect(quoted.booked_at).toBe('')
    expect(quoted.client_price).toBeNull()

    // A second quote is kept beside the first; the row shows the latest.
    await selectOffersAndHardQuote(trip.id, [offer.id], { [offer.id]: 4900 }, ['buyer@northfield.test'])
    const requoted = rowFor(trip.id)!
    expect(requoted.quote_count).toBe(2)
    expect(requoted.quote_price).toBe(4900)
    expect(requoted.quotes.map((q) => q.price)).toEqual([5200, 4900])

    // Lost after quoting: still found under "Quoted, not booked".
    safeTransitionTrip(trip.id, 'lost', 'dispatcher', { reason: 'Went by truck' })
    const lost = rowFor(trip.id)!
    expect(lost.outcome).toBe('lost')
    expect(lost.outcome_reason).toBe('Went by truck')
    expect(lost.quote_count).toBe(2)
  })

  it('a request from the client portal is logged as Portal with the time it came in', async () => {
    const draft = emptyTripRequestDraft()
    draft.email = 'buyer@acme-freight.test'
    draft.client_name = 'Acme Freight'
    draft.legs = [newLeg({ origin_icao: 'KCAK', dest_icao: 'KMDW' })]
    draft.cargo_only = true
    draft.cargo_notes = '1 skid 48x40x48 @ 400'
    draft.cargo_weight_lbs = 400
    const request = submitTripRequest(draft, 'portal', { alert: 'none' })
    const link = await connectPortalRequestToSpine(request)

    const row = rowFor(link!.trip.id)!
    expect(row.source).toBe('portal')
    expect(row.received_at).toBe(new Date(request.created_at).toISOString())
    expect(row.outcome).toBe('no_quote')
    expect(row.from).toBe('KCAK')
    expect(row.to).toBe('KMDW')
  })

  it('a deleted trip stays in the log, marked Deleted', async () => {
    const trip = awardNow(null)
    expect(rowFor(trip.id)!.outcome).toBe('booked')

    const snapshot = getTrip(trip.id)!
    deleteTrip(trip.id)
    // deleteTrip hands the trip to the log; do the same here without waiting on its import.
    recordTripDiscarded(snapshot, '2026-03-11T10:00:00.000Z')

    expect(getTrip(trip.id)).toBeNull()
    const row = rowFor(trip.id)!
    expect(row.outcome).toBe('deleted')
    expect(row.ended_at).toBe('2026-03-11T10:00:00.000Z')
    expect(row.client).toBe('Acme MRO')
    expect(row.operator).toBe('Sample Air One')
    expect(row.client_price).toBe(11000)
  })
})
