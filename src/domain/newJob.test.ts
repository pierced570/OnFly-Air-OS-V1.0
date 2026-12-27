import { describe, expect, it } from 'vitest'
import { exclusiveDrawerForTrip } from '@/domain/dispatchCenter'
import { parseDims } from '@/domain/dimsParser'
import {
  cargoPieceForFit,
  cargoRowLine,
  emptyCargoRow,
  notesWithCargoRow,
  type CargoRow,
  isRetiredDispatchTool,
  legacyIntakeRedirect,
  newJobHref,
  newJobPrefillFromNotes,
  newJobPrefillFromRequest,
  serviceTypeOfTrip,
} from '@/domain/newJob'
import {
  emptyTripRequestDraft,
  forkliftFromDraft,
  newLeg,
  type TripRequestRecord,
} from '@/domain/tripRequest'

function request(over: Partial<TripRequestRecord> = {}): TripRequestRecord {
  return {
    ...emptyTripRequestDraft(),
    id: 'req-1',
    ref: 12,
    source: 'portal',
    status: 'submitted',
    created_at: '2026-07-01T12:00:00.000Z',
    ready_at: '2026-07-01T12:00:00.000Z',
    lane: 'KCAK→KMDW',
    summary: '1 skid',
    hard_quote_requested_at: null,
    forklift: forkliftFromDraft(emptyTripRequestDraft()),
    ...over,
  }
}

describe('old intake URLs land on the screen that replaced them', () => {
  it('sends every retired screen to New job or its Dispatch drawer', () => {
    expect(legacyIntakeRedirect('/trips/new')).toBe('/dispatch?tool=quick')
    expect(legacyIntakeRedirect('/trips/new', '?request=abc')).toBe(
      '/dispatch?tool=quick&request=abc',
    )
    expect(legacyIntakeRedirect('/quotes/preview')).toBe('/dispatch?tool=quick')
    expect(legacyIntakeRedirect('/desk')).toBe('/dispatch?tool=quick')
    expect(legacyIntakeRedirect('/scratch')).toBe('/dispatch?tool=quick')
    expect(legacyIntakeRedirect('/trips/t-9/offers')).toBe(
      '/dispatch?drawer=offers&focus=t-9',
    )
    expect(legacyIntakeRedirect('/trips/t-9/offers', '?add=1')).toBe(
      '/dispatch?drawer=offers&focus=t-9&add=1',
    )
  })

  it('leaves live screens alone', () => {
    expect(legacyIntakeRedirect('/trips/t-9')).toBeNull()
    expect(legacyIntakeRedirect('/dispatch')).toBeNull()
  })

  it('old Dispatch tools all open New job', () => {
    expect(isRetiredDispatchTool('newtrip')).toBe(true)
    expect(isRetiredDispatchTool('scratchpad')).toBe(true)
    expect(isRetiredDispatchTool('parse')).toBe(true)
    expect(isRetiredDispatchTool('quick')).toBe(false)
    expect(isRetiredDispatchTool(null)).toBe(false)
    expect(newJobHref({ requestId: 'r 1' })).toBe(
      '/dispatch?tool=quick&request=r+1',
    )
  })
})

describe('filling the New job form', () => {
  it('fills a cargo job from a portal request', () => {
    const pre = newJobPrefillFromRequest(
      request({
        client_id: 'c-1',
        client_name: ' Acme Freight ',
        legs: [newLeg({ origin_icao: 'kcak', dest_icao: 'kmdw' })],
        cargo_only: true,
        cargo_notes: '1 skid 48x40x48',
        cargo_weight_lbs: 400,
        hazmat: true,
        po_number: 'PO-9',
      }),
    )
    expect(pre.service_type).toBe('air_cargo')
    expect(pre.client_id).toBe('c-1')
    expect(pre.client_name).toBe('Acme Freight')
    expect(pre.legs).toEqual([
      { origin_icao: 'KCAK', dest_icao: 'KMDW', date: '', pax: 0, pickup_time: '' },
    ])
    expect(pre.notes).toBe('1 skid 48x40x48\n400 lb\nHAZMAT')
    expect(pre.po).toBe('PO-9')
    expect(pre.timing).toBe('asap')
  })

  it('reads a request with passengers as air with people', () => {
    const pre = newJobPrefillFromRequest(
      request({
        cargo_only: false,
        timing: 'scheduled',
        direction: 'round_trip',
        legs: [
          newLeg({
            origin_icao: 'KTEB',
            dest_icao: 'KBOS',
            date: '2026-08-02',
            pickup_time: '09:30',
          }),
        ],
        pax: [
          { name: 'A', weight_lbs: 180, dob: '' },
          { name: 'B', weight_lbs: 170, dob: '' },
        ],
      }),
    )
    expect(pre.service_type).toBe('air_pax')
    expect(pre.timing).toBe('scheduled')
    expect(pre.roundtrip).toBe(true)
    expect(pre.legs[0]).toMatchObject({
      date: '2026-08-02',
      pax: 2,
      pickup_time: '09:30',
    })
  })

  it('fills from parsed call notes', () => {
    const pre = newJobPrefillFromNotes({
      client_id: null,
      client_name: 'Acme MRO',
      timing: 'asap',
      roundtrip: false,
      cargo_only: true,
      pax_count: 0,
      pieces_text: '2 skids',
      hazmat: false,
      notes: 'call Sam on arrival',
      legs: [{ origin_icao: 'KCAK', dest_icao: 'KMDW', date: '2026-07-26', pax: 0 }],
    })
    expect(pre.service_type).toBe('air_cargo')
    expect(pre.client_name).toBe('Acme MRO')
    // ASAP jobs carry no date — the parser's "today" is dropped.
    expect(pre.legs[0]).toMatchObject({ origin_icao: 'KCAK', dest_icao: 'KMDW', date: '' })
    expect(pre.notes).toBe('2 skids\ncall Sam on arrival')
  })
})

