import { beforeEach, describe, expect, it } from 'vitest'
import { getMockSentEmails } from '@/adapters/email'
import { buildDispatchDrawers } from '@/domain/dispatchCenter'
import { emptyTripRequestDraft, newLeg } from '@/domain/tripRequest'
import {
  addDeskOperator,
  candidateFromDeskHit,
  type DeskOperatorHit,
} from '@/lib/deskOperatorSearch'
import {
  awardTripNow,
  isUnsentTrip,
  offerContactProblem,
  openQuotesForTrip,
  requestQuotesForNewJob,
} from '@/lib/newJobFlow'
import { appendOfferToTrip, deskApproveTrip, submitDeskManualQuote } from '@/lib/offerFlow'
import { connectPortalRequestToSpine } from '@/lib/portalRequestConnect'
import { getRequest, listRequests, submitTripRequest } from '@/lib/requestStore'
import {
  __resetTripsForTests,
  createQuickDispatchTrip,
  getTrip,
  listTripsStable,
} from '@/lib/tripStore'

function operator(name: string): DeskOperatorHit {
  return addDeskOperator({
    name,
    base_icao: 'KCAK',
    contact_email: `${name.toLowerCase().replace(/[^a-z]/g, '')}@ops.test`,
  })
}

/** A cargo request as the client portal submits it. */
function portalRequest() {
  const draft = emptyTripRequestDraft()
  draft.email = 'buyer@acme-freight.test'
  draft.client_name = 'Acme Freight'
  draft.legs = [newLeg({ origin_icao: 'KCAK', dest_icao: 'KMDW' })]
  draft.cargo_only = true
  draft.cargo_notes = '1 skid 48x40x48 @ 400'
  draft.cargo_weight_lbs = 400
  return submitTripRequest(draft, 'portal', { alert: 'none' })
}

function drawersNow() {
  return buildDispatchDrawers({
    requests: listRequests(),
    trips: listTripsStable(),
  })
}

