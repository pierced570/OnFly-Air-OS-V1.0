/**
 * The two ground rules, checked through the real trip store:
 *  1. A heavy piece needs a loading plan at both ends before a booked job
 *     goes out (booked -> in_progress).
 *  2. Nothing about a ground-only job is emailed to a customer until freight
 *     broker authority is confirmed. A van that is part of an air shipment
 *     shows either way.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getMockSentEmails } from '@/adapters/email'
import { GROUND_HELD_SEND_REASON } from '@/domain/brokerAuthority'
import { isLoadingPlanRequiredError } from '@/domain/loadingPlan'
import type { ServiceType } from '@/domain/newJob'
import {
  __resetBrokerAuthorityForTests,
  setBrokerAuthorityConfirmed,
} from '@/lib/brokerAuthorityStore'
import { buildEtaSheetEmailTemplate } from '@/lib/buildEtaSheetEmail'
import { computeEtaSheetFromBookedTrip } from '@/lib/etaSheet'
import {
  sendBookedEtaSheetToTrackers,
  sendClientTrackingUpdate,
} from '@/lib/etaSheetSender'
import { runOnBookedAutomations } from '@/lib/onBooked'
import {
  __resetTripsForTests,
  createQuickDispatchTrip,
  getTrip,
  safeTransitionTrip,
  sendTripInvoiceEmail,
  setTripLoadingPlan,
  tripLoadingGate,
} from '@/lib/tripStore'

function bookedJob(notes: string, service: ServiceType = 'air_cargo') {
  const ground = service === 'ground'
  return createQuickDispatchTrip({
    client_id: 'client-acme',
    client_name: 'Acme Freight',
    service_type: service,
    po: 'PO-77',
    timing: 'asap',
    roundtrip: false,
    cargo_only: true,
    operator_name: ground ? 'Echo Trucking' : 'Lakeshore Air',
    aircraft_type: ground ? '' : 'Pilatus PC-12',
    tail: ground ? '' : 'N412LA',
    vendor_cost: 900,
    client_price: 1400,
    pay_terms: 'Net 30',
    invoice_email: '',
    cc_emails: [],
    eta_emails: ['tracker@acme-freight.test'],
    send_invoice: false,
    referred_by: '',
    notes,
    legs: [
      {
        origin_icao: 'KCAK',
        dest_icao: 'KMDW',
        date: '',
        pax: 0,
        repo_time: ground ? '' : '0:40',
        live_leg_time: ground ? '' : '1:30',
      },
    ],
  })
}

const FORKLIFT = {
  method: 'fbo_forklift' as const,
  who: 'Line desk',
  phone: '330-555-0100',
  fee: '$75',
  note: '',
}

/**
 * Booking a job files its ledger row a tick later. Let that land while the
 * trip still exists, so the next reset does not pull it out from under it.
 */
async function settle() {
  await import('@/lib/ensureFinancialFromTrip')
  await new Promise((r) => setTimeout(r, 0))
}

function reset() {
  __resetTripsForTests()
  __resetBrokerAuthorityForTests()
  if (typeof localStorage !== 'undefined') localStorage.clear()
}

