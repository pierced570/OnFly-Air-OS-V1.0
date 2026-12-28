import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BasePriorityEntry, BasePriorityList } from '@/domain/basePriority'
import type { SharedCallList } from '@/domain/callListShare'

// Made-up data throughout: no real operator, client, person or phone.

const store = vi.hoisted(() => {
  const map = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v)
    },
    removeItem: (k: string) => {
      map.delete(k)
    },
    clear: () => map.clear(),
  })
  return map
})

/** Who is using this device. */
const who = { current: { id: 'staff-test', name: 'Test Dispatcher', is_admin: false } }

vi.mock('@/lib/staffStore', () => ({
  getSession: () => who.current,
}))

import {
  __resetBasePriorityForTests,
  addPriorityEntry,
  basePriorityListStamp,
  basePriorityStatus,
  ensureBasePriorityList,
  getBasePriorityList,
  listBasePriorityLists,
  removePriorityEntry,
  subscribeBasePriority,
  syncBasePriority,
  updatePriorityEntry,
  type CallListsRemote,
} from './basePriorityStore'

const OLD_KEY = 'onfly.basePriority.v1'
const UNSENT_KEY = 'onfly.callLists.unsent.v1'

function entry(id: string, name: string, over: Partial<BasePriorityEntry> = {}): BasePriorityEntry {
  return {
    id,
    rank: 1,
    company_name: name,
    operator_id: null,
    match_status: 'unmatched',
    general_email: '',
    contact_phone: '',
    company_phone: '',
    phone_24hr: '',
    call_lines: [],
    notes: '',
    caps: { pax: true, cargo: true, hazmat: false, medevac: false, hrs24: false },
    call_out_time: '',
    usefulness: null,
    approval_tier: '',
    operator_base_icao: '',
    fleet_types_csv: '',
    aircraft_locations_csv: '',
    ...over,
  }
}

function list(id: string, entries: BasePriorityEntry[], over: Partial<BasePriorityList> = {}): BasePriorityList {
  return {
    id,
    client_name: 'Test Group',
    base_icao: id.split('__')[1] ?? null,
    base_label: 'Testville',
    entries: entries.map((e, i) => ({ ...e, rank: i + 1 })),
    ...over,
  }
}

const A = entry('e-a', 'Test Charter One')
const B = entry('e-b', 'Example Air Two')
const C = entry('e-c', 'Sample Freight Three')
const KAAA = 'test-group__KAAA'
const KBBB = 'test-group__KBBB'
/** The lists that ship with the app, in these tests. */
const START = [list(KAAA, [A, B]), list(KBBB, [C])]

type AuthState = ReturnType<CallListsRemote['authState']>

/** A stand-in for the sign-in and the shared list, with the shared list's own rules. */
function fakeTeam(opts: { state?: AuthState; reachable?: boolean } = {}) {
  const rows = new Map<string, SharedCallList>()
  let clock = Date.parse('2026-06-15T12:00:00.000Z')
  const stamp = () => new Date((clock += 1000)).toISOString()
  const authListeners = new Set<() => void>()
  const live = { state: opts.state ?? ('signed_in' as AuthState), reachable: opts.reachable ?? true }
  const pulls: (string | null)[] = []
  const pushes: BasePriorityList[] = []
  /** Runs while a list is on its way, to stand in for a person who keeps typing. */
  const during: { push: (() => void) | null } = { push: null }

  function save(sent: BasePriorityList, by: { id: string; name: string }): SharedCallList {
    const next = structuredClone(sent)
    const at = stamp()
    const was = rows.get(next.id)
    if (was) {
      // The shared list's own rule: nothing drops off a list unseen.
      const held = new Set([...next.entries, ...(next.removed ?? [])].map((e) => e.id))
      const carried = [
        ...was.list.entries.filter((e) => !held.has(e.id)).map((e) => ({ ...e, removed_at: at, removed_by: by.name })),
        ...(was.list.removed ?? []).filter((e) => !held.has(e.id)),
      ]
      if (carried.length) next.removed = [...(next.removed ?? []), ...carried]
    }
    const row: SharedCallList = { list: next, updatedById: by.id, updatedByName: by.name, updatedAt: at }
    rows.set(next.id, row)
    return row
  }

  const remote: CallListsRemote = {
    authState: () => live.state,
    onAuthChange(fn) {
      authListeners.add(fn)
      return () => authListeners.delete(fn)
    },
    async pull(since) {
      pulls.push(since)
      if (!live.reachable) return null
      return [...rows.values()]
        .filter((r) => !since || r.updatedAt >= since)
        .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
        .map((r) => structuredClone(r))
    },
    async push(sent) {
      pushes.push(structuredClone(sent))
      during.push?.()
      during.push = null
      if (!live.reachable) return null
      return structuredClone(save(sent, who.current))
    },
  }
  return {
    rows,
    pulls,
    pushes,
    during,
    remote,
    live,
    /** Another dispatcher saves straight to the shared list. */
    write(sent: BasePriorityList, by = { id: 'staff-other', name: 'Other Dispatcher' }) {
      return save(sent, by)
    },
  }
}

