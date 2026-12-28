import { describe, expect, it } from 'vitest'
import { buildMapCompanies, filterMapCompanies, fleetMapLine, leftOffLine, tallyFleetMap } from '@/domain/fleetMap'
import type { PlaceLookup } from '@/domain/finderPlaces'
import { FILTER_CLASSES, buildFinderIndex, type AircraftClass, type DirectoryPack } from '@/domain/operatorDirectory'
import { buildMapDots, placeLiveDots } from '@/domain/operatorFinder'
import type { OurMatch } from '@/domain/ourOperators'

const NOW = Date.parse('2026-12-28T12:00:00Z')

const pack: DirectoryPack = {
  version: 1,
  operators: [
    ['AAAA', 'Alpha Test Air', '135', 'Cargo', 0, 'Akron, OH', 'Checked', 40.9, -81.4, '', '', null, 1],
    ['BBBB', 'Bravo Test Jets', '135', 'Not sorted', 0, 'Akron, OH', 'Checked', 40.9, -81.4, '', '', null, 1],
    ['CCCC', 'Charlie Test VIP', '135', 'Likely VIP', 1, 'Dallas, TX', 'Checked', 32.8, -96.8, '', '', null, 1],
    ['DDDD', 'Delta Test Declined', '135', 'Cargo', 0, 'Miami, FL', 'Checked', 25.8, -80.3, '', '', null, 1],
    ['EEEE', 'Echo Test Nowhere', '135', 'Cargo', 0, '', '', null, null, '', '', null, 1],
    ['FFFF', 'Foxtrot Test Empty', '135', 'Cargo', 0, 'Reno, NV', 'Checked', 39.5, -119.8, '', '', null, 1],
    ['GGGG', 'Gone Test Air', '135', 'Cargo', 0, 'Reno, NV', 'Checked', 39.5, -119.8, '', '', null, 0],
  ],
  aircraft: [
    ['N1AA', 1, 'Twin', 'AAAA', '', 1],
    ['N2AA', 3, 'Turboprop', 'AAAA', '', 1],
    ['N1BB', 4, 'Light jet', 'BBBB', '', 1],
    // The same tail on two certificates.
    ['N1AA', 1, 'Twin', 'BBBB', '', 1],
    ['N1CC', 6, 'Heavy jet', 'CCCC', '', 1],
    ['N1DD', 1, 'Twin', 'DDDD', '', 1],
    ['N1EE', 1, 'Twin', 'EEEE', '', 1],
  ],
}
const index = buildFinderIndex(pack, {
  BBBB: { status: 'Approved', weCallThem: 'Bravo', phone: '330-555-0101' },
  DDDD: { status: 'Declined' },
})
const all = new Set<AircraftClass>(FILTER_CLASSES)

describe('companies on the fleet map', () => {
  const companies = buildMapCompanies(index)

  it('puts each company at its base and leaves off declined, hidden and unplaced ones', () => {
    expect(companies.map((c) => c.key)).toEqual(['BBBB', 'AAAA', 'FFFF'])
    expect(companies[0]).toMatchObject({
      name: 'Bravo',
      certificateName: 'Bravo Test Jets',
      known: true,
      status: 'Approved',
      phone: '330-555-0101',
      lat: 40.9,
      lon: -81.4,
      aircraft: 2,
    })
  })

  it('two at one airport are fanned out, the one we use in the middle', () => {
    expect([companies[1]!.lat, companies[1]!.lon]).not.toEqual([40.9, -81.4])
  })

  it('Show hidden adds the likely VIP ones, never the declined ones', () => {
    const keys = buildMapCompanies(index, { showHidden: true }).map((c) => c.key)
    expect(keys).toContain('CCCC')
    expect(keys).not.toContain('DDDD')
  })

  it("our own call list's number wins over the one on file", () => {
    const rows = buildMapCompanies(index, { listPhones: new Map([['BBBB', { phone: '330-555-0199' }]]) })
    expect(rows.find((c) => c.key === 'BBBB')?.phone).toBe('330-555-0199')
  })

  it('adds an operator that is only on our own list, when its base can be placed', () => {
    const our = { id: 'o1', name: 'Our Test Air', baseIcao: 'KCAK', certificate: '', onboardingStatus: '', oldApp: null }
    const apart: OurMatch[] = [
      { kind: 'none', our },
      { kind: 'none', our: { ...our, id: 'o2', baseIcao: '' } },
    ]
    const places: PlaceLookup = (code) =>
      code === 'KCAK' ? { code: 'CAK', icao: 'KCAK', name: 'Akron', state: 'OH', label: 'Akron, OH (CAK)', lat: 40.916, lon: -81.442 } : null
    const rows = buildMapCompanies(index, { apart, places }).filter((c) => c.ourId)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ key: 'our:o1', known: true, base: 'Akron, OH (CAK)' })
  })

  it('filters by who we use and by class', () => {
    expect(filterMapCompanies(companies, 'used', all).map((c) => c.key)).toEqual(['BBBB'])
    expect(filterMapCompanies(companies, 'all', all)).toHaveLength(3)
    expect(filterMapCompanies(companies, 'all', new Set(['Light jet'])).map((c) => c.key)).toEqual(['BBBB'])
    expect(filterMapCompanies(companies, 'all', new Set())).toEqual([])
  })
})

describe('the count line', () => {
  const companies = buildMapCompanies(index)
  const dots = placeLiveDots(
    buildMapDots(index),
    [
      {
        tail: 'N1AA',
        operatorKey: 'AAAA',
        lat: 41,
        lon: -82,
        altFt: 0,
        gsKt: 0,
        trackDeg: null,
        phase: 'on_ground',
        seenAt: '2026-12-28T10:00:00Z',
        landedAt: null,
        landingInferred: false,
      },
    ],
    NOW,
  )
  const tally = tallyFleetMap(index, companies, dots, false)

  it('counts a tail on two certificates once, and every company that is left off', () => {
    expect(tally).toEqual({
      companies: 3,
      ourOnly: 0,
      aircraft: 3,
      seen: 1,
      totalCompanies: 6,
      totalAircraft: 6,
      leftOff: { hidden: 1, declined: 1, noBase: 1 },
    })
    // Shown and left off always add up to what is on file.
    expect(tally.companies + tally.leftOff.hidden + tally.leftOff.declined + tally.leftOff.noBase).toBe(tally.totalCompanies)
  })

  it('says it in plain words and never says available', () => {
    expect(fleetMapLine(tally)).toBe(
      "Showing 3 companies and 3 aircraft, out of the 6 companies and 6 aircraft on the FAA charter list. Last known position for 1; the other 2 sit at their company's base.",
    )
    expect(fleetMapLine({ ...tally, seen: 0 })).toContain('None seen in the last 24 hours')
    expect(fleetMapLine({ ...tally, ourOnly: 2 })).toContain('3 companies (2 only on our own list)')
    expect(fleetMapLine({ ...tally, companies: 0, aircraft: 0, seen: 0 })).toMatch(/list\.$/)
    expect(leftOffLine(tally.leftOff)).toBe(
      'Companies left off: 1 likely VIP only (tick Show hidden to add them), 1 declined, 1 with no base on file.',
    )
    expect(leftOffLine({ hidden: 0, declined: 0, noBase: 0 })).toBe('')
    expect(fleetMapLine(tally) + leftOffLine(tally.leftOff)).not.toMatch(/available/i)
  })
})
