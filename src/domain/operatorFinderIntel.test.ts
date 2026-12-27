/**
 * The refreshed finder against the real packs: where planes really sit, tips,
 * live sightings, ready-now and contract runs — and the brief's "done when".
 */

import { describe, expect, it } from 'vitest'
import { buildAirportPage } from '@/domain/airportPage'
import { index, lookup, NOW, pack, place, rankWith, routes, search, tipsFor, trip } from '@/domain/finderTestKit'
import { samePlace } from '@/domain/finderPlaces'
import { ACTIVITY_LEVELS, activityForHours, statusTier } from '@/domain/operatorDirectory'
import { LIVE_FLAG, rankCallList, searchDirectory, type RankLiveHint } from '@/domain/operatorFinder'
import { parseTipLine, tipFromDraft } from '@/domain/operatorTips'
import type { ReadyAircraft } from '@/domain/readyNow'

const names = (r: ReturnType<typeof rankWith>) => r.ranked.map((x) => x.operator.name)
const find = (r: ReturnType<typeof rankWith>, key: string) => r.ranked.find((x) => x.operator.key === key)
const at = (r: ReturnType<typeof rankWith>, key: string) => r.ranked.findIndex((x) => x.operator.key === key)

describe('done when — the trips from the brief, on the new files', () => {
  it('1. CAK → BGR with 2 people: the right operators, no declined, no Pro Aire', () => {
    const r = rankWith(trip('KCAK', 'KBGR', 2))
    expect(names(r).slice(0, 4)).toEqual(['Castle Aviation Inc', 'B & F Aviation Inc', 'Miller Aviation, LLC', 'Air Z Flying Service Inc'])
    expect(names(r).some((n) => /Pro Aire|Kentucky Airmotive|FlyCarolina/i.test(n))).toBe(false)
    expect(r.left.declined).toBe(2)
    expect(r.ranked.some((x) => x.operator.part === '121')).toBe(false)
    expect(r.ranked.some((x) => x.fitClass === 'Single-engine piston')).toBe(false)
  })

  it('2. the same trip with 0 people brings Pro Aire and the cargo jets in', () => {
    const r = rankWith(trip('KCAK', 'KBGR', 0))
    expect(names(r).some((n) => /Pro Aire/i.test(n))).toBe(true)
    const freight = r.ranked.filter((x) => x.operator.part === '121').map((x) => x.operator.name)
    expect(freight).toEqual(
      expect.arrayContaining(['Ameristar Air Cargo', 'IFL Group (Gulf & Caribbean Cargo)', 'Kalitta Charters II', 'USA Jet Airlines']),
    )
    expect(r.ranked.length).toBeGreaterThan(rankWith(trip('KCAK', 'KBGR', 2)).ranked.length)
    expect(names(r).some((n) => /Kentucky Airmotive/i.test(n))).toBe(false)
  })

  it('8. a trip out of Dulles shows GTA at the top with the Bonanza tip', () => {
    const r = rankWith(trip('KIAD', 'KCAK', 0))
    expect(at(r, 'XGNA')).toBe(0)
    const gta = find(r, 'XGNA')!
    expect(Math.round(gta.nm)).toBe(0)
    expect(gta.from).toMatchObject({ kind: 'tip', code: 'IAD', label: 'Dulles, VA (IAD)' })
    // The tip and the tracking agree on Dulles, so the card says both.
    expect(gta.from.detail).toMatch(/^a tip puts a plane here · \d+ planes? sleeps? here$/)
    const bonanza = gta.tips.find((t) => t.tip.aircraft === 'Bonanza')!
    expect(bonanza.tip.text).toMatch(/^GTA often has a Bonanza at Dulles\./)
    expect(bonanza.tip.confidence).toBe('Told and confirmed')
    expect(bonanza.old).toBe(false)
    // GTA does not carry people: with mechanics on board it is counted, not shown.
    const withPeople = rankWith(trip('KIAD', 'KCAK', 2))
    expect(find(withPeople, 'XGNA')).toBeUndefined()
    expect(withPeople.left.wontCarryPeople).toBeGreaterThan(0)
  })

  it('9. a tip added in plain words is saved to the right airport and operator, and moves the list', () => {
    // Sonrise (B & F) is 164 NM from Akron by where its planes sleep.
    const before = rankWith(trip('KCLE', 'KBGR', 2))
    const was = find(before, '2BZA')!
    expect(was.tips).toEqual([])
    const draft = parseTipLine('Sonrise often keeps a 310 in Cleveland', { index, lookup, search })
    expect(draft.operator?.key).toBe('2BZA')
    expect(draft.airport?.code).toBe('CLE')
    const added = tipFromDraft(draft, { at: NOW, saidBy: 'Pierce' })!
    const after = rankWith(trip('KCLE', 'KBGR', 2), { tips: tipsFor({ added: [added], confirmed: {} }) })
    const now = find(after, '2BZA')!
    expect(now.tips.map((t) => t.tip.text)).toEqual(['Sonrise often keeps a 310 in Cleveland.'])
    expect(now.from).toMatchObject({ kind: 'tip', code: 'CLE' })
    expect(Math.round(now.nm)).toBe(0)
    expect(now.nm).toBeLessThan(was.nm)
    expect(at(after, '2BZA')).toBeLessThan(at(before, '2BZA'))
  })
})

