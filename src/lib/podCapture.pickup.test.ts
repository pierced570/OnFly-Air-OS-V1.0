import { beforeEach, describe, expect, it } from 'vitest'
import {
  clientPickupViewForTrip,
  clientPodViewForTrip,
  listPickupProofs,
  listProofsOfDelivery,
  pickupLegId,
  podLegId,
} from '@/domain/proofOfDelivery'
import { recordPickupProof } from '@/lib/podCapture'
import {
  __resetTripsForTests,
  completeLegCheckIn,
  createQuickDispatchTrip,
  getTrip,
} from '@/lib/tripStore'

const PHOTO = {
  kind: 'inline' as const,
  data_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==',
}

function bookedTrip() {
  return createQuickDispatchTrip({
    client_id: 'c1',
    client_name: 'Acme',
    po: '1001',
    timing: 'asap',
    roundtrip: false,
    cargo_only: true,
    operator_name: 'Sky Cargo',
    aircraft_type: 'Caravan',
    tail: 'NTEST',
    vendor_cost: 4000,
    client_price: 6500,
    pay_terms: 'Net 30',
    invoice_email: 'ap@acme.test',
    cc_emails: [],
    send_invoice: false,
    referred_by: '',
    referral_id: null,
    referral_share_amount: null,
    notes: '',
    legs: [
      {
        origin_icao: 'KGSP',
        dest_icao: 'KCVG',
        date: '',
        pax: 0,
        repo_time: '2h',
        live_leg_time: '1h',
      },
    ],
  })
}

function legTokens(tripId: string) {
  const trip = getTrip(tripId)!
  const pickupId = pickupLegId(trip.legs)!
  const deliveryId = podLegId(trip.legs)!
  return {
    pickupLeg: trip.legs.find((l) => l.id === pickupId)!,
    deliveryLeg: trip.legs.find((l) => l.id === deliveryId)!,
  }
}

describe('recordPickupProof', () => {
  beforeEach(() => {
    __resetTripsForTests()
  })

  it('finds a pickup leg that is not the delivery leg', () => {
    const trip = bookedTrip()
    const { pickupLeg, deliveryLeg } = legTokens(trip.id)
    expect(pickupLeg.id).not.toBe(deliveryLeg.id)
    expect(pickupLeg.one_tap_token).toBeTruthy()
  })

  it('refuses a hand-over with no photo, name or phone', () => {
    const trip = bookedTrip()
    const { pickupLeg } = legTokens(trip.id)
    const r = recordPickupProof(pickupLeg.one_tap_token, {
      photo: PHOTO,
      giver_name: '',
      giver_phone: '555',
    })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toBe('invalid')
      expect(r.errors?.recipient_name).toBeTruthy()
      expect(r.errors?.recipient_phone).toBeTruthy()
    }
    expect(listPickupProofs(getTrip(trip.id)!)).toEqual([])
    expect(recordPickupProof('no-such-token', {
      photo: PHOTO,
      giver_name: 'Sam Reyes',
      giver_phone: '330 555 0142',
    })).toEqual({ ok: false, reason: 'not_found' })
  })

  it('stores photo, name and phone of the person handing over, then checks the leg in', () => {
    const trip = bookedTrip()
    const { pickupLeg } = legTokens(trip.id)
    const r = recordPickupProof(
      pickupLeg.one_tap_token,
      {
        photo: PHOTO,
        giver_name: '  Sam   Reyes ',
        giver_phone: '(330) 555-0142',
        note: 'Crate by door 2',
      },
      'field',
    )
    expect(r.ok).toBe(true)
    const done = completeLegCheckIn(pickupLeg.one_tap_token, 'field')
    expect(done.ok).toBe(true)

    const saved = getTrip(trip.id)!
    const proofs = listPickupProofs(saved)
    expect(proofs).toHaveLength(1)
    expect(proofs[0]).toMatchObject({
      kind: 'pickup',
      leg_id: pickupLeg.id,
      photo: PHOTO,
      recipient_name: 'Sam Reyes',
      recipient_phone: '+13305550142',
      note: 'Crate by door 2',
      captured_by: 'field',
    })
    expect(saved.legs.find((l) => l.id === pickupLeg.id)?.status).toBe('done')

    // A pickup hand-over is not a proof of delivery and does not deliver the trip.
    expect(listProofsOfDelivery(saved)).toEqual([])
    expect(clientPodViewForTrip(saved)).toBeNull()
    expect(saved.state).not.toBe('delivered')

    // Filed with the trip's documents under its own title.
    expect(saved.documents.some((d) => d.title === 'Pickup proof · Sam Reyes')).toBe(true)
  })

  it('keeps the phone number and note off the event log and out of the client view', () => {
    const trip = bookedTrip()
    const { pickupLeg } = legTokens(trip.id)
    recordPickupProof(pickupLeg.one_tap_token, {
      photo: PHOTO,
      giver_name: 'Sam Reyes',
      giver_phone: '330 555 0142',
      note: 'Crate by door 2',
    })
    const saved = getTrip(trip.id)!
    const events = JSON.stringify(saved.events)
    expect(events).toContain('pickup_proof')
    expect(events).not.toContain('3305550142')
    expect(events).not.toContain('Crate by door 2')

    const view = clientPickupViewForTrip(saved)
    expect(view?.recipientName).toBe('Sam Reyes')
    expect(JSON.stringify(view)).not.toContain('3305550142')
    expect(JSON.stringify(view)).not.toContain('Crate by door 2')
  })

  it('still needs the delivery proof at the other end', () => {
    const trip = bookedTrip()
    const { pickupLeg, deliveryLeg } = legTokens(trip.id)
    recordPickupProof(pickupLeg.one_tap_token, {
      photo: PHOTO,
      giver_name: 'Sam Reyes',
      giver_phone: '330 555 0142',
    })
    completeLegCheckIn(pickupLeg.one_tap_token, 'field')

    expect(completeLegCheckIn(deliveryLeg.one_tap_token, 'field')).toMatchObject({
      ok: false,
      reason: 'pod_required',
    })
    const r = completeLegCheckIn(deliveryLeg.one_tap_token, 'field', {
      photo: PHOTO,
      recipient_name: 'Dana Okafor',
      recipient_phone: '(216) 555-0100',
    })
    expect(r.ok).toBe(true)
    const saved = getTrip(trip.id)!
    expect(listProofsOfDelivery(saved).map((p) => p.recipient_name)).toEqual(['Dana Okafor'])
    expect(listPickupProofs(saved).map((p) => p.recipient_name)).toEqual(['Sam Reyes'])
  })
})
