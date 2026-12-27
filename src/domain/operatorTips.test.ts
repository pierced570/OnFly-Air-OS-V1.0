import { describe, expect, it } from 'vitest'
import { index, lookup, NOW, place, search, tipsFor } from '@/domain/finderTestKit'
import {
  buildTips,
  EMPTY_TIP_BOOK,
  isTipOld,
  parseTipLine,
  tipFromDraft,
  tipLastEvidence,
  tipOriginLabel,
  tipSentence,
  viewTips,
  type OperatorTip,
  type TipBook,
} from '@/domain/operatorTips'
import type { TipPack } from '@/domain/operatorIntelPack'

const tips = tipsFor()
const parse = (line: string) => parseTipLine(line, { index, lookup, search })

describe('tips from the file', () => {
  it('holds every row, each labelled by where it came from', () => {
    expect(tips).toHaveLength(1127)
    const by = (c: string) => tips.filter((t) => tipOriginLabel(t) === c).length
    expect(by('Tracked')).toBe(1123)
    expect(by('Told and confirmed')).toBe(3)
    expect(by('Told once')).toBe(1)
    expect(new Set(tips.map((t) => t.id)).size).toBe(tips.length)
  })

  it('keeps what a person said word for word and ties it to the operator', () => {
    const bonanza = tips.find((t) => t.airport === 'IAD' && t.aircraft === 'Bonanza')!
    expect(bonanza).toMatchObject({
      operatorKey: 'XGNA',
      operatorName: 'GTA',
      confidence: 'Told and confirmed',
      cls: 'Single-engine piston',
      howOften: 'Often',
      dateAdded: '2026-12-26',
      lastConfirmed: '2026-12-26',
      origin: 'file',
    })
    expect(bonanza.text).toBe('GTA often has a Bonanza at Dulles. On 8 of 10 lists. Cargo only, 600 lb max, door 44 x 36 in.')
    expect(bonanza.source).toMatch(/GTA daily availability email/)
  })

  it('words a tracked tip from its fields, with the tails and plane-days behind it', () => {
    const t = tips.find((x) => x.operatorKey === 'XGNA' && x.airport === 'ADS' && x.aircraft === 'Baron')!
    expect(t.confidence).toBe('Tracked')
    expect(t.text).toBe('GTA often has a Baron at Dallas.')
    expect(t.tails).toEqual(['N140S', 'N2026W', 'N577W', 'N882MT'])
    expect(t.planeDays).toBe(17.5)
    expect(t.lastConfirmed).toBe('')
    expect(tipSentence('Castle', 'Most of the time', 'EMB-120', 'Akron')).toBe('Castle usually has an EMB-120 at Akron.')
  })

  it('keeps a tip about an operator that is not in the directory, with its phone', () => {
    const lynden = tips.find((t) => t.airport === 'PAE')!
    expect(lynden).toMatchObject({ operatorKey: '', operatorName: 'Lynden Air Cargo', phone: '907-249-4114', confidence: 'Told once', cls: null })
  })
})

