import { describe, expect, it } from 'vitest'
import {
  EMPTY_GROUND_FACTS,
  NO_GROUND_FILTERS,
  VAN_OPTION_MAX_MILES,
  carrierTypeShort,
  compactGroundFacts,
  formatDriveTime,
  formatLiability,
  groundListingPhone,
  listingMiles,
  mergeGroundListings,
  normalizeGroundFacts,
  rankGroundListings,
  roughDrive,
  statuteMilesFromNm,
  summarizeGroundCalls,
  unknownFactCount,
  vanIsAnOption,
  type GroundCallEntry,
  type GroundCarrier,
  type GroundOrigin,
} from './groundCarriers'
import { migrateGroundVendor, type GroundVendor } from './groundVendors'

const CAK = { lat: 40.916, lon: -81.442 }
const DAY = { lat: 39.902, lon: -84.219 }
const airportPoint = (icao: string) => (icao === 'KCAK' ? CAK : icao === 'KDAY' ? DAY : null)
const atCak: GroundOrigin = { ...CAK, icao: 'KCAK', label: 'KCAK' }

function carrier(over: Partial<GroundCarrier> & { key: string; name: string }): GroundCarrier {
  return {
    aka: '',
    type: 'Expedite',
    phone: '(330) 555-0100',
    email: '',
    website: '',
    city: 'Akron',
    state: 'OH',
    nearestIcao: 'KCAK',
    milesFromNearest: 10,
    lat: null,
    lon: null,
    trucks: 3,
    drivers: 3,
    liability: 750000,
    mc: 'MC1',
    dot: '1',
    hazmat: false,
    fmcsaUpdated: '2026-01-01',
    goodFirstCall: false,
    active: true,
    ...over,
  }
}

let n = 0
function vendor(over: Partial<GroundVendor> & { name: string }): GroundVendor {
  const v = migrateGroundVendor(
    { phone: '', ...over },
    { makeId: () => `v${++n}`, nowIso: '2026-12-01T00:00:00.000Z' },
  )!
  return { ...v, ...over }
}

const near = carrier({ key: 'dot:1', name: 'Near Expedite', milesFromNearest: 4 })
const good = carrier({ key: 'dot:2', name: 'Good First Call Inc', milesFromNearest: 55, goodFirstCall: true, trucks: 12 })
const far = carrier({ key: 'dot:3', name: 'Far Hot Shot', type: 'Hot shot (pickup and flatbed)', milesFromNearest: 90 })
const hazmat = carrier({ key: 'dot:4', name: 'Hazmat Courier', type: 'Courier', milesFromNearest: 20, hazmat: true })
const dayton = carrier({ key: 'dot:5', name: 'Dayton Vans', nearestIcao: 'KDAY', milesFromNearest: 8 })

const merge = (
  vendors: GroundVendor[] = [],
  facts: Record<string, unknown> = {},
  links: Record<string, string> = {},
  carriers = [near, good, far, hazmat, dayton],
) => mergeGroundListings({ carriers, vendors, facts, links })

describe('facts', () => {
  it('start at Unknown', () => {
    expect(normalizeGroundFacts(undefined)).toEqual(EMPTY_GROUND_FACTS)
    expect(unknownFactCount(EMPTY_GROUND_FACTS)).toBe(10)
  })

  it('keep what a call filled in and nothing else', () => {
    const f = normalizeGroundFacts({
      vanLengthFt: '12',
      maxWeightLb: '3,500',
      liftgate: 'yes',
      palletJack: 'No',
      ratePerMile: '$2.75',
      minimum: 0,
      phoneConfirmed: true,
      notes: '  Ask for Dana ',
      junk: 1,
    })
    expect(f).toMatchObject({
      vanLengthFt: 12,
      maxWeightLb: 3500,
      liftgate: 'Yes',
      palletJack: 'No',
      teamDrivers: 'Unknown',
      ratePerMile: 2.75,
      minimum: null,
      phoneConfirmed: true,
      notes: 'Ask for Dana',
    })
    expect(unknownFactCount(f)).toBe(5)
    expect(compactGroundFacts(f)).toEqual({
      vanLengthFt: 12,
      maxWeightLb: 3500,
      liftgate: 'Yes',
      palletJack: 'No',
      ratePerMile: 2.75,
      phoneConfirmed: true,
      notes: 'Ask for Dana',
    })
  })
})