describe('where planes really sit', () => {
  it('measures from the closest place their planes sit, not from the office', () => {
    // GTA is listed in Addison, Texas; its Barons sleep at Dulles and Columbus.
    const gta = index.byKey.get('XGNA')!
    expect(gta).toMatchObject({ base: 'Dulles, VA (IAD)', listedBase: 'Addison, TX', baseDisagrees: true, baseConfirmed: true })
    const cmh = find(rankWith(trip('KCMH', 'KIAD', 0)), 'XGNA')!
    expect(Math.round(cmh.nm)).toBe(0)
    expect(Math.round(cmh.baseNm!)).toBeGreaterThan(200)
    // …and near Dallas it is the Addison aircraft that count.
    const dal = find(rankWith(trip('KDAL', 'KIAH', 0)), 'XGNA')!
    expect(dal.nm).toBeLessThan(10)
    expect(dal.from.code).toMatch(/^(ADS|DAL)$/)
  })

  it('brings in an operator whose office is far away but whose planes sit in range', () => {
    // IFL is tracked mostly in Miami; two of its aircraft sleep at Pontiac, Michigan.
    const ifl = find(rankWith(trip('KCAK', 'KBGR', 0)), 'x:ifl-group-gulf-caribbean-cargo')!
    expect(ifl.from).toMatchObject({ kind: 'sleeps', code: 'PTK' })
    expect(ifl.nm).toBeLessThan(150)
    expect(ifl.baseNm!).toBeGreaterThan(800)
  })

  it('only counts a spot when a plane that could do the trip uses it', () => {
    // With people on board a single-engine piston is out, so the spot where
    // only those sit no longer shortens the distance.
    const cargo = find(rankWith(trip('KCMH', 'KIAD', 0)), 'EBFA')!
    const people = find(rankWith(trip('KCMH', 'KIAD', 2)), 'EBFA')!
    expect(people.nm).toBeGreaterThanOrEqual(cargo.nm)
  })

  it('keeps the rough base only when tracking has nothing better, and says so', () => {
    const r = rankWith(trip('KCAK', 'KBGR', 2))
    const rough = r.ranked.filter((x) => x.from.kind === 'base' && x.from.detail === 'base, not confirmed')
    expect(rough.length).toBeGreaterThan(0)
    expect(rough.every((x) => x.flags.includes('Base not confirmed'))).toBe(true)
    // An operator with a tracked base is never flagged "not confirmed".
    expect(r.ranked.filter((x) => x.operator.trackedCode).every((x) => !x.flags.includes('Base not confirmed'))).toBe(true)
  })

  it('still counts everyone it leaves off', () => {
    const r = rankWith(trip('KCAK', 'KBGR', 2))
    const active = index.operators.filter((o) => o.active).length
    const left = Object.values(r.left).reduce((a, b) => a + b, 0)
    expect(r.ranked.length + left).toBe(active)
  })

  it('labels 30-day activity by hours: a lot ≥ 40, steady 15–40, light under 15', () => {
    expect(ACTIVITY_LEVELS).toEqual(['Not seen', 'Light', 'Steady', 'Flying a lot'])
    expect([activityForHours(40, true), activityForHours(39.9, true), activityForHours(15, true), activityForHours(14.9, true), activityForHours(90, false)]).toEqual([
      'Flying a lot',
      'Steady',
      'Steady',
      'Light',
      'Not seen',
    ])
    const counts = new Map<string, number>()
    for (const op of index.operators) counts.set(op.activity, (counts.get(op.activity) ?? 0) + 1)
    expect(counts.get('Flying a lot')).toBe(169)
    expect(counts.get('Steady')).toBe(479)
    expect(counts.get('Light')).toBe(401)
    expect(index.byKey.get('2BZA')).toMatchObject({ activity: 'Flying a lot', hours30d: 260, tailsSeen30d: 6, flights30d: 150 })
  })
})