describe('old tips', () => {
  const told = tips.find((t) => t.airport === 'IAD' && t.aircraft === 'Bonanza')!
  const tracked = tips.find((t) => t.confidence === 'Tracked')!

  it('shows a tip as old after 60 days with no sighting or confirmation', () => {
    expect(isTipOld(told, '2027-02-24T12:00:00Z')).toBe(false) // day 60
    expect(isTipOld(told, '2027-02-25T12:00:00Z')).toBe(true) // day 61
    // A tracked tip counts from the last day the tracking covers.
    expect(tipLastEvidence(tracked, '2026-12-26')).toBe('2026-12-26')
    expect(isTipOld(tracked, '2027-02-25T12:00:00Z', '2026-12-26')).toBe(true)
    expect(isTipOld(tracked, NOW, '2026-12-26')).toBe(false)
  })

  it('"still true" resets the clock and never deletes anything', () => {
    const book: TipBook = { added: [], confirmed: { [told.id]: '2027-03-01T09:00:00Z' } }
    const after = tipsFor(book)
    expect(after).toHaveLength(tips.length)
    const again = after.find((t) => t.id === told.id)!
    expect(again.lastConfirmed).toBe('2027-03-01')
    expect(isTipOld(again, '2027-03-15T00:00:00Z')).toBe(false)
    expect(isTipOld(again, '2027-05-15T00:00:00Z')).toBe(true)
  })

  it('a told-once tip that someone confirms becomes told and confirmed', () => {
    const once = tips.find((t) => t.confidence === 'Told once')!
    const after = tipsFor({ added: [], confirmed: { [once.id]: '2027-01-05T00:00:00Z' } })
    expect(after.find((t) => t.id === once.id)).toMatchObject({ confidence: 'Told and confirmed', lastConfirmed: '2027-01-05' })
  })

  it('old tips stay on the list, after the fresh ones', () => {
    const views = viewTips(tips.filter((t) => t.airport === 'IAD'), { lookup, now: '2027-06-01T00:00:00Z', trackingTo: '2026-12-26' })
    expect(views.length).toBeGreaterThan(3)
    expect(views.every((v) => v.old)).toBe(true)
    const mixed = viewTips(
      tipsFor({ added: [], confirmed: { [tips.find((t) => t.airport === 'IAD' && t.confidence === 'Tracked')!.id]: '2027-05-20T00:00:00Z' } }).filter((t) => t.airport === 'IAD'),
      { lookup, now: '2027-06-01T00:00:00Z', trackingTo: '2026-12-26' },
    )
    expect(mixed[0]!.old).toBe(false)
    expect(mixed[0]!.tip.confidence).toBe('Tracked')
    expect(mixed.slice(1).every((v) => v.old)).toBe(true)
  })
})

describe('tips near a pickup', () => {
  it('lists what people said first, then tracking, nearest first, within 100 NM', () => {
    const views = viewTips(tips, { lookup, now: NOW, trackingTo: index.tracking?.to, pickup: place('KIAD'), withinNm: 100 })
    expect(views.length).toBeGreaterThan(5)
    expect(views.every((v) => v.nm != null && v.nm <= 100)).toBe(true)
    expect(views.slice(0, 2).map((v) => v.tip.confidence)).toEqual(['Told and confirmed', 'Told and confirmed'])
    expect(views.slice(0, 2).every((v) => v.tip.operatorKey === 'XGNA' && v.place?.code === 'IAD')).toBe(true)
    const tracked = views.filter((v) => v.tip.confidence === 'Tracked').map((v) => v.nm!)
    expect([...tracked].sort((a, b) => a - b)).toEqual(tracked)
  })

  it('folds a tracked tip into the told tip that says the same thing', () => {
    const views = viewTips(tips.filter((t) => t.operatorKey === 'XGNA' && t.airport === 'CMH'), { lookup, now: NOW })
    expect(views).toHaveLength(1)
    expect(views[0]!.tip.confidence).toBe('Told and confirmed')
    expect(views[0]!.alsoTracked).toEqual({ tails: ['N36673', 'N6573K'], planeDays: 19.5 })
  })
})