type Team = ReturnType<typeof fakeTeam>

/** The app opens, or the page is reloaded: storage is kept. */
function open(team?: Team) {
  __resetBasePriorityForTests(START, { remote: team?.remote, wipe: false })
}

const shown = (id: string) => getBasePriorityList(id)!
const names = (id: string) => shown(id).entries.map((e) => e.company_name)
const unsentIds = () => (JSON.parse(store.get(UNSENT_KEY) ?? '[]') as BasePriorityList[]).map((l) => l.id)

beforeEach(() => {
  store.clear()
})

describe('call lists on one device', () => {
  it('works with nobody signed in, and says it is on this device only', async () => {
    const team = fakeTeam({ state: 'signed_out' })
    open(team)
    updatePriorityEntry(KAAA, 'e-a', { notes: 'Ask for dispatch' })
    await syncBasePriority()

    expect(basePriorityStatus()).toMatchObject({
      shared: false,
      line: 'Saved on this device only. Sign in with a code to share with the team.',
    })
    expect(team.pushes).toEqual([])
    expect(basePriorityListStamp(KAAA, '2026-06-15T12:00:00.000Z')).toBe(
      'Changed on this device. Not shared with the team yet.',
    )
    // Only the list that changed is kept apart from the starting lists.
    expect(unsentIds()).toEqual([KAAA])

    open(team)
    expect(shown(KAAA).entries[0]!.notes).toBe('Ask for dispatch')
    expect(names(KBBB)).toEqual(['Sample Freight Three'])
  })

  it('shows the starting lists when storage holds rubbish', () => {
    store.set(UNSENT_KEY, '{not json')
    store.set('onfly.callLists.v1', '"nope"')
    store.set(OLD_KEY, '[1, null, {"id": 7}]')
    open()
    expect(listBasePriorityLists().map((l) => l.id)).toEqual([KAAA, KBBB])
    expect(names(KAAA)).toEqual(['Test Charter One', 'Example Air Two'])
  })

  it('tells the screen when a list changes and when the line changes', async () => {
    const team = fakeTeam()
    open(team)
    let calls = 0
    const off = subscribeBasePriority(() => calls++)
    updatePriorityEntry(KAAA, 'e-a', { notes: 'Ask for dispatch' })
    expect(calls).toBeGreaterThan(0)
    const before = calls
    await syncBasePriority()
    expect(calls).toBeGreaterThan(before)
    expect(basePriorityStatus().line).toBe('Shared with the team. Everyone on the desk sees the same.')
    off()
  })
})

