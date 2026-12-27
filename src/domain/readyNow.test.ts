import { describe, expect, it } from 'vitest'
import { index, lookup, NOW, zoneOf } from '@/domain/finderTestKit'
import {
  formatSaidAt,
  isReadyLive,
  liveReady,
  parseAvailabilityEmail,
  readReadyTime,
  readyExpiresAt,
  readyFromDrafts,
  readyLine,
  type ReadyAircraft,
} from '@/domain/readyNow'

const parse = (text: string, now = NOW) => parseAvailabilityEmail(text, { index, lookup, now, zoneOf })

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
  saidAt: '2026-12-27T06:05:00Z',
  source: 'typed',
  ...over,
})

describe('ready now — 24 hours', () => {
  it('is live for 24 hours after it was said, then drops off the list', () => {
    const r = ready()
    expect(readyExpiresAt(r)).toBe('2026-12-28T06:05:00.000Z')
    expect(isReadyLive(r, '2026-12-27T06:05:00Z')).toBe(true)
    expect(isReadyLive(r, '2026-12-28T06:04:59Z')).toBe(true)
    expect(isReadyLive(r, '2026-12-28T06:05:00Z')).toBe(false)
    expect(isReadyLive(ready({ saidAt: 'nonsense' }), NOW)).toBe(false)
  })

  it('lists the live ones newest first', () => {
    const list = [
      ready({ id: 'old', saidAt: '2026-12-25T06:00:00Z' }),
      ready({ id: 'a', saidAt: '2026-12-27T01:00:00Z' }),
      ready({ id: 'b', saidAt: '2026-12-27T07:00:00Z' }),
    ]
    expect(liveReady(list, NOW).map((r) => r.id)).toEqual(['b', 'a'])
  })

  it('writes the card line: "ready now, said at HH:MM"', () => {
    expect(readyLine(ready(), NOW)).toBe('ready now, said at 06:05Z')
    expect(readyLine(ready({ readyText: '0600L' }), NOW)).toBe('ready 0600L, said at 06:05Z')
    // Said yesterday: the day is spelled out.
    expect(readyLine(ready({ saidAt: '2026-12-26T18:05:00Z' }), NOW)).toBe('ready now, said at 18:05Z Dec 26')
    expect(formatSaidAt('2026-12-27T06:05:00Z')).toBe('06:05Z')
  })
})

describe('reading a ready time', () => {
  const said = '2026-12-26T18:05:00Z' // 1:05 PM Eastern
  it('reads local, zoned and Zulu times', () => {
    expect(readReadyTime('0600L', { saidAt: said, zone: 'America/New_York' })).toEqual({ readyText: '0600L', readyAt: '2026-12-27T11:00:00Z' })
    expect(readReadyTime('after 2:30 PM ET', { saidAt: said })).toEqual({ readyText: '2:30 PM ET', readyAt: '2026-12-26T19:30:00Z' })
    expect(readReadyTime('14:00Z', { saidAt: said })).toEqual({ readyText: '14:00Z', readyAt: '2026-12-26T14:00:00Z' })
    expect(readReadyTime('9pm', { saidAt: said, zone: 'America/Chicago' }).readyAt).toBe('2026-12-27T03:00:00Z')
  })
  it('keeps the words when it cannot tell the instant', () => {
    expect(readReadyTime('now', { saidAt: said })).toEqual({ readyText: 'now', readyAt: null })
    expect(readReadyTime('on the ramp', { saidAt: said })).toEqual({ readyText: 'now', readyAt: null })
    expect(readReadyTime('tomorrow morning', { saidAt: said })).toEqual({ readyText: 'tomorrow morning', readyAt: null })
    // A time with no zone and no airport zone is kept as written.
    expect(readReadyTime('0600', { saidAt: said })).toEqual({ readyText: '0600', readyAt: null })
    expect(readReadyTime('', { saidAt: said })).toEqual({ readyText: '', readyAt: null })
  })
})