describe('mergeGroundListings', () => {
  it('makes every file carrier a lead', () => {
    const list = merge()
    expect(list).toHaveLength(5)
    expect(list.every((l) => l.source === 'file' && l.status === 'new' && l.vendor === null)).toBe(true)
  })

  it('folds a courier with the same phone into the file carrier — one row, not two', () => {
    const v = vendor({ name: 'Near Expedite (Bob)', phone: '330-555-0100', status: 'approved' })
    const list = merge([v], {}, {}, [near])
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ key: 'dot:1', source: 'both', status: 'approved', mc: 'MC1' })
    expect(list[0]!.vendor?.id).toBe(v.id)
  })

  it('folds by name when the phone differs', () => {
    const v = vendor({ name: 'Good First Call, Inc.', phone: '555-000-9999', status: 'want' })
    const list = merge([v])
    expect(list).toHaveLength(5)
    const row = list.find((l) => l.key === 'dot:2')!
    expect(row.source).toBe('both')
    expect(row.phone).toBe('555-000-9999')
  })

  it('does not guess between two companies that share a name', () => {
    const a = carrier({ key: 'dot:10', name: 'Expedited Trucking LLC', phone: '(216) 555-0001' })
    const b = carrier({ key: 'dot:11', name: 'Expedited Trucking LLC', phone: '(301) 555-0002' })
    const nameOnly = merge([vendor({ name: 'Expedited Trucking LLC', phone: '' })], {}, {}, [a, b])
    expect(nameOnly).toHaveLength(3)
    expect(nameOnly.filter((l) => l.source === 'both')).toHaveLength(0)
    const withPhone = merge([vendor({ name: 'Expedited Trucking LLC', phone: '301-555-0002' })], {}, {}, [a, b])
    expect(withPhone).toHaveLength(2)
    expect(withPhone.find((l) => l.source === 'both')?.key).toBe('dot:11')
  })

  it('honours a link staff made, whatever the name says now', () => {
    const v = vendor({ name: 'Renamed By Staff', phone: '999-999-9999', status: 'approved' })
    const list = merge([v], {}, { 'dot:3': v.id })
    expect(list).toHaveLength(5)
    expect(list.find((l) => l.key === 'dot:3')).toMatchObject({ source: 'both', status: 'approved' })
  })

  it('keeps a courier that is not on the file, with its own key', () => {
    const v = vendor({
      name: 'Self Signup Vans',
      phone: '330-555-7777',
      home_icao: 'KCAK',
      home_city: 'Akron, OH',
      home_lat: CAK.lat,
      home_lon: CAK.lon,
      is_24_7: true,
    })
    const list = merge([v], { [`v:${v.id}`]: { liftgate: 'Yes' } })
    const row = list.find((l) => l.key === `v:${v.id}`)!
    expect(row).toMatchObject({ source: 'couriers', status: 'new', city: 'Akron', state: 'OH', nearestIcao: 'KCAK' })
    expect(row.facts.liftgate).toBe('Yes')
  })

  it('layers staff facts by key', () => {
    const list = merge([], { 'dot:1': { answersAtNight: 'Yes', phone: '330-555-9999' } })
    expect(list[0]!.facts.answersAtNight).toBe('Yes')
    expect(list[1]!.facts.answersAtNight).toBe('Unknown')
  })
})

