import { describe, expect, it } from 'vitest'
import { decodeGroundCarrierPack } from './groundCarriers'
import {
  buildForkliftPack,
  buildGroundCarrierPack,
  forkliftStatusFromFile,
  groundCarrierKey,
  serializeForkliftPack,
  serializeGroundCarrierPack,
  serializeGroundCarrierSeed,
  splitPhoneContact,
  type ImportAirport,
} from './groundImport'

const AIRPORTS: ImportAirport[] = [
  { icao: 'KCAK', iata: 'CAK', city: 'Akron', state: 'OH', lat: 40.916, lon: -81.442 },
  { icao: 'KAKR', iata: 'AKC', city: 'Akron', state: 'OH', lat: 41.037, lon: -81.467 },
  { icao: 'KMDT', iata: 'MDT', city: 'Harrisburg', state: 'PA', lat: 40.193, lon: -76.763 },
  { icao: 'KMLI', iata: 'MLI', city: 'Moline', state: 'IL', lat: 41.448, lon: -90.507 },
  { icao: 'KEKX', iata: 'EKX', city: 'Elizabethtown', state: 'KY', lat: 37.686, lon: -85.925 },
]

const HEAD =
  'carrier,also_known_as,type,phone_confirmed,phone,email,city,state,nearest_airport,miles_away,trucks,drivers,liability_on_file,mc_number,dot_number,hazmat,fmcsa_updated,runs_24_7,has_liftgate,status,notes,good_first_call'

const VANS = [
  HEAD,
  'Akron Vans LLC,Akron Hot Wheels,Sprinter / cargo van,No,(330) 555-0101,dispatch@akronvans.example,Akron,OH,CAK,12,6,7,"$1,000,000",MC111111,2222222,No,2026-03-01,Unknown,Unknown,New,,Yes',
  'Expedited Trucking LLC,,Expedite,No,(216) 555-0102,a@one.example,Cleveland,OH,CAK,48,2,2,"$750,000",MC333333,4444444,Yes,2025-10-02,Unknown,Unknown,New,,',
  'Expedited Trucking LLC,,Expedite,No,(301) 555-0103,www.two.example,Laurel,MD,MDT,74,1,1,"$750,000",FF555555,6666666,No,2025-11-03,Unknown,Unknown,New,,',
].join('\n')

describe('the rest of the country', () => {
  const usVansCsv = [
    'carrier,also_known_as,type,phone,email,city,state,nearest_airport,miles_away,trucks,drivers,liability_on_file,mc_number,dot_number,hazmat,fmcsa_updated,good_first_call,lat,lon',
    'Big Sky Vans LLC,,Small truck,(406) 555-0104,a@sky.example,Moline,IL,MLI,3,2,2,"$300,000",MC777777,8888888,No,2026-05-01,,41.5071,-90.5152',
    'Akron Vans Copy LLC,,Courier,(330) 555-0199,b@copy.example,Akron,OH,CAK,12,1,1,"$300,000",MC111111,2222222,No,2026-03-01,,41,-81',
  ].join('\n')
  const registryCsv = ['dot_number,registered,lat,lon', '2222222,Yes,41.0801,-81.5191', '4444444,No,,', '6666666,Unknown,,'].join('\n')
  const result = buildGroundCarrierPack({ vansCsv: VANS, usVansCsv, registryCsv, airports: AIRPORTS })
  const by = new Map(decodeGroundCarrierPack(result.pack).map((c) => [c.key, c]))

  it('adds the new carriers at their own ZIP code', () => {
    expect(by.get('dot:8888888')).toMatchObject({ name: 'Big Sky Vans LLC', type: 'Small truck', lat: 41.507, lon: -90.515, active: true })
  })

  it('leaves a carrier OnFly already had as it was', () => {
    expect(by.get('dot:2222222')).toMatchObject({ name: 'Akron Vans LLC', phone: '(330) 555-0101', liability: 1000000, goodFirstCall: true })
    expect(by.get('dot:2222222')).toMatchObject({ lat: 41.08, lon: -81.519 })
  })

  it('keeps a carrier that is no longer registered, marked inactive', () => {
    expect(by.get('dot:4444444')?.active).toBe(false)
    expect(by.get('dot:6666666')?.active).toBe(true)
    expect(result.report.notRegistered).toBe(1)
  })
})