describe('loading plan — a heavy piece cannot go out without one at both ends', () => {
  beforeEach(reset)
  afterEach(settle)

  it('blocks a 400 lb part with no plan, with a friendly reason', () => {
    const trip = bookedJob('48x40x48 @ 400ea\nHandle with care')
    expect(trip.state).toBe('booked')
    expect(tripLoadingGate(trip).required).toBe(true)

    let caught: unknown = null
    try {
      safeTransitionTrip(trip.id, 'in_progress', 'dispatcher', {
        reason: 'desk_start_live_tracking',
      })
    } catch (e) {
      caught = e
    }
    expect(isLoadingPlanRequiredError(caught)).toBe(true)
    expect((caught as Error).message).toMatch(/400 lb/)
    expect((caught as Error).message).toMatch(/pickup/i)
    expect((caught as Error).message).toMatch(/drop-off/i)
    // Nothing moved.
    expect(getTrip(trip.id)!.state).toBe('booked')
  })

  it('still blocks with a plan at only one end, then goes through with both', () => {
    const trip = bookedJob('48x40x48 @ 400ea')
    setTripLoadingPlan(trip.id, 'pickup', FORKLIFT, 'Pierce')
    expect(() =>
      safeTransitionTrip(trip.id, 'in_progress', 'dispatcher', {}),
    ).toThrow(/drop-off/i)
    expect(getTrip(trip.id)!.state).toBe('booked')

    setTripLoadingPlan(
      trip.id,
      'drop',
      { ...FORKLIFT, method: 'liftgate_truck', who: 'Echo Trucking' },
      'Pierce',
    )
    expect(tripLoadingGate(getTrip(trip.id)!).ok).toBe(true)
    safeTransitionTrip(trip.id, 'in_progress', 'dispatcher', {})

    const after = getTrip(trip.id)!
    expect(after.state).toBe('in_progress')
    expect(after.loading_plans?.pickup?.setBy).toBe('Pierce')
    const set = after.events.filter((e) => e.kind === 'loading_plan_set')
    expect(set).toHaveLength(2)
    // The log says a plan was set and how — never the fee or the phone.
    expect(JSON.stringify(set)).not.toContain('330-555-0100')
    expect(JSON.stringify(set)).not.toContain('$75')
  })

  it('never blocks a 100 lb part', () => {
    const trip = bookedJob('24x18x12 @ 100ea')
    expect(tripLoadingGate(trip).required).toBe(false)
    safeTransitionTrip(trip.id, 'in_progress', 'dispatcher', {})
    expect(getTrip(trip.id)!.state).toBe('in_progress')
  })

  it('a plan needs a method and a name — an empty one is refused', () => {
    const trip = bookedJob('48x40x48 @ 400ea')
    expect(() =>
      setTripLoadingPlan(trip.id, 'pickup', { ...FORKLIFT, who: '  ' }, 'Pierce'),
    ).toThrow(/who/i)
    expect(tripLoadingGate(getTrip(trip.id)!).missing).toEqual(['pickup', 'drop'])
  })

  it('clearing a plan puts the block back', () => {
    const trip = bookedJob('48x40x48 @ 400ea')
    setTripLoadingPlan(trip.id, 'pickup', FORKLIFT, 'Pierce')
    setTripLoadingPlan(trip.id, 'drop', FORKLIFT, 'Pierce')
    setTripLoadingPlan(trip.id, 'drop', null, 'Pierce')
    expect(() =>
      safeTransitionTrip(trip.id, 'in_progress', 'dispatcher', {}),
    ).toThrow(/drop-off/i)
    expect(
      getTrip(trip.id)!.events.some((e) => e.kind === 'loading_plan_cleared'),
    ).toBe(true)
  })

  it('a one-tap report from the field is let through and flagged, not lost', () => {
    const trip = bookedJob('48x40x48 @ 400ea')
    safeTransitionTrip(trip.id, 'in_progress', 'pilot', { via: 'one_tap' })
    const after = getTrip(trip.id)!
    expect(after.state).toBe('in_progress')
    const flag = after.events.find((e) => e.kind === 'loading_plan_missing')
    expect(flag?.payload).toMatchObject({ heaviest_lb: 400, missing: ['pickup', 'drop'] })
  })

  it('cancelling a booked job is never blocked', () => {
    const trip = bookedJob('48x40x48 @ 400ea')
    safeTransitionTrip(trip.id, 'cancelled', 'dispatcher', {})
    expect(getTrip(trip.id)!.state).toBe('cancelled')
  })
})

