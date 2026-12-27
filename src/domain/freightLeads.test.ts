import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  cleanDueDate,
  countByStatus,
  emptyTracking,
  filterFreightLeads,
  FREIGHT_LANES,
  FREIGHT_LEAD_RULE,
  joinFreightLeads,
  laneCodes,
  lanePlaces,
  laneSureness,
  mergeTracking,
  normalizeTracking,
  type FreightLeadTracking,
} from '@/domain/freightLeads'
import { buildFreightLeadPack, serializeFreightLeadPack } from '@/domain/freightLeadsImport'
import { freightLaneKey, parseCount, parseKnownName, parseWhoFlewIt, splitAreas } from '@/domain/freightLeadsParse'

const HEADER =
  'priority,from_area,to_area,direct_flights_30d,days_flown,carriers,who_flew_it,likely_shipper,likely_receiver,why,how_sure,ask'

const row = (over: Partial<FreightLeadTracking> & { laneKey: string }): FreightLeadTracking => ({
  ...emptyTracking(over.laneKey),
  ...over,
})

describe('freight lead readers', () => {
  it('splits areas on a spaced slash only', () => {
    expect(splitAreas('GDC Greenville / GSP Greenville/Greer/Spartanburg')).toEqual([
      'GDC Greenville',
      'GSP Greenville/Greer/Spartanburg',
    ])
    expect(freightLaneKey('LRD Laredo / ELP El Paso', 'BMI Bloomington/Normal')).toBe('LRD+ELP>BMI')
    expect(freightLaneKey('Somewhere new', 'MCI Kansas City')).toBe('somewhere-new>MCI')
  })

  it('reads who flew it with the flight counts', () => {
    expect(parseWhoFlewIt('Royal 7; Ameristar DC-9s 2; Air 1st 1; Unknown')).toEqual([
      { name: 'Royal', flights: 7 },
      { name: 'Ameristar DC-9s', flights: 2 },
      { name: 'Air 1st', flights: 1 },
      { name: 'Unknown', flights: null },
    ])
  })

  it('keeps "Not known" as no name, and never turns words into a count', () => {
    expect(parseKnownName('Not known')).toBe('')
    expect(parseKnownName('Nissan, Smyrna TN')).toBe('Nissan, Smyrna TN')
    expect(parseCount('26')).toBe(26)
    expect(parseCount('about 5')).toBeNull()
    expect(parseCount('')).toBeNull()
  })
})

describe('buildFreightLeadPack', () => {
  const csv = [
    HEADER,
    '1,MKG Muskegon,AUO Auburn,6,6,3,Miller 3; Sonrise 2; Priority 1,Howmet,GE Aerospace,Jet engine parts,The shipper is a guess.,Who books it?',
    '2,EVV Evansville,TDF Timberlake,14,4,4,Castle 4,Not known,Not known,,No idea yet,Who books it?',
    '3,,TDF Timberlake,1,1,1,X 1,,,,,',
    '1,MKG Muskegon,AUO Auburn,2,2,1,Miller 2,,,,,',
  ].join('\n')

  it('builds one lane per row with a from and a to', () => {
    const { pack, report } = buildFreightLeadPack(csv)
    expect(report).toMatchObject({ rows: 4, lanes: 3, skipped: ['row 3: no from or to area'], noShipper: 2, noReceiver: 2 })
    expect(pack.lanes.map((l) => l.key)).toEqual(['MKG>AUO', 'EVV>TDF', 'MKG>AUO#2'])
    expect(pack.lanes[0]).toMatchObject({
      priority: 1,
      flights30d: 6,
      daysFlown: 6,
      carrierCount: 3,
      likelyShipper: 'Howmet',
      howSure: 'The shipper is a guess.',
      ask: 'Who books it?',
    })
    expect(pack.lanes[1]).toMatchObject({ likelyShipper: '', likelyReceiver: '', why: '' })
  })

  it('is idempotent: the same file gives the same bytes', () => {
    const a = serializeFreightLeadPack(buildFreightLeadPack(csv).pack)
    expect(serializeFreightLeadPack(buildFreightLeadPack(csv).pack)).toBe(a)
    expect(serializeFreightLeadPack(JSON.parse(a))).toBe(a)
  })
})