describe('buildGroundCarrierPack', () => {
  const result = buildGroundCarrierPack({ vansCsv: VANS, airports: AIRPORTS })
  const carriers = decodeGroundCarrierPack(result.pack)

  it('keys carriers by DOT number so two companies with one name stay apart', () => {
    expect(carriers.map((c) => c.key)).toEqual(['dot:2222222', 'dot:4444444', 'dot:6666666'])
    expect(result.report.sharedNames).toEqual(['expedited trucking llc'])
    expect(result.report.duplicateKeys).toEqual([])
  })

  it('reads the federal columns', () => {
    const c = carriers[0]!
    expect(c).toMatchObject({
      name: 'Akron Vans LLC',
      aka: 'Akron Hot Wheels',
      type: 'Sprinter / cargo van',
      phone: '(330) 555-0101',
      email: 'dispatch@akronvans.example',
      city: 'Akron',
      state: 'OH',
      nearestIcao: 'KCAK',
      milesFromNearest: 12,
      trucks: 6,
      drivers: 7,
      liability: 1_000_000,
      mc: 'MC111111',
      dot: '2222222',
      hazmat: false,
      fmcsaUpdated: '2026-03-01',
      goodFirstCall: true,
      active: true,
    })
    expect(carriers[1]!.hazmat).toBe(true)
    expect(carriers[1]!.goodFirstCall).toBe(false)
  })

  it('places a carrier at its city only when the map agrees with the file', () => {
    // Akron's airports average about 4 miles from CAK; the file says 12 — close enough.
    expect(carriers[0]!.lat).toBeCloseTo(40.977, 2)
    // Cleveland and Laurel are not in this catalogue — measured from their airport only.
    expect(carriers[1]!.lat).toBeNull()
    expect(carriers[2]!.lat).toBeNull()
    expect(result.report.placedByCity).toBe(1)
    expect(result.report.notPlaced).toBe(2)
  })

  it('keeps a website out of the email field', () => {
    expect(carriers[2]!.email).toBe('')
    expect(carriers[2]!.website).toBe('www.two.example')
    expect(result.report.websitesInEmail).toBe(1)
  })

  it('starts with no OnFly answers — the file says Unknown everywhere', () => {
    expect(result.seed).toEqual({})
  })

  it('gives the same bytes when run again on its own output', () => {
    const again = buildGroundCarrierPack({
      vansCsv: VANS,
      airports: AIRPORTS,
      previousPack: result.pack,
      previousSeed: result.seed,
    })
    expect(serializeGroundCarrierPack(again.pack)).toBe(serializeGroundCarrierPack(result.pack))
    expect(serializeGroundCarrierSeed(again.seed)).toBe(serializeGroundCarrierSeed(result.seed))
    expect(JSON.parse(serializeGroundCarrierPack(result.pack))).toEqual(result.pack)
  })

  it('never overwrites what OnFly wrote down', () => {
    const fileSaysYes = VANS.replace(
      'No,2026-03-01,Unknown,Unknown,New,,Yes',
      'No,2026-03-01,Yes,Yes,New,Heard they are slow,Yes',
    )
    const again = buildGroundCarrierPack({
      vansCsv: fileSaysYes,
      airports: AIRPORTS,
      previousSeed: {
        'dot:2222222': { liftgate: 'No', notes: 'Called 3 AM — picked up', ratePerMile: 2.5 },
      },
    })
    expect(again.seed['dot:2222222']).toEqual({
      liftgate: 'No',
      ratePerMile: 2.5,
      answersAtNight: 'Yes',
      notes: 'Called 3 AM — picked up',
    })
  })

  it('keeps a carrier that drops off a later file, marked inactive', () => {
    const shorter = VANS.split('\n').slice(0, 3).join('\n')
    const again = buildGroundCarrierPack({
      vansCsv: shorter,
      airports: AIRPORTS,
      previousPack: result.pack,
    })
    const gone = decodeGroundCarrierPack(again.pack).find((c) => c.key === 'dot:6666666')
    expect(gone?.active).toBe(false)
    expect(gone?.type).toBe('Expedite')
    expect(again.report.inactive).toBe(1)
    expect(again.pack.carriers).toHaveLength(3)
  })

  it('does not approve anyone from a status column', () => {
    const approved = VANS.replace('Unknown,Unknown,New,,Yes', 'Unknown,Unknown,Approved,,Yes')
    const r = buildGroundCarrierPack({ vansCsv: approved, airports: AIRPORTS })
    expect(r.report.statusesIgnored).toBe(1)
    expect(r.seed).toEqual({})
  })
})

