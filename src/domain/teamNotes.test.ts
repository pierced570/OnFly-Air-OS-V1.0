import { describe, expect, it } from 'vitest'
import {
  applyNoteMerge,
  cleanNoteBody,
  DEVICE_KEEP,
  deviceOnlyLine,
  entryNote,
  formatNoteAge,
  isNoteOld,
  isReadyNoteLive,
  newNote,
  NOTE_MAX_LENGTH,
  noteAgeDays,
  noteCountLabel,
  noteEntry,
  notesFor,
  normalizeSubjectKey,
  normalizeTeamNote,
  planNoteMerge,
  pruneDeviceNotes,
  sortNotes,
  teamNoteToRow,
  type TeamNote,
} from './teamNotes'

const NOW = '2026-06-15T12:00:00.000Z'

const note = (over: Partial<TeamNote> = {}): TeamNote => ({
  id: 'n1',
  subjectKind: 'airport',
  subjectKey: 'KXYZ',
  kind: 'note',
  body: 'Gate code changes on the first of the month.',
  data: {},
  pinned: false,
  authorStaffId: 'staff-test',
  authorName: 'Test Dispatcher',
  createdAt: '2026-06-10T09:00:00.000Z',
  updatedAt: '2026-06-10T09:00:00.000Z',
  hiddenAt: null,
  ...over,
})

describe('note keys', () => {
  it('files an airport under one code however it was typed', () => {
    const icao = (c: string) => (c === 'XYZ' ? 'KXYZ' : null)
    expect(normalizeSubjectKey('airport', ' xyz ', icao)).toBe('KXYZ')
    expect(normalizeSubjectKey('airport', 'KXYZ', icao)).toBe('KXYZ')
    expect(normalizeSubjectKey('airport', 'oh22', icao)).toBe('OH22')
    expect(normalizeSubjectKey('airport', 'xyz')).toBe('XYZ')
    expect(normalizeSubjectKey('airport', '  ')).toBe('')
  })

  it('files an aircraft under its tail in capitals, no dashes or spaces', () => {
    expect(normalizeSubjectKey('aircraft', 'n123zz')).toBe('N123ZZ')
    expect(normalizeSubjectKey('aircraft', ' N-123 ZZ ')).toBe('N123ZZ')
  })

  it('leaves the app’s own ids alone', () => {
    expect(normalizeSubjectKey('operator', ' TESTA ')).toBe('TESTA')
    expect(normalizeSubjectKey('trip', 'trip-0042')).toBe('trip-0042')
    expect(normalizeSubjectKey('client', null)).toBe('')
  })
})

describe('writing a note', () => {
  it('saves one clean line with who wrote it and when', () => {
    const n = newNote({
      id: 'n9',
      subjectKind: 'operator',
      subjectKey: 'TESTA',
      body: '  Ask for the   night desk.\n',
      authorStaffId: 'staff-test',
      authorName: 'Test Dispatcher',
      nowIso: NOW,
    })
    expect(n).toMatchObject({
      id: 'n9',
      subjectKind: 'operator',
      subjectKey: 'TESTA',
      kind: 'note',
      body: 'Ask for the night desk.',
      pinned: false,
      authorStaffId: 'staff-test',
      authorName: 'Test Dispatcher',
      createdAt: NOW,
      hiddenAt: null,
    })
  })

  it('saves nothing for an empty line or a missing subject', () => {
    expect(newNote({ id: 'a', subjectKind: 'fbo', subjectKey: 'f1', body: '   ', nowIso: NOW })).toBeNull()
    expect(newNote({ id: 'a', subjectKind: 'fbo', subjectKey: ' ', body: 'x', nowIso: NOW })).toBeNull()
    expect(newNote({ id: '', subjectKind: 'fbo', subjectKey: 'f1', body: 'x', nowIso: NOW })).toBeNull()
  })

  it('falls back to "Dispatch" when nobody is named and caps the length', () => {
    const n = newNote({ id: 'a', subjectKind: 'trip', subjectKey: 't1', body: 'x'.repeat(5000), nowIso: NOW })!
    expect(n.authorName).toBe('Dispatch')
    expect(n.authorStaffId).toBeNull()
    expect(n.body).toHaveLength(NOTE_MAX_LENGTH)
    expect(cleanNoteBody(null)).toBe('')
  })

  it('wraps another record whole and hands it back', () => {
    const entry = { id: 'c1', result: 'no_answer', at: '2026-06-14T08:00:00.000Z' }
    const n = entryNote({
      id: 'opcall:c1',
      subjectKind: 'operator',
      subjectKey: 'TESTA',
      kind: 'call_result',
      entry,
      authorName: 'Test Dispatcher',
      at: entry.at,
    })!
    expect(n.kind).toBe('call_result')
    expect(n.createdAt).toBe(entry.at)
    expect(noteEntry<typeof entry>(n)).toEqual(entry)
    expect(noteEntry(note())).toBeNull()
    expect(entryNote({ id: 'x', subjectKind: 'operator', subjectKey: 'A', kind: 'tip', entry: {}, at: 'not a time' })).toBeNull()
  })
})