describe('committed fixture', () => {
  const root = path.resolve(__dirname, '..', '..')
  const read = (...p: string[]) => readFileSync(path.join(root, ...p), 'utf8')

  it('re-importing the source file changes nothing', () => {
    const packText = read('src', 'fixtures', 'freight_leads.json')
    const { pack, report } = buildFreightLeadPack(read('data', 'freight-leads', 'onfly_leads.csv'))
    expect(serializeFreightLeadPack(pack)).toBe(packText)
    expect(report.lanes).toBe(20)
    expect(report.byPriority).toEqual({ '1': 7, '2': 6, '3': 7 })
    expect(report.skipped).toEqual([])
    expect(report.missingColumns).toEqual([])
    expect(new Set(pack.lanes.map((l) => l.key)).size).toBe(20)
  })

  it('every lane carries the script line and says how sure it is', () => {
    for (const lane of FREIGHT_LANES) {
      expect(lane.ask, lane.key).toBeTruthy()
      expect(lane.howSure, lane.key).toBeTruthy()
    }
    expect(FREIGHT_LEAD_RULE).toContain("without Pierce's say")
  })
})

describe('what staff type is kept apart from the import', () => {
  it('a lead starts as New with nobody on it', () => {
    const rows = joinFreightLeads(FREIGHT_LANES, {})
    expect(rows).toHaveLength(20)
    expect(rows.every((r) => r.tracking.status === 'new' && r.tracking.ownerId === '')).toBe(true)
    expect(countByStatus(rows)).toEqual({ new: 20, working: 0, won: 0, dropped: 0 })
  })

  it('an import never overwrites it: the same lane key picks the tracking back up', () => {
    const tracking = {
      'MKG>AUO': row({ laneKey: 'MKG>AUO', ownerId: 'staff-paige', ownerName: 'Paige Miller', status: 'working', notes: 'Called Howmet' }),
    }
    // A new sheet with different numbers for the same lane.
    const next = buildFreightLeadPack(
      [HEADER, '2,MKG Muskegon,AUO Auburn,40,20,6,Miller 40,Someone else,,,Checked,New question?'].join('\n'),
    ).pack
    const joined = joinFreightLeads(next.lanes, tracking)
    expect(joined[0]!.lane.flights30d).toBe(40)
    expect(joined[0]!.tracking).toMatchObject({ ownerName: 'Paige Miller', status: 'working', notes: 'Called Howmet' })
  })

  it('flags an open lead whose due day has passed (UTC)', () => {
    const now = Date.parse('2026-12-27T08:00:00Z')
    const lanes = FREIGHT_LANES.slice(0, 3)
    const rows = joinFreightLeads(
      lanes,
      {
        [lanes[0]!.key]: row({ laneKey: lanes[0]!.key, dueDate: '2026-12-26', status: 'working' }),
        [lanes[1]!.key]: row({ laneKey: lanes[1]!.key, dueDate: '2026-12-27', status: 'working' }),
        [lanes[2]!.key]: row({ laneKey: lanes[2]!.key, dueDate: '2026-12-01', status: 'won' }),
      },
      now,
    )
    expect(rows.map((r) => r.overdue)).toEqual([true, false, false])
  })

  it('reads a stored or a database row, and drops anything it cannot use', () => {
    expect(
      normalizeTracking({
        lane_key: 'MKG>AUO',
        owner_id: 'staff-ben',
        owner_name: 'Ben Miller',
        next_step: 'Call the plant',
        due_date: '2027-01-05T00:00:00+00:00',
        status: 'working',
        notes: 'n',
        updated_at: '2026-12-27T10:00:00Z',
        updated_by: 'Ben Miller',
      }),
    ).toEqual({
      laneKey: 'MKG>AUO',
      ownerId: 'staff-ben',
      ownerName: 'Ben Miller',
      nextStep: 'Call the plant',
      dueDate: '2027-01-05',
      status: 'working',
      notes: 'n',
      updatedAt: '2026-12-27T10:00:00Z',
      updatedBy: 'Ben Miller',
    })
    expect(normalizeTracking({ laneKey: 'A>B', status: 'bogus', dueDate: 'tomorrow' })).toMatchObject({
      status: 'new',
      dueDate: '',
    })
    expect(normalizeTracking({ status: 'won' })).toBeNull()
    expect(normalizeTracking(null)).toBeNull()
    expect(cleanDueDate('2026-02-31')).toBe('')
    expect(cleanDueDate('2027-01-05')).toBe('2027-01-05')
  })
})

