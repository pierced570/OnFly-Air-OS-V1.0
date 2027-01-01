/**
 * Email and password sign-in, from the app's side. The rules live in the
 * staff-login function; this remembers the device and when its next emailed
 * code is due (every 30 days).
 */

import { canPersist, db } from '@/lib/db/client'
import { finishStaffSignIn, getStaffAuth, signOutStaff } from '@/lib/staffAuth'

const DEVICE_KEY = 'onfly.staff.device.v1'
const EMAIL_KEY = 'onfly.staff.email.v1'
const DUE_NOTE_KEY = 'onfly.staff.code-due.v1'

export const PASSWORD_MIN = 10

export type PasswordStep =
  | { kind: 'in' }
  | { kind: 'code'; ticket: string; sentTo: string }
  | { kind: 'sent' }
  | { kind: 'error'; message: string; startAgain?: boolean }

type Device = { staffId: string; token: string; due: string }

function read(key: string): string {
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    /* no storage: this device is asked for a code next time */
  }
}

function device(): Device | null {
  try {
    const d = JSON.parse(read(DEVICE_KEY)) as Partial<Device>
    return d.staffId && d.token && d.due ? (d as Device) : null
  } catch {
    return null
  }
}

export const lastSignInEmail = () => read(EMAIL_KEY)

/** A few words that help tell one device from another on Staff access. */
export function deviceLabel(ua = typeof navigator === 'undefined' ? '' : navigator.userAgent): string {
  const what = /iphone/i.test(ua) ? 'iPhone' : /ipad/i.test(ua) ? 'iPad' : /android/i.test(ua) ? 'Android' : /mac/i.test(ua) ? 'Mac' : /windows/i.test(ua) ? 'Windows' : 'Computer'
  const how = /edg\//i.test(ua) ? 'Edge' : /chrome|crios/i.test(ua) ? 'Chrome' : /firefox|fxios/i.test(ua) ? 'Firefox' : /safari/i.test(ua) ? 'Safari' : 'app'
  return `${what}, ${how}`
}

export function passwordMessage(error: string, attemptsLeft?: number, retryAfterS?: number): string {
  const wait = retryAfterS ? Math.max(1, Math.ceil(retryAfterS / 60)) : 15
  switch (error) {
    case 'wrong_login':
      return 'That email and password do not match. If this is your first time, tap "Set or reset my password".'
    case 'locked':
      return `Too many wrong tries. Wait ${wait} minute${wait === 1 ? '' : 's'}, or reset your password.`
    case 'weak_password':
      return `Use at least ${PASSWORD_MIN} characters, and nothing easy to guess. A few words together works well.`
    case 'wrong_code':
      return `That code is not right.${attemptsLeft ? ` ${attemptsLeft} ${attemptsLeft === 1 ? 'try' : 'tries'} left.` : ''}`
    case 'expired':
      return 'That code is no longer good. Send a new one.'
    case 'too_many_attempts':
      return 'Too many wrong codes. Send a new one.'
    case 'too_many':
      return `Too many codes were sent. Try again in ${wait} minute${wait === 1 ? '' : 's'}.`
    case 'send_failed':
      return 'The code would not send. Try again in a minute.'
    case 'start_again':
      return 'That took too long. Sign in again.'
    default:
      return 'Sign-in is not answering. Check your connection and try again.'
  }
}

async function call(body: Record<string, unknown>): Promise<PasswordStep> {
  let res: Record<string, unknown> | null = null
  try {
    const { data, error } = await db().functions.invoke('staff-login', { body })
    if (!error && data && typeof data === 'object') res = data as Record<string, unknown>
  } catch {
    /* said below */
  }
  if (!res) return { kind: 'error', message: passwordMessage('') }
  if (res.ok !== true) {
    const code = String(res.error ?? '')
    return { kind: 'error', message: passwordMessage(code, Number(res.attempts_left) || undefined, Number(res.retry_after_s) || undefined), startAgain: code === 'start_again' }
  }
  if (res.need_code === true) return { kind: 'code', ticket: String(res.ticket), sentTo: String(res.sent_to) }
  if (typeof res.token_hash !== 'string') return { kind: 'sent' }

  const staff = await finishStaffSignIn(res.token_hash)
  if (!staff) return { kind: 'error', message: passwordMessage('') }
  const token = typeof res.device_token === 'string' ? res.device_token : device()?.token
  if (token) write(DEVICE_KEY, JSON.stringify({ staffId: staff.id, token, due: String(res.code_due ?? '') }))
  write(DUE_NOTE_KEY, null)
  return { kind: 'in' }
}

export function signInWithPassword(email: string, password: string): Promise<PasswordStep> {
  write(EMAIL_KEY, email.trim().toLowerCase())
  return call({ action: 'password', email, password, device_token: device()?.token })
}
export const enterPasswordCode = (ticket: string, code: string) => call({ action: 'password_code', ticket, code, label: deviceLabel() })
export const resendPasswordCode = (ticket: string, channel: 'email' | 'sms') => call({ action: 'password_resend', ticket, channel })
export const requestPasswordSetup = (email: string) => call({ action: 'setup_request', email })
export function finishPasswordSetup(email: string, code: string, password: string): Promise<PasswordStep> {
  write(EMAIL_KEY, email.trim().toLowerCase())
  return call({ action: 'setup_finish', email, code, password, label: deviceLabel() })
}

// ── Every 30 days ───────────────────────────────────────────────────────────

/** True once, after someone was signed out because their 30 days were up. */
export function codeWasDue(): boolean {
  return read(DUE_NOTE_KEY) === '1'
}

/** Sign out when this device's 30 days are up. True when it did. */
export function signOutIfCodeDue(now = Date.now()): boolean {
  const d = device()
  const auth = getStaffAuth()
  if (!d || auth.state !== 'signed_in' || auth.staff?.id !== d.staffId || !(Date.parse(d.due) <= now)) return false
  write(DUE_NOTE_KEY, '1')
  void signOutStaff()
  return true
}

let watching = false
export function startCodeDueWatch(): void {
  if (watching || typeof window === 'undefined') return
  watching = true
  const look = () => void signOutIfCodeDue()
  window.setInterval(look, 5 * 60_000)
  window.addEventListener('focus', look)
  look()
}

// ── Staff access (admins) ───────────────────────────────────────────────────

export type StaffLoginInfo = { email: string; hasPassword: boolean; devices: number; lastUsedAt: string | null }

/** Who can sign in with an email, by staff id. Null when it cannot be read. */
export async function loadStaffLogins(): Promise<Record<string, StaffLoginInfo> | null> {
  if (!canPersist()) return null
  const { data, error } = await db().rpc('staff_logins')
  if (error || !Array.isArray(data)) return null
  return Object.fromEntries(
    (data as Record<string, unknown>[]).map((r) => [
      String(r.staff_id),
      { email: String(r.email), hasPassword: r.has_password === true, devices: Number(r.devices) || 0, lastUsedAt: r.last_used_at ? String(r.last_used_at) : null },
    ]),
  )
}

export async function setStaffLoginEmail(staffId: string, email: string): Promise<void> {
  const { error } = await db().rpc('staff_set_login_email', { p_staff_id: staffId, p_email: email })
  if (error) throw new Error(error.message)
}

export async function signOutEverywhere(staffId: string): Promise<void> {
  const { error } = await db().rpc('staff_sign_out_everywhere', { p_staff_id: staffId })
  if (error) throw new Error(error.message)
}