describe('reading a note back', () => {
  it('reads the app’s own shape and the shared list’s shape the same way', () => {
    const n = note({ pinned: true, hiddenAt: '2026-06-12T00:00:00.000Z' })
    expect(normalizeTeamNote(JSON.parse(JSON.stringify(n)))).toEqual(n)
    const row = { ...teamNoteToRow(n), updated_at: n.updatedAt }
    expect(normalizeTeamNote(row)).toEqual(n)
    expect(teamNoteToRow(n)).not.toHaveProperty('updated_at')
  })

  it('turns away anything that is not a note', () => {
    expect(normalizeTeamNote(null)).toBeNull()
    expect(normalizeTeamNote([])).toBeNull()
    expect(normalizeTeamNote({ ...note(), subjectKind: 'spaceship' })).toBeNull()
    expect(normalizeTeamNote({ ...note(), kind: 'rumour' })).toBeNull()
    expect(normalizeTeamNote({ ...note(), subjectKey: '' })).toBeNull()
    expect(normalizeTeamNote({ ...note(), createdAt: 'yesterday' })).toBeNull()
    expect(normalizeTeamNote({ ...note(), data: 'nope', authorName: '' })).toMatchObject({
      data: {},
      authorName: 'Dispatch',
    })
  })
})

describe('age', () => {
  it('marks a note old after 60 days and never before', () => {
    const fresh = note({ createdAt: '2026-04-16T12:00:00.000Z' }) // exactly 60 days
    const old = note({ createdAt: '2026-04-15T11:00:00.000Z' }) // 61 days
    expect(noteAgeDays(fresh, NOW)).toBe(60)
    expect(isNoteOld(fresh, NOW)).toBe(false)
    expect(isNoteOld(old, NOW)).toBe(true)
  })

  it('counts from the last "still true", and only notes and tips go old', () => {
    const confirmed = note({
      createdAt: '2026-01-01T00:00:00.000Z',
      data: { confirmedAt: '2026-06-01T00:00:00.000Z' },
    })
    expect(isNoteOld(confirmed, NOW)).toBe(false)
    expect(isNoteOld(note({ kind: 'tip', createdAt: '2026-01-01T00:00:00.000Z' }), NOW)).toBe(true)
    expect(isNoteOld(note({ kind: 'call_result', createdAt: '2026-01-01T00:00:00.000Z' }), NOW)).toBe(false)
  })

  it('keeps a ready-now line live for 24 hours', () => {
    const line = (createdAt: string, hiddenAt: string | null = null) =>
      note({ kind: 'ready_now', createdAt, hiddenAt })
    expect(isReadyNoteLive(line('2026-06-14T12:00:01.000Z'), NOW)).toBe(true)
    expect(isReadyNoteLive(line('2026-06-14T12:00:00.000Z'), NOW)).toBe(false)
    expect(isReadyNoteLive(line('2026-06-15T11:00:00.000Z', NOW), NOW)).toBe(false)
    expect(isReadyNoteLive(note(), NOW)).toBe(false)
  })

  it('says how long ago in plain words', () => {
    expect(formatNoteAge('2026-06-15T11:59:30.000Z', NOW)).toBe('just now')
    expect(formatNoteAge('2026-06-15T11:48:00.000Z', NOW)).toBe('12 min ago')
    expect(formatNoteAge('2026-06-15T09:00:00.000Z', NOW)).toBe('3 hr ago')
    expect(formatNoteAge('2026-06-14T10:00:00.000Z', NOW)).toBe('yesterday')
    expect(formatNoteAge('2026-06-10T12:00:00.000Z', NOW)).toBe('5 days ago')
    expect(formatNoteAge('2026-03-02T12:00:00.000Z', NOW)).toBe('2026-03-02')
    expect(formatNoteAge('nonsense', NOW)).toBe('')
  })
})

