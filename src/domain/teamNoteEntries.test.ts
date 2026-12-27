import { describe, expect, it } from 'vitest'
import type { BigLiftCallEntry } from './bigLift'
import type { GroundCallEntry } from './groundCarriers'
import type { CallLogEntry } from './operatorFinder'
import type { AddedTip } from './operatorTips'
import type { ReadyAircraft } from './readyNow'
import {
  aircraftNoteKey,
  airportNoteKey,
  bigLiftCallNote,
  callsFromNotes,
  groundCallNote,
  legacyDeviceNotes,
  noteKeyFor,
  operatorCallNote,
  readyFromNotes,
  readyNote,
  tipBookFromNotes,
  tipConfirmNote,
  tipNote,
} from './teamNoteEntries'
import type { TeamNote } from './teamNotes'

// Made-up data throughout: no real operator, person, phone or price.

const tip = (over: Partial<AddedTip> = {}): AddedTip => ({
  id: 'added:t1',
  airport: 'IAD',
  operatorKey: 'TESTA',
  operatorName: 'Test Air',
  aircraft: 'Caravan',
  cls: null,
  howOften: 'Sometimes',
  text: 'Test Air sometimes has a Caravan at IAD.',
  saidBy: 'Test Dispatcher',
  at: '2026-06-10T09:00:00.000Z',
  ...over,
})

const readyLine = (over: Partial<ReadyAircraft> = {}): ReadyAircraft => ({
  id: 'r1',
  operatorKey: 'TESTA',
  operatorName: 'Test Air',
  airport: 'IAD',
  aircraft: 'Caravan',
  tail: 'N123ZZ',
  readyText: 'now',
  readyAt: null,
  maxWeightLb: 900,
  door: '50 x 40 in',
  note: 'Crew on site.',
  saidAt: '2026-06-15T08:00:00.000Z',
  source: 'typed',
  ...over,
})

const opCall = (over: Partial<CallLogEntry> = {}): CallLogEntry => ({
  id: 'c1',
  operatorKey: 'TESTA',
  at: '2026-06-15T08:30:00.000Z',
  by: 'Test Dispatcher',
  result: 'quoted',
  price: 1234,
  note: 'Can go in two hours.',
  ...over,
})

const notNull = <T,>(list: (T | null)[]): T[] => list.filter((x): x is T => x != null)

describe('keys', () => {
  it('files an airport under its ICAO code when the catalogue knows it', () => {
    expect(airportNoteKey('iad')).toBe('KIAD')
    expect(airportNoteKey('KIAD')).toBe('KIAD')
    expect(airportNoteKey('zz99')).toBe('ZZ99')
    expect(airportNoteKey('')).toBe('')
  })

  it('files an aircraft under its tail', () => {
    expect(aircraftNoteKey(' n-123zz ')).toBe('N123ZZ')
  })

  it('picks the right key for each kind of thing', () => {
    expect(noteKeyFor('airport', 'iad')).toBe('KIAD')
    expect(noteKeyFor('aircraft', 'n-123zz')).toBe('N123ZZ')
    expect(noteKeyFor('client', ' client-7 ')).toBe('client-7')
    expect(noteKeyFor('trip', undefined)).toBe('')
  })
})

describe('tips', () => {
  it('keeps the right airport and operator, and comes back unchanged', () => {
    const t = tip()
    const n = tipNote(t)!
    expect(n).toMatchObject({
      id: 'tip:added:t1',
      subjectKind: 'airport',
      subjectKey: 'KIAD',
      kind: 'tip',
      body: t.text,
      authorName: 'Test Dispatcher',
      createdAt: t.at,
    })
    expect(tipBookFromNotes([n])).toEqual({ added: [t], confirmed: {} })
  })

  it('keeps the latest "still true" per tip', () => {
    const notes = notNull([
      tipNote(tip()),
      tipConfirmNote('file:42', '2026-06-01T00:00:00.000Z', 'Test Dispatcher'),
      tipConfirmNote('added:t1', '2026-06-12T00:00:00.000Z'),
    ])
    expect(tipBookFromNotes(notes).confirmed).toEqual({
      'file:42': '2026-06-01T00:00:00.000Z',
      'added:t1': '2026-06-12T00:00:00.000Z',
    })
    // One row per tip: a later tap replaces the earlier one.
    expect(tipConfirmNote('file:42', '2026-06-01T00:00:00.000Z')!.id).toBe(
      tipConfirmNote('file:42', '2026-06-09T00:00:00.000Z')!.id,
    )
  })

  it('leaves hidden tips out and keeps them in the order they were added', () => {
    const a = tipNote(tip({ id: 'a', at: '2026-06-02T00:00:00.000Z' }))!
    const b = tipNote(tip({ id: 'b', at: '2026-06-01T00:00:00.000Z' }))!
    const hidden: TeamNote = { ...tipNote(tip({ id: 'c' }))!, hiddenAt: '2026-06-11T00:00:00.000Z' }
    expect(tipBookFromNotes([a, b, hidden]).added.map((t) => t.id)).toEqual(['b', 'a'])
  })
})

