/**
 * The whole sign-in, end to end, in one process:
 *
 *   src/lib/staffAuth.ts
 *     -> the real @supabase/supabase-js client
 *       -> a stand-in for the network (no request leaves this process)
 *         -> the staff-login function's own rules (core.ts)
 *         -> a small stand-in for Supabase Auth's /verify and /logout
 *
 * It proves the pieces fit: the request the app sends is the one the
 * function reads, and the token the function returns is redeemed by the
 * client library the way the app asks it to.
 */

import { createClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import type { StaffMember } from '@/domain/staffAccess'
import {
  handleStaffLogin,
  type AuthUser,
  type StaffLoginDeps,
  type StaffRow,
} from '../../supabase/functions/staff-login/core.ts'
import { createStaffAuth, type StaffAuthStore } from './staffAuth'

const BASE = 'https://stand-in.supabase.invalid'
const ANON_KEY = 'anon-key-for-tests'
const NOON = Date.parse('2026-12-27T12:00:00Z')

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

const b64url = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')

function backend() {
  const roster: StaffRow[] = [AVERY, JORDAN].map((m) => ({
    id: m.id,
    name: m.name,
    phone: m.phone,
    email: null,
    is_admin: m.is_admin,
    active: m.active,
  }))
  const codes: { id: string; staff_id: string; code_hash: string; expires_at: string; attempts: number; used_at: string | null; created_at: number }[] = []
  const users = new Map<string, AuthUser & { email: string }>()
  const tokens = new Map<string, string>() // hashed token -> user email
  const sms: { to: string; body: string }[] = []
  const requests: { method: string; path: string; auth: string | null; body: unknown }[] = []
  let seq = 0

  const deps: StaffLoginDeps = {
    now: () => NOON,
    randomUint32: () => 246_810,
    pepper: 'pepper',
    emailDomain: 'staff.onfly.invalid',
    listActiveStaff: async () => roster.filter((r) => r.active),
    recentCodeTimes: async (id) => codes.filter((c) => c.staff_id === id).map((c) => c.created_at),
    insertCode: async (row) => {
      const id = `code-${++seq}`
      codes.push({ ...row, id, attempts: 0, used_at: null, created_at: NOON })
      return id
    },
    takeAttempt: async (id) =>
      codes
        .filter((c) => c.staff_id === id && !c.used_at && c.attempts < 5)
        .map((c) => {
          c.attempts += 1
          return { id: c.id, code_hash: c.code_hash, attempts: c.attempts }
        }),
    markCodeUsed: async (id, usedAt) => {
      const c = codes.find((x) => x.id === id)
      if (!c || c.used_at) return false
      c.used_at = usedAt
      return true
    },
    voidCodes: async (id, usedAt) => {
      for (const c of codes) if (c.staff_id === id && !c.used_at) c.used_at = usedAt
    },
    pruneCodes: async () => {},
    sendSms: async (to, body) => {
      sms.push({ to, body })
      return true
    },
    sendEmail: async () => true,
    createAuthUser: async (email, input) => {
      if (users.has(email)) return null
      const user = { id: `user-${++seq}`, email, ...input }
      users.set(email, user)
      return user
    },
    generateMagicLink: async (email) => {
      const user = users.get(email)
      if (!user) return null
      const hashedToken = `hashed-${++seq}`
      tokens.set(hashedToken, email)
      return { user, hashedToken, type: 'magiclink' }
    },
    updateAuthUser: async () => true,
    deleteAuthUser: async () => true,
    log: () => {},
  }

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })

  /** Stands in for the network. Only knows the three calls sign-in makes. */
  const fetchStandIn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const text = await request.text()
    const body = text ? JSON.parse(text) : null
    requests.push({
      method: request.method,
      path: url.pathname + url.search,
      auth: request.headers.get('authorization'),
      body,
    })
    if (url.origin !== BASE) return json({ error: 'not the stand-in' }, 500)

    if (request.method === 'POST' && url.pathname === '/functions/v1/staff-login') {
      return json(await handleStaffLogin(body, deps))
    }

    if (request.method === 'POST' && url.pathname === '/auth/v1/verify') {
      const email = body?.type === 'magiclink' ? tokens.get(body?.token_hash) : undefined
      const user = email ? users.get(email) : undefined
      if (!user) {
        return json({ code: 403, error_code: 'otp_expired', msg: 'Email link is invalid or has expired' }, 403)
      }
      tokens.delete(body.token_hash) // one use, like the real thing
      const expires_at = Math.floor(Date.now() / 1000) + 3600
      const claims = {
        sub: user.id,
        aud: 'authenticated',
        role: 'authenticated',
        exp: expires_at,
        email: user.email,
        app_metadata: user.app_metadata,
        user_metadata: user.user_metadata,
      }
      return json({
        access_token: `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(claims)}.signature`,
        token_type: 'bearer',
        expires_in: 3600,
        expires_at,
        refresh_token: 'refresh-1',
        user: {
          id: user.id,
          aud: 'authenticated',
          role: 'authenticated',
          email: user.email,
          app_metadata: user.app_metadata,
          user_metadata: user.user_metadata,
          created_at: new Date(NOON).toISOString(),
        },
      })
    }

    if (request.method === 'POST' && url.pathname === '/auth/v1/logout') {
      return new Response(null, { status: 204 })
    }
    return json({ error: 'not found' }, 404)
  }

  return { fetchStandIn: vi.fn(fetchStandIn), sms, users, tokens, requests, codes }
}

