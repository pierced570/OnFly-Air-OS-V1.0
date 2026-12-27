/**
 * The real staff session, with a stubbed Supabase client and a stubbed
 * staff store. Nothing here talks to a backend.
 */

import { describe, expect, it, vi } from 'vitest'
import type { StaffMember } from '@/domain/staffAccess'
import { createStaffAuth, type StaffAuthClient, type StaffAuthStore } from './staffAuth'

type Session = { user?: { app_metadata?: Record<string, unknown> | null } | null } | null

/** Made-up people; mobiles are from the fictional 555-01xx range. */
const AVERY: StaffMember = {
  id: 'staff-avery',
  name: 'Avery Quinn',
  phone: '5555550142',
  is_admin: false,
  sections: ['board', 'financials'],
  active: true,
}
const JORDAN: StaffMember = {
  id: 'staff-jordan',
  name: 'Jordan Lake',
  phone: '5555550117',
  is_admin: true,
  sections: [],
  active: true,
}
const RILEY: StaffMember = {
  id: 'staff-riley',
  name: 'Riley Stone',
  phone: '5555550163',
  is_admin: false,
  sections: [],
  active: false,
}

const staffSession = (id: string): Session => ({ user: { app_metadata: { staff_id: id } } })
const portalSession: Session = { user: { app_metadata: { provider: 'email' } } }

const flush = async () => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve()
}

function stubStore(local: StaffMember | null, roster: StaffMember[] = [AVERY, JORDAN, RILEY]) {
  let session = local
  const subs = new Set<() => void>()
  const tell = () => {
    for (const fn of subs) fn()
  }
  const store = {
    getSession: () => session,
    subscribe: (fn: () => void) => {
      subs.add(fn)
      return () => {
        subs.delete(fn)
      }
    },
    adopt: vi.fn((id: string) => {
      const member = roster.find((m) => m.id === id && m.active) ?? null
      if (!member) return null
      if (session?.id !== member.id) {
        session = member
        tell()
      }
      return session
    }),
    logout: vi.fn(() => {
      session = null
      tell()
    }),
    refreshRoster: vi.fn(async () => 0),
  } satisfies StaffAuthStore
  return {
    store,
    /** What another part of the app does: choose a name, or sign out. */
    choose(member: StaffMember | null) {
      session = member
      tell()
    },
    /** Same person, fresh object — what a roster refresh produces. */
    refreshRow(member: StaffMember) {
      session = { ...member }
      tell()
    },
    roster,
  }
}

function stubClient(saved: Session = null) {
  let session = saved
  const callbacks: ((event: string, s: Session) => void)[] = []
  const emit = (event: string, s: Session) => {
    session = s
    for (const cb of callbacks) cb(event, s)
  }
  const invoke = vi.fn(
    async (_name: string, _options: { body: Record<string, unknown> }): Promise<{ data: unknown; error: unknown }> => ({
      data: { ok: true },
      error: null,
    }),
  )
  const verifyOtp = vi.fn(async (_params: { token_hash: string; type: 'magiclink' }) => ({
    data: { session: null as Session },
    error: null as { message?: string } | null,
  }))
  const signOut = vi.fn(async (_options?: { scope: 'local' }) => {
    emit('SIGNED_OUT', null)
  })
  const client = {
    auth: {
      getSession: vi.fn(async () => ({ data: { session } })),
      onAuthStateChange: (cb: (event: string, s: Session) => void) => {
        callbacks.push(cb)
        return { data: { subscription: { unsubscribe() {} } } }
      },
      verifyOtp,
      signOut,
    },
    functions: { invoke },
  } satisfies StaffAuthClient
  return {
    client,
    invoke,
    verifyOtp,
    signOut,
    emit,
    /** Make the next code check succeed and sign in as this staff member. */
    acceptCodeFor(id: string, name = 'Someone') {
      invoke.mockResolvedValueOnce({
        data: { ok: true, token_hash: 'hashed-token', staff: { id, name } },
        error: null,
      })
      verifyOtp.mockImplementationOnce(async () => {
        const s = staffSession(id)
        emit('SIGNED_IN', s)
        return { data: { session: s }, error: null }
      })
    },
  }
}

async function started(options: {
  client: ReturnType<typeof stubClient> | null
  local?: StaffMember | null
  roster?: StaffMember[]
}) {
  const s = stubStore(options.local ?? null, options.roster)
  const auth = createStaffAuth({
    client: options.client?.client ?? null,
    store: s.store,
    defer: (fn) => fn(),
  })
  auth.start()
  await flush()
  return { auth, ...s }
}

