/**
 * staff-login — email and password, plus an emailed code the first time on a
 * device and every 30 days. The rules only: index.ts wires the outside world,
 * and src/domain/staffPassword.function.test.ts runs these.
 *
 *   password         email + password (+ this device's token)
 *                      -> signed in, when this device had a code in 30 days
 *                      -> { need_code, ticket } otherwise; the code is on its way
 *   password_code    ticket + code -> signed in, device trusted for 30 days
 *   password_resend  ticket -> another code, by email or to the mobile on file
 *   setup_request    email -> a code, for a first password or a forgotten one
 *   setup_finish     email + code + new password -> signed in
 *
 * Nobody is told whether an email exists: a wrong email, a wrong password and a
 * person with no password yet all get the same answer, in the same time.
 */

import {
  constantTimeEqual,
  findLoginStaff,
  issueCode,
  loginEmail,
  loginPhoneDigits,
  redeemCode,
  signInToken,
  type StaffLoginDeps,
  type StaffLoginError,
  type StaffRow,
} from './core.ts'

export const DEVICE_TRUST_MS = 30 * 24 * 60 * 60_000
export const TICKET_MS = 10 * 60_000
export const PASSWORD_MIN = 10
export const PASSWORD_MAX = 200
const PBKDF2_ROUNDS = 600_000

export type Credential = { staff_id: string; email: string; password_hash: string | null; locked_until: string | null }

export type PasswordDeps = StaffLoginDeps & {
  randomBytes(n: number): Uint8Array
  credentialByEmail(email: string): Promise<Credential | null>
  credentialByStaff(staffId: string): Promise<Credential | null>
  savePassword(staffId: string, hash: string): Promise<void>
  /** Count one wrong password; the time it is locked until, if it now is. */
  countFailure(staffId: string): Promise<string | null>
  clearFailures(staffId: string): Promise<void>
  trustedDevice(tokenHash: string): Promise<{ staff_id: string; expires_at: string } | null>
  trustDevice(row: { staff_id: string; token_hash: string; label: string; expires_at: string }): Promise<void>
  revokeDevices(staffId: string): Promise<void>
}

export type PasswordError = StaffLoginError | 'wrong_login' | 'locked' | 'weak_password' | 'start_again'

export type PasswordResponse =
  | { ok: true }
  | { ok: true; need_code: true; ticket: string; sent_to: string }
  | { ok: true; token_hash: string; staff: { id: string; name: string }; device_token?: string; code_due: string }
  | { ok: false; error: PasswordError; attempts_left?: number; retry_after_s?: number }

const enc = new TextEncoder()
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

async function pbkdf2(password: string, salt: Uint8Array, rounds: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: rounds }, key, 256))
}

export async function hashPassword(password: string, salt: Uint8Array, rounds = PBKDF2_ROUNDS): Promise<string> {
  return `pbkdf2$${rounds}$${b64(salt)}$${b64(await pbkdf2(password, salt, rounds))}`
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [kind, rounds, salt, want] = stored.split('$')
  const n = Number(rounds)
  if (kind !== 'pbkdf2' || !salt || !want || !(n >= 1000 && n <= 5_000_000)) return false
  return constantTimeEqual(b64(await pbkdf2(password, unb64(salt), n)), want)
}

/** Compared when there is nobody to compare with, so that takes just as long. */
const NOBODY = `pbkdf2$${PBKDF2_ROUNDS}$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`

const COMMON = /^(?:password|qwerty|letmein|welcome|onfly|onflyair|admin|dispatch|iloveyou|12345|abc123)[\W\d_]*$/i

export function passwordProblem(password: unknown, staff?: { name: string; email: string }): boolean {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) return true
  if (COMMON.test(password) || new Set(password).size < 5) return true
  const low = password.toLowerCase()
  return Boolean(staff && (low === staff.email || low.replace(/[\W\d_]+/g, '') === staff.name.toLowerCase().replace(/[^a-z]/g, '')))
}

