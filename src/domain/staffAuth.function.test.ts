/**
 * The staff-login edge function's decisions, run against an in-memory
 * database, text sender and auth service. Nothing here touches Supabase.
 */

import { describe, expect, it } from 'vitest'
import {
  handleStaffLogin,
  hashLoginCode,
  type AuthUser,
  type AuthUserInput,
  type StaffLoginDeps,
  type StaffRow,
} from '../../supabase/functions/staff-login/core.ts'

const NOON = Date.parse('2026-12-27T12:00:00Z')
const MIN = 60_000
const PEPPER = 'test-pepper'

type Code = {
  id: string
  staff_id: string
  code_hash: string
  channel: string
  expires_at: string
  attempts: number
  used_at: string | null
  created_at: number
}

type StoredUser = AuthUser & { email: string }

/** Made-up people; mobiles are from the fictional 555-01xx range. */
function roster(): StaffRow[] {
  return [
    { id: 'staff-avery', name: 'Avery Quinn', phone: '(555) 555-0142', email: null, is_admin: false, active: true },
    { id: 'staff-jordan', name: 'Jordan Lake', phone: '5555550117', email: 'jordan@example.com', is_admin: true, active: true },
    { id: 'staff-riley', name: 'Riley Stone', phone: '5555550163', email: null, is_admin: false, active: false },
    { id: 'staff-blank', name: 'No Contact', phone: null, email: null, is_admin: false, active: true },
    { id: 'staff-mail', name: 'Email Only', phone: null, email: 'mail-only@example.com', is_admin: false, active: true },
    { id: 'Bad Id', name: 'Odd Id', phone: '5555550199', email: null, is_admin: false, active: true },
  ]
}