describe('freight broker authority — ground stays out of customer email while off', () => {
  beforeEach(reset)
  afterEach(settle)

  it('holds the invoice, the itinerary and tracking updates for a ground job', async () => {
    const trip = bookedJob('', 'ground')
    const before = getMockSentEmails().length

    await expect(
      sendTripInvoiceEmail(trip.id, { to: ['buyer@acme-freight.test'] }),
    ).rejects.toThrow(GROUND_HELD_SEND_REASON)
    await expect(
      sendBookedEtaSheetToTrackers({
        trip: getTrip(trip.id)!,
        recipients: ['buyer@acme-freight.test'],
      }),
    ).rejects.toThrow(GROUND_HELD_SEND_REASON)
    await expect(
      sendClientTrackingUpdate({
        tripId: trip.id,
        body: 'Running 20 minutes late',
        recipients: ['buyer@acme-freight.test'],
      }),
    ).rejects.toThrow(GROUND_HELD_SEND_REASON)

    expect(getMockSentEmails().length).toBe(before)
  })

  it('booking a ground job with "send the itinerary" on skips the send and says why', async () => {
    const trip = bookedJob('', 'ground')
    const before = getMockSentEmails().length
    const out = await runOnBookedAutomations(trip.id, { sendEtaEmail: true })
    expect(out.etaSentTo).toEqual([])
    expect(getMockSentEmails().length).toBe(before)
    const skipped = getTrip(trip.id)!.events.find((e) => e.kind === 'eta_sheet_skipped')
    expect(String(skipped?.payload?.reason)).toMatch(/freight broker authority/i)
  })

  it('does not hold an air job', async () => {
    const trip = bookedJob('24x18x12 @ 100ea')
    let message = ''
    try {
      await sendBookedEtaSheetToTrackers({
        trip: getTrip(trip.id)!,
        recipients: ['buyer@acme-freight.test'],
      })
    } catch (e) {
      message = e instanceof Error ? e.message : String(e)
    }
    expect(message).not.toBe(GROUND_HELD_SEND_REASON)
  })

  it('stops holding once authority is confirmed', async () => {
    const trip = bookedJob('', 'ground')
    setBrokerAuthorityConfirmed(true, 'Pierce')
    let message = ''
    try {
      await sendBookedEtaSheetToTrackers({
        trip: getTrip(trip.id)!,
        recipients: ['buyer@acme-freight.test'],
      })
    } catch (e) {
      message = e instanceof Error ? e.message : String(e)
    }
    expect(message).not.toBe(GROUND_HELD_SEND_REASON)
  })

  /** A booked air job with a courier collecting the part first. */
  function airJobWithCourierPickup() {
    const trip = bookedJob('24x18x12 @ 100ea')
    const booked = getTrip(trip.id)!
    const first = booked.eta_chain[0]
    if (!first) throw new Error('booked job has no itinerary chain')
    return {
      ...booked,
      service_pattern: 'D2D' as const,
      eta_chain: [
        {
          ...first,
          type: 'truck_pickup' as const,
          branch: 'truck' as const,
          label: 'Pickup',
          event: 'At Shipper',
          duration_key: undefined,
        },
        ...booked.eta_chain,
      ],
    }
  }

  it('shows the van that is part of an air shipment on a customer itinerary while off', () => {
    const withTruck = airJobWithCourierPickup()
    const sheet = computeEtaSheetFromBookedTrip(withTruck, new Date(), {
      clientFacing: true,
    })
    if (!sheet) throw new Error('no sheet for the booked job')
    const off = buildEtaSheetEmailTemplate({ trip: withTruck, sheet, portalUrl: '/x' })
    expect(off.patternLabel).toMatch(/door/i)
    expect(off.milestones.some((m) => m.label === 'Ground pickup')).toBe(true)
    // The customer still never sees who drives it.
    expect(JSON.stringify(off)).not.toMatch(/Echo Trucking|Lakeshore Air/)

    setBrokerAuthorityConfirmed(true, 'Pierce')
    const on = buildEtaSheetEmailTemplate({ trip: withTruck, sheet, portalUrl: '/x' })
    expect(on.patternLabel).toBe(off.patternLabel)
    expect(on.milestones.map((m) => m.label)).toEqual(off.milestones.map((m) => m.label))
  })

  it('keeps a van with no flight off a customer itinerary while off', () => {
    const air = airJobWithCourierPickup()
    // The same legs with the flight taken out and the job marked ground-only.
    const groundOnly = {
      ...air,
      service_type: 'ground' as const,
      eta_chain: air.eta_chain.filter((l) => l.type !== 'air_leg'),
    }
    const sheet = computeEtaSheetFromBookedTrip(air, new Date(), { clientFacing: true })
    if (!sheet) throw new Error('no sheet for the booked job')
    const off = buildEtaSheetEmailTemplate({ trip: groundOnly, sheet, portalUrl: '/x' })
    expect(off.patternLabel).not.toMatch(/door/i)
    expect(off.milestones.some((m) => m.label === 'Ground pickup')).toBe(false)
    expect(JSON.stringify(off.milestones)).not.toMatch(/courier/i)

    setBrokerAuthorityConfirmed(true, 'Pierce')
    const on = buildEtaSheetEmailTemplate({ trip: groundOnly, sheet, portalUrl: '/x' })
    expect(on.patternLabel).toMatch(/door/i)
    expect(on.milestones.some((m) => m.label === 'Ground pickup')).toBe(true)
  })
})