async function hmac(pepper: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(`onfly-staff-ticket:v1:${pepper}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return b64(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text))))
}

/** Proof that the password was right, good for ten minutes, for this person only. */
export async function makeTicket(staffId: string, deps: Pick<PasswordDeps, 'pepper' | 'now'>): Promise<string> {
  const body = `${b64(enc.encode(staffId))}.${deps.now() + TICKET_MS}`
  return `${body}.${await hmac(deps.pepper, body)}`
}

export async function readTicket(ticket: unknown, deps: Pick<PasswordDeps, 'pepper' | 'now'>): Promise<string | null> {
  if (typeof ticket !== 'string' || ticket.length > 600) return null
  const [id, exp, sig] = ticket.split('.')
  if (!id || !exp || !sig || !constantTimeEqual(await hmac(deps.pepper, `${id}.${exp}`), sig)) return null
  if (!(Number(exp) > deps.now())) return null
  try {
    return new TextDecoder().decode(unb64(id))
  } catch {
    return null
  }
}

async function deviceHash(token: string, pepper: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`onfly-staff-device:v1:${pepper}:${token}`)))
  return [...digest].map((x) => x.toString(16).padStart(2, '0')).join('')
}

function maskEmail(email: string): string {
  const [name = '', host = ''] = email.split('@')
  return `${name.slice(0, 1)}${'•'.repeat(Math.max(2, Math.min(6, name.length - 1)))}@${host}`
}

async function activeStaff(id: string, deps: PasswordDeps): Promise<StaffRow | null> {
  return findLoginStaff(await deps.listActiveStaff(), { staff_id: id })
}

async function finish(staff: StaffRow, due: number, deps: PasswordDeps, deviceToken?: string): Promise<PasswordResponse> {
  const token = await signInToken(staff, deps)
  if (!token) return { ok: false, error: 'server_error' }
  return {
    ok: true,
    token_hash: token,
    staff: { id: staff.id, name: staff.name },
    ...(deviceToken ? { device_token: deviceToken } : {}),
    code_due: new Date(due).toISOString(),
  }
}

/** A code was typed here: this device is good for 30 days. */
async function trustAndFinish(staff: StaffRow, label: unknown, deps: PasswordDeps): Promise<PasswordResponse> {
  const token = b64(deps.randomBytes(32))
  const due = deps.now() + DEVICE_TRUST_MS
  await deps.trustDevice({
    staff_id: staff.id,
    token_hash: await deviceHash(token, deps.pepper),
    label: typeof label === 'string' ? label.slice(0, 60) : '',
    expires_at: new Date(due).toISOString(),
  })
  return finish(staff, due, deps, token)
}

async function signIn(req: Record<string, unknown>, deps: PasswordDeps): Promise<PasswordResponse> {
  const email = loginEmail(req.email)
  const password = typeof req.password === 'string' && req.password.length <= PASSWORD_MAX ? req.password : ''
  const cred = email ? await deps.credentialByEmail(email) : null

  // Locked is said only after the same work, so it cannot be used to find people.
  const right = await checkPassword(password, cred?.password_hash ?? NOBODY)
  if (cred?.locked_until && Date.parse(cred.locked_until) > deps.now()) {
    return { ok: false, error: 'locked', retry_after_s: Math.ceil((Date.parse(cred.locked_until) - deps.now()) / 1000) }
  }
  const staff = cred?.password_hash && right ? await activeStaff(cred.staff_id, deps) : null
  if (!cred || !staff) {
    if (cred?.password_hash && !right) {
      const until = await deps.countFailure(cred.staff_id)
      deps.log('password.wrong', { staff: cred.staff_id })
      if (until && Date.parse(until) > deps.now()) return { ok: false, error: 'locked', retry_after_s: Math.ceil((Date.parse(until) - deps.now()) / 1000) }
    }
    return { ok: false, error: 'wrong_login' }
  }
  await deps.clearFailures(staff.id)

  if (typeof req.device_token === 'string' && req.device_token.length <= 200) {
    const device = await deps.trustedDevice(await deviceHash(req.device_token, deps.pepper))
    const due = device ? Date.parse(device.expires_at) : 0
    if (device?.staff_id === staff.id && due > deps.now()) {
      deps.log('password.ok', { staff: staff.id, trusted: true })
      return finish(staff, due, deps)
    }
  }
  const sent = await issueCode(staff.id, 'email', cred.email, deps, 'second_step')
  if (!sent.ok) return sent
  return { ok: true, need_code: true, ticket: await makeTicket(staff.id, deps), sent_to: maskEmail(cred.email) }
}

async function resend(req: Record<string, unknown>, deps: PasswordDeps): Promise<PasswordResponse> {
  const id = await readTicket(req.ticket, deps)
  const staff = id ? await activeStaff(id, deps) : null
  const cred = staff ? await deps.credentialByStaff(staff.id) : null
  if (!staff || !cred) return { ok: false, error: 'start_again' }
  const mobile = req.channel === 'sms' ? loginPhoneDigits(staff.phone) : null
  const sent = await issueCode(staff.id, mobile ? 'sms' : 'email', mobile ?? cred.email, deps, 'second_step')
  if (!sent.ok) return sent
  return { ok: true, need_code: true, ticket: await makeTicket(staff.id, deps), sent_to: mobile ? `the mobile ending ${mobile.slice(-4)}` : maskEmail(cred.email) }
}

async function withCode(req: Record<string, unknown>, deps: PasswordDeps): Promise<PasswordResponse> {
  const id = await readTicket(req.ticket, deps)
  const staff = id ? await activeStaff(id, deps) : null
  if (!staff) return { ok: false, error: 'start_again' }
  const code = await redeemCode(staff.id, req.code, deps, 'second_step')
  if (!code.ok) return code
  deps.log('password.ok', { staff: staff.id, trusted: false })
  return trustAndFinish(staff, req.label, deps)
}

async function setupRequest(req: Record<string, unknown>, deps: PasswordDeps): Promise<PasswordResponse> {
  const email = loginEmail(req.email)
  const cred = email ? await deps.credentialByEmail(email) : null
  const staff = cred ? await activeStaff(cred.staff_id, deps) : null
  if (!cred || !staff) return { ok: true }
  const sent = await issueCode(staff.id, 'email', cred.email, deps, 'set_password')
  return sent.ok ? { ok: true } : sent
}

async function setupFinish(req: Record<string, unknown>, deps: PasswordDeps): Promise<PasswordResponse> {
  const email = loginEmail(req.email)
  const cred = email ? await deps.credentialByEmail(email) : null
  const staff = cred ? await activeStaff(cred.staff_id, deps) : null
  // Looked at before the code, so a password that will not do does not waste it.
  if (passwordProblem(req.password, staff && cred ? { name: staff.name, email: cred.email } : undefined)) {
    return { ok: false, error: 'weak_password' }
  }
  if (!cred || !staff) return { ok: false, error: 'expired' }
  const code = await redeemCode(staff.id, req.code, deps, 'set_password')
  if (!code.ok) return code
  await deps.savePassword(staff.id, await hashPassword(req.password as string, deps.randomBytes(16)))
  // Forgotten or stolen: every other device has to prove itself again.
  await deps.revokeDevices(staff.id)
  deps.log('password.set', { staff: staff.id })
  return trustAndFinish(staff, req.label, deps)
}

/** Null when the action is not one of these. */
export async function handlePasswordLogin(body: unknown, deps: PasswordDeps): Promise<PasswordResponse | null> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const req = body as Record<string, unknown>
  if (req.action === 'password') return signIn(req, deps)
  if (req.action === 'password_code') return withCode(req, deps)
  if (req.action === 'password_resend') return resend(req, deps)
  if (req.action === 'setup_request') return setupRequest(req, deps)
  if (req.action === 'setup_finish') return setupFinish(req, deps)
  return null
}
