import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TeamNote } from '@/domain/teamNotes'
import type { TeamNotesRemote } from './teamNotesStore'

// Made-up data throughout: no real operator, person, phone or price.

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

/** A fresh copy of the store, as the browser gets after a reload. */
async function reload() {
  vi.resetModules()
  return import('./teamNotesStore')
}

type AuthState = ReturnType<TeamNotesRemote['authState']>

/** A stand-in for the sign-in and the shared list. */
function fakeTeam(opts: { state?: AuthState; reachable?: boolean } = {}) {
  const rows = new Map<string, TeamNote>()
  let clock = Date.parse('2026-06-15T12:00:00.000Z')
  const stamp = () => new Date((clock += 1000)).toISOString()
  const authListeners = new Set<() => void>()
  const live = { state: opts.state ?? ('signed_in' as AuthState), reachable: opts.reachable ?? true }
  const pulls: (string | null)[] = []
  const pushes: string[][] = []
  const remote: TeamNotesRemote = {
    authState: () => live.state,
    onAuthChange(fn) {
      authListeners.add(fn)
      return () => authListeners.delete(fn)
    },
    async pull(since) {
      pulls.push(since)
      if (!live.reachable) return null
      return [...rows.values()]
        .filter((n) => !since || n.updatedAt >= since)
        .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
    },
    async push(list) {
      pushes.push(list.map((n) => n.id))
      if (!live.reachable) return false
      for (const n of list) rows.set(n.id, { ...n, updatedAt: stamp() })
      return true
    },
  }
  return {
    rows,
    pulls,
    pushes,
    remote,
    /** Another dispatcher writes straight to the shared list. */
    write(note: TeamNote) {
      rows.set(note.id, { ...note, updatedAt: stamp() })
    },
    signIn() {
      live.state = 'signed_in'
      for (const l of authListeners) l()
    },
    setReachable(on: boolean) {
      live.reachable = on
    },
  }
}

const otherNote = (over: Partial<TeamNote> = {}): TeamNote => ({
  id: 'note:other-1',
  subjectKind: 'airport',
  subjectKey: 'KXYZ',
  kind: 'note',
  body: 'Ramp closes at dusk.',
  data: {},
  pinned: false,
  authorStaffId: 'staff-other',
  authorName: 'Other Dispatcher',
  createdAt: '2026-06-14T10:00:00.000Z',
  updatedAt: '2026-06-14T10:00:00.000Z',
  hiddenAt: null,
  ...over,
})