describe('ready now', () => {
  it('files the line under the airport it is ready at', () => {
    const r = readyLine()
    const n = readyNote(r, 'Test Dispatcher')!
    expect(n).toMatchObject({
      id: 'ready:r1',
      subjectKind: 'airport',
      subjectKey: 'KIAD',
      kind: 'ready_now',
      createdAt: r.saidAt,
      authorName: 'Test Dispatcher',
    })
    expect(readyFromNotes([n])).toEqual([r])
  })

  it('falls back to the operator, then the tail, when no airport was given', () => {
    expect(readyNote(readyLine({ airport: '' }))).toMatchObject({ subjectKind: 'operator', subjectKey: 'TESTA' })
    expect(readyNote(readyLine({ airport: '', operatorKey: '' }))).toMatchObject({
      subjectKind: 'aircraft',
      subjectKey: 'N123ZZ',
    })
  })

  it('leaves hidden lines out, oldest first', () => {
    const a = readyNote(readyLine({ id: 'a', saidAt: '2026-06-15T09:00:00.000Z' }))!
    const b = readyNote(readyLine({ id: 'b', saidAt: '2026-06-15T07:00:00.000Z' }))!
    const gone: TeamNote = { ...readyNote(readyLine({ id: 'c' }))!, hiddenAt: '2026-06-15T10:00:00.000Z' }
    expect(readyFromNotes([a, b, gone]).map((r) => r.id)).toEqual(['b', 'a'])
  })
})

describe('call results', () => {
  it('keeps each kind of carrier’s calls apart and hands them back whole', () => {
    const op = opCall()
    const ground: GroundCallEntry = {
      id: 'g1',
      carrierKey: 'van-test-1',
      at: '2026-06-15T09:00:00.000Z',
      by: 'Test Dispatcher',
      result: 'no_answer',
    }
    const big: BigLiftCallEntry = {
      id: 'b1',
      operatorKey: 'biglift-test',
      at: '2026-06-15T10:00:00.000Z',
      by: 'Test Dispatcher',
      result: 'wont_do',
      load: '2 pieces, 4,000 lb',
    }
    const notes = notNull([operatorCallNote(op), groundCallNote(ground), bigLiftCallNote(big)])
    expect(notes.map((n) => [n.id, n.subjectKind, n.subjectKey])).toEqual([
      ['opcall:c1', 'operator', 'TESTA'],
      ['gndcall:g1', 'ground_carrier', 'van-test-1'],
      ['blcall:b1', 'big_lift_carrier', 'biglift-test'],
    ])
    expect(callsFromNotes<CallLogEntry>(notes, 'operator')).toEqual([op])
    expect(callsFromNotes<GroundCallEntry>(notes, 'ground_carrier')).toEqual([ground])
    expect(callsFromNotes<BigLiftCallEntry>(notes, 'big_lift_carrier')).toEqual([big])
  })

  it('leaves hidden calls out, oldest first', () => {
    const early = operatorCallNote(opCall({ id: 'early', at: '2026-06-14T00:00:00.000Z' }))!
    const late = operatorCallNote(opCall({ id: 'late', at: '2026-06-15T00:00:00.000Z' }))!
    const mistake: TeamNote = { ...operatorCallNote(opCall({ id: 'oops' }))!, hiddenAt: '2026-06-15T09:00:00.000Z' }
    expect(callsFromNotes<CallLogEntry>([late, mistake, early], 'operator').map((c) => c.id)).toEqual(['early', 'late'])
  })

  it('puts the call’s note in the words and the caller in "who wrote it"', () => {
    expect(operatorCallNote(opCall())).toMatchObject({ body: 'Can go in two hours.', authorName: 'Test Dispatcher' })
    expect(operatorCallNote(opCall({ note: undefined }))!.body).toBe('')
  })
})

describe('what one browser saved before notes were shared', () => {
  const legacy = {
    tips: { added: [tip()], confirmed: { 'file:42': '2026-06-01T00:00:00.000Z' } },
    ready: [readyLine()],
    operatorCalls: [opCall()],
    groundCalls: [{ id: 'g1', carrierKey: 'van-test-1', at: '2026-06-15T09:00:00.000Z', by: 'Test Dispatcher', result: 'quoted' }],
    bigLiftCalls: [{ id: 'b1', operatorKey: 'biglift-test', at: '2026-06-15T10:00:00.000Z', by: 'Test Dispatcher', result: 'no_plane' }],
  }

  it('moves every kind over under ids that never change', () => {
    const first = legacyDeviceNotes(legacy)
    expect(first.map((n) => n.id).sort()).toEqual([
      'blcall:b1',
      'gndcall:g1',
      'opcall:c1',
      'ready:r1',
      'tip:added:t1',
      'tipok:file:42',
    ])
    // Running it again gives the same ids, so nothing doubles on the team list.
    expect(legacyDeviceNotes(legacy).map((n) => n.id)).toEqual(first.map((n) => n.id))
  })

  it('shrugs off broken or half-written storage', () => {
    expect(legacyDeviceNotes({})).toEqual([])
    expect(
      legacyDeviceNotes({
        tips: { added: 'nope', confirmed: null },
        ready: { oops: true },
        operatorCalls: [null, 7, { id: 'x' }, { id: 'y', operatorKey: 'TESTA', at: 'not a time', result: 'quoted' }],
        groundCalls: 'nope',
        bigLiftCalls: [[]],
      }),
    ).toEqual([])
  })
})
