import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReadyAircraft } from '@/domain/readyNow'

const store = new Map<string, string>()

vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => {
    store.set(k, v)
  },
  removeItem: (k: string) => {
    store.delete(k)
  },
  clear: () => store.clear(),
})

/** Fresh copies of both stores, as the browser gets after a reload. */
async function reload() {
  vi.resetModules()
  const intel = await import('./finderIntelStore')
  const finder = await import('./operatorFinderStore')
  const tips = await import('@/domain/operatorTips')
  return { intel, finder, tips }
}

const ready = (over: Partial<ReadyAircraft> = {}): ReadyAircraft => ({
  id: 'r1',
  operatorKey: 'XGNA',
  operatorName: 'GTA',
  airport: 'IAD',
  aircraft: 'Bonanza A36',
  tail: 'N1194A',
  readyText: 'now',
  readyAt: null,
  maxWeightLb: 600,
  door: '44 x 36 in',
  note: '',
  saidAt: new Date().toISOString(),
  source: 'typed',
  ...over,
})

// Every test here loads the stores afresh, and the first one to run also loads the
// bundled directory, tips and routes for the first time: about 2 s on its own on a quiet
// machine, more than the default 5 s when the machine is busy. When that test ran out of time
// its load carried on into the next test and took that one down too. Nothing in here
// waits on a clock, so the tests get room to finish instead of failing on a slow day.
describe('finderIntelStore', { timeout: 30_000 }, () => {
  beforeEach(() => store.clear())

  it('serves the tips and routes packs joined to the directory', async () => {
    const { intel } = await reload()
    expect(intel.getTips()).toHaveLength(1127)
    expect(intel.getRoutes()).toHaveLength(3554)
    expect(intel.getRoutesByOperator().get('XGNA')!.length).toBeGreaterThan(5)
    expect(intel.getPlaceLookup()('KIAD')).toMatchObject({ code: 'IAD', label: 'Dulles, VA (IAD)' })
    // A town the tracking files never saw still resolves through the airport catalog.
    expect(intel.getPlaceLookup()('KBGR')).toMatchObject({ code: 'BGR', icao: 'KBGR' })
    expect(intel.placeSearch('Dayton').map((p) => p.code)).toContain('DAY')
    expect(intel.zoneOfPlace(intel.getPlaceLookup()('IAD')!)).toBe('America/New_York')
  })

  it('keeps a tip added in plain words across a reload, on the right airport and operator', async () => {
    const first = await reload()
    const draft = first.tips.parseTipLine('GTA sometimes has a Bonanza in DC', {
      index: first.finder.getFinderIndex(),
      lookup: first.intel.getPlaceLookup(),
      search: first.intel.placeSearch,
    })
    const added = first.tips.tipFromDraft(draft, { at: '2026-12-27T08:30:00Z', saidBy: first.intel.currentStaffName() })!
    let pings = 0
    const off = first.intel.subscribeFinderIntel(() => pings++)
    first.intel.addTip(added)
    off()
    expect(pings).toBe(1)
    expect(first.intel.getTips()).toHaveLength(1128)

    const second = await reload()
    const saved = second.intel.getTips().find((t) => t.id === added.id)!
    expect(saved).toMatchObject({
      airport: 'IAD',
      operatorKey: 'XGNA',
      operatorName: 'GTA',
      aircraft: 'Bonanza',
      confidence: 'Told once',
      origin: 'added',
      text: 'GTA sometimes has a Bonanza in DC.',
    })
    expect(saved.saidBy).toBeTruthy()
    // Saving the same tip twice does not double it.
    second.intel.addTip(added)
    expect(second.intel.getTips()).toHaveLength(1128)
  })

  it('"still true" sets last confirmed, survives a reload, and deletes nothing', async () => {
    const first = await reload()
    const tip = first.intel.getTips().find((t) => t.airport === 'IAD' && t.confidence === 'Tracked')!
    expect(tip.lastConfirmed).toBe('')
    const v = first.intel.finderIntelVersion()
    first.intel.confirmTip(tip.id, '2027-03-01T09:00:00Z')
    expect(first.intel.finderIntelVersion()).toBe(v + 1)

    const second = await reload()
    expect(second.intel.getTips()).toHaveLength(1127)
    const again = second.intel.getTips().find((t) => t.id === tip.id)!
    expect(again.lastConfirmed).toBe('2027-03-01')
    expect(second.tips.isTipOld(again, '2027-04-15T00:00:00Z', '2026-12-26')).toBe(false)
    expect(second.tips.isTipOld(tip, '2027-04-15T00:00:00Z', '2026-12-26')).toBe(true)
  })

  it('keeps ready-now aircraft across a reload and expires them after 24 hours', async () => {
    const first = await reload()
    const said = '2026-12-27T06:05:00Z'
    first.intel.addReady([ready({ saidAt: said }), ready({ id: 'r2', airport: 'CMH', aircraft: 'Baron 58', saidAt: said })])

    const second = await reload()
    expect(second.intel.listReady()).toHaveLength(2)
    expect(second.intel.getReadyNow('2026-12-27T12:00:00Z').map((r) => r.id).sort()).toEqual(['r1', 'r2'])
    expect(second.intel.getReadyNow('2026-12-28T06:05:00Z')).toEqual([])

    second.intel.removeReady('r2')
    const third = await reload()
    expect(third.intel.getReadyNow('2026-12-27T12:00:00Z').map((r) => r.id)).toEqual(['r1'])
    // Removing something that is not there changes nothing.
    const v = third.intel.finderIntelVersion()
    third.intel.removeReady('nope')
    expect(third.intel.finderIntelVersion()).toBe(v)
  })

  it('a pasted list replaces the same lines instead of stacking them', async () => {
    const { intel } = await reload()
    intel.addReady([ready()])
    intel.addReady([ready({ maxWeightLb: 650 })])
    expect(intel.listReady()).toHaveLength(1)
    expect(intel.listReady()[0]!.maxWeightLb).toBe(650)
    intel.addReady([])
    expect(intel.listReady()).toHaveLength(1)
  })

  it('shrugs off broken storage', async () => {
    store.set('onfly.operatorTips.v1', '{not json')
    store.set('onfly.readyNow.v1', '{"oops":true}')
    const { intel } = await reload()
    expect(intel.getTips()).toHaveLength(1127)
    expect(intel.listReady()).toEqual([])
    store.set('onfly.operatorTips.v1', JSON.stringify({ added: 'nope', confirmed: null }))
    const again = await reload()
    expect(again.intel.getTips()).toHaveLength(1127)
  })

  it('holds live sightings handed in from outside and never fetches any', async () => {
    const { intel } = await reload()
    expect(intel.getLiveHints()).toBeUndefined()
    const v = intel.finderIntelVersion()
    intel.setLiveHints(null)
    expect(intel.finderIntelVersion()).toBe(v)
    intel.setLiveHints(
      new Map([
        ['XGNA', { tail: 'N577W', nm: 12, phase: 'on_ground' as const, seenAt: '2026-12-27T07:40:00Z', landedAt: null, landingInferred: false, text: 'N577W on the ground 12 NM away' }],
      ]),
    )
    expect(intel.finderIntelVersion()).toBe(v + 1)
    expect(intel.getLiveHints()?.get('XGNA')?.tail).toBe('N577W')
    intel.setLiveHints(null)
    expect(intel.getLiveHints()).toBeUndefined()
    // Not kept across a reload: a sighting is only as good as the moment it was made.
    const again = await reload()
    expect(again.intel.getLiveHints()).toBeUndefined()
  })

  it('a change to OnFly’s own name for an operator shows on its tips', async () => {
    const { intel, finder } = await reload()
    expect(intel.getTips().find((t) => t.operatorKey === 'XGNA')!.operatorName).toBe('GTA')
    finder.updateOperatorOwner('XGNA', { weCallThem: 'GTA Air' })
    expect(intel.getTips().find((t) => t.operatorKey === 'XGNA' && t.confidence === 'Tracked')!.operatorName).toBe('GTA Air')
  })
})
