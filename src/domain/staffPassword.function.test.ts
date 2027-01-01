/**
 * Email and password sign-in, run as the server runs it, on made-up people.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { handleStaffLogin } from '../../supabase/functions/staff-login/core'
import {
  DEVICE_TRUST_MS,
  TICKET_MS,
  checkPassword,
  handlePasswordLogin,
  hashPassword,
  passwordProblem,
  type PasswordDeps,
  type PasswordResponse,
} from '../../supabase/functions/staff-login/password'

const PW = 'correct horse 42'
type Code = { id: string; staff_id: string; code_hash: string; attempts: number; used: boolean; expires: number; at: number }

function world() {
  const w = {
    now: 1_900_000_000_000,
    staff: [
      { id: 's-amy', name: 'Amy Example', phone: '5555550142', email: null, is_admin: false, active: true },
      { id: 's-bo', name: 'Bo Example', phone: '5555550117', email: null, is_admin: false, active: true },
    ],
    creds: new Map<string, { staff_id: string; email: string; password_hash: string | null; locked_until: string | null; failed: number }>([
      ['s-amy', { staff_id: 's-amy', email: 'amy@onfly.test', password_hash: null, locked_until: null, failed: 0 }],
      ['s-bo', { staff_id: 's-bo', email: 'bo@onfly.test', password_hash: null, locked_until: null, failed: 0 }],
    ]),
    devices: new Map<string, { staff_id: string; expires_at: string; revoked: boolean }>(),
    codes: [] as Code[],
    mail: [] as Array<{ to: string; code: string }>,
    texts: [] as Array<{ to: string; code: string }>,
    mailWorks: true,
    seq: 0,
    log: [] as string[],
  }
  const code6 = (s: string) => /\d{6}/.exec(s)![0]
  const deps: PasswordDeps = {
    now: () => w.now,
    randomUint32: () => (w.seq = (w.seq * 1103515245 + 12345) >>> 0),
    randomBytes: (n) => Uint8Array.from({ length: n }, () => (w.seq = (w.seq * 1103515245 + 12345) >>> 0) & 255),
    pepper: 'pepper',
    emailDomain: 'staff.onfly.invalid',
    listActiveStaff: async () => w.staff.filter((s) => s.active),
    recentCodeTimes: async (id, since) => w.codes.filter((c) => c.staff_id === id && c.at >= since).map((c) => c.at),
    insertCode: async (r) => {
      const id = `c${w.codes.length}`
      w.codes.push({ id, staff_id: r.staff_id, code_hash: r.code_hash, attempts: 0, used: false, expires: Date.parse(r.expires_at), at: w.now })
      return id
    },
    takeAttempt: async (id) => w.codes.filter((c) => c.staff_id === id && !c.used && c.expires > w.now && c.attempts < 5).map((c) => (c.attempts++, { id: c.id, code_hash: c.code_hash, attempts: c.attempts })),
    markCodeUsed: async (id) => {
      const c = w.codes.find((x) => x.id === id)!
      if (c.used) return false
      return (c.used = true)
    },
    voidCodes: async (id) => w.codes.filter((c) => c.staff_id === id).forEach((c) => (c.used = true)),
    pruneCodes: async () => {},
    sendSms: async (to, body) => (w.texts.push({ to, code: code6(body) }), true),
    sendEmail: async (to, _s, text) => (w.mailWorks ? (w.mail.push({ to, code: code6(text) }), true) : false),
    createAuthUser: async () => null,
    generateMagicLink: async (email) => ({ user: { id: 'u', app_metadata: { staff_id: email.replace(/^staff-|@.*$/g, ''), is_admin: false }, user_metadata: { staff_name: w.staff.find((s) => email.includes(s.id))!.name } }, hashedToken: `tok-${email}`, type: 'magiclink' }),
    updateAuthUser: async () => true,
    deleteAuthUser: async () => true,
    hasPassword: async (id) => Boolean(w.creds.get(id)?.password_hash),
    credentialByEmail: async (email) => [...w.creds.values()].find((c) => c.email === email) ?? null,
    credentialByStaff: async (id) => w.creds.get(id) ?? null,
    savePassword: async (id, hash) => void Object.assign(w.creds.get(id)!, { password_hash: hash, failed: 0, locked_until: null }),
    countFailure: async (id) => {
      const c = w.creds.get(id)!
      if (++c.failed >= 8) Object.assign(c, { failed: 0, locked_until: new Date(w.now + 15 * 60_000).toISOString() })
      return c.locked_until
    },
    clearFailures: async (id) => void Object.assign(w.creds.get(id)!, { failed: 0, locked_until: null }),
    trustedDevice: async (h) => {
      const d = w.devices.get(h)
      return d && !d.revoked ? d : null
    },
    trustDevice: async (r) => void w.devices.set(r.token_hash, { staff_id: r.staff_id, expires_at: r.expires_at, revoked: false }),
    revokeDevices: async (id) => w.devices.forEach((d) => d.staff_id === id && (d.revoked = true)),
    log: (e, d) => void w.log.push(`${e} ${JSON.stringify(d ?? {})}`),
  }
  const call = async (body: Record<string, unknown>) => (await handlePasswordLogin(body, deps)) as PasswordResponse & Record<string, string>
  const setUp = async (who = 'amy', password = PW) => {
    await call({ action: 'setup_request', email: `${who}@onfly.test` })
    return call({ action: 'setup_finish', email: `${who}@onfly.test`, code: w.mail.at(-1)!.code, password, label: 'iPhone' })
  }
  return { w, deps, call, setUp }
}

let t: ReturnType<typeof world>
beforeEach(() => {
  t = world()
})

describe('first time', () => {
  it('sets a password with a code sent to the email on file, and is signed in for 30 days', async () => {
    const r = await t.setUp()
    expect(r).toMatchObject({ ok: true, staff: { id: 's-amy', name: 'Amy Example' }, token_hash: 'tok-staff-s-amy@staff.onfly.invalid' })
    expect(Date.parse(r.code_due!)).toBe(t.w.now + DEVICE_TRUST_MS)
    expect(t.w.mail[0]!.to).toBe('amy@onfly.test')
    expect(t.w.creds.get('s-amy')!.password_hash).toMatch(/^pbkdf2\$600000\$/)
  })

  it('a weak password is refused without using up the code', async () => {
    await t.call({ action: 'setup_request', email: 'amy@onfly.test' })
    const code = t.w.mail[0]!.code
    for (const password of ['short', 'password123!', 'aaaaaaaaaaaa', 'Amy Example', 7]) {
      expect(await t.call({ action: 'setup_finish', email: 'amy@onfly.test', code, password })).toEqual({ ok: false, error: 'weak_password' })
    }
    expect((await t.call({ action: 'setup_finish', email: 'amy@onfly.test', code, password: PW })).ok).toBe(true)
  })

  it('a texted sign-in code can never set a password', async () => {
    await handleStaffLogin({ action: 'request_code', staff_id: 's-amy' }, t.deps)
    expect(t.w.texts).toHaveLength(1)
    expect(await t.call({ action: 'setup_finish', email: 'amy@onfly.test', code: t.w.texts[0]!.code, password: PW })).toMatchObject({ ok: false, error: 'wrong_code' })
    expect(t.w.creds.get('s-amy')!.password_hash).toBeNull()
  })

  it('an unknown email gets the same answer and no code', async () => {
    expect(await t.call({ action: 'setup_request', email: 'nobody@onfly.test' })).toEqual({ ok: true })
    expect(t.w.mail).toEqual([])
    expect(await t.call({ action: 'setup_finish', email: 'nobody@onfly.test', code: '123456', password: PW })).toEqual({ ok: false, error: 'expired' })
  })
})

describe('signing in', () => {
  it('no code on a device that had one in the last 30 days', async () => {
    const { device_token } = await t.setUp()
    t.w.mail.length = 0
    t.w.now += DEVICE_TRUST_MS - 60_000
    expect(await t.call({ action: 'password', email: ' AMY@onfly.test ', password: PW, device_token })).toMatchObject({ ok: true, token_hash: expect.any(String) })
    expect(t.w.mail).toEqual([])
  })

  it('a new code after 30 days, and then another 30', async () => {
    const { device_token } = await t.setUp()
    t.w.now += DEVICE_TRUST_MS + 1
    const first = await t.call({ action: 'password', email: 'amy@onfly.test', password: PW, device_token })
    expect(first).toMatchObject({ ok: true, need_code: true, sent_to: 'a••@onfly.test' })
    expect(first).not.toHaveProperty('token_hash')
    const done = await t.call({ action: 'password_code', ticket: first.ticket, code: t.w.mail.at(-1)!.code })
    expect(done).toMatchObject({ ok: true, device_token: expect.any(String) })
    expect(Date.parse(done.code_due!)).toBe(t.w.now + DEVICE_TRUST_MS)
  })

  it('a code on another device, and one person’s device never counts for another', async () => {
    const amy = await t.setUp('amy')
    await t.setUp('bo', 'a different 77 one')
    expect(await t.call({ action: 'password', email: 'bo@onfly.test', password: 'a different 77 one', device_token: amy.device_token })).toMatchObject({ need_code: true })
  })

  it('the code alone, a made-up ticket or an old one gets nowhere', async () => {
    await t.setUp()
    const r = await t.call({ action: 'password', email: 'amy@onfly.test', password: PW })
    const code = t.w.mail.at(-1)!.code
    for (const ticket of [undefined, 'x.y.z', r.ticket!.replace(/^[^.]+/, btoa('s-bo').replace(/=/g, ''))]) {
      expect(await t.call({ action: 'password_code', ticket, code })).toEqual({ ok: false, error: 'start_again' })
    }
    t.w.now += TICKET_MS + 1
    expect(await t.call({ action: 'password_code', ticket: r.ticket, code })).toEqual({ ok: false, error: 'start_again' })
  })

  it('a wrong email, a wrong password and a person not set up yet all look alike', async () => {
    await t.setUp('amy')
    const answers = await Promise.all([
      t.call({ action: 'password', email: 'nobody@onfly.test', password: PW }),
      t.call({ action: 'password', email: 'amy@onfly.test', password: 'not the one 99' }),
      t.call({ action: 'password', email: 'bo@onfly.test', password: PW }),
    ])
    for (const a of answers) expect(a).toEqual({ ok: false, error: 'wrong_login' })
  })

  it('eight wrong passwords lock it for 15 minutes, even for the right one', async () => {
    await t.setUp()
    let last: PasswordResponse = { ok: true }
    for (let i = 0; i < 8; i++) last = await t.call({ action: 'password', email: 'amy@onfly.test', password: `wrong guess ${i}` })
    expect(last).toMatchObject({ ok: false, error: 'locked' })
    expect(await t.call({ action: 'password', email: 'amy@onfly.test', password: PW })).toMatchObject({ error: 'locked' })
    t.w.now += 15 * 60_000 + 1
    expect((await t.call({ action: 'password', email: 'amy@onfly.test', password: PW })).ok).toBe(true)
  }, 20_000)

  it('someone switched off on the staff list is out, password or not', async () => {
    const { device_token } = await t.setUp()
    t.w.staff[0]!.active = false
    expect(await t.call({ action: 'password', email: 'amy@onfly.test', password: PW, device_token })).toEqual({ ok: false, error: 'wrong_login' })
  })

  it('once there is a password, a texted code alone no longer lets anyone in', async () => {
    await t.setUp()
    expect(await handleStaffLogin({ action: 'request_code', staff_id: 's-amy' }, t.deps)).toEqual({ ok: false, error: 'use_password' })
    expect(await handleStaffLogin({ action: 'verify_code', staff_id: 's-amy', code: '123456' }, t.deps)).toEqual({ ok: false, error: 'use_password' })
    expect((await handleStaffLogin({ action: 'request_code', staff_id: 's-bo' }, t.deps)).ok).toBe(true)
  })

  it('says so when the email will not go, and can text the code instead', async () => {
    await t.setUp()
    t.w.mailWorks = false
    expect(await t.call({ action: 'password', email: 'amy@onfly.test', password: PW })).toEqual({ ok: false, error: 'send_failed' })
    t.w.mailWorks = true
    const r = await t.call({ action: 'password', email: 'amy@onfly.test', password: PW })
    const again = await t.call({ action: 'password_resend', ticket: r.ticket, channel: 'sms' })
    expect(again).toMatchObject({ ok: true, sent_to: 'the mobile ending 0142' })
    expect((await t.call({ action: 'password_code', ticket: again.ticket, code: t.w.texts.at(-1)!.code })).ok).toBe(true)
  })

  it('a new password signs every other device out', async () => {
    const old = await t.setUp()
    await t.setUp('amy', 'a brand new one 8')
    expect(await t.call({ action: 'password', email: 'amy@onfly.test', password: 'a brand new one 8', device_token: old.device_token })).toMatchObject({ need_code: true })
  })

  it('never writes a password, a code or a token to the log', async () => {
    const r = await t.setUp()
    await t.call({ action: 'password', email: 'amy@onfly.test', password: PW })
    const log = t.w.log.join('\n')
    for (const secret of [PW, r.device_token!, r.token_hash!, ...t.w.mail.map((m) => m.code)]) expect(log).not.toContain(secret)
  })
})

describe('passwords', () => {
  it('are kept as a slow salted hash that only the right one matches', async () => {
    const a = await hashPassword(PW, new Uint8Array(16).fill(1), 1000)
    expect(a).not.toBe(await hashPassword(PW, new Uint8Array(16).fill(2), 1000))
    expect(await checkPassword(PW, a)).toBe(true)
    expect(await checkPassword(`${PW} `, a)).toBe(false)
    expect(await checkPassword(PW, 'rubbish')).toBe(false)
  })

  it('must be long and not obvious', () => {
    expect(passwordProblem('correct horse 42')).toBe(false)
    for (const p of ['123456789', 'OnFlyAir2027!', 'abababababab', '']) expect(passwordProblem(p), p).toBe(true)
  })
})
