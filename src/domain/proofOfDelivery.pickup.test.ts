import { describe, expect, it } from 'vitest'
import {
  buildProofOfDelivery,
  clientPickupViewForTrip,
  clientPodViewForTrip,
  latestPickupProof,
  legRequiresPickupProof,
  legRequiresPod,
  listPickupProofs,
  listProofsOfDelivery,
  mergeProofsOfDelivery,
  normalizeProofsOfDelivery,
  pickupFieldErrors,
  pickupLegId,
  podDocumentFor,
  podLegId,
  stripInlinePodPhotos,
  validatePodDraft,
} from './proofOfDelivery'

const PIXEL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ=='

const pickup = buildProofOfDelivery({
  id: 'pu-1',
  legId: 'leg-1',
  photo: { kind: 'inline', data_url: PIXEL },
  recipientName: 'Sam Reyes',
  recipientPhone: '330 555 0142',
  note: 'Crate by door 2',
  deliveredAt: '2026-12-27T11:05:00+00:00',
  kind: 'pickup',
})

const delivery = buildProofOfDelivery({
  id: 'pod-1',
  legId: 'leg-5',
  photo: { kind: 'inline', data_url: PIXEL },
  recipientName: 'Dana Okafor',
  recipientPhone: '216 555 0100',
  note: 'Dock 4',
  deliveredAt: '2026-12-27T14:32:10+00:00',
})

describe('pickupLegId', () => {
  it('is the truck pickup on a door-to-door trip', () => {
    const legs = [
      { id: 'a', seq: 1, type: 'truck_pickup', one_tap_token: 'pu-1' },
      { id: 'b', seq: 2, type: 'position', one_tap_token: 'ps-1' },
      { id: 'c', seq: 3, type: 'air_leg', one_tap_token: 'al-1' },
      { id: 'd', seq: 4, type: 'offload', one_tap_token: 'of-1' },
      { id: 'e', seq: 5, type: 'truck_delivery', one_tap_token: 'del-1' },
    ]
    expect(pickupLegId(legs)).toBe('a')
    expect(legRequiresPickupProof(legs, 'a')).toBe(true)
    expect(legRequiresPickupProof(legs, 'b')).toBe(false)
    // Pickup and delivery are never the same leg.
    expect(podLegId(legs)).toBe('e')
    expect(legRequiresPod(legs, 'a')).toBe(false)
  })

  it('is the positioning leg on an airport-to-airport trip', () => {
    const legs = [
      { id: 'b', seq: 1, type: 'position', one_tap_token: 'ps-1' },
      { id: 'c', seq: 2, type: 'air_leg', one_tap_token: 'al-1' },
      { id: 'd', seq: 3, type: 'offload', one_tap_token: 'of-1' },
    ]
    expect(pickupLegId(legs)).toBe('b')
    expect(podLegId(legs)).toBe('d')
  })

  it('is null when there is nothing but the delivery leg', () => {
    expect(pickupLegId([{ id: 'd', seq: 1, type: 'offload', one_tap_token: 'of-1' }])).toBeNull()
    expect(pickupLegId([])).toBeNull()
  })
})

describe('pickup hand-over records', () => {
  it('carries the same proof as a delivery: photo, name, phone, time', () => {
    expect(pickup).toMatchObject({
      kind: 'pickup',
      leg_id: 'leg-1',
      recipient_name: 'Sam Reyes',
      recipient_phone: '+13305550142',
      note: 'Crate by door 2',
      delivered_at: '2026-12-27T11:05:00.000Z',
    })
    expect(pickup.photo).toEqual({ kind: 'inline', data_url: PIXEL })
    expect(delivery.kind).toBeUndefined()
  })

  it('never counts as a proof of delivery', () => {
    const trip = { proofs_of_delivery: [pickup], documents: [podDocumentFor(pickup, 1042)] }
    expect(listProofsOfDelivery(trip)).toEqual([])
    expect(clientPodViewForTrip(trip)).toBeNull()
    expect(listPickupProofs(trip).map((p) => p.id)).toEqual(['pu-1'])
  })

  it('sits beside the delivery proof without mixing', () => {
    const trip = { proofs_of_delivery: [pickup, delivery] }
    expect(listProofsOfDelivery(trip).map((p) => p.id)).toEqual(['pod-1'])
    expect(listPickupProofs(trip).map((p) => p.id)).toEqual(['pu-1'])
    expect(latestPickupProof(trip)?.id).toBe('pu-1')
    expect(clientPodViewForTrip(trip)?.recipientName).toBe('Dana Okafor')
  })

  it('shows a client the photo, name and time only', () => {
    const view = clientPickupViewForTrip({ proofs_of_delivery: [pickup, delivery] })
    expect(view).toEqual({
      id: 'pu-1',
      photo: { kind: 'inline', data_url: PIXEL },
      recipientName: 'Sam Reyes',
      deliveredAt: '2026-12-27T11:05:00.000Z',
      legacy: false,
    })
    const json = JSON.stringify(view)
    expect(json).not.toContain('3305550142')
    expect(json).not.toContain('Crate by door 2')
    expect(clientPickupViewForTrip({ proofs_of_delivery: [delivery] })).toBeNull()
  })

  it('keeps its kind through storage and merge', () => {
    const stored = JSON.parse(JSON.stringify([pickup, delivery]))
    const back = normalizeProofsOfDelivery(stored)
    expect(back.map((p) => p.kind)).toEqual(['pickup', undefined])
    const remote = stripInlinePodPhotos(back)
    expect(remote[0].kind).toBe('pickup')
    const merged = mergeProofsOfDelivery(remote, [pickup, delivery])
    expect(merged.find((p) => p.id === 'pu-1')?.kind).toBe('pickup')
    expect(merged.find((p) => p.id === 'pu-1')?.photo).toEqual(pickup.photo)
  })

  it('titles its document as a pickup proof', () => {
    expect(podDocumentFor(pickup, 1042).title).toBe('Pickup proof · Sam Reyes')
    expect(podDocumentFor({ ...pickup, recipient_name: '' }, 1042).title).toBe(
      'Pickup proof · T-1042',
    )
  })
})

describe('pickupFieldErrors', () => {
  it('words the missing fields for the person handing over', () => {
    const checked = validatePodDraft({ hasPhoto: false, recipientName: '', recipientPhone: '' })
    expect(checked.ok).toBe(false)
    const errors = pickupFieldErrors(checked.ok ? {} : checked.errors)
    expect(errors.photo).toBe('Take a photo of the load.')
    expect(errors.recipient_name).toBe('Enter the name of the person handing it over.')
    expect(errors.recipient_phone).toBe('Enter their phone number.')
  })

  it('returns nothing when the draft is complete', () => {
    expect(pickupFieldErrors({})).toEqual({})
  })
})