describe('tips raise an operator', () => {
  it('a told tip within 100 NM lifts the operator a distance band; an old one does not', () => {
    const t = trip('KCLE', 'KBGR', 2)
    const before = rankWith(t)
    const tip = tipFromDraft(parseTipLine('Sonrise often keeps a 310 in Cleveland', { index, lookup, search }), { at: NOW, saidBy: 'Pierce' })!
    const tips = tipsFor({ added: [tip], confirmed: {} })
    const fresh = rankWith(t, { tips })
    const stale = rankWith(t, { tips, now: '2027-04-01T00:00:00Z' })
    expect(at(fresh, '2BZA')).toBeLessThan(at(before, '2BZA'))
    // 95 days later the tip is old: still on the card, no longer moving anyone.
    const old = find(stale, '2BZA')!
    expect(old.tips).toHaveLength(1)
    expect(old.tips[0]!.old).toBe(true)
    expect(old.from.kind).not.toBe('tip')
    expect(Math.round(old.nm)).toBe(Math.round(find(before, '2BZA')!.nm))
  })

  it('a tip 100 NM or more away is not shown for this pickup', () => {
    const r = rankWith(trip('KCAK', 'KBGR', 0))
    for (const x of r.ranked) for (const t of x.tips) expect(t.nm!).toBeLessThanOrEqual(100)
    // GTA's Dulles tips are ~220 NM from Akron.
    expect(find(r, 'XGNA')?.tips.some((t) => t.tip.airport === 'IAD') ?? false).toBe(false)
  })
})