describe('add a tip in plain words', () => {
  it('"GTA sometimes has a Bonanza in DC" → GTA, Dulles, Bonanza', () => {
    const d = parse('GTA sometimes has a Bonanza in DC')
    expect(d.operator?.key).toBe('XGNA')
    expect(d.operator?.name).toBe('G T A Air, Inc.')
    // DC could be Dulles, National or Baltimore: GTA's planes sit at Dulles.
    expect(d.airport?.code).toBe('IAD')
    expect(d.airportChoices.map((p) => p.code)).toEqual(['DCA', 'BWI'])
    expect(d.aircraft).toBe('Bonanza')
    expect(d.cls).toBe('Single-engine piston')
    expect(d.howOften).toBe('Sometimes')
    expect(d.missing).toEqual([])
  })

  it('understands the name OnFly uses, a code or a town, and how often', () => {
    expect(parse('Sonrise usually keeps a 310 at Portland')).toMatchObject({
      operator: { key: '2BZA' },
      airport: { code: 'PLD' },
      cls: 'Twin piston',
      howOften: 'Most of the time',
    })
    expect(parse('Castle often has a Caravan at CAK')).toMatchObject({ operator: { key: 'CSJA' }, airport: { code: 'CAK' }, aircraft: 'Caravan', howOften: 'Often' })
    expect(parse('low country keeps king airs at walterboro')).toMatchObject({ operator: { key: 'UY8A' }, airport: { code: 'RBW' }, aircraft: 'King Air', cls: 'Twin turboprop' })
    expect(parse('USA Jet always has a DC-9 at YIP')).toMatchObject({ operator: { key: 'x:usa-jet-airlines' }, airport: { code: 'YIP' }, aircraft: 'DC-9', cls: 'Heavy jet' })
    expect(parse('Fed Air has a King Air 200 in Dayton')).toMatchObject({ operator: { key: '4DXA' }, airport: { code: 'DAY' }, aircraft: 'King Air 200' })
  })

  it('offers the other operators a name could mean instead of guessing silently', () => {
    const d = parse('Kalitta parks a 727 in Laredo')
    expect(d.operatorWords).toBe('Kalitta')
    const all = [d.operator, ...d.operatorChoices].map((o) => o?.name)
    expect(all).toEqual(expect.arrayContaining(['Kalitta Charters LLC', 'Kalitta Charters II']))
    expect(d.airport?.code).toBe('LRD')
  })

  it('says what is missing when it cannot tell who or where', () => {
    const d = parse('Somebody Unknown has a plane at XYZ')
    expect(d.operator).toBeNull()
    expect(d.airport).toBeNull()
    expect(d.missing).toEqual(['operator', 'airport'])
    expect(tipFromDraft(d, { at: NOW, saidBy: 'Pierce' })).toBeNull()
    // An operator's own short name is not mistaken for an airport code.
    expect(parse('GTA has a Baron').airport).toBeNull()
  })

  it('saves the right airport and operator, labelled "told once"', () => {
    const d = parse('GTA sometimes has a Bonanza in DC')
    const added = tipFromDraft(d, { at: '2026-12-27T08:30:00Z', saidBy: 'Pierce' })!
    expect(added).toMatchObject({
      airport: 'IAD',
      operatorKey: 'XGNA',
      aircraft: 'Bonanza',
      cls: 'Single-engine piston',
      howOften: 'Sometimes',
      text: 'GTA sometimes has a Bonanza in DC.',
      saidBy: 'Pierce',
    })
    const all = tipsFor({ added: [added], confirmed: {} })
    expect(all).toHaveLength(1128)
    const saved = all.find((t) => t.id === added.id)!
    expect(saved).toMatchObject({ confidence: 'Told once', origin: 'added', dateAdded: '2026-12-27', operatorName: 'GTA', airport: 'IAD' })
    expect(tipOriginLabel(saved)).toBe('Told once')
    // It shows up for a trip out of Dulles.
    const near = viewTips(all, { lookup, now: NOW, pickup: place('KIAD'), withinNm: 100 })
    expect(near.some((v) => v.tip.id === added.id && Math.round(v.nm!) === 0)).toBe(true)
  })
})

describe('buildTips on a small pack', () => {
  it('survives an unknown operator key, a missing source and a missing date', () => {
    const pack: TipPack = {
      version: 1,
      sources: [],
      dates: [],
      tips: [['IAD', 'NOPE', 'Gone Air', 'Baron', 1, 9, '', '', 3, '', 0, '', null, null, 5]],
    }
    const [t] = buildTips(pack, EMPTY_TIP_BOOK, index) as [OperatorTip]
    expect(t).toMatchObject({ operatorName: 'Gone Air', howOften: 'Sometimes', source: '', dateAdded: '' })
    expect(isTipOld(t, NOW)).toBe(false)
  })
})