describe('groundCarrierKey', () => {
  it('falls back to MC number, then name and state', () => {
    expect(groundCarrierKey({ dot: '', mc: 'MC-12 34', name: 'A' })).toBe('mc:MC1234')
    expect(groundCarrierKey({ name: 'J&J Expediting LLC', state: 'OH' })).toBe('x:j-j-expediting-llc-oh')
  })
})

const FORKLIFTS = [
  'airport,fbo_or_handler,phone,forklift,what_we_found,posted_fee,hours,capacity_lb,fork_length_in,after_hours_operator,confirmed_by_call,confirmed_by,confirmed_on,source',
  'CAK,Avflight Akron-Canton,330-494-6104,"Yes, listed",Lists cargo service and a forklift,,Weekdays 6:00 to 22:00,,,,No,,,Their site',
  'MLI,Quad Cities airport,309-314-1271 (Andrew McVietty),Yes,Clear price list,"$500 up to 5 pallets",24 hours,,,,No,,,Airport price sheet',
  'EKX,Elizabethtown Flying Service,,"Yes, with operator",Will not sign for freight,$250 first 3 pallets,After hours by arrangement,"5,000",48,Line crew,Yes,Dana,2026-12-01,Their site',
  'ZZZ,Nowhere Aviation,,"Ask, likely",Not confirmed,,,,,,No,,,',
].join('\n')

describe('buildForkliftPack', () => {
  const result = buildForkliftPack({ forkliftsCsv: FORKLIFTS, airports: AIRPORTS })
  const byId = new Map(result.pack.rows.map((r) => [r.id, r]))

  it('is Yes (called) only when a call confirmed it', () => {
    expect(forkliftStatusFromFile('Yes', 'No')).toBe('listed')
    expect(forkliftStatusFromFile('Yes, listed', '')).toBe('listed')
    expect(forkliftStatusFromFile('Yes, with operator', 'Yes')).toBe('called')
    expect(forkliftStatusFromFile('Ask, likely', 'Yes')).toBe('ask')
    expect(result.report.byStatus).toEqual({ called: 1, listed: 2, ask: 1 })
  })

  it('files each row under the airport the directory knows', () => {
    expect(byId.get('f:kcak:avflight-akron-canton')).toMatchObject({
      icao: 'KCAK',
      status: 'listed',
      phone: '330-494-6104',
      source: 'Their site',
      said: '',
    })
    expect(byId.get('f:zzz:nowhere-aviation')).toMatchObject({ icao: 'ZZZ', said: 'Ask, likely' })
    expect(result.report.unknownAirports).toEqual(['ZZZ'])
  })

  it('splits a contact name off the phone', () => {
    expect(splitPhoneContact('309-314-1271 (Andrew McVietty)')).toEqual({
      phone: '309-314-1271',
      contact: 'Andrew McVietty',
    })
    expect(splitPhoneContact('(330) 494-6104')).toEqual({ phone: '(330) 494-6104', contact: '' })
    expect(byId.get('f:kmli:quad-cities-airport')).toMatchObject({
      phone: '309-314-1271',
      contact: 'Andrew McVietty',
      fee: '$500 up to 5 pallets',
    })
  })

  it('reads capacity, fork length and who confirmed', () => {
    expect(byId.get('f:kekx:elizabethtown-flying-service')).toMatchObject({
      status: 'called',
      said: 'Yes, with operator',
      capacityLb: 5000,
      forkLengthIn: 48,
      afterHoursOperator: 'Line crew',
      confirmedBy: 'Dana',
      confirmedOn: '2026-12-01',
    })
    expect(result.report.noPhone).toBe(2)
  })

  it('gives the same bytes when run again', () => {
    const again = buildForkliftPack({
      forkliftsCsv: FORKLIFTS,
      airports: AIRPORTS,
      previousPack: result.pack,
    })
    expect(serializeForkliftPack(again.pack)).toBe(serializeForkliftPack(result.pack))
  })
})