describe('live sightings (hand-made hints)', () => {
  const hint = (over: Partial<RankLiveHint> = {}): RankLiveHint => ({
    tail: 'N577W',
    nm: 12,
    phase: 'on_ground',
    seenAt: '2026-12-27T07:40:00Z',
    landedAt: '2026-12-27T07:10:00Z',
    landingInferred: false,
    text: 'N577W landed 12 NM away 50 min ago',
    ...over,
  })

  it('shows the hint first, measures from it, and flags "confirm it is free"', () => {
    const t = trip('KBGR', 'KCAK', 0)
    const without = rankWith(t)
    expect(find(without, 'XGNA')).toBeUndefined() // nothing of GTA's sits within 400 NM of Bangor
    const r = rankWith(t, { live: new Map([['XGNA', hint()]]) })
    const gta = find(r, 'XGNA')!
    expect(gta.reasons[0]).toBe('N577W landed 12 NM away 50 min ago')
    expect(gta.nm).toBe(12)
    expect(gta.from).toMatchObject({ kind: 'live', nm: 12 })
    expect(gta.live?.tail).toBe('N577W')
    expect(gta.flags[0]).toBe(LIVE_FLAG)
    expect(LIVE_FLAG).toBe("Seen there — confirm it's free")
    expect(r.ranked.length).toBe(without.ranked.length + 1)
    expect(r.left.tooFar).toBe(without.left.tooFar - 1)
  })

  it('uses whichever is closer: the hint or where their planes sit', () => {
    const t = trip('KIAD', 'KCAK', 0)
    const far = find(rankWith(t, { live: new Map([['XGNA', hint({ nm: 40, text: 'N577W is 40 NM out, inbound' })]]) }), 'XGNA')!
    expect(Math.round(far.nm)).toBe(0) // GTA sleeps at Dulles
    expect(far.from.kind).not.toBe('live')
    expect(far.reasons[0]).toBe('N577W is 40 NM out, inbound')
    expect(far.flags).toContain(LIVE_FLAG)

    const castle = find(rankWith(trip('KIAD', 'KCAK', 2), { live: new Map([['CSJA', hint({ tail: 'N52MG', nm: 3 })]]) }), 'CSJA')!
    expect(castle.nm).toBe(3)
    expect(castle.baseNm!).toBeGreaterThan(200)
    expect(castle.from.kind).toBe('live')
  })

  it('sorts "closest" by the shorter of the two distances', () => {
    const r = rankWith(trip('KBGR', 'KCAK', 0), { live: new Map([['XGNA', hint({ nm: 2 })]]), opts: { sort: 'closest' } })
    const miles = r.ranked.map((x) => x.nm)
    expect([...miles].sort((a, b) => a - b)).toEqual(miles)
    // GTA sits where its 2 NM sighting puts it: after anyone closer, before the rest.
    expect(at(r, 'XGNA')).toBe(miles.filter((nm) => nm < 2).length)
    expect(at(r, 'XGNA')).toBeLessThan(6)
  })

  it('does not bring back anyone who cannot do the trip, and a hint out of range changes nothing', () => {
    const live = new Map([
      ['XGNA', hint()], // will not carry people
      ['KKIA', hint({ tail: 'N1KA' })], // declined
    ])
    const r = rankWith(trip('KBGR', 'KCAK', 2), { live })
    expect(find(r, 'XGNA')).toBeUndefined()
    expect(find(r, 'KKIA')).toBeUndefined()
    const out = rankWith(trip('KBGR', 'KCAK', 0), { live: new Map([['XGNA', hint({ nm: 900 })]]) })
    expect(find(out, 'XGNA')).toBeUndefined()
  })

  it('needs no live data at all: ranking without hints is unchanged', () => {
    const t = trip('KCAK', 'KBGR', 2)
    const a = rankWith(t)
    const b = rankWith(t, { live: new Map() })
    expect(b.ranked.map((x) => x.operator.key)).toEqual(a.ranked.map((x) => x.operator.key))
    expect(a.ranked.every((x) => x.live === null && !x.flags.includes(LIVE_FLAG))).toBe(true)
  })
})