describe('call lists shared with the team', () => {
  it("moves in a browser's old lists once: only the ones it changed", async () => {
    // The old app saved every list each time.
    store.set(OLD_KEY, JSON.stringify([list(KAAA, [A, B]), list(KBBB, [{ ...C, notes: 'Night line only' }])]))
    const team = fakeTeam()
    open(team)
    expect(unsentIds()).toEqual([KBBB])

    await syncBasePriority()
    expect(team.pushes.map((l) => l.id)).toEqual([KBBB])
    expect(team.rows.get(KBBB)?.list.entries[0]?.notes).toBe('Night line only')
    expect(basePriorityStatus().shared).toBe(true)

    // A reload, and another look, send nothing again.
    open(team)
    await syncBasePriority()
    await syncBasePriority()
    expect(team.pushes).toHaveLength(1)
    expect(shown(KBBB).entries[0]!.notes).toBe('Night line only')
  })

  it('sends a change made before signing in, once', async () => {
    const team = fakeTeam({ state: 'signed_out' })
    open(team)
    addPriorityEntry(KBBB, { company_name: 'Test Charter One', operator_id: 'op-test-1' })
    await syncBasePriority()
    expect(team.pushes).toEqual([])

    team.live.state = 'signed_in'
    await syncBasePriority()
    await syncBasePriority()
    expect(team.pushes.map((l) => l.id)).toEqual([KBBB])
    expect(team.rows.get(KBBB)?.list.entries.map((e) => e.company_name)).toEqual([
      'Sample Freight Three',
      'Test Charter One',
    ])
    expect(team.rows.get(KBBB)?.updatedByName).toBe('Test Dispatcher')
    expect(unsentIds()).toEqual([])
    expect(basePriorityListStamp(KBBB, '2026-06-15T12:00:03.000Z')).toBe('Last changed by Test Dispatcher, just now.')
  })

  it('shows what another dispatcher changed, over the starting list', async () => {
    const team = fakeTeam()
    open(team)
    await syncBasePriority()
    expect(names(KAAA)).toEqual(['Test Charter One', 'Example Air Two'])

    team.write(list(KAAA, [B, A, C]))
    team.write(list('new-group__KCCC', [A], { client_name: 'New Group' }))
    await syncBasePriority()

    expect(names(KAAA)).toEqual(['Example Air Two', 'Test Charter One', 'Sample Freight Three'])
    expect(listBasePriorityLists().map((l) => l.id)).toEqual(['new-group__KCCC', KAAA, KBBB])
    expect(team.pushes).toEqual([])
    expect(basePriorityListStamp(KAAA, '2026-06-15T13:00:01.000Z')).toBe('Last changed by Other Dispatcher, 1 hr ago.')
    // After that, only what changed since the last look is asked for.
    await syncBasePriority()
    expect(team.pulls).toEqual([null, null, team.rows.get('new-group__KCCC')!.updatedAt])
  })

  it("keeps the team's lists on screen after a reload with no network", async () => {
    const team = fakeTeam()
    open(team)
    team.write(list(KAAA, [B, A]))
    await syncBasePriority()

    team.live.reachable = false
    open(team)
    expect(names(KAAA)).toEqual(['Example Air Two', 'Test Charter One'])
    await syncBasePriority()
    expect(basePriorityStatus()).toMatchObject({
      shared: false,
      line: 'Saved on this device only for now. The team list could not be reached.',
    })
    expect(names(KAAA)).toEqual(['Example Air Two', 'Test Charter One'])
  })

  it('puts this device over the team: the later save stays, and an operator the other added is kept', async () => {
    const team = fakeTeam({ reachable: false })
    open(team)
    // Changed here while out of reach.
    updatePriorityEntry(KAAA, 'e-a', { notes: 'Mine' })
    await syncBasePriority()
    // Meanwhile another dispatcher changes the same operator and adds one.
    team.write(list(KAAA, [{ ...A, notes: 'Theirs' }, B, C]))

    team.live.reachable = true
    await syncBasePriority()

    const onTeam = team.rows.get(KAAA)!.list
    expect(onTeam.entries.map((e) => [e.company_name, e.notes])).toEqual([
      ['Test Charter One', 'Mine'],
      ['Example Air Two', ''],
      ['Sample Freight Three', ''],
    ])
    expect(onTeam.removed ?? []).toEqual([])
    expect(names(KAAA)).toEqual(['Test Charter One', 'Example Air Two', 'Sample Freight Three'])
    expect(team.rows.get(KAAA)!.updatedByName).toBe('Test Dispatcher')
    expect(unsentIds()).toEqual([])
  })

  it('keeps an operator taken off a list on file, and leaves it off for everyone', async () => {
    const team = fakeTeam()
    open(team)
    removePriorityEntry(KAAA, 'e-b')
    await syncBasePriority()

    const onTeam = team.rows.get(KAAA)!.list
    expect(onTeam.entries.map((e) => e.company_name)).toEqual(['Test Charter One'])
    expect(onTeam.removed?.map((e) => [e.company_name, e.removed_by])).toEqual([['Example Air Two', 'Test Dispatcher']])

    // Another dispatcher, still holding the old copy, changes a note: it stays off.
    team.write(list(KAAA, [{ ...A, notes: 'Theirs' }, B]))
    updatePriorityEntry(KAAA, 'e-a', { call_out_time: '2 hr' })
    await syncBasePriority()
    expect(names(KAAA)).toEqual(['Test Charter One'])
    expect(team.rows.get(KAAA)!.list.entries.map((e) => e.company_name)).toEqual(['Test Charter One'])
    expect(team.rows.get(KAAA)!.list.removed?.map((e) => e.company_name)).toEqual(['Example Air Two'])
  })

  it('keeps working when the team list cannot be reached, then catches up', async () => {
    const team = fakeTeam({ reachable: false })
    open(team)
    ensureBasePriorityList({ client_name: 'New Group', base_icao: 'KCCC', base_label: 'Sampleton' })
    await syncBasePriority()
    expect(basePriorityStatus().shared).toBe(false)
    expect(team.rows.size).toBe(0)
    expect(listBasePriorityLists().some((l) => l.id === 'new-group__KCCC')).toBe(true)

    team.live.reachable = true
    await syncBasePriority()
    expect(basePriorityStatus().shared).toBe(true)
    expect([...team.rows.keys()]).toEqual(['new-group__KCCC'])
  })

  it('sends again a list that changed while it was being sent', async () => {
    const team = fakeTeam()
    open(team)
    updatePriorityEntry(KAAA, 'e-a', { notes: 'First' })
    team.during.push = () => {
      updatePriorityEntry(KAAA, 'e-a', { notes: 'Second' })
    }
    await syncBasePriority()
    expect(team.rows.get(KAAA)!.list.entries[0]!.notes).toBe('First')
    expect(unsentIds()).toEqual([KAAA])

    await syncBasePriority()
    expect(team.rows.get(KAAA)!.list.entries[0]!.notes).toBe('Second')
    expect(unsentIds()).toEqual([])
    expect(team.pushes).toHaveLength(2)
  })

  it('does not send a list that already says what the team list says', async () => {
    const team = fakeTeam({ reachable: false })
    open(team)
    updatePriorityEntry(KAAA, 'e-a', { notes: 'Same words' })
    await syncBasePriority()
    team.write(list(KAAA, [{ ...A, notes: 'Same words' }, B]))

    team.live.reachable = true
    await syncBasePriority()
    expect(team.pushes).toEqual([])
    expect(unsentIds()).toEqual([])
    expect(team.rows.get(KAAA)!.updatedByName).toBe('Other Dispatcher')
  })
})