describe('phone trust', () => {
  const [lead] = merge([], {}, {}, [near])
  it('is from the web until a real call says otherwise', () => {
    expect(groundListingPhone(lead!)).toEqual({ phone: '(330) 555-0100', source: 'web, not confirmed' })
  })
  it('is confirmed once staff tick it or someone answered', () => {
    const [ticked] = merge([], { 'dot:1': { phoneConfirmed: true } }, {}, [near])
    expect(groundListingPhone(ticked!).source).toBe('confirmed')
    const calls = summarizeGroundCalls([
      { id: '1', carrierKey: 'dot:1', at: '2026-12-01T03:00:00.000Z', by: 'Pierce', result: 'no_truck' },
    ])
    expect(groundListingPhone(lead!, calls.get('dot:1')).source).toBe('confirmed')
  })
  it('stays unconfirmed after only unanswered calls', () => {
    const calls = summarizeGroundCalls([
      { id: '1', carrierKey: 'dot:1', at: '2026-12-01T03:00:00.000Z', by: 'Pierce', result: 'no_answer' },
    ])
    expect(groundListingPhone(lead!, calls.get('dot:1')).source).toBe('web, not confirmed')
  })
  it('uses the number staff corrected', () => {
    const [fixed] = merge([], { 'dot:1': { phone: '330-555-4242' } }, {}, [near])
    expect(groundListingPhone(fixed!).phone).toBe('330-555-4242')
  })
})

describe('listingMiles', () => {
  it('uses the file when the search is the airport the file measured from', () => {
    expect(listingMiles(near, atCak, airportPoint)).toEqual({ miles: 4, basis: 'file' })
  })
  it('measures from the city when it is on the map', () => {
    const placed = { ...near, lat: 41.0, lon: -81.5 }
    const m = listingMiles(placed, { ...DAY, icao: 'KDAY', label: 'KDAY' }, airportPoint)!
    expect(m.basis).toBe('city')
    expect(m.miles).toBeGreaterThan(150)
  })
  it('is rough when only the listed airport is known', () => {
    const m = listingMiles(dayton, atCak, airportPoint)!
    expect(m.basis).toBe('rough')
    expect(Math.round(m.miles)).toBeGreaterThan(155)
    expect(Math.round(m.miles)).toBeLessThan(170)
  })
  it('is unknown with no place at all', () => {
    expect(listingMiles({ nearestIcao: '', milesFromNearest: null, lat: null, lon: null }, atCak, airportPoint)).toBeNull()
  })
})

describe('rankGroundListings', () => {
  const opts = { airportPoint }
  const names = (r: ReturnType<typeof rankGroundListings>) => r.map((x) => x.listing.name)

  it('puts good first calls on top, then nearest first', () => {
    expect(names(rankGroundListings(merge(), atCak, NO_GROUND_FILTERS, opts))).toEqual([
      'Good First Call Inc',
      'Near Expedite',
      'Hazmat Courier',
      'Far Hot Shot',
    ])
  })

  it('puts an approved courier above everyone and a declined one last', () => {
    const approved = vendor({ name: 'Far Hot Shot', status: 'approved' })
    const declined = vendor({ name: 'Near Expedite', status: 'declined' })
    expect(names(rankGroundListings(merge([approved, declined]), atCak, NO_GROUND_FILTERS, opts))).toEqual([
      'Far Hot Shot',
      'Good First Call Inc',
      'Hazmat Courier',
      'Near Expedite',
    ])
  })

  it('leaves out carriers beyond the search radius', () => {
    expect(names(rankGroundListings(merge(), atCak, NO_GROUND_FILTERS, opts))).not.toContain('Dayton Vans')
    expect(names(rankGroundListings(merge(), atCak, NO_GROUND_FILTERS, { ...opts, radiusMi: 400 }))).toContain(
      'Dayton Vans',
    )
  })

  it('filters by type and hazmat', () => {
    expect(names(rankGroundListings(merge(), atCak, { ...NO_GROUND_FILTERS, type: 'Courier' }, opts))).toEqual([
      'Hazmat Courier',
    ])
    expect(names(rankGroundListings(merge(), atCak, { ...NO_GROUND_FILTERS, hazmat: true }, opts))).toEqual([
      'Hazmat Courier',
    ])
  })

  it('liftgate filter drops a known No, keeps the not-asked-yet below the known Yes', () => {
    const list = merge([], { 'dot:1': { liftgate: 'No' }, 'dot:3': { liftgate: 'Yes' } })
    const ranked = rankGroundListings(list, atCak, { ...NO_GROUND_FILTERS, liftgate: true }, opts)
    expect(names(ranked)).toEqual(['Good First Call Inc', 'Far Hot Shot', 'Hazmat Courier'])
    expect(ranked[0]!.notAskedYet).toEqual(['Liftgate not asked yet'])
    expect(ranked[1]!.notAskedYet).toEqual([])
  })

  it('night filter reads the courier row too', () => {
    const v = vendor({ name: 'Hazmat Courier', is_24_7: true })
    const ranked = rankGroundListings(
      merge([v], { 'dot:2': { answersAtNight: 'No' } }),
      atCak,
      { ...NO_GROUND_FILTERS, night: true },
      opts,
    )
    expect(names(ranked)).toEqual(['Hazmat Courier', 'Near Expedite', 'Far Hot Shot'])
    expect(ranked[0]!.notAskedYet).toEqual([])
  })

  it('searches by name, city, MC or DOT number with no pickup', () => {
    const f = (query: string) => names(rankGroundListings(merge(), null, { ...NO_GROUND_FILTERS, query }, opts))
    expect(f('hot shot')).toEqual(['Far Hot Shot'])
    expect(f('dayton')).toEqual(['Dayton Vans'])
    expect(rankGroundListings(merge(), null, NO_GROUND_FILTERS, opts)).toHaveLength(5)
  })

  it('hides a carrier that dropped off the file unless asked', () => {
    const gone = carrier({ key: 'dot:9', name: 'Gone LLC', active: false })
    const list = merge([], {}, {}, [near, gone])
    expect(names(rankGroundListings(list, atCak, NO_GROUND_FILTERS, opts))).toEqual(['Near Expedite'])
    expect(rankGroundListings(list, atCak, NO_GROUND_FILTERS, { ...opts, includeInactive: true })).toHaveLength(2)
  })
})