describe('ready now', () => {
  const ready = (over: Partial<ReadyAircraft> = {}): ReadyAircraft => ({
    id: 'r1',
    operatorKey: 'UY8A',
    operatorName: 'Low Country',
    airport: 'CAK',
    aircraft: 'King Air 200',
    tail: '',
    readyText: 'now',
    readyAt: null,
    maxWeightLb: 2000,
    door: '',
    note: '',
    saidAt: '2026-12-27T06:05:00Z',
    source: 'typed',
    ...over,
  })

  it('puts a ready-now aircraft near the pickup at the top, with when it was said', () => {
    const t = trip('KCAK', 'KBGR', 2)
    expect(find(rankWith(t), 'UY8A')).toBeUndefined() // Walterboro, SC is out of range
    const r = rankWith(t, { ready: [ready()] })
    expect(r.ranked[0]!.operator.key).toBe('UY8A')
    const top = r.ranked[0]!
    expect(top.ready).toHaveLength(1)
    expect(top.ready[0]!.line).toBe('ready now, said at 06:05Z')
    expect(Math.round(top.nm)).toBe(0)
    expect(top.from).toMatchObject({ kind: 'ready', code: 'CAK' })
    // The pickup's own call list comes right after.
    expect(r.ranked[1]!.operator.key).toBe('CSJA')
  })

  it('a ready aircraft out of range, or for an operator who cannot do the trip, moves nobody', () => {
    const t = trip('KCAK', 'KBGR', 2)
    const plain = rankWith(t).ranked.map((x) => x.operator.key)
    expect(rankWith(t, { ready: [ready({ airport: 'LAX' })] }).ranked.map((x) => x.operator.key)).toEqual(plain)
    // GTA will not carry people.
    expect(rankWith(t, { ready: [ready({ operatorKey: 'XGNA', operatorName: 'GTA' })] }).ranked.map((x) => x.operator.key)).toEqual(plain)
    // An operator that is not in the directory has no card to move.
    expect(rankWith(t, { ready: [ready({ operatorKey: '', operatorName: 'Lynden Air Cargo' })] }).ranked.map((x) => x.operator.key)).toEqual(plain)
  })

  it('orders several ready operators by status, then distance', () => {
    const r = rankWith(trip('KCAK', 'KBGR', 0), {
      ready: [ready({ id: 'a', airport: 'CLE' }), ready({ id: 'b', operatorKey: 'XGNA', operatorName: 'GTA', airport: 'CAK', aircraft: 'Baron' })],
    })
    expect(r.ranked.slice(0, 2).map((x) => x.operator.key).sort()).toEqual(['UY8A', 'XGNA'])
    expect(r.ranked.slice(0, 2).every((x) => x.ready.length === 1)).toBe(true)
    expect(r.ranked[2]!.ready).toEqual([])
  })
})

describe('contract-run warnings on the call list', () => {
  it('warns when the operator runs a contract route through the pickup', () => {
    const castle = find(rankWith(trip('KCAK', 'KBGR', 2)), 'CSJA')!
    expect(castle.warnings.length).toBeGreaterThan(0)
    expect(castle.warnings.every((w) => w.touchesPickup && w.route.pattern === 'Contract run (8+ days)')).toBe(true)
    expect(castle.warnings[0]!.text).toMatch(/^Runs CAK–\w+ on \d+ of 30 days, usually from \d+ [AP]M ET \(\d\+? planes?\) — a plane here may be on that run$/)
  })

  it('says "probably busy at that hour" when the ready time meets the usual start', () => {
    const gta = index.byKey.get('XGNA')!
    expect(gta).toBeTruthy()
    // GTA's CMH–IAD run usually starts at 9 PM Eastern: 02:00Z is 9 PM the evening before.
    const r = rankWith(trip('KIAD', 'KCAK', 0, { readyAt: '2026-12-30T02:00:00Z' }))
    const w = find(r, 'XGNA')!.warnings.find((x) => x.route.a === 'CMH' && x.route.b === 'IAD')!
    expect(w).toMatchObject({ touchesPickup: true, busyAtReadyTime: true })
    expect(w.text).toMatch(/probably busy at that hour$/)
    // At noon the same run still touches Dulles but does not clash.
    const noon = find(rankWith(trip('KIAD', 'KCAK', 0, { readyAt: '2026-12-30T17:00:00Z' })), 'XGNA')!
    expect(noon.warnings.find((x) => x.route.a === 'CMH' && x.route.b === 'IAD')).toMatchObject({ busyAtReadyTime: false })
  })

  it('a warning never removes or demotes anyone', () => {
    const t = trip('KCAK', 'KBGR', 2)
    const r = rankWith(t)
    expect(r.ranked[0]!.operator.key).toBe('CSJA')
    const bare = rankCallList(index, t, { maxNm: 400, showHidden: false })
    expect(r.ranked.length).toBe(bare.ranked.length)
  })
})

