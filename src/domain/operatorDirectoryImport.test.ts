import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildOperatorDirectory,
  operatorKeyFor,
  parseCsvRecords,
  serializeDirectoryPack,
  serializeOwnerSeed,
  type AirportCoords,
  type ApprovedSheetRow,
} from '@/domain/operatorDirectoryImport'
import type { DirectoryPack, OwnerSeed } from '@/domain/operatorDirectory'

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

describe('committed fixtures', () => {
  const root = path.resolve(__dirname, '..', '..')
  const read = (...p: string[]) => readFileSync(path.join(root, ...p), 'utf8')

  it('re-importing the source files changes nothing', () => {
    const packText = read('src', 'fixtures', 'operator_directory.json')
    const seedText = read('src', 'fixtures', 'operator_owner_seed.json')
    type CatalogRow = [string, string, string, string, string, number, number, string]
    const airports: Record<string, AirportCoords> = {}
    for (const r of JSON.parse(read('src', 'data', 'airports_catalog.json')) as CatalogRow[]) {
      airports[r[0]] = { lat: r[5], lon: r[6], city: r[2], state: r[3] }
    }
    const result = buildOperatorDirectory({
      operatorsCsv: read('data', 'operator-directory', 'onfly_operators.csv'),
      aircraftCsv: read('data', 'operator-directory', 'onfly_aircraft.csv'),
      approved: JSON.parse(read('data', 'operator-directory', 'approved_network.json')) as ApprovedSheetRow[],
      airports,
      previousPack: JSON.parse(packText) as DirectoryPack,
      previousSeed: JSON.parse(seedText) as OwnerSeed,
    })
    expect(serializeDirectoryPack(result.pack)).toBe(packText)
    expect(serializeOwnerSeed(result.seed)).toBe(seedText)
    expect(result.report.orphanAircraft).toBe(0)
    const how = result.report.approvedMatches.map((m) => m.how)
    expect(how.filter((h) => h === 'certificate')).toHaveLength(48)
    expect(how.filter((h) => h === 'not on the FAA list')).toHaveLength(4)
  })
})
