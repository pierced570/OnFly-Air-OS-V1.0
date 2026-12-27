import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildOperatorDirectory,
  normalizeTail,
  operatorKeyFor,
  parseCsvRecords,
  parseSpotList,
  serializeDirectoryPack,
  serializeOwnerSeed,
  serializeRoutePack,
  serializeTipPack,
  type AirportCoords,
  type ApprovedSheetRow,
} from '@/domain/operatorDirectoryImport'
import { buildFinderIndex, type DirectoryPack, type OwnerSeed } from '@/domain/operatorDirectory'
import type { TipPack } from '@/domain/operatorIntelPack'

const OPS_HEADER =
  'operator,certificate,we_call_them,part,work_type,default_view,status,carries_mechanics,notes,phone,phone_confirmed,base,base_basis,lat,lon,region,faa_office,flights_30d'
const AC_HEADER = 'tail,aircraft_class,model_as_filed,model,serial,operator,certificate,part,work_type,source,check'

const OPS = `${OPS_HEADER}
"B & F Aviation Inc",2BZA,Sonrise,135,Not sorted,Show,Used before,,"We call them Sonrise.",260-555-0100,No,"Fort Wayne, IN",Checked,41.0,-85.2,Great Lakes,Fort Wayne,12
Acme Jets LLC,ACMA,,135,Likely VIP,Hide,New,,,,,,,,,,,
Big Freight Lines,,,121,Cargo,Show,New,,"Large cargo aircraft.",,,"Ypsilanti, MI",Checked,42.2,-83.5,,,
`
const AC = `${AC_HEADER}
N1AB,Twin piston,CESSNA 310R,Cessna 310,1,"B & F Aviation Inc",2BZA,135,Not sorted,FAA,
N2CD,Light jet,LEAR 35,Learjet 35,2,Acme Jets LLC,ACMA,135,Likely VIP,FAA,
N2CD,Light jet,LEAR 35,Learjet 35,2,"B & F Aviation Inc",2BZA,135,Not sorted,FAA,
N9ZZ,Heavy jet,DC-9-15F,McDonnell Douglas DC-9-15F,3,Big Freight Lines,,121,Cargo,Registry,"Registered to them, not proof it is flying."
`

const APPROVED: ApprovedSheetRow[] = [
  { operator: 'Sonrise Aviation', company_as_listed: 'B & F Aviation', faa_cert: '2BZA', base: 'KFWA', pax: true, cargo: true, ops_24hr: true, callout: '1Hr', usefulness: '9', notes: 'Easy to work with' },
  { operator: 'Hangar Nine', base: 'KZZV', pax: true, cargo: false },
]
const AIRPORTS: Record<string, AirportCoords> = {
  KFWA: { lat: 40.98, lon: -85.19, city: 'Fort Wayne', state: 'IN' },
  KZZV: { lat: 39.94, lon: -81.89, city: 'Zanesville', state: 'OH' },
}

function build(extra?: { previousPack?: DirectoryPack; previousSeed?: OwnerSeed; ops?: string; ac?: string }) {
  return buildOperatorDirectory({
    operatorsCsv: extra?.ops ?? OPS,
    aircraftCsv: extra?.ac ?? AC,
    approved: APPROVED,
    airports: AIRPORTS,
    previousPack: extra?.previousPack ?? null,
    previousSeed: extra?.previousSeed ?? null,
  })
}

describe('parseCsvRecords', () => {
  it('handles quoted commas, doubled quotes and CRLF', () => {
    const rows = parseCsvRecords('a,b\r\n"x, y","say ""hi"""\r\n\r\n1,2\r\n')
    expect(rows).toEqual([
      { a: 'x, y', b: 'say "hi"' },
      { a: '1', b: '2' },
    ])
  })
})