describe('one search box', () => {
  it('3. N784TW opens Ameristar’s DC-9 and N281FL opens IFL’s 727', () => {
    expect(searchDirectory(index, 'N784TW')[0]).toMatchObject({ kind: 'aircraft', tail: 'N784TW', model: 'McDonnell Douglas DC-9-15F', operator: { name: 'Ameristar Air Cargo' } })
    expect(searchDirectory(index, 'n281fl')[0]).toMatchObject({ kind: 'aircraft', tail: 'N281FL', model: 'Boeing 727-281', operator: { key: 'x:ifl-group-gulf-caribbean-cargo' } })
  })

  it('4. "Sonrise" opens B & F Aviation', () => {
    expect(searchDirectory(index, 'Sonrise')[0]).toMatchObject({ kind: 'operator', operator: { name: 'B & F Aviation Inc', displayName: 'Sonrise' } })
    expect(searchDirectory(index, 'sonrise aviation')[0]?.operator.key).toBe('2BZA')
  })

  it('finds every tail in the new aircraft file, on the right certificate', () => {
    expect(pack.aircraft).toHaveLength(8747)
    const missing: string[] = []
    for (const [tail, , , key] of pack.aircraft) {
      const hits = searchDirectory(index, tail, 60)
      if (!hits.some((h) => h.kind === 'aircraft' && h.tail === tail && h.operator.key === key)) missing.push(`${tail}|${key}`)
    }
    expect(missing).toEqual([])
  })

  it('shows a tail that sits on two certificates under both', () => {
    const twice = [...index.byTail.entries()].filter(([, keys]) => keys.length > 1)
    expect(twice).toHaveLength(42)
    const [tail, keys] = twice[0]!
    const hits = searchDirectory(index, tail).filter((h) => h.kind === 'aircraft' && h.tail === tail)
    expect(hits.map((h) => h.operator.key).sort()).toEqual([...keys].sort())
  })

  it('takes a tail the way people type it', () => {
    expect(searchDirectory(index, 'n-784tw')[0]).toMatchObject({ kind: 'aircraft', tail: 'N784TW' })
    expect(searchDirectory(index, '784TW')[0]).toMatchObject({ kind: 'aircraft', tail: 'N784TW' })
    expect(searchDirectory(index, 'Nn716WL')[0]).toMatchObject({ kind: 'aircraft', tail: 'N716WL' })
    expect(searchDirectory(index, 'N-4827K')[0]).toMatchObject({ kind: 'aircraft', tail: 'N4827K' })
    // The start of a tail lists the ones that begin with it.
    const some = searchDirectory(index, 'N78')
    expect(some.length).toBeGreaterThan(3)
    expect(some.filter((h) => h.kind === 'aircraft').every((h) => h.kind === 'aircraft' && h.tail.startsWith('N78'))).toBe(true)
  })

  it('finds DC-9s and 727s by model', () => {
    expect(searchDirectory(index, 'DC-9').map((h) => h.operator.name)).toEqual(expect.arrayContaining(['Ameristar Air Cargo', 'USA Jet Airlines']))
    const b727 = searchDirectory(index, '727').filter((h) => h.kind === 'operator').map((h) => h.operator.name)
    expect(b727.slice(0, 3).sort()).toEqual(['IFL Group (Gulf & Caribbean Cargo)', 'Kalitta Charters II', 'USA Jet Airlines'])
    expect(searchDirectory(index, 'king air 200').length).toBeGreaterThan(5)
  })

  it('finds operators by town and by the airports their planes sit at', () => {
    const iad = searchDirectory(index, 'IAD')
    expect(iad[0]).toMatchObject({ kind: 'operator', operator: { key: 'XGNA' }, matched: 'Based Dulles, VA (IAD)' })
    expect(iad.some((h) => h.kind === 'operator' && /sits? at Dulles, VA \(IAD\)$/.test(h.matched))).toBe(true)
    // The base on the FAA-based file still finds them.
    expect(searchDirectory(index, 'Addison', 80).some((h) => h.operator.key === 'XGNA')).toBe(true)
    const portland = searchDirectory(index, 'Portland')
    expect(portland.some((h) => h.operator.key === '2BZA')).toBe(true)
    expect(searchDirectory(index, 'Akron').some((h) => h.operator.key === 'CSJA')).toBe(true)
  })
})

