import { describe, expect, it } from 'vitest'
import {
  buildProofOfDelivery,
  clientPodViewForTrip,
  fitWithin,
  formatPodPhone,
  formatPodTimeUtc,
  legRequiresPod,
  listProofsOfDelivery,
  mergeProofsOfDelivery,
  normalizePodPhone,
  normalizeProofsOfDelivery,
  podDocumentFor,
  podFromLegacyDocument,
  podLegId,
  podSummaryLine,
  stripInlinePodPhotos,
  validatePodDraft,
} from './proofOfDelivery'

const PIXEL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ=='

describe('normalizePodPhone', () => {
  it('reads bare 10-digit numbers as US', () => {
    expect(normalizePodPhone('(216) 555-0100')).toBe('+12165550100')
    expect(normalizePodPhone('216.555.0100')).toBe('+12165550100')
    expect(normalizePodPhone('1 216 555 0100')).toBe('+12165550100')
  })

  it('keeps international numbers and drops extensions', () => {
    expect(normalizePodPhone('+44 20 7946 0958')).toBe('+442079460958')
    expect(normalizePodPhone('216-555-0100 x12')).toBe('+12165550100')
  })

  it('rejects numbers that cannot be dialled', () => {
    expect(normalizePodPhone('555-0100')).toBeNull()
    expect(normalizePodPhone('')).toBeNull()
    expect(normalizePodPhone('call the dock')).toBeNull()
    expect(normalizePodPhone('+1')).toBeNull()
  })

  it('formats US numbers for display', () => {
    expect(formatPodPhone('+12165550100')).toBe('(216) 555-0100')
    expect(formatPodPhone('+442079460958')).toBe('+442079460958')
  })
})

describe('validatePodDraft', () => {
  it('requires photo, name and phone', () => {
    const r = validatePodDraft({
      hasPhoto: false,
      recipientName: ' ',
      recipientPhone: '',
    })
    expect(r.ok).toBe(false)
    expect(Object.keys(r.errors).sort()).toEqual([
      'photo',
      'recipient_name',
      'recipient_phone',
    ])
  })

  it('rejects a name with no letters and an incomplete phone', () => {
    const r = validatePodDraft({
      hasPhoto: true,
      recipientName: '42',
      recipientPhone: '555-01',
    })
    expect(r.errors.recipient_name).toBeTruthy()
    expect(r.errors.recipient_phone).toMatch(/incomplete/)
    expect(r.errors.photo).toBeUndefined()
  })

  it('normalises a complete draft', () => {
    const r = validatePodDraft({
      hasPhoto: true,
      recipientName: '  Dana   Okafor ',
      recipientPhone: '216 555 0100',
      note: '  left at   dock 4 ',
    })
    expect(r.ok).toBe(true)
    expect(r.value).toEqual({
      recipient_name: 'Dana Okafor',
      recipient_phone: '+12165550100',
      note: 'left at dock 4',
    })
  })
})

describe('podLegId', () => {
  it('picks the offload leg on an airport-to-airport trip', () => {
    const legs = [
      { id: 'a', seq: 1, type: 'position', one_tap_token: 'pos-1' },
      { id: 'b', seq: 2, type: 'air_leg', one_tap_token: 'air-1' },
      { id: 'c', seq: 3, type: 'offload', one_tap_token: 'del-1' },
    ]
    expect(podLegId(legs)).toBe('c')
    expect(legRequiresPod(legs, 'c')).toBe(true)
    expect(legRequiresPod(legs, 'b')).toBe(false)
  })

  it('picks the door hand-off, not the FBO transfer, when a truck delivers', () => {
    const legs = [
      { id: 'air', seq: 1, type: 'air_leg', one_tap_token: 'air-1' },
      { id: 'xfer', seq: 2, type: 'offload', one_tap_token: 'leg-1' },
      { id: 'drive', seq: 3, type: 'truck_delivery', one_tap_token: 'trk-1' },
      { id: 'unload', seq: 4, type: 'truck_delivery', one_tap_token: 'trk-2' },
    ]
    expect(podLegId(legs)).toBe('unload')
    expect(legRequiresPod(legs, 'xfer')).toBe(false)
  })

  it('falls back to the old del- token and returns null otherwise', () => {
    expect(
      podLegId([
        { id: 'x', seq: 1, type: '', one_tap_token: 'air-1' },
        { id: 'y', seq: 2, type: '', one_tap_token: 'del-9' },
      ]),
    ).toBe('y')
    expect(podLegId([{ id: 'x', seq: 1, type: 'air_leg' }])).toBeNull()
  })
})