describe('with Supabase not configured', () => {
  it('is off, ready, and simply follows the name chosen on this device', async () => {
    const t = await started({ client: null, local: AVERY })
    expect(t.auth.getSnapshot()).toEqual({ state: 'off', staff: AVERY, ready: true })
    t.choose(JORDAN)
    expect(t.auth.getSnapshot().staff).toBe(JORDAN)
    t.choose(null)
    expect(t.auth.getSnapshot()).toEqual({ state: 'off', staff: null, ready: true })
  })

  it('has no codes to send or check', async () => {
    const t = await started({ client: null, local: AVERY })
    expect(await t.auth.requestCode({ staff_id: 'staff-avery' })).toEqual({ ok: false, reason: 'off' })
    expect(await t.auth.verifyCode({ staff_id: 'staff-avery' }, '123456')).toEqual({
      ok: false,
      reason: 'off',
    })
  })

  it('sign-out clears the local choice', async () => {
    const t = await started({ client: null, local: AVERY })
    await t.auth.signOut()
    expect(t.store.logout).toHaveBeenCalledTimes(1)
    expect(t.auth.getSnapshot().staff).toBeNull()
  })
})

describe('on load', () => {
  it('is not ready until the saved session has been looked at', () => {
    const c = stubClient()
    const s = stubStore(AVERY)
    const auth = createStaffAuth({ client: c.client, store: s.store, defer: (fn) => fn() })
    expect(auth.getSnapshot()).toEqual({ state: 'signed_out', staff: null, ready: false })
  })

  it('no saved session: signed out, and the local choice is left alone', async () => {
    const c = stubClient(null)
    const t = await started({ client: c, local: AVERY })
    expect(t.auth.getSnapshot()).toEqual({ state: 'signed_out', staff: null, ready: true })
    expect(t.store.getSession()).toBe(AVERY)
    expect(t.store.adopt).not.toHaveBeenCalled()
    expect(c.signOut).not.toHaveBeenCalled()
  })

  it('a saved staff session for the person chosen here: signed in', async () => {
    const c = stubClient(staffSession('staff-avery'))
    const t = await started({ client: c, local: AVERY })
    expect(t.auth.getSnapshot()).toEqual({ state: 'signed_in', staff: AVERY, ready: true })
  })

  it('a saved staff session and nobody chosen here: that person becomes the identity', async () => {
    const c = stubClient(staffSession('staff-jordan'))
    const t = await started({ client: c, local: null })
    expect(t.store.adopt).toHaveBeenCalledWith('staff-jordan')
    expect(t.store.getSession()).toBe(JORDAN)
    expect(t.auth.getSnapshot()).toEqual({ state: 'signed_in', staff: JORDAN, ready: true })
  })

  it('a saved session for one person but another chosen here: the real session is ended', async () => {
    const c = stubClient(staffSession('staff-jordan'))
    const t = await started({ client: c, local: AVERY })
    expect(c.signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(t.store.getSession()).toBe(AVERY)
    expect(t.auth.getSnapshot()).toEqual({ state: 'signed_out', staff: null, ready: true })
  })

  it('a portal user is not staff: signed out, nothing touched, their session kept', async () => {
    const c = stubClient(portalSession)
    const t = await started({ client: c, local: AVERY })
    expect(t.auth.getSnapshot().state).toBe('signed_out')
    expect(t.store.getSession()).toBe(AVERY)
    expect(c.signOut).not.toHaveBeenCalled()
  })

  it('a staff_id anywhere but app_metadata does not count', async () => {
    const sneaky = { user: { app_metadata: {}, user_metadata: { staff_id: 'staff-jordan' } } }
    const c = stubClient(sneaky)
    const t = await started({ client: c, local: null })
    expect(t.auth.getSnapshot().state).toBe('signed_out')
    expect(t.store.adopt).not.toHaveBeenCalled()
  })

  it('a session for someone who is switched off or gone: signed out', async () => {
    const c = stubClient(staffSession('staff-riley'))
    const t = await started({ client: c, local: null })
    expect(t.store.refreshRoster).toHaveBeenCalled()
    expect(t.auth.getSnapshot()).toEqual({ state: 'signed_out', staff: null, ready: true })
    // The useless session is dropped, so this device goes back to the anon key.
    expect(c.signOut).toHaveBeenCalledWith({ scope: 'local' })
    const gc = stubClient(staffSession('staff-ghost'))
    const ghost = await started({ client: gc, local: null })
    expect(ghost.auth.getSnapshot().state).toBe('signed_out')
    expect(gc.signOut).toHaveBeenCalledTimes(1)
  })

  it('the roster is only re-read when the person is not already known here', async () => {
    const c = stubClient(staffSession('staff-jordan'))
    const t = await started({ client: c, local: null })
    expect(t.store.refreshRoster).not.toHaveBeenCalled()
  })

  it('still becomes ready when the saved session cannot be read', async () => {
    const c = stubClient()
    c.client.auth.getSession.mockRejectedValueOnce(new Error('storage blocked'))
    const t = await started({ client: c, local: AVERY })
    expect(t.auth.getSnapshot()).toEqual({ state: 'signed_out', staff: null, ready: true })
  })
})

describe('asking for a code', () => {
  it('calls the staff-login function with the person and the way to send it', async () => {
    const c = stubClient()
    const t = await started({ client: c })
    expect(await t.auth.requestCode({ staff_id: ' staff-avery ' })).toEqual({ ok: true })
    expect(c.invoke).toHaveBeenLastCalledWith('staff-login', {
      body: { action: 'request_code', staff_id: 'staff-avery', channel: 'sms' },
    })
    await t.auth.requestCode({ phone: '(555) 555-0142' }, 'sms')
    expect(c.invoke).toHaveBeenLastCalledWith('staff-login', {
      body: { action: 'request_code', phone: '(555) 555-0142', channel: 'sms' },
    })
    await t.auth.requestCode({ email: 'jordan@example.com' }, 'email')
    expect(c.invoke).toHaveBeenLastCalledWith('staff-login', {
      body: { action: 'request_code', email: 'jordan@example.com', channel: 'email' },
    })
  })

  it('sends one way of naming the person, the roster id first', async () => {
    const c = stubClient()
    const t = await started({ client: c })
    await t.auth.requestCode({ staff_id: 'staff-avery', phone: '5555550117', email: 'x@example.com' })
    expect(c.invoke.mock.calls.at(-1)![1].body).toEqual({
      action: 'request_code',
      staff_id: 'staff-avery',
      channel: 'sms',
    })
  })

  it('reports why a code did not go out', async () => {
    const c = stubClient()
    const t = await started({ client: c })
    c.invoke.mockResolvedValueOnce({ data: { ok: false, error: 'send_failed' }, error: null })
    expect(await t.auth.requestCode({ staff_id: 'staff-avery' })).toEqual({ ok: false, reason: 'send_failed' })
    c.invoke.mockResolvedValueOnce({ data: { ok: false, error: 'too_many', retry_after_s: 600 }, error: null })
    expect(await t.auth.requestCode({ staff_id: 'staff-avery' })).toEqual({ ok: false, reason: 'too_many' })
  })

  it('treats anything else as "could not reach sign-in"', async () => {
    const c = stubClient()
    const t = await started({ client: c })
    const unreachable = { ok: false, reason: 'unavailable' }
    c.invoke.mockResolvedValueOnce({ data: null, error: new Error('Failed to send a request') })
    expect(await t.auth.requestCode({ staff_id: 'staff-avery' })).toEqual(unreachable)
    c.invoke.mockResolvedValueOnce({ data: { ok: false, error: 'server_error' }, error: null })
    expect(await t.auth.requestCode({ staff_id: 'staff-avery' })).toEqual(unreachable)
    c.invoke.mockResolvedValueOnce({ data: 'not json', error: null })
    expect(await t.auth.requestCode({ staff_id: 'staff-avery' })).toEqual(unreachable)
    c.invoke.mockRejectedValueOnce(new Error('offline'))
    expect(await t.auth.requestCode({ staff_id: 'staff-avery' })).toEqual(unreachable)
  })
})

describe('checking a code', () => {
  it('swaps the token for a session and signs the person in', async () => {
    const c = stubClient()
    const t = await started({ client: c, local: AVERY })
    c.acceptCodeFor('staff-avery')
    const res = await t.auth.verifyCode({ staff_id: 'staff-avery' }, '123456')
    expect(res).toEqual({ ok: true, staff: AVERY })
    expect(c.invoke).toHaveBeenLastCalledWith('staff-login', {
      body: { action: 'verify_code', staff_id: 'staff-avery', code: '123456' },
    })
    expect(c.verifyOtp).toHaveBeenCalledWith({ token_hash: 'hashed-token', type: 'magiclink' })
    expect(t.auth.getSnapshot()).toEqual({ state: 'signed_in', staff: AVERY, ready: true })
  })

  it('the person who proved it becomes the identity, even if another name was chosen here', async () => {
    const c = stubClient()
    const t = await started({ client: c, local: AVERY })
    c.acceptCodeFor('staff-jordan')
    const res = await t.auth.verifyCode({ staff_id: 'staff-jordan' }, '123456')
    expect(res).toEqual({ ok: true, staff: JORDAN })
    expect(t.store.getSession()).toBe(JORDAN)
    expect(t.auth.getSnapshot()).toEqual({ state: 'signed_in', staff: JORDAN, ready: true })
    expect(c.signOut).not.toHaveBeenCalled()
  })

  it('goes by who the session says it is, not who the request named', async () => {
    const c = stubClient()
    const t = await started({ client: c, local: null })
    c.acceptCodeFor('staff-jordan')
    const res = await t.auth.verifyCode({ phone: '5555550117' }, '123456')
    expect(res).toEqual({ ok: true, staff: JORDAN })
  })

  it('a wrong code says how many tries are left and leaves everything as it was', async () => {
    const c = stubClient()
    const t = await started({ client: c, local: AVERY })
    c.invoke.mockResolvedValueOnce({ data: { ok: false, error: 'wrong_code', attempts_left: 3 }, error: null })
    expect(await t.auth.verifyCode({ staff_id: 'staff-avery' }, '000000')).toEqual({
      ok: false,
      reason: 'wrong_code',
      attemptsLeft: 3,
    })
    expect(c.verifyOtp).not.toHaveBeenCalled()
    expect(t.auth.getSnapshot().state).toBe('signed_out')
    expect(t.store.getSession()).toBe(AVERY)
  })

  it('passes on expired and too-many-tries', async () => {
    const c = stubClient()
    const t = await started({ client: c })
    c.invoke.mockResolvedValueOnce({ data: { ok: false, error: 'expired' }, error: null })
    expect(await t.auth.verifyCode({ staff_id: 'staff-avery' }, '123456')).toEqual({
      ok: false,
      reason: 'expired',
      attemptsLeft: undefined,
    })
    c.invoke.mockResolvedValueOnce({ data: { ok: false, error: 'too_many_attempts' }, error: null })
    expect(await t.auth.verifyCode({ staff_id: 'staff-avery' }, '123456')).toMatchObject({
      ok: false,
      reason: 'too_many_attempts',
    })
  })

  it('says the sign-in could not be finished when the token is refused', async () => {
    const c = stubClient()
    const t = await started({ client: c })
    c.invoke.mockResolvedValueOnce({ data: { ok: true, token_hash: 'hashed-token' }, error: null })
    c.verifyOtp.mockResolvedValueOnce({ data: { session: null }, error: { message: 'Token has expired' } })
    expect(await t.auth.verifyCode({ staff_id: 'staff-avery' }, '123456')).toEqual({
      ok: false,
      reason: 'session_failed',
    })
    expect(t.auth.getSnapshot().state).toBe('signed_out')
  })

  it('and when the server took the code but could not make a token', async () => {
    const c = stubClient()
    const t = await started({ client: c })
    c.invoke.mockResolvedValueOnce({ data: { ok: false, error: 'server_error' }, error: null })
    expect(await t.auth.verifyCode({ staff_id: 'staff-avery' }, '123456')).toMatchObject({
      reason: 'session_failed',
    })
    c.invoke.mockResolvedValueOnce({ data: { ok: true }, error: null })
    expect(await t.auth.verifyCode({ staff_id: 'staff-avery' }, '123456')).toMatchObject({
      reason: 'session_failed',
    })
    expect(c.verifyOtp).not.toHaveBeenCalled()
  })

  it('refuses a session for someone the roster on this device does not know', async () => {
    const c = stubClient()
    const t = await started({ client: c, local: null })
    c.acceptCodeFor('staff-ghost')
    expect(await t.auth.verifyCode({ staff_id: 'staff-ghost' }, '123456')).toEqual({
      ok: false,
      reason: 'session_failed',
    })
    expect(t.store.refreshRoster).toHaveBeenCalled()
    expect(t.auth.getSnapshot().state).toBe('signed_out')
    expect(c.signOut).toHaveBeenCalledWith({ scope: 'local' })
  })

  it('reports an unreachable function', async () => {
    const c = stubClient()
    const t = await started({ client: c })
    c.invoke.mockRejectedValueOnce(new Error('offline'))
    expect(await t.auth.verifyCode({ staff_id: 'staff-avery' }, '123456')).toEqual({
      ok: false,
      reason: 'unavailable',
    })
  })
})

describe('signing out', () => {
  it('ends the real session on this device and clears the local choice', async () => {
    const c = stubClient(staffSession('staff-avery'))
    const t = await started({ client: c, local: AVERY })
    await t.auth.signOut()
    await flush()
    expect(c.signOut).toHaveBeenCalledTimes(1)
    expect(c.signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(t.store.logout).toHaveBeenCalledTimes(1)
    expect(t.store.getSession()).toBeNull()
    expect(t.auth.getSnapshot()).toEqual({ state: 'signed_out', staff: null, ready: true })
  })

  it('with only a local choice it leaves the client alone (a portal sign-in is not ours to close)', async () => {
    const c = stubClient(portalSession)
    const t = await started({ client: c, local: AVERY })
    await t.auth.signOut()
    expect(c.signOut).not.toHaveBeenCalled()
    expect(t.store.logout).toHaveBeenCalledTimes(1)
  })
})

describe('staying in step', () => {
  it('a real session never outlives the local identity: logging out elsewhere ends it', async () => {
    const c = stubClient(staffSession('staff-avery'))
    const t = await started({ client: c, local: AVERY })
    t.choose(null)
    await flush()
    expect(c.signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(t.auth.getSnapshot().state).toBe('signed_out')
  })

  it('choosing another name on this device ends the first person’s real session', async () => {
    const c = stubClient(staffSession('staff-avery'))
    const t = await started({ client: c, local: AVERY })
    t.choose(JORDAN)
    await flush()
    expect(c.signOut).toHaveBeenCalledTimes(1)
    expect(t.auth.getSnapshot()).toEqual({ state: 'signed_out', staff: null, ready: true })
    // The second person is only chosen, not proven.
    expect(t.store.getSession()).toBe(JORDAN)
  })

  it('a roster refresh of the same person keeps them signed in, with the fresh row', async () => {
    const c = stubClient(staffSession('staff-avery'))
    const t = await started({ client: c, local: AVERY })
    t.refreshRow({ ...AVERY, sections: ['board'] })
    await flush()
    expect(c.signOut).not.toHaveBeenCalled()
    const snap = t.auth.getSnapshot()
    expect(snap.state).toBe('signed_in')
    expect(snap.staff?.sections).toEqual(['board'])
  })

  it('when the session ends by itself the local choice stays, unproven', async () => {
    const c = stubClient(staffSession('staff-avery'))
    const t = await started({ client: c, local: AVERY })
    c.emit('SIGNED_OUT', null)
    await flush()
    expect(t.auth.getSnapshot()).toEqual({ state: 'signed_out', staff: null, ready: true })
    expect(t.store.getSession()).toBe(AVERY)
    expect(t.store.logout).not.toHaveBeenCalled()
  })

  it('a token refresh for the same person changes nothing', async () => {
    const c = stubClient(staffSession('staff-avery'))
    const t = await started({ client: c, local: AVERY })
    const before = t.auth.getSnapshot()
    const seen = vi.fn()
    t.auth.subscribe(seen)
    t.store.adopt.mockClear()
    c.emit('TOKEN_REFRESHED', staffSession('staff-avery'))
    await flush()
    expect(t.auth.getSnapshot()).toBe(before)
    expect(seen).not.toHaveBeenCalled()
    expect(t.store.adopt).not.toHaveBeenCalled()
  })

  it('tells subscribers when the state changes, and stops when they leave', async () => {
    const c = stubClient()
    const t = await started({ client: c, local: AVERY })
    const seen = vi.fn()
    const leave = t.auth.subscribe(seen)
    c.acceptCodeFor('staff-avery')
    await t.auth.verifyCode({ staff_id: 'staff-avery' }, '123456')
    expect(seen).toHaveBeenCalled()
    const calls = seen.mock.calls.length
    leave()
    await t.auth.signOut()
    await flush()
    expect(seen.mock.calls.length).toBe(calls)
  })

  it('start() is safe to call twice', async () => {
    const c = stubClient(staffSession('staff-avery'))
    const t = await started({ client: c, local: AVERY })
    t.auth.start()
    await flush()
    expect(c.client.auth.getSession).toHaveBeenCalledTimes(1)
    expect(t.auth.getSnapshot().state).toBe('signed_in')
  })
})