describe('newJobFlow — one way in, every path books', () => {
  beforeEach(() => {
    __resetTripsForTests()
    if (typeof localStorage !== 'undefined') localStorage.clear()
  })

  it('a portal request shows on Dispatch as new work and Award now books it', async () => {
    const row = portalRequest()
    const link = await connectPortalRequestToSpine(row)
    expect(link).not.toBeNull()
    const tripId = link!.trip.id
    expect(getTrip(tripId)!.state).toBe('routed')
    expect(isUnsentTrip(getTrip(tripId)!)).toBe(true)

    // The trip sits in Trip requests — not buried in "Quotes to clients".
    const before = drawersNow()
    expect(before.requests.map((c) => c.trip_id)).toContain(tripId)
    expect(before.quotes.map((c) => c.trip_id)).not.toContain(tripId)

    const booked = await awardTripNow(tripId, {
      operator: operator('Lakeshore Air'),
      tail: 'n412la',
      type_name: 'Pilatus PC-12',
      vendor_cost: 5200,
      client_total: 6400,
    })

    expect(booked.state).toBe('booked')
    expect(booked.hard_quote?.client_decision).toBe('accepted')
    expect(booked.hard_quote?.total).toBe(6400)
    const won = booked.offers.find((o) => o.state === 'selected')
    expect(won?.operator_name).toBe('Lakeshore Air')
    expect(won?.tail).toBe('N412LA')
    expect(won?.price_net).toBe(5200)
    // Walked the state machine — never jumped.
    const path = booked.events
      .filter((e) => e.kind === 'state_transition')
      .map((e) => String((e.payload as { to?: string } | undefined)?.to ?? ''))
      .filter(Boolean)
    for (const step of ['quoted_estimated', 'offers_out', 'quoted_hard', 'booked']) {
      expect(path).toContain(step)
    }
    expect(booked.legs.length).toBeGreaterThan(0)

    const after = drawersNow()
    expect(after.approved.map((c) => c.trip_id)).toContain(tripId)
    expect(after.requests.map((c) => c.trip_id)).not.toContain(tripId)
    expect(getRequest(row.id)?.status).toBe('quoted')
  })

  it('a portal request can go Request quotes → operator quote → booked', async () => {
    const row = portalRequest()
    const link = await connectPortalRequestToSpine(row)
    const tripId = link!.trip.id

    const sentBefore = getMockSentEmails().length
    const opened = await openQuotesForTrip(tripId)
    expect(opened.state).toBe('offers_out')
    // Opening sends nothing — the dispatcher chooses who to ask.
    expect(opened.offers).toHaveLength(0)
    expect(getMockSentEmails().length).toBe(sentBefore)
    expect(drawersNow().offers.map((c) => c.trip_id)).toContain(tripId)

    const hit = operator('Great Lakes Charter')
    const offer = await appendOfferToTrip(tripId, candidateFromDeskHit(hit))
    expect(offer.operator_id).toBe(hit.operator_id)
    expect(getTrip(tripId)!.offers).toHaveLength(1)

    await submitDeskManualQuote(tripId, offer.id, {
      type_name: 'King Air 200',
      tail: 'N200GL',
      time_to_position_min: 60,
      live_leg_min: 80,
      price_net: 4800,
      wait_ok: false,
      max_wait_hrs: null,
      fee_scope: 'aircraft_and_fees',
    })
    expect(drawersNow().submitted_quotes.map((c) => c.trip_id)).toContain(tripId)

    const booked = await deskApproveTrip(tripId, offer.id)
    expect(booked.state).toBe('booked')
    expect(booked.offers.find((o) => o.id === offer.id)?.state).toBe('selected')
    expect(drawersNow().approved.map((c) => c.trip_id)).toContain(tripId)
  })

  it('New job → Request quotes lands at offers_out with legs and sends the offers', async () => {
    const a = operator('Alpha Air')
    const b = operator('Bravo Jets')
    const sentBefore = getMockSentEmails().length

    const trip = await requestQuotesForNewJob({
      client_id: 'client-acme',
      client_name: 'Acme Freight',
      service_type: 'air_cargo',
      timing: 'asap',
      roundtrip: false,
      legs: [{ origin_icao: 'kcak', dest_icao: 'kmdw', date: '', pax: 0 }],
      notes: '2 skids',
      po: 'PO-7781',
      operators: [a, b, a],
    })

    expect(trip.state).toBe('offers_out')
    expect(trip.service_type).toBe('air_cargo')
    expect(trip.client_name).toBe('Acme Freight')
    expect(trip.po_number).toBe('PO-7781')
    // One trip offer per operator — the duplicate pick is dropped.
    expect(trip.offers.map((o) => o.operator_name).sort()).toEqual([
      'Alpha Air',
      'Bravo Jets',
    ])
    expect(trip.offers.every((o) => Boolean(o.notified_at))).toBe(true)
    expect(getMockSentEmails().length).toBeGreaterThan(sentBefore)
    // The ETA spine came from the form, so booking has legs to work with.
    expect(trip.eta_chain?.length ?? 0).toBeGreaterThan(0)
    expect(drawersNow().offers.map((c) => c.trip_id)).toContain(trip.id)

    const offer = trip.offers[0]!
    await submitDeskManualQuote(trip.id, offer.id, {
      type_name: 'Pilatus PC-12',
      tail: 'N77AA',
      time_to_position_min: 45,
      live_leg_min: 70,
      price_net: 3900,
      wait_ok: false,
      max_wait_hrs: null,
      fee_scope: 'aircraft_and_fees',
    })
    const booked = await deskApproveTrip(trip.id, offer.id)
    expect(booked.state).toBe('booked')
    expect(booked.legs.length).toBeGreaterThan(0)
  })

  it('refuses to send to an operator with no contact, before any trip exists', async () => {
    const silent = addDeskOperator({ name: 'No Contact Air', base_icao: 'KCAK' })
    expect(offerContactProblem(silent)).toMatch(/add an email/i)
    expect(offerContactProblem({ ...silent, contact_email: 'ops@nocontact.test' })).toBeNull()

    const tripsBefore = listTripsStable().length
    await expect(
      requestQuotesForNewJob({
        client_id: 'client-acme',
        client_name: 'Acme Freight',
        service_type: 'air_cargo',
        timing: 'asap',
        roundtrip: false,
        legs: [{ origin_icao: 'KCAK', dest_icao: 'KMDW', date: '', pax: 0 }],
        notes: '',
        operators: [operator('Has Email Air'), silent],
      }),
    ).rejects.toThrow(/No Contact Air: add an email/)
    expect(listTripsStable().length).toBe(tripsBefore)
  })

  it('New job answering a request takes that request out of the queue', async () => {
    const row = portalRequest()
    expect(drawersNow().requests.map((c) => c.id)).toContain(row.id)

    const trip = await requestQuotesForNewJob({
      client_id: 'client-acme',
      client_name: 'Acme Freight',
      service_type: 'air_cargo',
      timing: 'asap',
      roundtrip: false,
      legs: [{ origin_icao: 'KCAK', dest_icao: 'KMDW', date: '', pax: 0 }],
      notes: '',
      request_id: row.id,
      operators: [operator('Charlie Air')],
    })

    expect(trip.request_id).toBe(row.id)
    expect(getRequest(row.id)?.status).toBe('quoted')
    const d = drawersNow()
    expect(d.requests.map((c) => c.id)).not.toContain(row.id)
    expect(d.offers.map((c) => c.trip_id)).toContain(trip.id)
  })

  it('refuses to award without a real tail or a price', async () => {
    const row = portalRequest()
    const link = await connectPortalRequestToSpine(row)
    const tripId = link!.trip.id
    const base = {
      operator: operator('Delta Air'),
      tail: 'N1DA',
      type_name: 'King Air 200',
      vendor_cost: 4000,
      client_total: 5000,
    }
    await expect(awardTripNow(tripId, { ...base, tail: 'TBD' })).rejects.toThrow(
      /tail/i,
    )
    await expect(
      awardTripNow(tripId, { ...base, client_total: 0 }),
    ).rejects.toThrow(/client price/i)
    // Nothing moved.
    expect(getTrip(tripId)!.state).toBe('routed')
  })

  it('ground jobs are awarded directly: no tail, truck legs, POD at the end', async () => {
    await expect(
      requestQuotesForNewJob({
        client_id: 'client-acme',
        client_name: 'Acme Freight',
        service_type: 'ground',
        timing: 'asap',
        roundtrip: false,
        legs: [{ origin_icao: 'KCAK', dest_icao: 'KMDW', date: '', pax: 0 }],
        notes: '',
        operators: [operator('Echo Trucking')],
      }),
    ).rejects.toThrow(/award now/i)

    const trip = createQuickDispatchTrip({
      client_id: 'client-acme',
      client_name: 'Acme Freight',
      service_type: 'ground',
      po: 'PO-1',
      timing: 'asap',
      roundtrip: false,
      cargo_only: true,
      operator_name: 'Echo Trucking',
      aircraft_type: '',
      tail: '',
      vendor_cost: 900,
      client_price: 1400,
      pay_terms: 'Net 30',
      invoice_email: '',
      cc_emails: [],
      send_invoice: false,
      referred_by: '',
      notes: '',
      legs: [
        {
          origin_icao: 'KCAK',
          dest_icao: 'KMDW',
          date: '',
          pax: 0,
          repo_time: '',
          live_leg_time: '',
        },
      ],
    })

    expect(trip.state).toBe('booked')
    expect(trip.service_type).toBe('ground')
    expect(trip.legs.map((l) => l.type)).toEqual([
      'truck_pickup',
      'ground_stop',
      'truck_delivery',
    ])
    expect(trip.legs.some((l) => l.type === 'air_leg')).toBe(false)
    expect(trip.hard_quote?.total).toBe(1400)
    const card = drawersNow().approved.find((c) => c.trip_id === trip.id)
    expect(card?.chips).toContain('ground')
  })
})