describe('pasting an availability email', () => {
  const LINES = `From: GTA Dispatch <dispatch@gtaair.com>
Subject: GTA Aircraft Availability
Date: Sat, 26 Dec 2026 13:05:00 -0500

Good morning, here is today's list:

IAD - Bonanza A36 N1194A - ready 0600L - max 600 lbs - door 44 x 36 in
IAD - Baron 58 N36673 - ready now - max 900 lbs - door 44x36
CMH  Baron 58  N6573K  avail after 2:30 PM ET  850 lb

Thanks,
GTA Dispatch`

  it('reads one aircraft per line: airport, airplane, ready time, max weight, door', () => {
    const p = parse(LINES)
    expect(p.operator?.key).toBe('XGNA')
    expect(p.sentAt).toBe('2026-12-26T18:05:00Z')
    expect(p.unread).toEqual([])
    expect(p.rows.map((r) => [r.airport?.code, r.aircraft, r.tail, r.readyText, r.readyAt, r.maxWeightLb, r.door])).toEqual([
      ['IAD', 'Bonanza A36', 'N1194A', '0600L', '2026-12-27T11:00:00Z', 600, '44 x 36 in'],
      ['IAD', 'Baron 58', 'N36673', 'now', null, 900, '44 x 36 in'],
      ['CMH', 'Baron 58', 'N6573K', '2:30 PM ET', '2026-12-26T19:30:00Z', 850, ''],
    ])
  })

  it('reads one aircraft per block of labelled lines', () => {
    const p = parse(`Subject: GTA Aircraft Availability

Airport: IAD (Dulles)
Aircraft: Bonanza A36
Ready: 06:00 local
Max weight: 600 lbs
Door: 44 x 36 in

Airport: KCMH
Aircraft: Baron 58, N6573K
Ready: now
Max Weight: 850
Door size: 44" x 36"`)
    expect(p.operator?.key).toBe('XGNA')
    expect(p.sentAt).toBeNull()
    expect(p.rows.map((r) => [r.airport?.code, r.aircraft, r.tail, r.readyText, r.maxWeightLb, r.door])).toEqual([
      ['IAD', 'Bonanza A36', '', '06:00 local', 600, '44 x 36 in'],
      ['CMH', 'Baron 58', 'N6573K', 'now', 850, '44 x 36 in'],
    ])
  })

  it('is forgiving: bullets, quoting marks, and lines it cannot place are set aside, not dropped', () => {
    const p = parse(`> * TEB: King Air 200 N200KA, 2,400 lbs, ready 1500Z
> * Lear 35 N35XX 1500 lbs somewhere in the midwest
Call us anytime.`)
    expect(p.operator).toBeNull()
    expect(p.rows).toHaveLength(1)
    expect(p.rows[0]).toMatchObject({ aircraft: 'King Air 200', tail: 'N200KA', maxWeightLb: 2400, readyText: '1500Z' })
    expect(p.rows[0]!.airport?.code).toBe('TEB')
    expect(p.unread).toEqual(['Lear 35 N35XX 1500 lbs somewhere in the midwest'])
  })

  it('understands nothing in an ordinary email and says so', () => {
    const p = parse('Hi Pierce,\n\nThanks for the trip yesterday. Invoice attached.\n\nMario')
    expect(p.rows).toEqual([])
    expect(p.unread).toEqual([])
  })

  it('turns reviewed rows into ready-now lines stamped with when it was said', () => {
    const p = parse(LINES)
    const list = readyFromDrafts(p.rows, { operator: p.operator, saidAt: p.sentAt!, source: 'email' })
    expect(list).toHaveLength(3)
    expect(list[0]).toMatchObject({
      operatorKey: 'XGNA',
      operatorName: 'GTA',
      airport: 'IAD',
      aircraft: 'Bonanza A36',
      tail: 'N1194A',
      maxWeightLb: 600,
      door: '44 x 36 in',
      saidAt: '2026-12-26T18:05:00Z',
      source: 'email',
    })
    expect(new Set(list.map((r) => r.id)).size).toBe(3)
    // Said 13:05 Eastern on the 26th: still live at 08:00Z on the 27th, gone a day later.
    expect(liveReady(list, NOW)).toHaveLength(3)
    expect(liveReady(list, '2026-12-27T18:05:00Z')).toHaveLength(0)
    // A row with no airport is never saved.
    expect(readyFromDrafts([{ ...p.rows[0]!, airport: null }], { operator: null, operatorName: 'Someone', saidAt: NOW, source: 'typed' })).toEqual([])
  })
})