describe('legacy stubs', () => {
  it('reads the old #pod- stub without inventing a recipient', () => {
    const pod = podFromLegacyDocument({
      id: 'doc-1',
      kind: 'pod',
      title: 'Signed by M. Reyes at dock',
      at: '2026-11-02T14:05:00.000Z',
      url: '#pod-1a2b3c4d',
    })
    expect(pod).toMatchObject({
      legacy: true,
      leg_id: '1a2b3c4d',
      photo: null,
      recipient_name: '',
      recipient_phone: '',
      note: 'Signed by M. Reyes at dock',
    })
  })

  it('treats the default title as an empty note and ignores other docs', () => {
    expect(
      podFromLegacyDocument({
        id: 'd',
        kind: 'pod',
        title: 'POD · T-1042',
        at: '2026-11-02T14:05:00.000Z',
        url: '#pod-abc',
      })?.note,
    ).toBe('')
    expect(
      podFromLegacyDocument({
        id: 'd',
        kind: 'manifest',
        title: 'Manifest',
        at: '2026-11-02T14:05:00.000Z',
        url: '#pod-abc',
      }),
    ).toBeNull()
  })

  it('does not crash on malformed stored PODs', () => {
    expect(normalizeProofsOfDelivery(null)).toEqual([])
    expect(normalizeProofsOfDelivery('nope')).toEqual([])
    expect(
      normalizeProofsOfDelivery([
        null,
        { id: '', delivered_at: '2026-01-01T00:00:00Z' },
        { id: 'ok', delivered_at: 'not a date' },
        { id: 'p1', delivered_at: '2026-01-01T00:00:00Z', photo: { kind: 'inline', data_url: 'javascript:alert(1)' } },
      ]),
    ).toEqual([
      {
        id: 'p1',
        leg_id: '',
        photo: null,
        recipient_name: '',
        recipient_phone: '',
        note: '',
        delivered_at: '2026-01-01T00:00:00.000Z',
        captured_by: 'field',
      },
    ])
  })
})

describe('typed PODs on a trip', () => {
  const pod = buildProofOfDelivery({
    id: 'pod-1',
    legId: 'leg-3',
    photo: { kind: 'inline', data_url: PIXEL },
    recipientName: 'Dana Okafor',
    recipientPhone: '216 555 0100',
    note: 'Dock 4',
    deliveredAt: '2026-12-27T14:32:10+00:00',
  })

  it('builds a UTC-stamped record', () => {
    expect(pod.delivered_at).toBe('2026-12-27T14:32:10.000Z')
    expect(pod.recipient_phone).toBe('+12165550100')
    expect(formatPodTimeUtc(pod.delivered_at)).toBe('27 Dec 2026 · 14:32Z')
  })

  it('lists typed PODs with legacy stubs and skips the paired document', () => {
    const trip = {
      proofs_of_delivery: [pod],
      documents: [
        podDocumentFor(pod, 1042),
        {
          id: 'old',
          kind: 'pod',
          title: 'POD · T-1042',
          at: '2026-12-01T00:00:00.000Z',
          url: '#pod-aaaa',
        },
      ],
    }
    const all = listProofsOfDelivery(trip)
    expect(all.map((p) => p.id)).toEqual(['old', 'pod-1'])
    expect(all[0].legacy).toBe(true)
  })

  it('never exposes the phone or note to the client view', () => {
    const view = clientPodViewForTrip({ proofs_of_delivery: [pod] })
    expect(view).toEqual({
      id: 'pod-1',
      photo: { kind: 'inline', data_url: PIXEL },
      recipientName: 'Dana Okafor',
      deliveredAt: '2026-12-27T14:32:10.000Z',
      legacy: false,
    })
    expect(JSON.stringify(view)).not.toContain('2165550100')
    expect(JSON.stringify(view)).not.toContain('Dock 4')
  })

  it('keeps the local photo when the DB copy has none', () => {
    const remote = stripInlinePodPhotos([pod])
    expect(remote[0].photo).toBeNull()
    expect(mergeProofsOfDelivery(remote, [pod])[0].photo).toEqual(pod.photo)
    const stored = { ...pod, photo: { kind: 'storage' as const, bucket: 'trip-docs', path: 't/pod/1.jpg' } }
    expect(mergeProofsOfDelivery([stored], [pod])[0].photo).toEqual(stored.photo)
    expect(mergeProofsOfDelivery([], [pod])).toHaveLength(1)
  })

  it('points the document at the storage path only for stored photos', () => {
    expect(podDocumentFor(pod, 7).url).toBe('pod:pod-1')
    expect(podDocumentFor(pod, 7).title).toBe('POD · Dana Okafor')
    expect(
      podDocumentFor(
        { ...pod, photo: { kind: 'storage', bucket: 'trip-docs', path: 'a/b.jpg' } },
        7,
      ).url,
    ).toBe('a/b.jpg')
  })

  it('summarises for staff lists', () => {
    expect(podSummaryLine(pod)).toBe(
      'Received by Dana Okafor · 27 Dec 2026 · 14:32Z · photo on file',
    )
    expect(podSummaryLine(null)).toBe('No POD on file')
  })
})

describe('fitWithin', () => {
  it('scales the long edge down to the cap and keeps aspect', () => {
    expect(fitWithin(4032, 3024, 1280)).toEqual({ width: 1280, height: 960 })
    expect(fitWithin(3024, 4032, 1280)).toEqual({ width: 960, height: 1280 })
  })

  it('never upscales', () => {
    expect(fitWithin(640, 480, 1280)).toEqual({ width: 640, height: 480 })
  })
})
