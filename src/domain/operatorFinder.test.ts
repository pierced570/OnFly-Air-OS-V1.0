import { describe, expect, it } from 'vitest'
import packJson from '@/fixtures/operator_directory.json'
import seedJson from '@/fixtures/operator_owner_seed.json'
import basePriority from '@/fixtures/basePriority.json'
import financials from '@/fixtures/financials.json'
import { lookupAirport } from '@/domain/airports'
import {
  buildFinderIndex,
  normalizeOperatorAlias,
  resolveOperatorByName,
  statusTier,
  type DirectoryPack,
  type OwnerSeed,
} from '@/domain/operatorDirectory'
import {
  buildCallListInfo,
  buildMapDots,
  buildPriceHistory,
  dotsWithin,
  rankCallList,
  routeNm,
  searchDirectory,
  summarizeCalls,
  type AirportLookup,
  type CallListLike,
  type CallLogEntry,
  type FinderTrip,
  buildLaneHistory,
  type LedgerRow,
} from '@/domain/operatorFinder'

const pack = packJson as unknown as DirectoryPack
const seed = seedJson as OwnerSeed
const index = buildFinderIndex(pack, seed)
const lists = (basePriority as unknown as { lists: CallListLike[] }).lists
const ledger = (financials as unknown as { records: LedgerRow[] }).records

const lookup: AirportLookup = (code) => {
  const a = lookupAirport(code)
  return a ? { lat: a.lat, lon: a.lon } : null
}
function place(code: string) {
  const a = lookupAirport(code)!
  return { code: a.icao, lat: a.lat, lon: a.lon }
}
function trip(from: string, to: string, people: number, weightLb = 150, longestIn = 40): FinderTrip {
  return { pickup: place(from), dropoff: place(to), people, weightLb, longestIn }
}
function rank(t: FinderTrip, calls: CallLogEntry[] = []) {
  return rankCallList(
    index,
    t,
    { maxNm: 400, showHidden: false },
    {
      callLists: buildCallListInfo(index, lists, t.pickup?.code ?? null),
      prices: buildPriceHistory(index, ledger, lookup),
      calls: summarizeCalls(calls),
    },
  )
}
const certNames = (r: ReturnType<typeof rank>) => r.ranked.map((x) => x.operator.name)

describe('operator names', () => {
  it('normalises company suffixes and contact tags away', () => {
    expect(normalizeOperatorAlias('B & F Aviation Inc')).toBe('b f aviation')
    expect(normalizeOperatorAlias('FedAir (Mario)')).toBe('fedair')
    expect(normalizeOperatorAlias('Contrail - Charlie')).toBe('contrail')
    expect(normalizeOperatorAlias('CASTLE AIR CHARTERS, LTD')).toBe('castle air charters')
  })

  it('resolves the names OnFly actually types to the certificate holder', () => {
    const cases: [string, string][] = [
      ['Sonrise', '2BZA'],
      ['Sonrise Aviation', '2BZA'],
      ['Executive Shuttle', 'S2LA'],
      ['Exec Shuttle', 'S2LA'],
      ['FedAir (Mario)', '4DXA'],
      ['Fed Air (Mario)', '4DXA'],
      ['Contrail - Charlie', 'ON2A'],
      ['Tran North', 'EBFA'],
      ['OK Air 1st', 'OXKA'],
      ['ENG Aviation', 'T4BA'],
      ['PACC Air', 'W1XA'],
    ]
    for (const [typed, key] of cases) {
      expect(resolveOperatorByName(index, typed)?.key, typed).toBe(key)
    }
  })

  it('does not guess when a name could be several operators or a stranger', () => {
    expect(resolveOperatorByName(index, 'Executive Charter')).toBeNull()
    expect(resolveOperatorByName(index, 'N/A - PRACTICE w/HEWITT')).toBeNull()
    expect(resolveOperatorByName(index, '')).toBeNull()
  })
})