describe('teamNotesStore on one device', () => {
  beforeEach(() => store.clear())

  it('adds a note, newest first, and keeps it across a reload', async () => {
    const first = await reload()
    expect(first.addNote('airport', 'KXYZ', '   ')).toBeNull()
    const a = first.addNote('airport', 'KXYZ', 'Fuel truck is slow on Sundays.')!
    const b = first.addNote('airport', 'KXYZ', 'Use the north gate.')!
    first.addNote('operator', 'TESTA', 'Ask for the night desk.')
    expect(a.authorName).toBe('Dispatch')
    expect(first.countNotes('airport', 'KXYZ')).toBe(2)
    expect(first.listNotes('airport', 'KXYZ').map((n) => n.id).sort()).toEqual([a.id, b.id].sort())

    const second = await reload()
    expect(second.listNotes('airport', 'KXYZ').map((n) => n.body).sort()).toEqual([
      'Fuel truck is slow on Sundays.',
      'Use the north gate.',
    ])
    expect(second.listNotes('operator', 'TESTA')).toHaveLength(1)
    expect(second.listNotes('operator', 'NOBODY')).toHaveLength(0)
  })

  it('pins a note to the top and hides one without deleting it, across a reload', async () => {
    const first = await reload()
    const old = first.addNote('fbo', 'fbo-test', 'Forklift needs a day of notice.')!
    const hide = first.addNote('fbo', 'fbo-test', 'Entered by mistake.')!
    const newest = first.addNote('fbo', 'fbo-test', 'Closed for a private event Friday.')!
    expect(first.setNotePinned(old.id, true)).toBe(true)
    expect(first.setNotePinned(old.id, true)).toBe(false)
    expect(first.hideNote(hide.id)).toBe(true)
    expect(first.hideNote(hide.id)).toBe(false)
    expect(first.hideNote('nope')).toBe(false)

    const second = await reload()
    const shown = second.listNotes('fbo', 'fbo-test')
    expect(shown[0]!.id).toBe(old.id)
    expect(shown[0]!.pinned).toBe(true)
    expect(shown.map((n) => n.id)).toContain(newest.id)
    expect(shown.map((n) => n.id)).not.toContain(hide.id)
    // Hidden, not deleted: the row is still on file, marked.
    const kept = [...second.allTeamNotes()].find((n) => n.id === hide.id)
    expect(kept?.hiddenAt).toBeTruthy()
  })

  it('hands back the same list until something changes, and tells listeners', async () => {
    const notes = await reload()
    notes.addNote('trip', 'trip-1', 'Shipper wants a call at wheels up.')
    const before = notes.listNotes('trip', 'trip-1')
    expect(notes.listNotes('trip', 'trip-1')).toBe(before)
    const seen: string[] = []
    const off = notes.onTeamNotesChange(({ kinds, subjects }) => seen.push([...kinds].join() + '/' + [...subjects].join()))
    const v = notes.teamNotesVersion()
    notes.addNote('client', 'client-1', 'Prefers a text over a call.')
    expect(notes.teamNotesVersion()).toBe(v + 1)
    expect(seen).toEqual(['note/client'])
    expect(notes.listNotes('trip', 'trip-1')).not.toBe(before)
    off()
    notes.addNote('client', 'client-1', 'Second line.')
    expect(seen).toHaveLength(1)
  })

  it('moves this browser’s old tips, ready-now lines and call results in once', async () => {
    store.set(
      'onfly.operatorCalls.v1',
      JSON.stringify([{ id: 'c1', operatorKey: 'TESTA', at: '2026-06-15T08:30:00.000Z', by: 'Test Dispatcher', result: 'no_answer' }]),
    )
    store.set(
      'onfly.operatorTips.v1',
      JSON.stringify({
        added: [
          {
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
          },
        ],
        confirmed: {},
      }),
    )
    const first = await reload()
    expect([...first.allTeamNotes()].map((n) => n.id).sort()).toEqual(['opcall:c1', 'tip:added:t1'])
    // The old storage is left where it was, and is not read a second time.
    expect(store.has('onfly.operatorCalls.v1')).toBe(true)
    expect(first.hideNote('opcall:c1')).toBe(true)
    const second = await reload()
    expect([...second.allTeamNotes()].filter((n) => !n.hiddenAt).map((n) => n.id)).toEqual(['tip:added:t1'])
  })

  it('shrugs off broken storage', async () => {
    store.set('onfly.teamNotes.v1', '{not json')
    store.set('onfly.teamNotes.unsent.v1', '"nope"')
    store.set('onfly.operatorTips.v1', '{not json')
    const notes = await reload()
    expect([...notes.allTeamNotes()]).toEqual([])
    expect(notes.addNote('airport', 'KXYZ', 'Still works.')).not.toBeNull()
  })
})