describe('service type', () => {
  it('reads the stored service type, falling back for older trips', () => {
    expect(serviceTypeOfTrip({ service_type: 'ground' })).toBe('ground')
    expect(serviceTypeOfTrip({ quick: { service_type: 'air_pax' } })).toBe('air_pax')
    expect(serviceTypeOfTrip({ quick: { cargo_only: false } })).toBe('air_pax')
    expect(serviceTypeOfTrip({ quick: { cargo_only: true } })).toBe('air_cargo')
    expect(serviceTypeOfTrip({ hard_quote: { payload_kind: 'pax' } })).toBe('air_pax')
    expect(serviceTypeOfTrip({})).toBe('air_cargo')
  })
})

describe('where unsent trips sit on Dispatch', () => {
  it('keeps draft, routed and estimated trips in Trip requests', () => {
    for (const state of ['draft', 'routed', 'quoted_estimated'] as const) {
      expect(exclusiveDrawerForTrip({ state, offers: [] })).toBe('requests')
    }
    expect(exclusiveDrawerForTrip({ state: 'quoted_hard', offers: [] })).toBe('quotes')
    expect(exclusiveDrawerForTrip({ state: 'offers_out', offers: [] })).toBe('offers')
    expect(exclusiveDrawerForTrip({ state: 'booked', offers: [] })).toBe('approved')
  })
})

describe('what are we moving — the cargo row', () => {
  const row = (over: Partial<CargoRow> = {}): CargoRow => ({ ...emptyCargoRow(), ...over })
  const skid = row({ length: '48', width: '40', height: '36', weight: '400' })

  it('stays empty until all three sizes are in', () => {
    expect(cargoRowLine(row())).toBe('')
    expect(cargoRowLine(row({ length: '48', width: '40' }))).toBe('')
    expect(notesWithCargoRow('  call the dock first ', row({ length: '48' }))).toBe('call the dock first')
  })

  it('writes a line the dims parser reads back', () => {
    expect(cargoRowLine(skid)).toBe('48x40x36 @ 400ea')
    expect(cargoRowLine(row({ length: '48', width: '40', height: '36' }))).toBe('48x40x36')
    const line = cargoRowLine({ ...skid, keepUpright: true })
    expect(line).toBe('48x40x36 @ 400ea keep upright')
    const back = parseDims(line).pieces
    expect(back).toHaveLength(1)
    expect(back[0]).toMatchObject({ l_in: 48, w_in: 40, h_in: 36, weight_lbs: 400, count: 1 })
  })

  it('puts the cargo line on top of the notes, once', () => {
    expect(notesWithCargoRow('', skid)).toBe('48x40x36 @ 400ea')
    expect(notesWithCargoRow('Dock closes at 5', skid)).toBe('48x40x36 @ 400ea\nDock closes at 5')
    // The notes already give this size — do not say it twice.
    expect(notesWithCargoRow('1 skid 48x40x36 @ 400', skid)).toBe('1 skid 48x40x36 @ 400')
  })

  it('checks the typed row first, then the biggest piece in the notes', () => {
    expect(cargoPieceForFit(skid, '2 skids 60x48x50 @ 900')).toEqual({
      piece: { lengthIn: 48, widthIn: 40, heightIn: 36, weightLb: 400 },
      from: 'row',
      summary: '',
    })
    const fromNotes = cargoPieceForFit(row(), '1 skid 48x40x48 @ 400; keep upright')
    expect(fromNotes.from).toBe('notes')
    expect(fromNotes.piece).toEqual({ lengthIn: 48, widthIn: 40, heightIn: 48, weightLb: 400, keepUpright: true })
    expect(fromNotes.summary).toBe('48 × 40 × 48 in, 400 lb')
    const two = cargoPieceForFit(row(), '2 skids 48x40x48 @ 400')
    expect(two.piece).toMatchObject({ count: 2, weightLb: 400 })
    expect(two.summary).toBe('48 × 40 × 48 in, 800 lb in all, 2 pieces')
    expect(cargoPieceForFit(row(), 'Call the dock at the back gate')).toEqual({
      piece: null,
      from: null,
      summary: '',
    })
  })
})
