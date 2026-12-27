import { describe, expect, it } from 'vitest'
import {
  FORKLIFT_STATUS_LABEL,
  airportForkliftSummary,
  applyForkliftEdit,
  forkliftSpecLine,
  forkliftsForAirport,
  normalizeForklift,
  normalizeStaffForklift,
  type AirportForklift,
  type ForkliftFboInput,
} from './airportForklifts'

const row = (over: Partial<AirportForklift> & { id: string; name: string }): AirportForklift => ({
  icao: 'KBFI',
  phone: '',
  contact: '',
  status: 'ask',
  said: '',
  found: '',
  fee: '',
  hours: '',
  capacityLb: null,
  forkLengthIn: null,
  afterHoursOperator: '',
  confirmedBy: '',
  confirmedOn: '',
  source: '',
  ...over,
})

const PACK = [
  row({ id: 'f:kbfi:modern-aviation', name: 'Modern Aviation', status: 'ask' }),
  row({ id: 'f:kbfi:signature-boeing-field', name: 'Signature Boeing Field', status: 'listed', source: 'signatureaviation.com' }),
  row({ id: 'f:kcak:avflight-akron-canton', name: 'Avflight Akron-Canton', icao: 'KCAK', status: 'listed' }),
]

const ctx = { by: 'Pierce', nowIso: '2026-12-27T03:15:00.000Z' }

describe('status labels', () => {
  it('are exactly the three in the rule', () => {
    expect(FORKLIFT_STATUS_LABEL).toEqual({
      called: 'Yes — called',
      listed: 'Listed — their site says so',
      ask: 'Ask',
    })
  })
})

describe('forkliftsForAirport', () => {
  it('lists one airport, listed before ask', () => {
    const rows = forkliftsForAirport({ icao: 'kbfi', pack: PACK, staff: [] })
    expect(rows.map((r) => [r.name, r.status, r.origin])).toEqual([
      ['Signature Boeing Field', 'listed', 'list'],
      ['Modern Aviation', 'ask', 'list'],
    ])
  })

  it('puts a staff correction over the starter row and a called row first', () => {
    const fixed = applyForkliftEdit(PACK[0]!, { status: 'called', capacityLb: 5000, forkLengthIn: 48 }, ctx)
    const rows = forkliftsForAirport({ icao: 'KBFI', pack: PACK, staff: [fixed] })
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      name: 'Modern Aviation',
      status: 'called',
      origin: 'staff',
      capacityLb: 5000,
      confirmedBy: 'Pierce',
      confirmedOn: '2026-12-27',
      updatedBy: 'Pierce',
    })
  })

  it('shows a row staff added and hides one staff removed', () => {
    const added = applyForkliftEdit(row({ id: 's:1', name: 'Clay Lacy' }), { phone: '206-555-0100' }, ctx)
    const removed = { ...applyForkliftEdit(PACK[1]!, {}, ctx), removed: true }
    const rows = forkliftsForAirport({ icao: 'KBFI', pack: PACK, staff: [added, removed] })
    expect(rows.map((r) => r.name)).toEqual(['Clay Lacy', 'Modern Aviation'])
  })

  it('moves a row when staff correct its airport', () => {
    const moved = { ...applyForkliftEdit(PACK[0]!, {}, ctx), icao: 'KRNT' }
    expect(forkliftsForAirport({ icao: 'KBFI', pack: PACK, staff: [moved] }).map((r) => r.name)).toEqual([
      'Signature Boeing Field',
    ])
    expect(forkliftsForAirport({ icao: 'KRNT', pack: PACK, staff: [moved] }).map((r) => r.name)).toEqual([
      'Modern Aviation',
    ])
  })

  it('adds FBO directory rows flagged with a forklift, once', () => {
    const fbo = (over: Partial<ForkliftFboInput>): ForkliftFboInput => ({
      id: 'fbo1',
      name: 'Kenmore Aero',
      airport_icao: 'KBFI',
      phone: '206-555-0199',
      after_hours_phone: '',
      is_24hr: true,
      forklift: true,
      forklift_capacity_lbs: 6000,
      fee_handling: 75,
      last_verified: '2026-11-01',
      ...over,
    })
    const rows = forkliftsForAirport({
      icao: 'KBFI',
      pack: PACK,
      staff: [],
      fbos: [
        fbo({}),
        fbo({ id: 'fbo2', name: 'Signature Boeing Field' }),
        fbo({ id: 'fbo3', name: 'No Lift FBO', forklift: false }),
        fbo({ id: 'fbo4', name: 'Elsewhere', airport_icao: 'KSEA' }),
      ],
    })
    expect(rows.map((r) => [r.name, r.origin])).toEqual([
      ['Kenmore Aero', 'fbo'],
      ['Signature Boeing Field', 'list'],
      ['Modern Aviation', 'list'],
    ])
    expect(rows[0]).toMatchObject({
      id: 'fbo:fbo1',
      status: 'listed',
      capacityLb: 6000,
      hours: '24 hours',
      source: 'FBO directory, checked 2026-11-01',
    })
  })

  it('is empty for an airport nobody has looked at', () => {
    expect(forkliftsForAirport({ icao: 'KXYZ', pack: PACK, staff: [] })).toEqual([])
    expect(airportForkliftSummary([])).toEqual({ status: 'none', line: 'Nobody on file — ask the FBO' })
  })
})

describe('applyForkliftEdit', () => {
  it('stamps who and when on "Yes — called" and clears it when taken back', () => {
    const called = applyForkliftEdit(PACK[1]!, { status: 'called' }, ctx)
    expect(called).toMatchObject({ confirmedBy: 'Pierce', confirmedOn: '2026-12-27' })
    const later = applyForkliftEdit(called, { fee: '$250' }, { by: 'Dana', nowIso: '2026-12-28T09:00:00.000Z' })
    expect(later).toMatchObject({ confirmedBy: 'Pierce', confirmedOn: '2026-12-27', updatedBy: 'Dana', fee: '$250' })
    const back = applyForkliftEdit(later, { status: 'ask' }, ctx)
    expect(back).toMatchObject({ status: 'ask', confirmedBy: '', confirmedOn: '' })
  })
})

describe('normalize', () => {
  it('drops rows with no airport or name and tidies numbers', () => {
    expect(normalizeForklift({ id: 'x', icao: '', name: 'A' })).toBeNull()
    expect(normalizeForklift({ id: 'x', icao: 'kcak', name: ' A ', capacityLb: '5,000', status: 'maybe' })).toMatchObject({
      icao: 'KCAK',
      name: 'A',
      capacityLb: 5000,
      status: 'ask',
    })
    expect(normalizeStaffForklift({ id: 'x', icao: 'KCAK', name: 'A', removed: true, updatedBy: 'P' })).toMatchObject({
      removed: true,
      updatedBy: 'P',
    })
  })
})

describe('lines', () => {
  it('summarize the best answer at an airport', () => {
    const rows = forkliftsForAirport({ icao: 'KBFI', pack: PACK, staff: [] })
    expect(airportForkliftSummary(rows)).toEqual({
      status: 'listed',
      line: 'Listed — their site says so · Signature Boeing Field +1 more',
    })
  })
  it('show capacity and fork length when known', () => {
    expect(forkliftSpecLine({ capacityLb: 5000, forkLengthIn: 48 })).toBe('5,000 lb · 48 in forks')
    expect(forkliftSpecLine({ capacityLb: null, forkLengthIn: null })).toBe('')
  })
})