describe('teamNotesStore with the team', () => {
  beforeEach(() => store.clear())

  it('says notes are on this device only until someone signs in with a code', async () => {
    const notes = await reload()
    expect(notes.teamNotesStatus()).toMatchObject({ mode: 'checking', shared: false, line: null })
    const team = fakeTeam({ state: 'signed_out' })
    notes.__resetTeamNotesForTests({ remote: team.remote })
    notes.addNote('airport', 'KXYZ', 'Written before signing in.')
    await notes.syncTeamNotes()
    expect(notes.teamNotesStatus()).toEqual({
      mode: 'signed_out',
      shared: false,
      line: 'Saved on this device only. Sign in with a code to share with the team.',
    })
    expect(team.pulls).toEqual([])
    expect(team.rows.size).toBe(0)
  })

  it('sends this device’s notes once on the first signed-in load, then reads the team’s', async () => {
    const notes = await reload()
    const team = fakeTeam({ state: 'signed_out' })
    notes.__resetTeamNotesForTests({ remote: team.remote })
    const mine = notes.addNote('operator', 'TESTA', 'Ask for the night desk.')!
    team.write(otherNote())

    notes.startTeamNotesSync()
    await notes.syncTeamNotes()
    team.signIn()
    await notes.syncTeamNotes()

    expect(notes.teamNotesStatus()).toEqual({ mode: 'shared', shared: true, line: null })
    expect([...team.rows.keys()].sort()).toEqual([mine.id, 'note:other-1'].sort())
    expect(notes.listNotes('airport', 'KXYZ').map((n) => n.authorName)).toEqual(['Other Dispatcher'])

    // Nothing is sent twice, and only what changed since is asked for.
    await notes.syncTeamNotes()
    await notes.syncTeamNotes()
    expect(team.pushes).toEqual([[mine.id]])
    expect(team.rows.size).toBe(2)
    expect(team.pulls[0]).toBeNull()
    expect(team.pulls.at(-1)).not.toBeNull()
    expect([...notes.allTeamNotes()]).toHaveLength(2)
  })

  it('does not double anything when the same browser loads again', async () => {
    const first = await reload()
    const team = fakeTeam()
    first.__resetTeamNotesForTests({ remote: team.remote })
    first.addNote('trip', 'trip-1', 'Shipper wants a call at wheels up.')
    await first.syncTeamNotes()
    expect(team.rows.size).toBe(1)

    const second = await reload()
    second.__resetTeamNotesForTests({ remote: team.remote, wipe: false })
    await second.syncTeamNotes()
    expect(team.pushes).toHaveLength(1)
    expect(team.rows.size).toBe(1)
    expect(second.listNotes('trip', 'trip-1')).toHaveLength(1)
  })

  it('shows another dispatcher’s pin and hide', async () => {
    const notes = await reload()
    const team = fakeTeam()
    notes.__resetTeamNotesForTests({ remote: team.remote })
    team.write(otherNote({ id: 'note:a' }))
    team.write(otherNote({ id: 'note:b', body: 'Second.' }))
    await notes.syncTeamNotes()
    expect(notes.listNotes('airport', 'KXYZ')).toHaveLength(2)

    team.write(otherNote({ id: 'note:a', pinned: true }))
    team.write(otherNote({ id: 'note:b', body: 'Second.', hiddenAt: '2026-06-15T13:00:00.000Z' }))
    await notes.syncTeamNotes()
    const shown = notes.listNotes('airport', 'KXYZ')
    expect(shown.map((n) => [n.id, n.pinned])).toEqual([['note:a', true]])
  })

  it('sends a pin and a hide made here', async () => {
    const notes = await reload()
    const team = fakeTeam()
    notes.__resetTeamNotesForTests({ remote: team.remote })
    team.write(otherNote({ id: 'note:a' }))
    team.write(otherNote({ id: 'note:b' }))
    await notes.syncTeamNotes()
    notes.setNotePinned('note:a', true)
    notes.hideNote('note:b')
    await notes.syncTeamNotes()
    expect(team.rows.get('note:a')!.pinned).toBe(true)
    expect(team.rows.get('note:b')!.hiddenAt).toBeTruthy()
    // Still on the shared list — hidden, not deleted.
    expect(team.rows.size).toBe(2)
  })

  it('keeps working on this device when the team list cannot be reached, and catches up after', async () => {
    const notes = await reload()
    const team = fakeTeam({ reachable: false })
    notes.__resetTeamNotesForTests({ remote: team.remote })
    const mine = notes.addNote('ground_carrier', 'van-test-1', 'Liftgate is out this week.')!
    await notes.syncTeamNotes()
    expect(notes.teamNotesStatus()).toMatchObject({ mode: 'unreachable', shared: false })
    expect(notes.teamNotesStatus().line).toMatch(/^Saved on this device only for now\./)
    expect(notes.listNotes('ground_carrier', 'van-test-1')).toHaveLength(1)

    team.setReachable(true)
    await notes.syncTeamNotes()
    expect(notes.teamNotesStatus().shared).toBe(true)
    expect([...team.rows.keys()]).toEqual([mine.id])
  })
})