describe('summarizeGroundCalls', () => {
  const e = (id: string, at: string, result: GroundCallEntry['result'], extra: Partial<GroundCallEntry> = {}) =>
    ({ id, carrierKey: 'dot:1', at, by: 'Pierce', result, ...extra }) as GroundCallEntry

  it('keeps the last call, the last quote and the no-answer streak', () => {
    const s = summarizeGroundCalls([
      e('1', '2026-12-01T01:00:00.000Z', 'quoted', { price: 850, note: 'Sprinter, 1 hr out' }),
      e('2', '2026-12-02T01:00:00.000Z', 'no_answer'),
      e('3', '2026-12-03T01:00:00.000Z', 'no_answer'),
    ]).get('dot:1')!
    expect(s.total).toBe(3)
    expect(s.last.id).toBe('3')
    expect(s.lastQuote?.price).toBe(850)
    expect(s.lastNote).toBe('Sprinter, 1 hr out')
    expect(s.noAnswerStreak).toBe(2)
    expect(s.everAnswered).toBe(true)
  })
})

describe('van option', () => {
  it('is offered under about 300 statute miles', () => {
    expect(VAN_OPTION_MAX_MILES).toBe(300)
    expect(vanIsAnOption(120)).toBe(true)
    expect(vanIsAnOption(300)).toBe(true)
    expect(vanIsAnOption(301)).toBe(false)
    expect(vanIsAnOption(0)).toBe(false)
    expect(vanIsAnOption(null)).toBe(false)
    expect(vanIsAnOption(statuteMilesFromNm(250))).toBe(true)
    expect(vanIsAnOption(statuteMilesFromNm(270))).toBe(false)
  })

  it('gives a rough drive time', () => {
    const d = roughDrive(100)
    expect(d.roadMiles).toBe(120)
    expect(Math.round(d.minutes)).toBe(144)
    expect(formatDriveTime(d.minutes)).toBe('about 2 h 30 min')
    expect(formatDriveTime(40)).toBe('about 40 min')
    expect(formatDriveTime(120)).toBe('about 2 h')
    expect(formatDriveTime(0)).toBe('under 15 min')
  })
})

describe('labels', () => {
  it('shortens types and money', () => {
    expect(carrierTypeShort('Hot shot (pickup and flatbed)')).toBe('Hot shot')
    expect(carrierTypeShort('Sprinter / cargo van')).toBe('Cargo van')
    expect(carrierTypeShort('Box truck')).toBe('Box truck')
    expect(formatLiability(750000)).toBe('$750K')
    expect(formatLiability(1000000)).toBe('$1M')
    expect(formatLiability(null)).toBe('Not on file')
  })
})
