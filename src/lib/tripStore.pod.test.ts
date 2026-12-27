import { describe, expect, it } from 'vitest'
import {
  clientPodViewForTrip,
  listProofsOfDelivery,
  podLegId,
} from '@/domain/proofOfDelivery'
import { buildPortalTrackingView, tripToTrackingInput } from '@/domain/portalTracking'
import {
  completeLegCheckIn,
  createQuickDispatchTrip,
  getTrip,
  getTripByLegToken,
  legTokenRequiresPod,
  mutateTrip,
  upsertTripFromDb,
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

function tokens(tripId: string) {
  const trip = getTrip(tripId)!
  const podId = podLegId(trip.legs)!
  const podLeg = trip.legs.find((l) => l.id === podId)!
  const other = trip.legs.find((l) => l.id !== podId)!
  return { podToken: podLeg.one_tap_token, otherToken: other.one_tap_token, podLeg }
}

describe('completeLegCheckIn — proof of delivery', () => {
  it('keeps non-delivery legs one-tap', () => {
    const trip = bookedTrip()
    const { otherToken } = tokens(trip.id)
    expect(legTokenRequiresPod(otherToken)).toBe(false)
    const r = completeLegCheckIn(otherToken, 'field')
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.leg.status).toBe('done')
      expect(r.pod).toBeNull()
    }
    expect(listProofsOfDelivery(getTrip(trip.id)!)).toHaveLength(0)
  })

  it('blocks the delivery leg without a photo, name and phone', () => {
    const trip = bookedTrip()
    const { podToken } = tokens(trip.id)
    expect(legTokenRequiresPod(podToken)).toBe(true)

    const none = completeLegCheckIn(podToken, 'field')
    expect(none).toMatchObject({ ok: false, reason: 'pod_required' })

    const noPhone = completeLegCheckIn(podToken, 'field', {
      photo: PHOTO,
      recipient_name: 'Dana Okafor',
      recipient_phone: '',
    })
    expect(noPhone.ok).toBe(false)
    if (!noPhone.ok) expect(noPhone.errors?.recipient_phone).toBeTruthy()

    const after = getTripByLegToken(podToken)!
    expect(after.leg.status).not.toBe('done')
    expect(after.trip.state).not.toBe('delivered')
    expect(after.trip.documents.some((d) => d.kind === 'pod')).toBe(false)
  })

  it('records a typed POD and delivers the trip', () => {
    const trip = bookedTrip()
    const { podToken, podLeg } = tokens(trip.id)
    const r = completeLegCheckIn(podToken, 'field', {
      photo: PHOTO,
      recipient_name: '  Dana   Okafor ',
      recipient_phone: '(216) 555-0100',
      note: 'Dock 4',
    })
    expect(r.ok).toBe(true)

    const saved = getTrip(trip.id)!
    expect(saved.state).toBe('delivered')
    const pods = listProofsOfDelivery(saved)
    expect(pods).toHaveLength(1)
    expect(pods[0]).toMatchObject({
      leg_id: podLeg.id,
      photo: PHOTO,
      recipient_name: 'Dana Okafor',
      recipient_phone: '+12165550100',
      note: 'Dock 4',
      captured_by: 'field',
    })
    expect(pods[0].delivered_at).toMatch(/Z$/)

    // Paired document is a pointer, not the old `#pod-` text stub.
    const doc = saved.documents.find((d) => d.kind === 'pod')!
    expect(doc.id).toBe(pods[0].id)
    expect(doc.url.startsWith('#pod-')).toBe(false)

    // The event log never carries the receiver's phone number.
    expect(JSON.stringify(saved.events)).not.toContain('2165550100')
  })

  it('shows the client photo, name and time — never the phone', () => {
    const trip = bookedTrip()
    const { podToken } = tokens(trip.id)
    completeLegCheckIn(podToken, 'field', {
      photo: PHOTO,
      recipient_name: 'Dana Okafor',
      recipient_phone: '2165550100',
      note: 'gate code 4471',
    })
    const saved = getTrip(trip.id)!
    const view = buildPortalTrackingView(tripToTrackingInput(saved))
    expect(view.proofOfDelivery).toEqual(clientPodViewForTrip(saved))
    expect(view.proofOfDelivery?.recipientName).toBe('Dana Okafor')
    expect(view.proofOfDelivery?.photo).toEqual(PHOTO)
    const json = JSON.stringify(view.proofOfDelivery)
    expect(json).not.toContain('2165550100')
    expect(json).not.toContain('4471')
  })

  it('still reads a trip that only has the old stub', () => {
    const trip = bookedTrip()
    mutateTrip(trip.id, (t) => {
      t.documents.push({
        id: 'legacy-doc',
        kind: 'pod',
        title: 'left with receiving',
        at: '2026-10-01T12:00:00.000Z',
        url: `#pod-${t.legs[0].id.slice(0, 8)}`,
      })
    })
    const saved = getTrip(trip.id)!
    const pods = listProofsOfDelivery(saved)
    expect(pods).toHaveLength(1)
    expect(pods[0]).toMatchObject({ legacy: true, note: 'left with receiving', photo: null })
    const view = buildPortalTrackingView(tripToTrackingInput(saved))
    expect(view.proofOfDelivery).toMatchObject({ legacy: true, recipientName: '' })
  })

  it('a DB copy without the photo does not drop the local one', () => {
    const trip = bookedTrip()
    const { podToken } = tokens(trip.id)
    completeLegCheckIn(podToken, 'field', {
      photo: PHOTO,
      recipient_name: 'Dana Okafor',
      recipient_phone: '2165550100',
    })
    const local = getTrip(trip.id)!
    const fromDb = structuredClone(local)
    fromDb.proofs_of_delivery = fromDb.proofs_of_delivery!.map((p) => ({
      ...p,
      photo: null,
    }))
    fromDb.documents = []
    upsertTripFromDb(fromDb)
    const merged = getTrip(trip.id)!
    expect(merged.proofs_of_delivery?.[0].photo).toEqual(PHOTO)
    expect(merged.documents.some((d) => d.kind === 'pod')).toBe(true)
  })
})