describe('tips, ready-now lines and call results ride on the team list', () => {
  beforeEach(() => store.clear())

  it('a call result logged here reaches the team, and one logged elsewhere shows up here', async () => {
    vi.resetModules()
    const notes = await import('./teamNotesStore')
    const finder = await import('./operatorFinderStore')
    const entries = await import('@/domain/teamNoteEntries')
    const team = fakeTeam()
    notes.__resetTeamNotesForTests({ remote: team.remote })

    const logged = finder.logOperatorCall({ operatorKey: 'TESTA', result: 'wont_do', note: 'Does not fly freight.' })
    await notes.syncTeamNotes()
    expect([...team.rows.keys()]).toEqual([`opcall:${logged.id}`])
    expect(team.rows.get(`opcall:${logged.id}`)).toMatchObject({
      subjectKind: 'operator',
      subjectKey: 'TESTA',
      kind: 'call_result',
      body: 'Does not fly freight.',
    })

    const v = finder.operatorFinderVersion()
    team.write(
      entries.operatorCallNote({
        id: 'elsewhere',
        operatorKey: 'TESTB',
        at: '2026-06-15T11:00:00.000Z',
        by: 'Other Dispatcher',
        result: 'no_answer',
      })!,
    )
    await notes.syncTeamNotes()
    expect(finder.listOperatorCalls('TESTB').map((c) => [c.by, c.result])).toEqual([['Other Dispatcher', 'no_answer']])
    expect(finder.getCallSummaries().get('TESTB')?.noAnswerStreak).toBe(1)
    expect(finder.operatorFinderVersion()).toBeGreaterThan(v)

    // Taking a call off the log hides it for everyone; the row stays on file.
    finder.removeOperatorCall(logged.id)
    expect(finder.listOperatorCalls('TESTA')).toEqual([])
    await notes.syncTeamNotes()
    expect(team.rows.get(`opcall:${logged.id}`)!.hiddenAt).toBeTruthy()
  })

  it('a tip and a ready-now line added here reach the team', async () => {
    vi.resetModules()
    const notes = await import('./teamNotesStore')
    const intel = await import('./finderIntelStore')
    const team = fakeTeam()
    notes.__resetTeamNotesForTests({ remote: team.remote })

    intel.addTip({
      id: 'added:t1',
      airport: 'IAD',
      operatorKey: 'TESTA',
      operatorName: 'Test Air',
      aircraft: 'Caravan',
      cls: null,
      howOften: 'Sometimes',
      text: 'Test Air sometimes has a Caravan at IAD.',
      saidBy: 'Test Dispatcher',
      at: new Date().toISOString(),
    })
    intel.confirmTip('added:t1')
    intel.addReady([
      {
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
        note: '',
        saidAt: new Date().toISOString(),
        source: 'typed',
      },
    ])
    expect(intel.getReadyNow()).toHaveLength(1)
    await notes.syncTeamNotes()
    expect([...team.rows.values()].map((n) => `${n.kind}:${n.subjectKind}:${n.subjectKey}`).sort()).toEqual([
      'ready_now:airport:KIAD',
      'tip:airport:KIAD',
      'tip_confirm:tip:added:t1',
    ])
  })
})