describe('airport page', () => {
  const page = (code: string, ready: ReadyAircraft[] = []) =>
    buildAirportPage(code, { index, lookup, tips: tipsFor(), routes, ready, now: NOW })

  it('Dulles: who sits there, the tips, the routes through it', () => {
    const iad = page('IAD')
    expect(iad.place).toMatchObject({ code: 'IAD', icao: 'KIAD', label: 'Dulles, VA (IAD)' })
    expect(iad.sitters[0]!.operator.key).toBe('XGNA')
    expect(iad.sitters[0]!.tracked).toBe(true)
    expect(iad.sitters[0]!.sleeps.length).toBeGreaterThan(2)
    expect(iad.tips.slice(0, 2).map((t) => t.tip.aircraft).sort()).toEqual(['Baron', 'Bonanza'])
    expect(iad.routes.length).toBeGreaterThan(10)
    expect(iad.routes.every((r) => samePlace(lookup, r.route.a, 'IAD') || samePlace(lookup, r.route.b, 'IAD'))).toBe(true)
    expect(iad.routes[0]!.operator?.key).toBe('XGNA')
    expect(iad.routes[0]!.other?.code).toBe('FRG')
    // Operators OnFly knows come before strangers.
    const tiers = iad.sitters.map((s) => statusTier(s.operator.status))
    expect([...tiers].sort((a, b) => a - b)).toEqual(tiers)
  })

  it('opens by either code and shows the same airport', () => {
    const a = page('KCAK')
    const b = page('cak')
    expect(a.place?.code).toBe('CAK')
    expect(b.sitters.map((s) => s.operator.key)).toEqual(a.sitters.map((s) => s.operator.key))
    expect(a.sitters[0]!.operator.key).toBe('CSJA')
    expect(a.counts.sleeping).toBeGreaterThan(8)
  })

  it('counts the likely-VIP operators it leaves out, and shows them when asked', () => {
    const iad = page('IAD')
    expect(iad.hiddenSitters).toBeGreaterThan(0)
    const all = buildAirportPage('IAD', { index, lookup, tips: tipsFor(), routes, ready: [], now: NOW, showHidden: true })
    expect(all.hiddenSitters).toBe(0)
    expect(all.sitters.length).toBe(iad.sitters.length + iad.hiddenSitters)
  })

  it('lists ready-now aircraft at the airport, live ones only', () => {
    const base: ReadyAircraft = {
      id: 'x',
      operatorKey: 'XGNA',
      operatorName: 'GTA',
      airport: 'KIAD',
      aircraft: 'Bonanza',
      tail: '',
      readyText: 'now',
      readyAt: null,
      maxWeightLb: 600,
      door: '44 x 36 in',
      note: '',
      saidAt: '2026-12-27T06:00:00Z',
      source: 'typed',
    }
    const iad = page('IAD', [base, { ...base, id: 'old', saidAt: '2026-12-25T06:00:00Z' }, { ...base, id: 'elsewhere', airport: 'CMH' }])
    expect(iad.ready.map((r) => r.id)).toEqual(['x'])
  })

  it('an airport nobody tracks is an empty page, not an error', () => {
    const none = page('ZZZ')
    expect(none.place).toBeNull()
    expect(none).toMatchObject({ sitters: [], tips: [], routes: [], ready: [] })
    // In the catalog but with nothing tracked: the place is still named.
    const quiet = page('KBGR')
    expect(quiet.place?.code).toBe('BGR')
    expect(place('KBGR').code).toBe('KBGR')
  })
})