describe('call list — the trips from the brief', () => {
  it('CAK → BGR with 2 people and a part: right operators, no declined, no Pro Aire', () => {
    const r = rank(trip('KCAK', 'KBGR', 2))
    const names = certNames(r)
    expect(names.slice(0, 4)).toEqual([
      'Castle Aviation Inc',
      'B & F Aviation Inc',
      'Miller Aviation, LLC',
      'Air Z Flying Service Inc',
    ])
    expect(names.some((n) => /Pro Aire/i.test(n))).toBe(false)
    expect(names.some((n) => /Kentucky Airmotive/i.test(n))).toBe(false)
    expect(names.some((n) => /FlyCarolina/i.test(n))).toBe(false)
    expect(r.left.declined).toBe(2)
    // Nobody is offered a single-engine piston when people are flying.
    expect(r.ranked.some((x) => x.fitClass === 'Single-engine piston')).toBe(false)
    // Cargo-only freighter carriers are out.
    expect(r.ranked.some((x) => x.operator.part === '121')).toBe(false)
    // Used / approved come before anyone new.
    const tiers = r.ranked
      .filter((x) => x.callList?.pickupRank == null)
      .map((x) => statusTier(x.operator.status))
    expect([...tiers].sort((a, b) => a - b)).toEqual(tiers)
  })

  it('the same trip with nobody on board brings Pro Aire and the cargo jets in', () => {
    const r = rank(trip('KCAK', 'KBGR', 0))
    const names = certNames(r)
    expect(names.some((n) => /Pro Aire/i.test(n))).toBe(true)
    const part121 = r.ranked.filter((x) => x.operator.part === '121').map((x) => x.operator.name)
    expect(part121).toEqual(expect.arrayContaining(['IFL Group (Gulf & Caribbean Cargo)', 'USA Jet Airlines']))
    expect(names.some((n) => /Kentucky Airmotive/i.test(n))).toBe(false)
    expect(r.ranked.length).toBeGreaterThan(rank(trip('KCAK', 'KBGR', 2)).ranked.length)
  })

  it('follows the existing call order for the pickup airport', () => {
    const r = rank(trip('KORF', 'KCLT', 2))
    expect(r.ranked.slice(0, 5).map((x) => x.operator.displayName)).toEqual([
      'Ace',
      'Contrail',
      'Vertivue',
      'Moyer',
      'Axio',
    ])
    expect(r.ranked[0]?.reasons[0]).toMatch(/^#1 on your .* call list$/)
    expect(r.ranked[0]?.phone).toBeTruthy()
    expect(r.ranked[0]?.phoneSource).toBe('call list')
  })

  it('keeps an operator OnFly uses even when no tails are on file for them', () => {
    const r = rank(trip('KCAK', 'KBGR', 2))
    const zanesville = r.ranked.find((x) => x.operator.key === 'x:zanesville-aviation')
    expect(zanesville).toBeTruthy()
    expect(zanesville?.fitClass).toBeNull()
    expect(zanesville?.flags).toContain('No aircraft on file — ask what they have')
  })

  it('shows what OnFly last paid, and flags leads and unconfirmed bases', () => {
    const r = rank(trip('KCAK', 'KBGR', 2))
    const sonrise = r.ranked.find((x) => x.operator.key === '2BZA')!
    expect(sonrise.price?.trips).toBeGreaterThan(50)
    expect(sonrise.price?.last.amount).toBeGreaterThan(0)
    const lead = r.ranked.find((x) => x.operator.status === 'New')!
    expect(lead.flags).toContain('Lead only — approve insurance and certificate before booking')
    expect(r.ranked.some((x) => x.flags.includes('Base not confirmed'))).toBe(true)
  })

  it('hides likely-VIP operators until asked', () => {
    const t = trip('KCAK', 'KBGR', 2)
    const base = rankCallList(index, t, { maxNm: 400, showHidden: false })
    const all = rankCallList(index, t, { maxNm: 400, showHidden: true })
    expect(base.left.hidden).toBeGreaterThan(0)
    expect(all.left.hidden).toBe(0)
    expect(all.ranked.length).toBeGreaterThan(base.ranked.length)
  })

  it('pushes down anyone who did not answer the last two calls', () => {
    const t = trip('KCAK', 'KBGR', 2)
    const before = rank(t).ranked.map((x) => x.operator.key)
    expect(before[0]).toBe('CSJA')
    const noAnswer = (at: string): CallLogEntry => ({
      id: at,
      operatorKey: 'CSJA',
      at,
      by: 'Test',
      result: 'no_answer',
    })
    const once = rank(t, [noAnswer('2026-12-01T03:00:00Z')]).ranked.map((x) => x.operator.key)
    expect(once[0]).toBe('CSJA')
    const twice = rank(t, [noAnswer('2026-12-01T03:00:00Z'), noAnswer('2026-12-02T03:00:00Z')])
    const keys = twice.ranked.map((x) => x.operator.key)
    expect(keys[0]).toBe('2BZA')
    expect(keys.indexOf('CSJA')).toBeGreaterThan(5)
    expect(twice.ranked.find((x) => x.operator.key === 'CSJA')?.flags).toContain('No answer on the last 2 calls')
  })

  it('returns nothing without a pickup', () => {
    const r = rankCallList(index, { pickup: null, dropoff: null, people: 2, weightLb: null, longestIn: null }, { maxNm: 400, showHidden: false })
    expect(r.ranked).toEqual([])
  })
})

describe('lookup', () => {
  it('N784TW opens Ameristar’s DC-9', () => {
    const [hit] = searchDirectory(index, 'N784TW')
    expect(hit?.kind).toBe('aircraft')
    if (hit?.kind !== 'aircraft') return
    expect(hit.operator.name).toBe('Ameristar Air Cargo')
    expect(hit.model).toMatch(/DC-9/)
    expect(hit.cls).toBe('Heavy jet')
    expect(hit.check).toMatch(/not proof it is flying/)
  })

  it('N281FL opens IFL’s 727', () => {
    const [hit] = searchDirectory(index, 'n281fl')
    expect(hit?.kind).toBe('aircraft')
    if (hit?.kind !== 'aircraft') return
    expect(hit.operator.name).toMatch(/^IFL Group/)
    expect(hit.model).toMatch(/727/)
  })

  it('“Sonrise” opens B & F Aviation', () => {
    const [hit] = searchDirectory(index, 'Sonrise')
    expect(hit?.operator.name).toBe('B & F Aviation Inc')
    expect(hit?.operator.displayName).toBe('Sonrise')
  })

  it('finds declined operators in search even though they are off the call list', () => {
    const [hit] = searchDirectory(index, 'Kentucky Airmotive')
    expect(hit?.operator.status).toBe('Declined')
  })

  it('takes a tail without the N, a model, or a city', () => {
    expect(searchDirectory(index, '784tw')[0]).toMatchObject({ kind: 'aircraft', tail: 'N784TW' })
    const m727 = searchDirectory(index, '727')
    expect(m727[0]?.kind).toBe('operator')
    expect(m727.slice(0, 3).some((h) => /^IFL Group/.test(h.operator.name))).toBe(true)
    const dc9 = searchDirectory(index, 'DC-9').map((h) => h.operator.name)
    expect(dc9).toEqual(expect.arrayContaining(['Ameristar Air Cargo', 'USA Jet Airlines']))
    expect(searchDirectory(index, 'Akron').length).toBeGreaterThan(0)
  })

  it('finds every tail in the directory by its own number', () => {
    for (const [tail, , , key] of pack.aircraft.filter((_, i) => i % 97 === 0)) {
      const hits = searchDirectory(index, tail, 60)
      expect(
        hits.some((h) => h.kind === 'aircraft' && h.tail === tail && h.operator.key === key),
        tail,
      ).toBe(true)
    }
  })
})

describe('history', () => {
  it('summarises a call log per operator', () => {
    const log: CallLogEntry[] = [
      { id: '1', operatorKey: 'A', at: '2026-12-01T03:00:00Z', by: 'P', result: 'quoted', price: 6200, note: 'Wheels up in 90' },
      { id: '2', operatorKey: 'A', at: '2026-12-05T03:00:00Z', by: 'P', result: 'no_answer' },
      { id: '3', operatorKey: 'A', at: '2026-12-06T03:00:00Z', by: 'P', result: 'no_answer' },
      { id: '4', operatorKey: 'B', at: '2026-12-06T03:00:00Z', by: 'P', result: 'no_plane' },
    ]
    const s = summarizeCalls(log)
    expect(s.get('A')).toMatchObject({ total: 3, noAnswerStreak: 2, everAnswered: true, lastNote: 'Wheels up in 90' })
    expect(s.get('A')?.lastQuote?.price).toBe(6200)
    expect(s.get('B')).toMatchObject({ total: 1, noAnswerStreak: 0, lastQuote: null })
  })

  it('measures a ledger route, and gives up on an unknown airport', () => {
    const one = routeNm('KDAY → KMCI', lookup)!
    expect(one).toBeGreaterThan(400)
    expect(one).toBeLessThan(500)
    expect(routeNm('KDAY → KMCI · KMCI → KDAY', lookup)!).toBeCloseTo(one * 2, 0)
    expect(routeNm('KDAY → ????', lookup)).toBeNull()
    expect(routeNm('', lookup)).toBeNull()
  })

  it('ties most of the ledger to an operator', () => {
    const prices = buildPriceHistory(index, ledger, lookup)
    const matched = [...prices.values()].reduce((n, p) => n + p.trips, 0)
    const priced = ledger.filter((r) => r.vendor_name && Number(r.vendor_amount) > 0 && r.date_of_flight).length
    expect(matched / priced).toBeGreaterThan(0.97)
    expect(prices.get('2BZA')?.typicalPerNm).toBeGreaterThan(0)
  })
})

describe('map', () => {
  const dots = buildMapDots(index)

  it('places one dot per active aircraft with a known base, minus declined and hidden', () => {
    expect(dots.length).toBeGreaterThan(4000)
    expect(dots.some((d) => d.operatorKey === 'KKIA')).toBe(false)
    expect(buildMapDots(index, { showHidden: true }).length).toBeGreaterThan(dots.length)
    expect(dots.some((d) => d.known)).toBe(true)
  })

  it('lists aircraft within 50 miles of a point, nearest first', () => {
    const cak = place('KCAK')
    const near = dotsWithin(dots, cak.lat, cak.lon, 50)
    expect(near.length).toBeGreaterThan(5)
    expect(near.every((d) => d.miles <= 50)).toBe(true)
    expect([...near].sort((a, b) => a.miles - b.miles)).toEqual(near)
    expect(near.some((d) => d.operatorKey === 'CSJA')).toBe(true)
  })

  describe('lane history', () => {
    it('sums up what a lane cost before, cheapest view first', () => {
      const lane = buildLaneHistory(index, ledger, 'KDAY', 'KMCI')
      expect(lane).not.toBeNull()
      expect(lane!.exact).toBe(true)
      expect(lane!.trips).toBeGreaterThan(0)
      expect(lane!.low).toBeLessThanOrEqual(lane!.typical)
      expect(lane!.typical).toBeLessThanOrEqual(lane!.high)
      expect(lane!.operators.reduce((n, o) => n + o.trips, 0)).toBe(lane!.trips)
      expect(lane!.last.amount).toBeGreaterThan(0)
    })

    it('matches CAK and KCAK alike, and falls back to trips out of the pickup', () => {
      const a = buildLaneHistory(index, ledger, 'CAK')
      const b = buildLaneHistory(index, ledger, 'KCAK')
      expect(a?.trips).toBe(b?.trips)
      expect(a!.exact).toBe(false)
      expect(a!.trips).toBeGreaterThan(50)
      // Operators from the ledger resolve to directory entries where they can.
      expect(a!.operators.some((o) => o.operatorKey === '2BZA' || o.operatorKey === 'CSJA')).toBe(true)
    })

    it('is null when the lane has never been flown', () => {
      expect(buildLaneHistory(index, ledger, 'KBFI', 'KBGR')).toBeNull()
      expect(buildLaneHistory(index, ledger, '')).toBeNull()
    })
  })
})