function localStore(initial: StaffMember | null) {
  let session = initial
  const subs = new Set<() => void>()
  const tell = () => {
    for (const fn of subs) fn()
  }
  const store: StaffAuthStore = {
    getSession: () => session,
    subscribe: (fn) => {
      subs.add(fn)
      return () => {
        subs.delete(fn)
      }
    },
    adopt: (id) => {
      const member = [AVERY, JORDAN].find((m) => m.id === id) ?? null
      if (member && session?.id !== member.id) {
        session = member
        tell()
      }
      return member
    },
    logout: () => {
      session = null
      tell()
    },
    refreshRoster: async () => 0,
  }
  return store
}

async function setUp(local: StaffMember | null = AVERY) {
  const be = backend()
  const client = createClient(BASE, ANON_KEY, {
    global: { fetch: be.fetchStandIn },
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  })
  const store = localStore(local)
  const auth = createStaffAuth({ client, store })
  auth.start()
  await vi.waitFor(() => expect(auth.getSnapshot().ready).toBe(true))
  const codeFromText = () => /\b(\d{6})\b/.exec(be.sms.at(-1)?.body ?? '')?.[1] ?? ''
  return { be, client, store, auth, codeFromText }
}

describe('staff sign-in through the real Supabase client', () => {
  it('starts signed out, with the local choice untouched', async () => {
    const t = await setUp()
    expect(t.auth.getSnapshot()).toEqual({ state: 'signed_out', staff: null, ready: true })
    expect(t.store.getSession()).toBe(AVERY)
  })

  it('texts a code, checks it, and ends with a real session carrying the staff id', async () => {
    const t = await setUp()

    expect(await t.auth.requestCode({ staff_id: 'staff-avery' })).toEqual({ ok: true })
    expect(t.be.sms).toEqual([
      { to: '5555550142', body: 'Your OnFly sign-in code is 246810. It expires in 10 minutes.' },
    ])
    const asked = t.be.requests.at(-1)!
    expect(asked.path).toBe('/functions/v1/staff-login')
    expect(asked.body).toEqual({ action: 'request_code', staff_id: 'staff-avery', channel: 'sms' })
    // Nobody is signed in yet, so the call goes out on the public key.
    expect(asked.auth).toBe(`Bearer ${ANON_KEY}`)

    const res = await t.auth.verifyCode({ staff_id: 'staff-avery' }, t.codeFromText())
    expect(res).toEqual({ ok: true, staff: AVERY })

    // The token was redeemed the way the app asked: as a sign-in link hash.
    const redeemed = t.be.requests.find((r) => r.path.startsWith('/auth/v1/verify'))!
    expect(redeemed.method).toBe('POST')
    expect(redeemed.body).toMatchObject({ type: 'magiclink', token_hash: expect.stringMatching(/^hashed-/) })
    // ...and it was a one-time token.
    expect(t.be.tokens.size).toBe(0)

    const { data } = await t.client.auth.getSession()
    expect(data.session?.user.app_metadata).toMatchObject({ staff_id: 'staff-avery', is_admin: false })
    expect(data.session?.user.email).toBe('staff-staff-avery@staff.onfly.invalid')
    expect(t.auth.getSnapshot()).toEqual({ state: 'signed_in', staff: AVERY, ready: true })
  })

  it('once signed in, every call carries the staff session instead of the public key', async () => {
    const t = await setUp()
    await t.auth.requestCode({ staff_id: 'staff-avery' })
    await t.auth.verifyCode({ staff_id: 'staff-avery' }, t.codeFromText())
    const { data } = await t.client.auth.getSession()
    await t.auth.requestCode({ staff_id: 'staff-jordan' })
    expect(t.be.requests.at(-1)!.auth).toBe(`Bearer ${data.session!.access_token}`)
    expect(t.be.requests.at(-1)!.auth).not.toBe(`Bearer ${ANON_KEY}`)
  })

  it('a wrong code comes back with the tries left and no session', async () => {
    const t = await setUp()
    await t.auth.requestCode({ staff_id: 'staff-avery' })
    expect(await t.auth.verifyCode({ staff_id: 'staff-avery' }, '000000')).toEqual({
      ok: false,
      reason: 'wrong_code',
      attemptsLeft: 4,
    })
    expect((await t.client.auth.getSession()).data.session).toBeNull()
    expect(t.be.requests.some((r) => r.path.startsWith('/auth/v1/verify'))).toBe(false)
    expect(t.auth.getSnapshot().state).toBe('signed_out')
  })

  it('a code with no code out reads as expired', async () => {
    const t = await setUp()
    expect(await t.auth.verifyCode({ staff_id: 'staff-avery' }, '246810')).toMatchObject({
      ok: false,
      reason: 'expired',
    })
  })

  it('the same code cannot sign in twice', async () => {
    const t = await setUp()
    await t.auth.requestCode({ staff_id: 'staff-avery' })
    const code = t.codeFromText()
    expect(await t.auth.verifyCode({ staff_id: 'staff-avery' }, code)).toMatchObject({ ok: true })
    expect(await t.auth.verifyCode({ staff_id: 'staff-avery' }, code)).toMatchObject({
      ok: false,
      reason: 'expired',
    })
    // Still signed in from the first time.
    expect(t.auth.getSnapshot().state).toBe('signed_in')
  })

  it('signing in as someone else replaces the name chosen on this device', async () => {
    const t = await setUp(AVERY)
    await t.auth.requestCode({ phone: '(555) 555-0117' })
    expect(t.be.sms.at(-1)?.to).toBe('5555550117')
    const res = await t.auth.verifyCode({ phone: '(555) 555-0117' }, t.codeFromText())
    expect(res).toEqual({ ok: true, staff: JORDAN })
    expect(t.store.getSession()).toBe(JORDAN)
    const { data } = await t.client.auth.getSession()
    expect(data.session?.user.app_metadata).toMatchObject({ staff_id: 'staff-jordan', is_admin: true })
  })

  it('sign-out ends the session on this device only and clears the local choice', async () => {
    const t = await setUp()
    await t.auth.requestCode({ staff_id: 'staff-avery' })
    await t.auth.verifyCode({ staff_id: 'staff-avery' }, t.codeFromText())
    await t.auth.signOut()
    const out = t.be.requests.find((r) => r.path.startsWith('/auth/v1/logout'))
    expect(out?.path).toBe('/auth/v1/logout?scope=local')
    expect((await t.client.auth.getSession()).data.session).toBeNull()
    expect(t.store.getSession()).toBeNull()
    await vi.waitFor(() =>
      expect(t.auth.getSnapshot()).toEqual({ state: 'signed_out', staff: null, ready: true }),
    )
  })

  it('never leaves this process', async () => {
    const t = await setUp()
    await t.auth.requestCode({ staff_id: 'staff-avery' })
    await t.auth.verifyCode({ staff_id: 'staff-avery' }, t.codeFromText())
    await t.auth.signOut()
    expect(t.be.requests.length).toBeGreaterThanOrEqual(4)
    expect(t.be.fetchStandIn).toHaveBeenCalledTimes(t.be.requests.length)
  })
})