describe('buildOperatorDirectory', () => {
  it('keys operators by certificate, or by name when there is none', () => {
    expect(operatorKeyFor('2bza', 'B & F')).toBe('2BZA')
    expect(operatorKeyFor('', 'Big Freight Lines')).toBe('x:big-freight-lines')
    const { pack } = build()
    expect(pack.operators.map((o) => o[0])).toEqual(['2BZA', 'ACMA', 'x:big-freight-lines', 'x:hangar-nine'])
  })

  it('ties a tail to an operator by certificate + tail, never by tail alone', () => {
    const { pack } = build()
    const n2cd = pack.aircraft.filter((a) => a[0] === 'N2CD').map((a) => a[3])
    expect(n2cd).toEqual(['2BZA', 'ACMA'])
    // No certificate → matched on operator name + tail.
    expect(pack.aircraft.find((a) => a[0] === 'N9ZZ')?.[3]).toBe('x:big-freight-lines')
  })

  it('matches the approved sheet by certificate and keeps unmatched rows as OnFly-only', () => {
    const { report, seed, pack } = build()
    expect(report.approvedMatches).toEqual([
      { approved: 'Sonrise Aviation', matchedTo: 'B & F Aviation Inc', key: '2BZA', how: 'certificate' },
      { approved: 'Hangar Nine', matchedTo: '', key: 'x:hangar-nine', how: 'not on the FAA list' },
    ])
    // The file's own status wins over the sheet's blanket "Approved".
    expect(seed['2BZA']?.status).toBe('Used before')
    expect(seed['2BZA']?.weCallThem).toBe('Sonrise')
    expect(seed['2BZA']?.aliases).toContain('Sonrise Aviation')
    expect(seed['2BZA']?.carriesMechanics).toBe('Yes')
    expect(seed['2BZA']?.hrs24).toBe(true)
    expect(seed['2BZA']?.notes).toBe('We call them Sonrise.\nEasy to work with')
    expect(seed['x:hangar-nine']?.status).toBe('Approved')
    const hangar = pack.operators.find((o) => o[0] === 'x:hangar-nine')!
    expect(hangar[5]).toBe('Zanesville, OH (KZZV)')
    expect(hangar[6]).toBe('OnFly list')
  })

  it('does not move a base that was checked', () => {
    const { pack } = build()
    const bf = pack.operators.find((o) => o[0] === '2BZA')!
    expect(bf[5]).toBe('Fort Wayne, IN')
    expect(bf[6]).toBe('Checked')
  })

  it('gives byte-identical output when the same files are imported again', () => {
    const first = build()
    const second = build({ previousPack: first.pack, previousSeed: first.seed })
    expect(serializeDirectoryPack(second.pack)).toBe(serializeDirectoryPack(first.pack))
    expect(serializeOwnerSeed(second.seed)).toBe(serializeOwnerSeed(first.seed))
  })

  it('marks dropped tails and operators inactive instead of deleting them', () => {
    const first = build()
    const fewerOps = OPS.split('\n').filter((l) => !l.startsWith('Acme')).join('\n')
    const fewerAc = AC.split('\n').filter((l) => !l.includes('ACMA')).join('\n')
    const next = build({ previousPack: first.pack, previousSeed: first.seed, ops: fewerOps, ac: fewerAc })
    const acme = next.pack.operators.find((o) => o[0] === 'ACMA')!
    expect(acme[12]).toBe(0)
    const tail = next.pack.aircraft.find((a) => a[0] === 'N2CD' && a[3] === 'ACMA')!
    expect(tail[5]).toBe(0)
    expect(next.report.inactiveOperators).toBe(1)
    expect(next.report.inactiveAircraft).toBe(1)
    expect(next.pack.operators).toHaveLength(first.pack.operators.length)
  })

  it('never overwrites OnFly statuses, notes or phones on a refresh', () => {
    const first = build()
    const mine: OwnerSeed = {
      ...first.seed,
      '2BZA': { ...first.seed['2BZA'], status: 'Declined', notes: 'Changed by dispatch', phone: '260-555-9999', phoneConfirmed: true },
    }
    const next = build({ previousPack: first.pack, previousSeed: mine })
    expect(next.seed['2BZA']?.status).toBe('Declined')
    expect(next.seed['2BZA']?.notes).toBe('Changed by dispatch')
    expect(next.seed['2BZA']?.phone).toBe('260-555-9999')
    expect(next.seed['2BZA']?.phoneConfirmed).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// The refreshed files: 30-day tracking, where planes sit, routes and tips
// ---------------------------------------------------------------------------

const OPS2_HEADER =
  'operator,certificate,we_call_them,part,work_type,default_view,status,carries_mechanics,notes,phone,phone_confirmed,base,base_basis,lat,lon,region,faa_office,tails_on_file,tails_seen_30d,flights_30d,hours_30d,hours_per_tail_seen,activity_30d,tracked_base,tracked_base_share,tracked_lat,tracked_lon,away_spots,contact'
const AC2_HEADER =
  'tail,aircraft_class,model_as_filed,model,serial,operator,certificate,part,work_type,source,check,on_two_certificates,activity_30d,flights_30d,hours_30d,last_seen,last_airport,sleeps_at,sleeps_share,also_sits_at,repeat_routes'
const ROUTES_HEADER =
  'operator,certificate,we_call_them,status,work_type,airport_a,city_a,airport_b,city_b,nm,flights,days_flown,a_to_b,b_to_a,usual_start_hour_et,weekend_flights,tails,last_flown,pattern'
const TIPS_HEADER =
  'date_added,airport,airport_name,city,state,operator,we_call_them,aircraft,aircraft_class,how_often,tip,phone,source,said_by,confidence,status,certificate,tails,plane_days_of_30,stays'

const OPS2 = `${OPS2_HEADER}
"G T A Air, Inc.",XGNA,GTA,135,Not sorted,Show,Used before,,"Often has a Bonanza at Dulles.",800-217-0950,No,"Addison, TX",Checked,32.969,-96.836,Texas,Dallas,3,2,300,538.8,49.0,Flying a lot,IAD (Dulles),0.37,38.9445,-77.4558,ADS (Dallas) 43 plane-days; CMH (Columbus) 37 plane-days,"Dispatch, dispatch@gtaair.com"
"B & F Aviation Inc",2BZA,Sonrise,135,Not sorted,Show,Used before,,"We call them Sonrise.",260-555-0100,No,"Portland, IN",Checked,40.452,-84.992,Ohio Valley,Indianapolis,2,1,150,260.0,43.3,Flying a lot,PLD (Portland),0.8,40.4508,-84.9901,,
Quiet Air LLC,QUIA,,135,Not sorted,Show,New,,,,,"Tulsa, OK",FAA district only,36.2,-95.9,,,1,0,0,0,,Not seen,,,,,,
Big Freight Lines,,,121,Cargo,Show,New,,"Large cargo aircraft.",800-555-0199,No,"Ypsilanti, MI",Checked,42.2,-83.5,,,1,1,21,38.1,38.1,Steady,ADS (Dallas),0.37,,,,
`
const AC2 = `${AC2_HEADER}
N36673,Twin piston,BEECH 58,Baron,1,"G T A Air, Inc.",XGNA,135,Not sorted,FAA,,No,Flying a lot,60,72.4,2026-12-25,CMH (Columbus),IAD (Dulles),0.52,CMH (Columbus) 31%; HND (Tokyo) 4%,CMH-IAD x9; IAD-PLD x3
N1194A,Single-engine piston,BEECH A36,Single piston,2,"G T A Air, Inc.",XGNA,135,Not sorted,FAA,,No,Light,6,9.5,2026-12-20,ADS (Dallas),ADS (Dallas),0.9,,
Nn716WL,Twin piston,CESSNA 310R,Cessna 310,3,"B & F Aviation Inc",2BZA,135,Not sorted,FAA,,No,Flying a lot,88,120.0,2026-12-26,PLD (Portland),PLD (Portland),0.8,,
N-4827K,Twin piston,CESSNA 404,Cessna 404,4,"B & F Aviation Inc",2BZA,135,Not sorted,FAA,,No,Not seen,0,0,,,,,,
N5QA,Light jet,LEAR 35,Learjet 35,5,Quiet Air LLC,QUIA,135,Not sorted,FAA,,No,Not seen,0,0,,,,,,
N784TW,Heavy jet,DC-9-15F,McDonnell Douglas DC-9-15F,6,Big Freight Lines,,121,Cargo,Registry,"Registered to them, not proof it is flying.",No,Steady,21,38.1,2026-12-21,DCU (Decatur),ADS (Dallas),0.37,YIP (Ypsilanti) 8%,LRD-YIP x3
`
const ROUTES2 = `${ROUTES_HEADER}
"G T A Air, Inc.",XGNA,GTA,Used before,Not sorted,CMH,Columbus,IAD,Dulles,256,22,14,11,11,5,2,"N36673, N6573K",2026-12-24,Contract run (8+ days)
Big Freight Lines,,,New,Cargo,LRD,Laredo,YIP,Ypsilanti,1150,3,3,2,1,22,0,N784TW,2026-12-19,A few times
Nobody Air,ZZZZ,,New,Not sorted,AAA,Lincoln,BBB,Benson,100,3,3,2,1,9,0,N1,2026-12-01,A few times
`
const TIPS2 = `${TIPS_HEADER}
2026-12-26,IAD,Washington Dulles,Dulles,VA,"G T A Air, Inc.",GTA,Bonanza,Single-engine piston,Often,"GTA often has a Bonanza at Dulles. On 8 of 10 lists. Cargo only, 600 lb max, door 44 x 36 in.",800-217-0950,"GTA daily availability email to info@",Pierce,Told and confirmed,Used before,,,,
2026-12-26,CMH,Columbus,Columbus,OH,"G T A Air, Inc.",GTA,Baron,Twin piston,Most of the time,GTA usually has a Baron at Columbus. On 8 of 10 lists.,800-217-0950,"GTA daily availability email to info@",GTA,Told and confirmed,Used before,,,,
2026-12-26,CMH,John Glenn Columbus International Airport,Columbus,OH,"G T A Air, Inc.",GTA,Baron,Twin piston,Most of the time,GTA usually has a Baron at CMH.,800-217-0950,"Flight tracking, Nov 26 to Dec 25, 2026",,Tracked,Used before,XGNA,"N36673, N6573K",19.5,10.0
2026-12-26,PAE,Paine Field,Everett,WA,Lynden Air Cargo,,L-382 Hercules,Big cargo,Seen once,Lynden quoted a Hercules out of Paine Field.,907-249-4114,"Email from Lynden, December 2026",Nick,Told once,Quoted,,,,
`
const AIRPORTS2: Record<string, AirportCoords> = {
  KIAD: { lat: 38.9445, lon: -77.4558, city: 'Dulles', state: 'VA', iata: 'IAD', name: 'Washington Dulles International Airport' },
  KCMH: { lat: 39.998, lon: -82.8919, city: 'Columbus', state: 'OH', iata: 'CMH', name: 'John Glenn Columbus International Airport' },
  KADS: { lat: 32.9686, lon: -96.8364, city: 'Dallas', state: 'TX', iata: 'ADS', name: 'Addison Airport' },
  KPLD: { lat: 40.4508, lon: -84.9901, city: 'Portland', state: 'IN', iata: '', name: 'Portland Municipal Airport' },
  // The same three letters belong to a strip in Costa Rica.
  MRCR: { lat: 9.87, lon: -85.48, city: 'Carrillo', state: 'G', iata: 'PLD', name: 'Playa Samara/Carrillo Airport' },
  KHND: { lat: 35.9728, lon: -115.134, city: 'Las Vegas', state: 'NV', iata: 'HSH', name: 'Henderson Executive Airport' },
  KPAE: { lat: 47.9063, lon: -122.282, city: 'Everett', state: 'WA', iata: 'PAE', name: 'Snohomish County (Paine Field)' },
  KYIP: { lat: 42.2379, lon: -83.5304, city: 'Detroit', state: 'MI', iata: 'YIP', name: 'Ypsilanti Willow Run Airport' },
  KLRD: { lat: 27.5438, lon: -99.4616, city: 'Laredo', state: 'TX', iata: 'LRD', name: 'Laredo International Airport' },
}

function build2(extra?: {
  previousPack?: DirectoryPack
  previousSeed?: OwnerSeed
  previousTips?: TipPack
  ops?: string
  ac?: string
  tips?: string
}) {
  return buildOperatorDirectory({
    operatorsCsv: extra?.ops ?? OPS2,
    aircraftCsv: extra?.ac ?? AC2,
    routesCsv: ROUTES2,
    tipsCsv: extra?.tips ?? TIPS2,
    airports: AIRPORTS2,
    previousPack: extra?.previousPack ?? null,
    previousSeed: extra?.previousSeed ?? null,
    previousTips: extra?.previousTips ?? null,
  })
}

describe('30-day tracking columns', () => {
  it('cleans up odd tail numbers', () => {
    expect(normalizeTail('Nn716WL')).toBe('N716WL')
    expect(normalizeTail('N325CT Exclusive Use')).toBe('N325CT')
    expect(normalizeTail('N-4827K')).toBe('N4827K')
    expect(normalizeTail('n784tw')).toBe('N784TW')
    // A real tail that starts NN is left alone.
    expect(normalizeTail('NN')).toBe('NN')
  })

  it('reads "CODE (Town) rest" lists', () => {
    expect(parseSpotList('OPF (Miami) 18%; HPN (White Plains) 9%')).toEqual([
      { code: 'OPF', name: 'Miami', rest: '18%' },
      { code: 'HPN', name: 'White Plains', rest: '9%' },
    ])
    expect(parseSpotList('STN (London, Essex) 2 plane-days')).toEqual([{ code: 'STN', name: 'London, Essex', rest: '2 plane-days' }])
    expect(parseSpotList('')).toEqual([])
  })

  it('works out the 30 days the tracking covers from the files', () => {
    const { pack } = build2()
    expect(pack.version).toBe(2)
    expect(pack.tracking).toEqual({ from: '2026-11-26', to: '2026-12-26', source: 'adsb.lol' })
  })

  it('carries activity, tracked base and away spots on the operator row', () => {
    const { pack } = build2()
    const gta = pack.operators.find((o) => o[0] === 'XGNA')!
    expect(gta.slice(13)).toEqual([538.8, 2, 3, 'IAD', 37, 'ADS:43;CMH:37'])
    // The base on the FAA-based file is kept beside the tracked one.
    expect(gta[5]).toBe('Addison, TX')
    // Never seen → nothing appended.
    expect(pack.operators.find((o) => o[0] === 'QUIA')).toHaveLength(13)
  })

  it('carries where each tail sleeps, also sits and what it repeats', () => {
    const { pack } = build2()
    const baron = pack.aircraft.find((a) => a[0] === 'N36673')!
    expect(baron.slice(6)).toEqual([3, 60, 72.4, 29, 'CMH', 'IAD', 52, 'CMH:31;HND:4', 'CMH-IAD x9; IAD-PLD x3'])
    // Trailing blanks are dropped; "not seen" tails keep the short row.
    expect(pack.aircraft.find((a) => a[0] === 'N1194A')).toEqual(['N1194A', 0, 'Single piston', 'XGNA', '', 1, 1, 6, 9.5, 24, 'ADS', 'ADS', 90])
    expect(pack.aircraft.find((a) => a[0] === 'N4827K')).toHaveLength(6)
    expect(pack.aircraft.find((a) => a[0] === 'N716WL')?.[3]).toBe('2BZA')
  })

  it('places tracked spots by the file coordinates, then by code and town', () => {
    const { pack, report } = build2()
    // PLD is Portland, Indiana — not the strip in Costa Rica that shares the code.
    expect(pack.spots?.PLD).toEqual(['Portland', 40.4508, -84.9901, 'KPLD', 'IN'])
    expect(pack.spots?.IAD).toEqual(['Dulles', 38.9445, -77.4558, 'KIAD', 'VA'])
    expect(pack.spots?.CMH?.[3]).toBe('KCMH')
    // Detroit's Willow Run: the town differs but the airport name matches.
    expect(pack.spots?.YIP?.[3]).toBe('KYIP')
    // "HND (Tokyo)" is not Henderson, Nevada, and DCU is not in the catalog:
    // both stay on the list without a place rather than a wrong one.
    expect(pack.spots?.HND).toEqual(['Tokyo', null, null, '', ''])
    expect(pack.spots?.DCU).toEqual(['Decatur', null, null, '', ''])
    expect(report.spotsUnplaced).toEqual(['AAA', 'BBB', 'DCU', 'HND'].filter((c) => pack.spots?.[c]))
  })

  it('ties routes to operators by certificate, or by name for carriers without one', () => {
    const { routes, report } = build2()
    expect(routes.routes).toEqual([
      ['x:big-freight-lines', 'LRD', 'YIP', 1150, 3, 3, 2, 1, 22, 0, 'N784TW', 23, 0],
      ['XGNA', 'CMH', 'IAD', 256, 22, 14, 11, 11, 5, 2, 'N36673,N6573K', 28, 2],
    ])
    expect(report.orphanRoutes).toBe(1)
  })

  it('keeps a told tip and a tracked tip about the same plane apart', () => {
    const { tips, report } = build2()
    expect(tips.tips).toHaveLength(4)
    const cmh = tips.tips.filter((t) => t[0] === 'CMH')
    expect(cmh.map((t) => t[10]).sort()).toEqual([0, 2])
    // Tracked tips are worded from their fields; told tips keep their words.
    expect(cmh.find((t) => t[10] === 0)?.[6]).toBe('')
    expect(cmh.find((t) => t[10] === 0)?.[11]).toBe('N36673,N6573K')
    expect(cmh.find((t) => t[10] === 2)?.[6]).toBe('GTA usually has a Baron at Columbus. On 8 of 10 lists.')
    // GTA's told tips have no certificate in the file: matched by name.
    expect(tips.tips.find((t) => t[3] === 'Bonanza')?.[1]).toBe('XGNA')
    // An operator that is not in the directory keeps its name and phone.
    const lynden = tips.tips.find((t) => t[0] === 'PAE')!
    expect(lynden.slice(1, 3)).toEqual(['', 'Lynden Air Cargo'])
    expect(lynden[7]).toBe('907-249-4114')
    expect(lynden[4]).toBe(-1)
    expect(report.tipOperatorsUnmatched).toEqual(['Lynden Air Cargo'])
  })

  it('gives byte-identical packs when the same files are imported again', () => {
    const first = build2()
    const second = build2({ previousPack: first.pack, previousSeed: first.seed, previousTips: first.tips })
    expect(serializeDirectoryPack(second.pack)).toBe(serializeDirectoryPack(first.pack))
    expect(serializeOwnerSeed(second.seed)).toBe(serializeOwnerSeed(first.seed))
    expect(serializeRoutePack(second.routes)).toBe(serializeRoutePack(first.routes))
    expect(serializeTipPack(second.tips)).toBe(serializeTipPack(first.tips))
    expect(second.report.tipsCarried).toBe(0)
  })

  it('marks a tail missing from the new file inactive and drops its old tracking', () => {
    const first = build2()
    const fewer = AC2.split('\n').filter((l) => !l.startsWith('N36673')).join('\n')
    const next = build2({ previousPack: first.pack, previousSeed: first.seed, ac: fewer })
    expect(next.pack.aircraft.find((a) => a[0] === 'N36673')).toEqual(['N36673', 1, 'Baron', 'XGNA', '', 0])
    expect(next.report.inactiveAircraft).toBe(1)
    // The places it was seen at are kept so old tips still have somewhere to point.
    expect(next.pack.spots?.HND).toBeDefined()
  })

  it('never deletes a tip that drops out of the file', () => {
    const first = build2()
    const fewer = TIPS2.split('\n').filter((l) => !l.includes('Lynden')).join('\n')
    const next = build2({ previousPack: first.pack, previousSeed: first.seed, previousTips: first.tips, tips: fewer })
    expect(next.tips.tips).toHaveLength(4)
    expect(next.report.tipsCarried).toBe(1)
    expect(next.tips.tips.find((t) => t[0] === 'PAE')?.[2]).toBe('Lynden Air Cargo')
    expect(next.tips.sources[next.tips.tips.find((t) => t[0] === 'PAE')![8]]).toBe('Email from Lynden, December 2026')
  })

  it('fills the new contact field but reports, never applies, a changed phone or note', () => {
    const first = build2()
    expect(first.seed.XGNA?.contact).toBe('Dispatch, dispatch@gtaair.com')
    expect(first.report.ownerConflicts).toEqual([])
    const mine: OwnerSeed = {
      ...first.seed,
      'x:big-freight-lines': { ...first.seed['x:big-freight-lines'], phone: '972-555-0111', notes: 'We used their Falcons.' },
      XGNA: { ...first.seed.XGNA, phone: '(800) 217-0950' },
    }
    const next = build2({ previousPack: first.pack, previousSeed: mine })
    expect(next.seed['x:big-freight-lines']?.phone).toBe('972-555-0111')
    expect(next.seed['x:big-freight-lines']?.notes).toBe('We used their Falcons.')
    // Same number written another way is not a difference.
    expect(next.report.ownerConflicts).toEqual([
      { key: 'x:big-freight-lines', operator: 'Big Freight Lines', field: 'phone', onFile: '972-555-0111', inFile: '800-555-0199' },
      { key: 'x:big-freight-lines', operator: 'Big Freight Lines', field: 'notes', onFile: 'We used their Falcons.', inFile: 'Large cargo aircraft.' },
    ])
  })

  it('joins into the finder index: tracked base shown, listed base kept', () => {
    const { pack, seed } = build2()
    const index = buildFinderIndex(pack, seed)
    const gta = index.byKey.get('XGNA')!
    expect(gta.base).toBe('Dulles, VA (IAD)')
    expect(gta.baseBasis).toBe('Flight tracking')
    expect(gta.baseConfirmed).toBe(true)
    expect(gta.listedBase).toBe('Addison, TX')
    expect(gta.baseDisagrees).toBe(true)
    expect(gta.trackedShare).toBe(37)
    expect(gta.activity).toBe('Flying a lot')
    expect(gta.hours30d).toBe(538.8)
    expect(gta.contact).toBe('Dispatch, dispatch@gtaair.com')
    expect(gta.spots.map((s) => s.spot.code)).toEqual(['IAD', 'ADS', 'CMH', 'HND'])
    expect(gta.spots[0]).toMatchObject({ tracked: true, planeDays: null })
    expect(gta.spots[0]!.sleeps.map((a) => a.tail)).toEqual(['N36673'])
    expect(gta.spots[1]).toMatchObject({ tracked: false, planeDays: 43 })
    const baron = gta.aircraft.find((a) => a.tail === 'N36673')!
    expect(baron).toMatchObject({ activity: 'Flying a lot', lastSeen: '2026-12-25', lastAirport: 'CMH', sleepsAt: 'IAD', sleepsShare: 52 })
    expect(baron.alsoSits).toEqual([{ code: 'CMH', pct: 31 }, { code: 'HND', pct: 4 }])

    // Tracked and listed bases that agree: no "disagrees" flag.
    const bf = index.byKey.get('2BZA')!
    expect(bf.base).toBe('Portland, IN (PLD)')
    expect(bf.baseDisagrees).toBe(false)
    // Not tracked: the listed base stands, and a district guess is not confirmed.
    const quiet = index.byKey.get('QUIA')!
    expect(quiet).toMatchObject({ base: 'Tulsa, OK', baseBasis: 'FAA district only', baseConfirmed: false, activity: 'Not seen', trackedCode: '' })
    expect(quiet.aircraft[0]).toMatchObject({ activity: 'Not seen', lastSeen: '', sleepsAt: '' })
    // A tracked base the catalog cannot place falls back to the listed base for distance.
    const freight = index.byKey.get('x:big-freight-lines')!
    expect(freight.trackedCode).toBe('ADS')
    expect(index.spots.get('IAD')).toMatchObject({ icao: 'KIAD', label: 'Dulles, VA (IAD)' })
    expect(index.tracking?.to).toBe('2026-12-26')
  })
})

describe('committed fixtures', () => {
  const root = path.resolve(__dirname, '..', '..')
  const read = (...p: string[]) => readFileSync(path.join(root, ...p), 'utf8')

  it('re-importing the source files changes nothing', () => {
    const packText = read('src', 'fixtures', 'operator_directory.json')
    const seedText = read('src', 'fixtures', 'operator_owner_seed.json')
    const routesText = read('src', 'fixtures', 'operator_routes.json')
    const tipsText = read('src', 'fixtures', 'operator_tips.json')
    type CatalogRow = [string, string, string, string, string, number, number, string]
    const airports: Record<string, AirportCoords> = {}
    for (const r of JSON.parse(read('src', 'data', 'airports_catalog.json')) as CatalogRow[]) {
      airports[r[0]] = { lat: r[5], lon: r[6], city: r[2], state: r[3], iata: r[4], name: r[1] }
    }
    const result = buildOperatorDirectory({
      operatorsCsv: read('data', 'operator-directory', 'onfly_operators.csv'),
      aircraftCsv: read('data', 'operator-directory', 'onfly_aircraft.csv'),
      routesCsv: read('data', 'operator-directory', 'onfly_routes_30d.csv'),
      tipsCsv: read('data', 'operator-directory', 'onfly_tips.csv'),
      approved: JSON.parse(read('data', 'operator-directory', 'approved_network.json')) as ApprovedSheetRow[],
      airports,
      previousPack: JSON.parse(packText) as DirectoryPack,
      previousSeed: JSON.parse(seedText) as OwnerSeed,
      previousTips: JSON.parse(tipsText) as TipPack,
    })
    expect(serializeDirectoryPack(result.pack)).toBe(packText)
    expect(serializeOwnerSeed(result.seed)).toBe(seedText)
    expect(serializeRoutePack(result.routes)).toBe(routesText)
    expect(serializeTipPack(result.tips)).toBe(tipsText)
    expect(result.report.orphanAircraft).toBe(0)
    expect(result.report.orphanRoutes).toBe(0)
    expect(result.report.inactiveAircraft).toBe(0)
    expect(result.report.tipsCarried).toBe(0)
    expect(result.report.tipOperatorsUnmatched).toEqual(['Lynden Air Cargo'])
    const how = result.report.approvedMatches.map((m) => m.how)
    expect(how.filter((h) => h === 'certificate')).toHaveLength(48)
    expect(how.filter((h) => h === 'not on the FAA list')).toHaveLength(4)
  })

  it('holds every row of the new files', () => {
    const pack = JSON.parse(read('src', 'fixtures', 'operator_directory.json')) as DirectoryPack
    const routes = JSON.parse(read('src', 'fixtures', 'operator_routes.json')) as { routes: unknown[] }
    const tips = JSON.parse(read('src', 'fixtures', 'operator_tips.json')) as TipPack
    expect(pack.aircraft).toHaveLength(8747)
    expect(pack.operators).toHaveLength(1397)
    expect(routes.routes).toHaveLength(3554)
    expect(tips.tips).toHaveLength(1127)
    expect(pack.tracking).toEqual({ from: '2026-11-26', to: '2026-12-26', source: 'adsb.lol' })
    // Every spot a row points at is described.
    const spots = pack.spots ?? {}
    for (const a of pack.aircraft) {
      for (const code of [a[10], a[11]]) if (code) expect(spots[code], code).toBeDefined()
    }
    for (const t of tips.tips) expect(spots[t[0]], t[0]).toBeDefined()
  })
})