function world() {
  const w = {
    now: NOON,
    staff: roster(),
    codes: [] as Code[],
    sms: [] as { to: string; body: string }[],
    emails: [] as { to: string; subject: string; text: string }[],
    users: new Map<string, StoredUser>(),
    logs: [] as string[],
    /** Codes handed out next, oldest first. Default 123456. */
    draws: [] as number[],
    smsWorks: true as boolean | 'throw',
    emailWorks: true,
    deletable: true,
    linkType: 'magiclink',
    /** The one token Auth would still accept: the newest, unless the account changed since. */
    liveToken: null as string | null,
    seq: 0,
    created: 0,
    deleted: 0,
    updated: 0,
  }

  const deps: StaffLoginDeps = {
    now: () => w.now,
    randomUint32: () => w.draws.shift() ?? 123_456,
    pepper: PEPPER,
    emailDomain: 'staff.onfly.invalid',

    listActiveStaff: async () => w.staff.filter((s) => s.active),

    recentCodeTimes: async (staffId, sinceMs) =>
      w.codes.filter((c) => c.staff_id === staffId && c.created_at >= sinceMs).map((c) => c.created_at),
    insertCode: async (row) => {
      const id = `code-${++w.seq}`
      w.codes.push({ ...row, id, attempts: 0, used_at: null, created_at: w.now })
      return id
    },
    takeAttempt: async (staffId) =>
      w.codes
        .filter(
          (c) =>
            c.staff_id === staffId &&
            !c.used_at &&
            Date.parse(c.expires_at) > w.now &&
            c.attempts < 5,
        )
        .map((c) => {
          c.attempts += 1
          return { id: c.id, code_hash: c.code_hash, attempts: c.attempts }
        }),
    markCodeUsed: async (id, usedAt) => {
      const c = w.codes.find((x) => x.id === id)
      if (!c || c.used_at) return false
      c.used_at = usedAt
      return true
    },
    voidCodes: async (staffId, usedAt) => {
      for (const c of w.codes) {
        if (c.staff_id === staffId && !c.used_at) c.used_at = usedAt
      }
    },
    pruneCodes: async (olderThan) => {
      w.codes = w.codes.filter((c) => c.created_at >= Date.parse(olderThan))
    },

    sendSms: async (to, body) => {
      if (w.smsWorks === 'throw') throw new Error('carrier down')
      w.sms.push({ to, body })
      return w.smsWorks
    },
    sendEmail: async (to, subject, text) => {
      w.emails.push({ to, subject, text })
      return w.emailWorks
    },

    createAuthUser: async (email, input: AuthUserInput) => {
      if (w.users.has(email)) return null
      const user: StoredUser = { id: `user-${++w.seq}`, email, ...input }
      w.users.set(email, user)
      w.created += 1
      return user
    },
    generateMagicLink: async (email) => {
      const user = w.users.get(email)
      if (!user) return null
      w.liveToken = `token-${++w.seq}`
      return { user, hashedToken: w.liveToken, type: w.linkType }
    },
    updateAuthUser: async (id, input) => {
      for (const u of w.users.values()) {
        if (u.id === id) {
          u.app_metadata = input.app_metadata
          u.user_metadata = input.user_metadata
          w.updated += 1
          // Worst case: changing the account puts out any token already issued.
          w.liveToken = null
          return true
        }
      }
      return false
    },
    deleteAuthUser: async (id) => {
      if (!w.deletable) return false
      for (const [email, u] of w.users) {
        if (u.id === id) {
          w.users.delete(email)
          w.deleted += 1
          return true
        }
      }
      return false
    },

    log: (event, detail) => {
      w.logs.push(`${event} ${JSON.stringify(detail ?? {})}`)
    },
  }

  const call = (body: unknown) => handleStaffLogin(body, deps)
  return {
    w,
    deps,
    call,
    request: (who: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      call({ action: 'request_code', ...who, ...extra }),
    verify: (who: Record<string, unknown>, code: unknown) =>
      call({ action: 'verify_code', ...who, code }),
    advance: (ms: number) => {
      w.now += ms
    },
    /** The digits in the newest text or email. */
    lastCode: () => {
      const body = w.sms.at(-1)?.body ?? w.emails.at(-1)?.text ?? ''
      return /\b(\d{6})\b/.exec(body)?.[1] ?? ''
    },
  }
}

const AVERY = { staff_id: 'staff-avery' }
const JORDAN = { staff_id: 'staff-jordan' }

describe('request_code', () => {
  it('texts an active person a six-digit code that lasts ten minutes', async () => {
    const t = world()
    expect(await t.request(AVERY)).toEqual({ ok: true })
    expect(t.w.sms).toEqual([
      { to: '5555550142', body: 'Your OnFly sign-in code is 123456. It expires in 10 minutes.' },
    ])
    expect(t.w.emails).toEqual([])
    expect(t.w.codes).toHaveLength(1)
    const row = t.w.codes[0]!
    expect(row.staff_id).toBe('staff-avery')
    expect(row.channel).toBe('sms')
    expect(Date.parse(row.expires_at)).toBe(NOON + 10 * MIN)
    expect(row.attempts).toBe(0)
    expect(row.used_at).toBeNull()
  })

  it('stores only a hash, never the code', async () => {
    const t = world()
    await t.request(AVERY)
    const row = t.w.codes[0]!
    expect(row.code_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(row.code_hash).toBe(await hashLoginCode('staff-avery', '123456', PEPPER))
    expect(JSON.stringify(t.w.codes)).not.toContain('123456')
  })

  it('finds the person by mobile or by email too', async () => {
    const t = world()
    expect(await t.request({ phone: '+1 555-555-0142' })).toEqual({ ok: true })
    expect(t.w.sms.at(-1)?.to).toBe('5555550142')
    expect(await t.request({ email: 'JORDAN@example.com' })).toEqual({ ok: true })
    expect(t.w.sms.at(-1)?.to).toBe('5555550117')
    expect(t.w.codes.map((c) => c.staff_id)).toEqual(['staff-avery', 'staff-jordan'])
  })

  it('answers exactly the same for someone who is not there', async () => {
    const t = world()
    const real = await t.request(AVERY)
    const before = { codes: t.w.codes.length, sms: t.w.sms.length }
    const asks = [
      { staff_id: 'staff-nobody' },
      { staff_id: 'staff-riley' }, // switched off
      { phone: '5555550163' }, // switched off, by mobile
      { phone: '5555550000' },
      { email: 'nobody@example.com' },
      { staff_id: 'staff-blank' }, // nowhere to send it
      {},
    ]
    for (const who of asks) {
      expect(JSON.stringify(await t.request(who)), JSON.stringify(who)).toBe(JSON.stringify(real))
    }
    expect(t.w.codes.length).toBe(before.codes)
    expect(t.w.sms.length).toBe(before.sms)
    expect(t.w.emails).toEqual([])
  })

  it('emails when asked and the row has an email', async () => {
    const t = world()
    expect(await t.request(JORDAN, { channel: 'email' })).toEqual({ ok: true })
    expect(t.w.sms).toEqual([])
    expect(t.w.emails).toHaveLength(1)
    expect(t.w.emails[0]!.to).toBe('jordan@example.com')
    expect(t.w.emails[0]!.subject).toBe('Your OnFly sign-in code')
    expect(t.w.emails[0]!.text).toContain('Your OnFly sign-in code is 123456.')
    expect(t.w.codes[0]!.channel).toBe('email')
  })

  it('falls back to the way it can reach the person', async () => {
    const t = world()
    // Asked for email, but no email on the row: text.
    await t.request(AVERY, { channel: 'email' })
    expect(t.w.sms).toHaveLength(1)
    expect(t.w.emails).toHaveLength(0)
    // No mobile on the row: email.
    await t.request({ staff_id: 'staff-mail' })
    expect(t.w.emails.at(-1)?.to).toBe('mail-only@example.com')
  })

  it('gives each request its own code', async () => {
    const t = world()
    t.w.draws = [111_111, 222_222]
    await t.request(AVERY)
    await t.request(AVERY)
    expect(t.w.sms.map((m) => /\d{6}/.exec(m.body)?.[0])).toEqual(['111111', '222222'])
    expect(new Set(t.w.codes.map((c) => c.code_hash)).size).toBe(2)
  })

  it('stops at five codes in an hour and opens again afterwards', async () => {
    const t = world()
    for (let i = 0; i < 5; i += 1) {
      expect(await t.request(AVERY)).toEqual({ ok: true })
      t.advance(MIN)
    }
    const sixth = await t.request(AVERY)
    expect(sixth).toEqual({ ok: false, error: 'too_many', retry_after_s: 55 * 60 })
    expect(t.w.sms).toHaveLength(5)
    expect(t.w.codes).toHaveLength(5)
    // Someone else is not held back by it.
    expect(await t.request(JORDAN)).toEqual({ ok: true })
    t.advance(55 * MIN)
    expect(await t.request(AVERY)).toEqual({ ok: true })
  })

  it('says so when the text could not be sent, and that code can never be used', async () => {
    const t = world()
    t.w.smsWorks = false
    expect(await t.request(AVERY)).toEqual({ ok: false, error: 'send_failed' })
    expect(t.w.codes[0]!.used_at).not.toBeNull()
    expect(await t.verify(AVERY, '123456')).toEqual({ ok: false, error: 'expired' })
  })

  it('treats a sender that blows up as a failed send', async () => {
    const t = world()
    t.w.smsWorks = 'throw'
    expect(await t.request(AVERY)).toEqual({ ok: false, error: 'send_failed' })
    expect(t.w.codes[0]!.used_at).not.toBeNull()
  })

  it('a failed resend leaves the code that did arrive working', async () => {
    const t = world()
    t.w.draws = [111_111, 222_222]
    await t.request(AVERY)
    t.w.smsWorks = false
    expect(await t.request(AVERY)).toEqual({ ok: false, error: 'send_failed' })
    expect(await t.verify(AVERY, '222222')).toMatchObject({ ok: false, error: 'wrong_code' })
    expect(await t.verify(AVERY, '111111')).toMatchObject({ ok: true })
  })

  it('counts failed sends toward the hourly limit', async () => {
    const t = world()
    t.w.smsWorks = false
    for (let i = 0; i < 5; i += 1) await t.request(AVERY)
    t.w.smsWorks = true
    expect(await t.request(AVERY)).toMatchObject({ ok: false, error: 'too_many' })
  })

  it('reports a failed email the same way', async () => {
    const t = world()
    t.w.emailWorks = false
    expect(await t.request(JORDAN, { channel: 'email' })).toEqual({ ok: false, error: 'send_failed' })
  })

  it('clears out codes more than two days old', async () => {
    const t = world()
    await t.request(AVERY)
    t.advance(49 * 60 * MIN)
    await t.request(JORDAN)
    expect(t.w.codes.map((c) => c.staff_id)).toEqual(['staff-jordan'])
  })
})

describe('verify_code', () => {
  it('accepts the right code and returns a one-time token for that person', async () => {
    const t = world()
    await t.request(AVERY)
    const res = await t.verify(AVERY, t.lastCode())
    expect(res).toEqual({
      ok: true,
      token_hash: expect.stringMatching(/^token-/),
      staff: { id: 'staff-avery', name: 'Avery Quinn' },
    })
    const user = t.w.users.get('staff-staff-avery@staff.onfly.invalid')
    expect(user?.app_metadata).toEqual({ staff_id: 'staff-avery', is_admin: false })
    expect(user?.user_metadata).toEqual({ staff_name: 'Avery Quinn' })
  })

  it('takes the code however it was typed', async () => {
    const t = world()
    await t.request(AVERY)
    expect(await t.verify({ phone: '(555) 555-0142' }, ' 123 456 ')).toMatchObject({ ok: true })
  })

  it('works once: the same code a second time has expired', async () => {
    const t = world()
    await t.request(AVERY)
    expect(await t.verify(AVERY, '123456')).toMatchObject({ ok: true })
    expect(await t.verify(AVERY, '123456')).toEqual({ ok: false, error: 'expired' })
    expect(t.w.codes[0]!.used_at).not.toBeNull()
  })

  it('lets only one of two simultaneous tries through', async () => {
    const t = world()
    await t.request(AVERY)
    const both = await Promise.all([t.verify(AVERY, '123456'), t.verify(AVERY, '123456')])
    expect(both.filter((r) => r.ok)).toHaveLength(1)
    expect(both.find((r) => !r.ok)).toEqual({ ok: false, error: 'expired' })
  })

  it('counts down five wrong tries, then the code is dead even for the right digits', async () => {
    const t = world()
    await t.request(AVERY)
    const seen = []
    for (let i = 0; i < 5; i += 1) seen.push(await t.verify(AVERY, '999999'))
    expect(seen).toEqual([
      { ok: false, error: 'wrong_code', attempts_left: 4 },
      { ok: false, error: 'wrong_code', attempts_left: 3 },
      { ok: false, error: 'wrong_code', attempts_left: 2 },
      { ok: false, error: 'wrong_code', attempts_left: 1 },
      { ok: false, error: 'too_many_attempts' },
    ])
    expect(await t.verify(AVERY, '123456')).toEqual({ ok: false, error: 'expired' })
    expect(t.w.users.size).toBe(0)
  })

  it('the right code on the fifth try still works', async () => {
    const t = world()
    await t.request(AVERY)
    for (let i = 0; i < 4; i += 1) await t.verify(AVERY, '999999')
    expect(await t.verify(AVERY, '123456')).toMatchObject({ ok: true })
  })

  it('expires after ten minutes', async () => {
    const t = world()
    await t.request(AVERY)
    t.advance(10 * MIN - 1)
    // Still good one millisecond before...
    const early = world()
    await early.request(AVERY)
    early.advance(10 * MIN - 1)
    expect(await early.verify(AVERY, '123456')).toMatchObject({ ok: true })
    // ...and gone at ten minutes.
    t.advance(1)
    expect(await t.verify(AVERY, '123456')).toEqual({ ok: false, error: 'expired' })
  })

  it('one person’s code is no use to another', async () => {
    const t = world()
    t.w.draws = [111_111, 222_222]
    await t.request(AVERY)
    // Jordan has no code out: Avery's digits look like any expired code.
    expect(await t.verify(JORDAN, '111111')).toEqual({ ok: false, error: 'expired' })
    await t.request(JORDAN)
    // Jordan now has one, and Avery's digits are simply wrong for it.
    expect(await t.verify(JORDAN, '111111')).toEqual({
      ok: false,
      error: 'wrong_code',
      attempts_left: 4,
    })
    // Avery's own code was not touched by any of that.
    expect(t.w.codes[0]!.attempts).toBe(0)
    expect(await t.verify(AVERY, '111111')).toMatchObject({ ok: true })
  })

  it('answers "expired" for someone who is not there, the same as no code out', async () => {
    const t = world()
    const none = await t.verify(AVERY, '123456')
    expect(none).toEqual({ ok: false, error: 'expired' })
    for (const who of [{ staff_id: 'staff-nobody' }, { staff_id: 'staff-riley' }, { phone: '5555550000' }, {}]) {
      expect(await t.verify(who, '123456')).toEqual(none)
    }
  })

  it('does not spend a try on something that cannot be a code', async () => {
    const t = world()
    await t.request(AVERY)
    for (const junk of ['', '12345', 'abcdef', null, undefined, { $gt: '' }, ['123456']]) {
      expect(await t.verify(AVERY, junk)).toEqual({ ok: false, error: 'wrong_code' })
    }
    expect(t.w.codes[0]!.attempts).toBe(0)
  })

  it('accepts any code still out, and signing in kills the rest', async () => {
    const t = world()
    t.w.draws = [111_111, 222_222, 333_333]
    await t.request(AVERY)
    await t.request(AVERY)
    await t.request(AVERY)
    expect(await t.verify(AVERY, '222222')).toMatchObject({ ok: true })
    expect(t.w.codes.every((c) => c.used_at !== null)).toBe(true)
    expect(await t.verify(AVERY, '333333')).toEqual({ ok: false, error: 'expired' })
  })

  it('a wrong guess spends a try on every code that is out', async () => {
    const t = world()
    t.w.draws = [111_111, 222_222]
    await t.request(AVERY)
    await t.request(AVERY)
    expect(await t.verify(AVERY, '999999')).toEqual({
      ok: false,
      error: 'wrong_code',
      attempts_left: 4,
    })
    expect(t.w.codes.map((c) => c.attempts)).toEqual([1, 1])
  })

  it('someone switched off after the code was sent cannot use it', async () => {
    const t = world()
    await t.request(AVERY)
    t.w.staff.find((s) => s.id === 'staff-avery')!.active = false
    expect(await t.verify(AVERY, '123456')).toEqual({ ok: false, error: 'expired' })
    expect(t.w.users.size).toBe(0)
  })
})

describe('the auth account behind a sign-in', () => {
  it('is made once and reused', async () => {
    const t = world()
    await t.request(AVERY)
    await t.verify(AVERY, '123456')
    t.advance(MIN)
    await t.request(AVERY)
    const again = await t.verify(AVERY, '123456')
    expect(again).toMatchObject({ ok: true })
    expect(t.w.created).toBe(1)
    expect(t.w.users.size).toBe(1)
    expect(t.w.updated).toBe(0)
  })

  it('follows a change of name or admin flag on the roster', async () => {
    const t = world()
    await t.request(JORDAN)
    await t.verify(JORDAN, '123456')
    const row = t.w.staff.find((s) => s.id === 'staff-jordan')!
    row.is_admin = false
    row.name = 'Jordan Lake-Reed'
    t.advance(MIN)
    await t.request(JORDAN)
    const res = await t.verify(JORDAN, '123456')
    expect(res).toMatchObject({
      ok: true,
      staff: { id: 'staff-jordan', name: 'Jordan Lake-Reed' },
    })
    expect(t.w.updated).toBe(1)
    // The token handed back was issued after the account was brought up to
    // date, so the change cannot have put it out.
    expect(t.w.liveToken).not.toBeNull()
    expect((res as { token_hash?: string }).token_hash).toBe(t.w.liveToken)
    const user = t.w.users.get('staff-staff-jordan@staff.onfly.invalid')
    expect(user?.app_metadata).toEqual({ staff_id: 'staff-jordan', is_admin: false })
    expect(user?.user_metadata).toEqual({ staff_name: 'Jordan Lake-Reed' })
  })

  it('never adopts an account someone else made at the address: it is replaced', async () => {
    const t = world()
    const email = 'staff-staff-avery@staff.onfly.invalid'
    t.w.users.set(email, {
      id: 'user-squatter',
      email,
      app_metadata: {},
      user_metadata: { staff_id: 'staff-avery' },
    })
    await t.request(AVERY)
    expect(await t.verify(AVERY, '123456')).toMatchObject({ ok: true })
    expect(t.w.deleted).toBe(1)
    const user = t.w.users.get(email)
    expect(user?.id).not.toBe('user-squatter')
    expect(user?.app_metadata).toEqual({ staff_id: 'staff-avery', is_admin: false })
  })

  it('replaces an account marked for a different staff member too', async () => {
    const t = world()
    const email = 'staff-staff-avery@staff.onfly.invalid'
    t.w.users.set(email, {
      id: 'user-other',
      email,
      app_metadata: { staff_id: 'staff-jordan', is_admin: true },
      user_metadata: {},
    })
    await t.request(AVERY)
    expect(await t.verify(AVERY, '123456')).toMatchObject({ ok: true })
    expect(t.w.users.get(email)?.app_metadata).toEqual({ staff_id: 'staff-avery', is_admin: false })
  })

  it('fails closed when a foreign account cannot be removed', async () => {
    const t = world()
    const email = 'staff-staff-avery@staff.onfly.invalid'
    t.w.users.set(email, { id: 'user-squatter', email, app_metadata: {}, user_metadata: {} })
    t.w.deletable = false
    await t.request(AVERY)
    expect(await t.verify(AVERY, '123456')).toEqual({ ok: false, error: 'server_error' })
    expect(t.w.users.get(email)?.id).toBe('user-squatter')
    // The code was right, so it is spent all the same.
    expect(await t.verify(AVERY, '123456')).toEqual({ ok: false, error: 'expired' })
  })

  it('refuses a token that is not a sign-in link', async () => {
    const t = world()
    t.w.linkType = 'recovery'
    await t.request(AVERY)
    expect(await t.verify(AVERY, '123456')).toEqual({ ok: false, error: 'server_error' })
  })

  it('refuses a roster id it cannot write into an address', async () => {
    const t = world()
    await t.request({ staff_id: 'Bad Id' })
    expect(await t.verify({ staff_id: 'Bad Id' }, '123456')).toEqual({
      ok: false,
      error: 'server_error',
    })
    expect(t.w.users.size).toBe(0)
  })
})

describe('the request itself', () => {
  it('turns away anything that is not one of the two actions', async () => {
    const t = world()
    for (const body of [null, undefined, 'request_code', 7, [], {}, { action: 'delete_everything' }, { action: 7 }]) {
      expect(await t.call(body)).toEqual({ ok: false, error: 'bad_request' })
    }
    expect(t.w.codes).toEqual([])
  })

  it('ignores fields that are not plain short strings', async () => {
    const t = world()
    const asks = [
      { staff_id: { $ne: null } },
      { staff_id: ['staff-avery'] },
      { staff_id: 'x'.repeat(101) },
      { phone: 5555550142 },
      { email: { like: '%' } },
    ]
    for (const who of asks) {
      expect(await t.request(who)).toEqual({ ok: true })
    }
    expect(t.w.codes).toEqual([])
    expect(t.w.sms).toEqual([])
  })
})

describe('what is written to the log', () => {
  it('never includes a code, a hash or a token', async () => {
    const t = world()
    t.w.draws = [424_242, 515_151]
    await t.request(AVERY)
    await t.verify(AVERY, '999999')
    const ok = await t.verify(AVERY, '424242')
    await t.request(JORDAN, { channel: 'email' })
    t.w.smsWorks = false
    await t.request(AVERY)
    expect(t.w.logs.length).toBeGreaterThanOrEqual(5)
    const text = t.w.logs.join('\n')
    expect(text).not.toMatch(/424242|515151|999999/)
    for (const c of t.w.codes) expect(text).not.toContain(c.code_hash)
    expect(ok).toMatchObject({ ok: true })
    expect(text).not.toContain((ok as { token_hash: string }).token_hash)
    expect(text).not.toMatch(/5555550142|jordan@example\.com/)
  })
})