describe('lists', () => {
  it('puts pinned notes on top, then newest first', () => {
    const list = [
      note({ id: 'a', createdAt: '2026-06-01T00:00:00.000Z' }),
      note({ id: 'b', createdAt: '2026-06-03T00:00:00.000Z' }),
      note({ id: 'c', createdAt: '2026-05-01T00:00:00.000Z', pinned: true }),
      note({ id: 'd', createdAt: '2026-06-02T00:00:00.000Z' }),
    ]
    expect(sortNotes(list).map((n) => n.id)).toEqual(['c', 'b', 'd', 'a'])
    expect(list.map((n) => n.id)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('shows one subject’s notes and leaves out hidden ones and other kinds', () => {
    const all = [
      note({ id: 'a' }),
      note({ id: 'b', hiddenAt: NOW }),
      note({ id: 'c', subjectKey: 'KABC' }),
      note({ id: 'd', kind: 'tip' }),
      note({ id: 'e', subjectKind: 'fbo' }),
    ]
    expect(notesFor(all, 'airport', 'KXYZ').map((n) => n.id)).toEqual(['a'])
    expect(notesFor(all, 'airport', 'KXYZ', 'tip').map((n) => n.id)).toEqual(['d'])
    expect(notesFor(all, 'airport', '')).toEqual([])
  })

  it('counts in plain words', () => {
    expect(noteCountLabel(0)).toBe('')
    expect(noteCountLabel(1)).toBe('1 note')
    expect(noteCountLabel(4)).toBe('4 notes')
  })
})

describe('joining a device with the team list', () => {
  it('sends what only the device has and takes what only the team has', () => {
    const mine = [note({ id: 'mine' })]
    const theirs = [note({ id: 'theirs', authorName: 'Other Dispatcher' })]
    const plan = planNoteMerge(theirs, mine, new Set(['mine']))
    expect(plan.upload.map((n) => n.id)).toEqual(['mine'])
    expect(plan.adopt.map((n) => n.id)).toEqual(['theirs'])
    expect(plan.drop).toEqual([])
    expect(applyNoteMerge(mine, plan).map((n) => n.id).sort()).toEqual(['mine', 'theirs'])
  })

  it('never doubles a note both sides already have', () => {
    const same = note({ id: 'same' })
    const plan = planNoteMerge([same], [same], new Set())
    expect(plan).toEqual({ adopt: [], drop: [], upload: [] })
    expect(applyNoteMerge([same], plan)).toEqual([same])
  })

  it('takes the team’s copy when it changed there', () => {
    const here = note({ id: 'x', pinned: false })
    const there = note({ id: 'x', pinned: true, updatedAt: '2026-06-11T00:00:00.000Z' })
    const plan = planNoteMerge([there], [here], new Set())
    expect(plan.adopt).toEqual([there])
    expect(plan.upload).toEqual([])
    expect(applyNoteMerge([here], plan)).toEqual([there])
  })

  it('keeps the device’s copy when it changed here since, and sends it', () => {
    const here = note({ id: 'x', body: 'Edited here.' })
    const there = note({ id: 'x', updatedAt: '2026-06-11T00:00:00.000Z' })
    const plan = planNoteMerge([there], [here], new Set(['x']))
    expect(plan.adopt).toEqual([])
    expect(plan.upload).toEqual([here])
    expect(applyNoteMerge([here], plan)).toEqual([here])
  })

  it('lets a hide by the team win, and never sends that note again', () => {
    const here = note({ id: 'x' })
    const hidden = note({ id: 'x', hiddenAt: '2026-06-12T00:00:00.000Z', updatedAt: '2026-06-12T00:00:00.000Z' })
    const plan = planNoteMerge([hidden], [here], new Set(['x']))
    expect(plan).toEqual({ adopt: [], drop: ['x'], upload: [] })
    expect(applyNoteMerge([here], plan)).toEqual([])
    // A note hidden before this device ever saw it is simply not taken.
    expect(planNoteMerge([hidden], [], new Set())).toEqual({ adopt: [], drop: [], upload: [] })
  })

  it('sends a hide made on this device', () => {
    const hiddenHere = note({ id: 'x', hiddenAt: NOW })
    const plan = planNoteMerge([note({ id: 'x' })], [hiddenHere], new Set(['x']))
    expect(plan.upload).toEqual([hiddenHere])
    expect(plan.adopt).toEqual([])
  })
})

describe('trimming a device’s copy', () => {
  it('drops week-old ready-now lines and hidden notes the team already knows about', () => {
    const list = [
      note({ id: 'keep' }),
      note({ id: 'hidden-sent', hiddenAt: NOW }),
      note({ id: 'hidden-unsent', hiddenAt: NOW }),
      note({ id: 'ready-new', kind: 'ready_now', createdAt: '2026-06-14T00:00:00.000Z' }),
      note({ id: 'ready-old', kind: 'ready_now', createdAt: '2026-06-01T00:00:00.000Z' }),
    ]
    const kept = pruneDeviceNotes(list, new Set(['hidden-unsent']), NOW)
    expect(kept.map((n) => n.id)).toEqual(['keep', 'hidden-unsent', 'ready-new'])
  })

  it('keeps the newest call results per kind of carrier', () => {
    const calls: TeamNote[] = []
    for (let i = 0; i < DEVICE_KEEP.callResults + 3; i++) {
      calls.push(
        note({
          id: `c${i}`,
          kind: 'call_result',
          subjectKind: 'operator',
          createdAt: new Date(Date.parse('2026-01-01T00:00:00.000Z') + i * 60_000).toISOString(),
        }),
      )
    }
    const other = note({ id: 'g1', kind: 'call_result', subjectKind: 'ground_carrier', createdAt: '2025-01-01T00:00:00.000Z' })
    const kept = pruneDeviceNotes([...calls, other], new Set(), NOW)
    expect(kept).toHaveLength(DEVICE_KEEP.callResults + 1)
    expect(kept.some((n) => n.id === 'c0')).toBe(false)
    expect(kept.some((n) => n.id === 'c3')).toBe(true)
    expect(kept.some((n) => n.id === 'g1')).toBe(true)
  })
})

describe('the line shown when notes are not shared', () => {
  it('uses plain words', () => {
    const signIn = 'Saved on this device only. Sign in with a code to share with the team.'
    expect(deviceOnlyLine('signed_out')).toBe(signIn)
    expect(deviceOnlyLine('off')).toBe(signIn)
    expect(deviceOnlyLine('unreachable')).toMatch(/^Saved on this device only for now\./)
  })
})
