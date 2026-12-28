import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DirectoryPack, OwnerFields, OwnerSeed } from '@/domain/operatorDirectory'
import type { OperatorMark, StatusRuleSetting } from '@/domain/operatorMarks'
import type { OperatorMarksRemote } from './operatorMarksStore'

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

/** Who is using this device. Swapped per test. */
const who = { current: null as { id: string; name: string; is_admin: boolean } | null }
const DISPATCHER = { id: 'staff-test', name: 'Test Dispatcher', is_admin: false }
const ADMIN = { id: 'staff-admin', name: 'Test Admin', is_admin: true }

vi.mock('@/lib/staffStore', () => ({
  getSession: () => who.current,
}))

/** A fresh copy of the store, as the browser gets after a reload. */
async function reload() {
  vi.resetModules()
  return import('./operatorMarksStore')
}

type AuthState = ReturnType<OperatorMarksRemote['authState']>

/** A stand-in for the sign-in and the shared list, with the shared list's own rules. */
function fakeTeam(opts: { state?: AuthState; reachable?: boolean } = {}) {
  const rows = new Map<string, OperatorMark>()
  let clock = Date.parse('2026-06-15T12:00:00.000Z')
  const stamp = () => new Date((clock += 1000)).toISOString()
  const authListeners = new Set<() => void>()
  const live = {
    state: opts.state ?? ('signed_in' as AuthState),
    reachable: opts.reachable ?? true,
    rule: null as StatusRuleSetting | null,
    /** False: the switch cannot be read, though marks can. */
    ruleReadable: true,
  }
  const pulls: (string | null)[] = []
  const pushes: [string, OwnerFields][] = []
  const rulePushes: StatusRuleSetting[] = []

  function save(operatorKey: string, patch: OwnerFields, by: { id: string; name: string }): OperatorMark {
    const here = rows.get(operatorKey)
    const at = stamp()
    const statusChanged = patch.status !== undefined && patch.status !== here?.fields.status
    const next: OperatorMark = {
      operatorKey,
      fields: { ...here?.fields, ...patch },
      updatedById: by.id,
      updatedByName: by.name,
      updatedAt: at,
      statusById: statusChanged ? by.id : (here?.statusById ?? null),
      statusByName: statusChanged ? by.name : (here?.statusByName ?? ''),
      statusAt: statusChanged ? at : (here?.statusAt ?? null),
    }
    rows.set(operatorKey, next)
    return next
  }

  const remote: OperatorMarksRemote = {
    authState: () => live.state,
    onAuthChange(fn) {
      authListeners.add(fn)
      return () => authListeners.delete(fn)
    },
    async pull(since) {
      pulls.push(since)
      if (!live.reachable) return null
      return [...rows.values()]
        .filter((m) => !since || m.updatedAt >= since)
        .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
    },
    async push(operatorKey, patch) {
      pushes.push([operatorKey, { ...patch }])
      if (!live.reachable) return null
      const me = who.current ?? DISPATCHER
      const changesStatus = patch.status !== undefined && patch.status !== rows.get(operatorKey)?.fields.status
      // The shared list's own rule, as its trigger enforces it.
      if (changesStatus && live.rule?.rule === 'admins' && !me.is_admin) return 'refused'
      return save(operatorKey, patch, me)
    },
    async pullStatusRule() {
      if (!live.reachable || !live.ruleReadable) return null
      return live.rule ?? { rule: 'everyone', by: '', at: '' }
    },
    async pushStatusRule(setting) {
      rulePushes.push(setting)
      if (!live.reachable) return false
      live.rule = setting
      return true
    },
  }
  return {
    rows,
    pulls,
    pushes,
    rulePushes,
    remote,
    live,
    /** Another dispatcher writes straight to the shared list. */
    write(operatorKey: string, patch: OwnerFields, by = { id: 'staff-other', name: 'Other Dispatcher' }) {
      return save(operatorKey, patch, by)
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

const EDITS_KEY = 'onfly.operatorOwner.v1'

beforeEach(() => {
  store.clear()
  who.current = DISPATCHER
})

describe('operator marks on one device', () => {
  it('keeps a change on this device and says so until someone signs in with a code', async () => {
    const marks = await reload()
    expect(marks.operatorMarksStatus()).toMatchObject({ mode: 'checking', shared: false, line: null })
    const team = fakeTeam({ state: 'signed_out' })
    marks.__resetOperatorMarksForTests({ remote: team.remote })

    expect(marks.saveOperatorEdit('TSTA', { status: 'Declined', notes: 'Stopped answering.' })).toBe(true)
    await marks.syncOperatorMarks()
    expect(marks.operatorMarksStatus()).toEqual({
      mode: 'signed_out',
      shared: false,
      line: 'Saved on this device only. Sign in with a code to share with the team.',
    })
    expect(team.pulls).toEqual([])
    expect(team.rows.size).toBe(0)

    const again = await reload()
    expect(again.operatorMarkLayers().edits).toEqual({ TSTA: { status: 'Declined', notes: 'Stopped answering.' } })
    expect(again.pendingOperatorStatus('TSTA')).toMatchObject({ by: 'Test Dispatcher' })
    expect(again.pendingOperatorStatus('TSTB')).toBeNull()
  })

  it('has nothing to save for an empty change, and shrugs off broken storage', async () => {
    store.set(EDITS_KEY, '{not json')
    store.set('onfly.operatorMarks.v1', '"nope"')
    store.set('onfly.finderStatusRule.v1', '[1,2]')
    const marks = await reload()
    expect(marks.operatorMarkLayers()).toEqual({ shared: {}, edits: {} })
    expect(marks.getStatusRule().rule).toBe('everyone')
    expect(marks.saveOperatorEdit('TSTA', {})).toBe(false)
    expect(marks.saveOperatorEdit('', { notes: 'x' })).toBe(false)
    expect(marks.saveOperatorEdit('TSTA', { notes: 'Still works.' })).toBe(true)
  })

  it('tells the finder when marks change, and screens when only the line changes', async () => {
    const marks = await reload()
    const team = fakeTeam({ state: 'signed_out' })
    marks.__resetOperatorMarksForTests({ remote: team.remote })
    let data = 0
    let screen = 0
    const offData = marks.onOperatorMarksChange(() => data++)
    const offScreen = marks.subscribeOperatorMarks(() => screen++)
    const before = marks.operatorMarkLayers()
    marks.saveOperatorEdit('TSTA', { phone: '555-0100' })
    expect(data).toBe(1)
    expect(screen).toBe(1)
    expect(marks.operatorMarkLayers()).not.toBe(before)
    await marks.syncOperatorMarks()
    // Only the "this device only" line appeared.
    expect(data).toBe(1)
    expect(screen).toBe(2)
    offData()
    offScreen()
  })
})

describe('operator marks with the team', () => {
  it('sends this device’s changes once on the first signed-in load, then reads the team’s', async () => {
    const marks = await reload()
    const team = fakeTeam({ state: 'signed_out' })
    marks.__resetOperatorMarksForTests({ remote: team.remote })
    marks.saveOperatorEdit('TSTA', { status: 'Declined', notes: 'Stopped answering.' })
    team.write('TSTB', { status: 'Approved', phone: '555-0111' })

    marks.startOperatorMarksSync()
    await marks.syncOperatorMarks()
    team.signIn()
    await marks.syncOperatorMarks()

    expect(marks.operatorMarksStatus()).toEqual({
      mode: 'shared',
      shared: true,
      line: 'Shared with the team. Everyone on the desk sees the same.',
    })
    expect(team.rows.get('TSTA')!.fields).toEqual({ status: 'Declined', notes: 'Stopped answering.' })
    expect(team.rows.get('TSTA')!.statusByName).toBe('Test Dispatcher')
    // What was sent is the team's now, and no longer waiting on this device.
    expect(marks.operatorMarkLayers()).toEqual({
      shared: {
        TSTA: { status: 'Declined', notes: 'Stopped answering.' },
        TSTB: { status: 'Approved', phone: '555-0111' },
      },
      edits: {},
    })
    expect(store.get(EDITS_KEY)).toBe('{}')
    expect(marks.pendingOperatorStatus('TSTA')).toBeNull()
    expect(marks.getOperatorMark('TSTB')!.statusByName).toBe('Other Dispatcher')

    // Nothing is sent twice, and only what changed since is asked for.
    await marks.syncOperatorMarks()
    await marks.syncOperatorMarks()
    expect(team.pushes).toEqual([['TSTA', { status: 'Declined', notes: 'Stopped answering.' }]])
    expect(team.pulls[0]).toBeNull()
    expect(team.pulls.at(-1)).not.toBeNull()
  })

  it('cuts an old saved form down to what it changed before sending it, once', async () => {
    // Saved by the old form: every field, though only the phone was changed.
    store.set(EDITS_KEY, JSON.stringify({ TSTA: { status: 'New', phone: '555-0177', notes: '' } }))
    const marks = await reload()
    const team = fakeTeam()
    marks.__resetOperatorMarksForTests({ remote: team.remote, wipe: false })
    const trims: OwnerSeed[] = []
    marks.setOperatorEditTrim((raw) => {
      trims.push(raw)
      return { TSTA: { phone: raw.TSTA!.phone } }
    })
    team.write('TSTA', { status: 'Approved' })

    await marks.syncOperatorMarks()
    // The stale "New" never reached the team: their status stands.
    expect(team.rows.get('TSTA')!.fields).toEqual({ status: 'Approved', phone: '555-0177' })
    expect(team.pushes).toEqual([['TSTA', { phone: '555-0177' }]])

    marks.saveOperatorEdit('TSTA', { status: 'New' })
    await marks.syncOperatorMarks()
    // A change made after that is sent as it is.
    expect(team.rows.get('TSTA')!.fields.status).toBe('New')
    expect(trims).toHaveLength(1)
  })

  it('does not double anything when the same browser loads again', async () => {
    const first = await reload()
    const team = fakeTeam()
    first.__resetOperatorMarksForTests({ remote: team.remote })
    first.saveOperatorEdit('TSTA', { phone: '555-0100' })
    await first.syncOperatorMarks()
    expect(team.pushes).toHaveLength(1)

    const second = await reload()
    second.__resetOperatorMarksForTests({ remote: team.remote, wipe: false })
    // The team's marks show straight away, before the shared list answers.
    expect(second.operatorMarkLayers().shared).toEqual({ TSTA: { phone: '555-0100' } })
    await second.syncOperatorMarks()
    expect(team.pushes).toHaveLength(1)
    expect(team.rows.size).toBe(1)
    expect(second.operatorMarkLayers()).toEqual({ shared: { TSTA: { phone: '555-0100' } }, edits: {} })
  })

  it('shows another dispatcher’s change on the next look', async () => {
    const marks = await reload()
    const team = fakeTeam()
    marks.__resetOperatorMarksForTests({ remote: team.remote })
    await marks.syncOperatorMarks()
    expect(marks.getOperatorMark('TSTA')).toBeNull()

    team.write('TSTA', { status: 'Want to work with', weCallThem: 'Test Air' })
    await marks.syncOperatorMarks()
    expect(marks.operatorMarkLayers().shared.TSTA).toEqual({ status: 'Want to work with', weCallThem: 'Test Air' })
    team.write('TSTA', { status: 'Approved' })
    await marks.syncOperatorMarks()
    expect(marks.operatorMarkLayers().shared.TSTA).toEqual({ status: 'Approved', weCallThem: 'Test Air' })
  })

  it('lets the last write win, field by field', async () => {
    const marks = await reload()
    const team = fakeTeam()
    marks.__resetOperatorMarksForTests({ remote: team.remote })
    team.write('TSTA', { status: 'Approved', phone: '555-0111', notes: 'Their note.' })
    await marks.syncOperatorMarks()

    // Both change the status; only the other dispatcher changes the phone.
    marks.saveOperatorEdit('TSTA', { status: 'Declined' })
    team.write('TSTA', { status: 'Cargo only', phone: '555-0122' })
    // Until it is sent, this device's change stands over the team's here.
    expect(marks.operatorMarkLayers().edits.TSTA).toEqual({ status: 'Declined' })
    await marks.syncOperatorMarks()

    expect(team.rows.get('TSTA')!.fields).toEqual({ status: 'Declined', phone: '555-0122', notes: 'Their note.' })
    expect(team.rows.get('TSTA')!.statusByName).toBe('Test Dispatcher')
    expect(marks.operatorMarkLayers()).toEqual({
      shared: { TSTA: { status: 'Declined', phone: '555-0122', notes: 'Their note.' } },
      edits: {},
    })
    // Nothing was removed along the way.
    expect(team.rows.size).toBe(1)
  })

  it('keeps working on this device when the team list cannot be reached, and catches up after', async () => {
    const marks = await reload()
    const team = fakeTeam({ reachable: false })
    marks.__resetOperatorMarksForTests({ remote: team.remote })
    marks.saveOperatorEdit('TSTA', { notes: 'Good on short notice.' })
    await marks.syncOperatorMarks()
    expect(marks.operatorMarksStatus()).toMatchObject({ mode: 'unreachable', shared: false })
    expect(marks.operatorMarksStatus().line).toMatch(/^Saved on this device only for now\./)
    expect(marks.operatorMarkLayers().edits).toEqual({ TSTA: { notes: 'Good on short notice.' } })

    team.setReachable(true)
    await marks.syncOperatorMarks()
    expect(marks.operatorMarksStatus().shared).toBe(true)
    expect(team.rows.get('TSTA')!.fields).toEqual({ notes: 'Good on short notice.' })
    expect(marks.operatorMarkLayers().edits).toEqual({})
  })

  it('keeps a change made while an earlier one was being sent', async () => {
    const marks = await reload()
    const team = fakeTeam()
    marks.__resetOperatorMarksForTests({ remote: team.remote })
    marks.saveOperatorEdit('TSTA', { phone: '555-0100' })
    const realPush = team.remote.push
    team.remote.push = async (key, patch) => {
      // Typed while the first save was on its way.
      if (team.pushes.length === 0) marks.saveOperatorEdit('TSTA', { notes: 'Typed meanwhile.' })
      return realPush(key, patch)
    }
    await marks.syncOperatorMarks()
    // The first save got there; what was typed meanwhile is still waiting.
    expect(team.rows.get('TSTA')!.fields).toEqual({ phone: '555-0100' })
    expect(marks.operatorMarkLayers().edits.TSTA).toMatchObject({ notes: 'Typed meanwhile.' })

    await marks.syncOperatorMarks()
    expect(team.rows.get('TSTA')!.fields).toEqual({ phone: '555-0100', notes: 'Typed meanwhile.' })
    expect(team.pushes.at(-1)).toEqual(['TSTA', { notes: 'Typed meanwhile.' }])
    expect(marks.operatorMarkLayers().edits).toEqual({})
  })
})

describe('who may change a status', () => {
  it('lets everyone change a status until the switch says admins only', async () => {
    const marks = await reload()
    const team = fakeTeam()
    marks.__resetOperatorMarksForTests({ remote: team.remote })
    await marks.syncOperatorMarks()
    expect(marks.getStatusRule().rule).toBe('everyone')
    expect(marks.mayChangeOperatorStatus()).toBe(true)

    team.live.rule = { rule: 'admins', by: 'Test Admin', at: '2026-06-15T11:00:00.000Z' }
    await marks.syncOperatorMarks()
    expect(marks.getStatusRule()).toEqual({ rule: 'admins', by: 'Test Admin', at: '2026-06-15T11:00:00.000Z' })
    expect(marks.mayChangeOperatorStatus()).toBe(false)

    // A status alone is not saved; the rest of a change still is.
    expect(marks.saveOperatorEdit('TSTA', { status: 'Approved' })).toBe(false)
    expect(marks.saveOperatorEdit('TSTA', { status: 'Approved', phone: '555-0100' })).toBe(true)
    await marks.syncOperatorMarks()
    expect(team.rows.get('TSTA')!.fields).toEqual({ phone: '555-0100' })

    who.current = ADMIN
    expect(marks.mayChangeOperatorStatus()).toBe(true)
    expect(marks.saveOperatorEdit('TSTA', { status: 'Approved' })).toBe(true)
    await marks.syncOperatorMarks()
    expect(team.rows.get('TSTA')!.fields.status).toBe('Approved')
    expect(team.rows.get('TSTA')!.statusByName).toBe('Test Admin')
  })

  it('drops a status change made before the switch was turned, and still sends the rest', async () => {
    const marks = await reload()
    const team = fakeTeam({ state: 'signed_out' })
    marks.__resetOperatorMarksForTests({ remote: team.remote })
    marks.saveOperatorEdit('TSTA', { status: 'Declined', notes: 'Stopped answering.' })
    team.write('TSTA', { status: 'Approved' })
    team.live.rule = { rule: 'admins', by: 'Test Admin', at: '2026-06-15T11:00:00.000Z' }

    team.signIn()
    await marks.syncOperatorMarks()
    expect(team.rows.get('TSTA')!.fields).toEqual({ status: 'Approved', notes: 'Stopped answering.' })
    expect(team.pushes).toEqual([['TSTA', { notes: 'Stopped answering.' }]])
    expect(marks.operatorMarkLayers().edits).toEqual({})
    expect(marks.pendingOperatorStatus('TSTA')).toBeNull()
  })

  it('takes the shared list’s word when it turns a status change down', async () => {
    const marks = await reload()
    const team = fakeTeam()
    // The switch says admins only, but this device cannot read it.
    team.live.rule = { rule: 'admins', by: 'Test Admin', at: '2026-06-15T11:00:00.000Z' }
    team.live.ruleReadable = false
    marks.__resetOperatorMarksForTests({ remote: team.remote })
    expect(marks.mayChangeOperatorStatus()).toBe(true)
    marks.saveOperatorEdit('TSTA', { status: 'Declined', phone: '555-0100' })
    await marks.syncOperatorMarks()

    expect(marks.mayChangeOperatorStatus()).toBe(false)
    expect(team.rows.get('TSTA')!.fields).toEqual({ phone: '555-0100' })
    expect(marks.operatorMarkLayers().edits).toEqual({})
    expect(marks.operatorMarksStatus().shared).toBe(true)

    // Back to everyone: the lock lifts on the next look.
    team.live.rule = { rule: 'everyone', by: 'Test Admin', at: '2026-06-15T11:30:00.000Z' }
    team.live.ruleReadable = true
    await marks.syncOperatorMarks()
    expect(marks.mayChangeOperatorStatus()).toBe(true)
  })

  it('lets only an admin turn the switch, and sends it to the team', async () => {
    const marks = await reload()
    const team = fakeTeam({ state: 'signed_out' })
    marks.__resetOperatorMarksForTests({ remote: team.remote })
    expect(marks.setStatusRule('admins')).toBe(false)
    expect(marks.getStatusRule().rule).toBe('everyone')

    who.current = ADMIN
    expect(marks.setStatusRule('admins')).toBe(true)
    expect(marks.getStatusRule()).toMatchObject({ rule: 'admins', by: 'Test Admin' })
    // Kept across a reload on this device, and sent once signed in.
    const again = await reload()
    again.__resetOperatorMarksForTests({ remote: team.remote, wipe: false })
    expect(again.getStatusRule().rule).toBe('admins')
    team.signIn()
    await again.syncOperatorMarks()
    expect(team.live.rule).toMatchObject({ rule: 'admins', by: 'Test Admin' })
    await again.syncOperatorMarks()
    expect(team.rulePushes).toHaveLength(1)

    who.current = DISPATCHER
    expect(again.mayChangeOperatorStatus()).toBe(false)
  })
})

describe('the finder card', () => {
  const pack: DirectoryPack = {
    version: 2,
    operators: [
      ['TSTA', 'Test Air Charter LLC', '135', 'Not sorted', 0, 'Exampleville, OH', 'Checked', 40, -82, 'Ohio Valley', 'Test Office', 10, 1],
    ],
    aircraft: [],
  }
  const seed: OwnerSeed = { TSTA: { status: 'Used before', weCallThem: 'Test Air', phone: '555-0100' } }

  it('shows the starting list, then the team’s mark, then this device’s unsent change', async () => {
    vi.resetModules()
    const finder = await import('./operatorFinderStore')
    const marks = await import('./operatorMarksStore')
    finder.__resetOperatorFinderForTests({ pack, seed })
    const team = fakeTeam()
    marks.__resetOperatorMarksForTests({ remote: team.remote })
    const card = () => finder.getFinderIndex().byKey.get('TSTA')!
    expect(card()).toMatchObject({ status: 'Used before', displayName: 'Test Air', phone: '555-0100' })

    team.write('TSTA', { status: 'Approved', phone: '555-0111' })
    await marks.syncOperatorMarks()
    expect(card()).toMatchObject({ status: 'Approved', displayName: 'Test Air', phone: '555-0111' })

    team.setReachable(false)
    finder.updateOperatorOwner('TSTA', { status: 'Declined' })
    expect(card()).toMatchObject({ status: 'Declined', phone: '555-0111' })
    expect(finder.operatorOwnerEdits()).toEqual({ TSTA: { status: 'Declined' } })
  })

  it('saves only the fields a person really changed on the form', async () => {
    vi.resetModules()
    const finder = await import('./operatorFinderStore')
    const marks = await import('./operatorMarksStore')
    finder.__resetOperatorFinderForTests({ pack, seed })
    const team = fakeTeam()
    marks.__resetOperatorMarksForTests({ remote: team.remote })
    team.write('TSTA', { status: 'Approved' })
    await marks.syncOperatorMarks()

    let told = 0
    const off = finder.subscribeOperatorFinder(() => told++)
    const before = finder.operatorFinderVersion()
    // The whole form comes in; only the notes differ from what the card shows.
    finder.updateOperatorOwner('TSTA', {
      status: 'Approved',
      weCallThem: 'Test Air',
      carriesMechanics: 'Unknown',
      cargoDoor: 'Unknown',
      phone: '555-0100',
      phoneConfirmed: false,
      workType: 'Not sorted',
      notes: 'Ask for the night desk.',
    })
    expect(finder.operatorOwnerEdits()).toEqual({ TSTA: { notes: 'Ask for the night desk.' } })
    expect(told).toBe(1)
    expect(finder.operatorFinderVersion()).toBeGreaterThan(before)
    // Saving the same thing again changes nothing and tells nobody.
    finder.updateOperatorOwner('TSTA', { notes: 'Ask for the night desk.' })
    expect(told).toBe(1)
    off()

    await marks.syncOperatorMarks()
    expect(team.pushes).toEqual([['TSTA', { notes: 'Ask for the night desk.' }]])
    expect(team.rows.get('TSTA')!.fields.status).toBe('Approved')
  })
})
