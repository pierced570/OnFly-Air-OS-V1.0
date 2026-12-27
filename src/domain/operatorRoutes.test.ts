import { describe, expect, it } from 'vitest'
import { lookup, routes, routesByOperator } from '@/domain/finderTestKit'
import {
  easternHour,
  formatHourEt,
  routeWarnings,
  routesThrough,
  type OperatorRoute,
} from '@/domain/operatorRoutes'

const run = (over: Partial<OperatorRoute> = {}): OperatorRoute => ({
  operatorKey: 'TEST',
  a: 'CMH',
  b: 'IAD',
  nm: 256,
  flights: 22,
  daysFlown: 14,
  aToB: 11,
  bToA: 11,
  startHourEt: 5,
  weekendFlights: 0,
  tails: ['N1', 'N2'],
  lastFlown: '2026-12-24',
  pattern: 'Contract run (8+ days)',
  ...over,
})

describe('routes from the file', () => {
  it('holds every row with its pattern, tails and last day flown', () => {
    expect(routes).toHaveLength(3554)
    const count = (p: string) => routes.filter((r) => r.pattern === p).length
    expect(count('Contract run (8+ days)')).toBe(835)
    expect(count('Repeat (4-7 days)')).toBe(1011)
    expect(count('A few times')).toBe(1708)
    const gta = routesByOperator.get('XGNA')!.find((r) => r.a === 'CMH' && r.b === 'IAD')!
    expect(gta).toMatchObject({ pattern: 'Contract run (8+ days)', daysFlown: 21, startHourEt: 21 })
    expect(gta.lastFlown).toMatch(/^2026-12-2\d$/)
    expect(gta.tails.length).toBeGreaterThan(1)
    // Busiest first.
    const days = routesByOperator.get('XGNA')!.map((r) => r.daysFlown)
    expect([...days].sort((a, b) => b - a)).toEqual(days)
  })

  it('lists what is flown through an airport, by either code', () => {
    const viaIad = routesThrough(routes, 'KIAD', lookup)
    expect(viaIad.length).toBe(routesThrough(routes, 'IAD', lookup).length)
    expect(viaIad.length).toBeGreaterThan(10)
    expect(viaIad.every((x) => x.route.a === 'IAD' || x.route.b === 'IAD')).toBe(true)
    expect(viaIad.every((x) => x.other !== 'IAD')).toBe(true)
  })
})

describe('contract-run warnings', () => {
  it('warns when a contract run touches the pickup', () => {
    const [w] = routeWarnings([run()], { pickupCode: 'KIAD' }, lookup)
    expect(w).toMatchObject({ touchesPickup: true, busyAtReadyTime: false })
    expect(w!.text).toBe('Runs CMH–IAD on 14 of 30 days, usually from 5 AM ET (2 planes) — a plane here may be on that run')
  })

  it('says "probably busy at that hour" when the usual start is within two hours of the ready time', () => {
    // 10:30Z on a Tuesday in December is 5:30 AM Eastern.
    const [w] = routeWarnings([run({ a: 'YIP', b: 'LRD' })], { pickupCode: 'KCAK', readyAt: '2026-12-29T10:30:00Z' }, lookup)
    expect(w).toMatchObject({ touchesPickup: false, busyAtReadyTime: true })
    expect(w!.text).toMatch(/probably busy at that hour$/)
    // 3 hours away is not a clash.
    expect(routeWarnings([run({ a: 'YIP', b: 'LRD' })], { pickupCode: 'KCAK', readyAt: '2026-12-29T13:30:00Z' }, lookup)).toEqual([])
    // Midnight wraps: a 23:00 run and a 00:30 ready time are 90 minutes apart.
    expect(routeWarnings([run({ a: 'YIP', b: 'LRD', startHourEt: 23 })], { pickupCode: 'KCAK', readyAt: '2026-12-29T05:30:00Z' }, lookup)).toHaveLength(1)
  })

  it('does not warn about a weekend trip for a run that never flies weekends', () => {
    // 2027-01-02 is a Saturday.
    expect(routeWarnings([run({ a: 'YIP', b: 'LRD' })], { pickupCode: 'KCAK', readyAt: '2027-01-02T10:30:00Z' }, lookup)).toEqual([])
    expect(routeWarnings([run({ a: 'YIP', b: 'LRD', weekendFlights: 3 })], { pickupCode: 'KCAK', readyAt: '2027-01-02T10:30:00Z' }, lookup)).toHaveLength(1)
  })

  it('ignores routes flown only a few times, and puts a run at the pickup first', () => {
    const list = [
      run({ a: 'YIP', b: 'LRD', daysFlown: 29 }),
      run({ pattern: 'Repeat (4-7 days)' }),
      run({ pattern: 'A few times' }),
      run({ a: 'IAD', b: 'FRG', daysFlown: 9, startHourEt: 14 }),
    ]
    const out = routeWarnings(list, { pickupCode: 'KIAD', readyAt: '2026-12-29T10:30:00Z' }, lookup)
    expect(out.map((w) => `${w.route.a}-${w.route.b}`)).toEqual(['IAD-FRG', 'YIP-LRD'])
    expect(out[0]).toMatchObject({ touchesPickup: true, busyAtReadyTime: false })
    expect(out[1]).toMatchObject({ touchesPickup: false, busyAtReadyTime: true })
    expect(routeWarnings(undefined, { pickupCode: 'KIAD' }, lookup)).toEqual([])
  })

  it('reads the ready time in US Eastern, summer and winter', () => {
    expect(easternHour('2026-12-29T10:30:00Z')).toEqual({ hour: 5, weekend: false })
    expect(easternHour('2026-07-04T10:30:00Z')).toEqual({ hour: 6, weekend: true })
    expect(easternHour('')).toBeNull()
    expect(easternHour('not a time')).toBeNull()
    expect([0, 5, 12, 21].map(formatHourEt)).toEqual(['12 AM ET', '5 AM ET', '12 PM ET', '9 PM ET'])
    expect(formatHourEt(-1)).toBe('')
  })
})