describe('mergeTracking', () => {
  const older = '2026-12-26T10:00:00Z'
  const newer = '2026-12-27T10:00:00Z'

  it('the row edited last wins, whichever side it is on', () => {
    const local = {
      A: row({ laneKey: 'A', notes: 'local new', updatedAt: newer }),
      B: row({ laneKey: 'B', notes: 'local old', updatedAt: older }),
    }
    const remote = [
      row({ laneKey: 'A', notes: 'remote old', updatedAt: older }),
      row({ laneKey: 'B', notes: 'remote new', updatedAt: newer }),
      row({ laneKey: 'C', notes: 'remote only', updatedAt: older }),
    ]
    const { merged, toPush } = mergeTracking(local, remote)
    expect(merged.A!.notes).toBe('local new')
    expect(merged.B!.notes).toBe('remote new')
    expect(merged.C!.notes).toBe('remote only')
    expect(toPush.map((r) => r.laneKey)).toEqual(['A'])
  })

  it('sends up what only this browser has, and nothing that was never edited', () => {
    const local = {
      A: row({ laneKey: 'A', notes: 'offline edit', updatedAt: newer }),
      B: row({ laneKey: 'B' }),
    }
    const { merged, toPush } = mergeTracking(local, [])
    expect(Object.keys(merged)).toEqual(['A', 'B'])
    expect(toPush.map((r) => r.laneKey)).toEqual(['A'])
  })

  it('an empty database never wipes local work', () => {
    const local = { A: row({ laneKey: 'A', status: 'won', updatedAt: older }) }
    expect(mergeTracking(local, []).merged).toEqual(local)
  })
})

describe('the list', () => {
  it('filters by status, owner and words', () => {
    const lanes = FREIGHT_LANES
    const a = lanes[0]!.key
    const b = lanes[1]!.key
    const rows = joinFreightLeads(lanes, {
      [a]: row({ laneKey: a, status: 'working', ownerId: 'staff-paige', ownerName: 'Paige Miller' }),
      [b]: row({ laneKey: b, status: 'dropped' }),
    })
    expect(filterFreightLeads(rows, { status: 'working' }).map((r) => r.lane.key)).toEqual([a])
    expect(filterFreightLeads(rows, { status: 'open' })).toHaveLength(19)
    expect(filterFreightLeads(rows, { ownerId: 'staff-paige' })).toHaveLength(1)
    expect(filterFreightLeads(rows, { ownerId: 'none' })).toHaveLength(19)
    expect(filterFreightLeads(rows, { query: 'rivian' }).map((r) => r.lane.key)).toEqual(['LRD+ELP>BMI'])
    expect(filterFreightLeads(rows, { query: 'sonrise' }).length).toBeGreaterThan(1)
    expect(filterFreightLeads(rows, { status: 'all', query: '' })).toHaveLength(20)
  })

  it('reads how sure a lane is off the sheet words', () => {
    expect(laneSureness({ howSure: 'Both plants are real, checked online. The link between them is a guess.' })).toBe('part')
    expect(laneSureness({ howSure: 'General knowledge, not checked' })).toBe('unchecked')
    expect(laneSureness({ howSure: 'No idea yet' })).toBe('none')
    expect(laneSureness({ howSure: '' })).toBe('none')
  })

  it('shortens a lane to its codes and its places', () => {
    expect(laneCodes('GDC Greenville / GSP Greenville/Greer/Spartanburg')).toBe('GDC / GSP')
    expect(lanePlaces('HKS Jackson / JAN Jackson')).toBe('Jackson')
    expect(lanePlaces('LRD Laredo / ELP El Paso')).toBe('Laredo, El Paso')
  })
})
