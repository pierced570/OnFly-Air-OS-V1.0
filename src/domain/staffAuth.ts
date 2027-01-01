/**
 * Real staff sign-in — the rules, with no React and no Supabase.
 *
 * A staff member proves who they are with a 6-digit code sent to the mobile
 * (or email) on their roster row. The staff-login edge function checks it and
 * hands back a one-time token the browser swaps for a real session.
 *
 * Three places apply these rules and must stay in step:
 *   - this file (the app, and the tests)
 *   - supabase/functions/staff-login/core.ts (the server copy)
 *   - supabase/migrations/0045_staff_auth.sql (is_staff / staff_can)
 * src/domain/staffAuth.parity.test.ts fails when the first two drift apart.
 */

/** Digits in a sign-in code. */
export const STAFF_CODE_LENGTH = 6
/** A code works for ten minutes. */
export const STAFF_CODE_TTL_MS = 10 * 60_000
/** Wrong tries allowed per code before it is dead. */
export const STAFF_CODE_MAX_ATTEMPTS = 5
/** Codes one person can be sent in any hour, and in any day. */
export const STAFF_CODES_PER_HOUR = 5
export const STAFF_CODES_PER_DAY = 20
/** How long the screen waits before offering "send a new code". */
export const STAFF_CODE_RESEND_WAIT_MS = 30_000
/**
 * Each staff member signs in as an auth user at this address. `.invalid` can
 * never receive mail, so nobody can reach the account by a mailed link.
 */
export const STAFF_AUTH_EMAIL_DOMAIN = 'staff.onfly.invalid'

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS

export type StaffLoginChannel = 'sms' | 'email'

/** How the person says who they are: roster id, mobile number, or email. */
export type StaffLoginWho = {
  staff_id?: string
  phone?: string
  email?: string
}

/** The roster fields sign-in reads (a staff_directory row). */
export type StaffLoginRow = {
  id: string
  name?: string | null
  phone?: string | null
  email?: string | null
  is_admin?: boolean | null
  sections?: unknown
  active?: boolean | null
}

// ── Codes ───────────────────────────────────────────────────────────────────

function cryptoUint32(): number {
  const one = new Uint32Array(1)
  crypto.getRandomValues(one)
  return one[0]!
}

/**
 * A fresh code, every value equally likely. Numbers at the top of the 32-bit
 * range are thrown away so the low codes are not favoured.
 */
export function generateLoginCode(randomUint32: () => number = cryptoUint32): string {
  const span = 10 ** STAFF_CODE_LENGTH
  const fair = Math.floor(0x1_0000_0000 / span) * span
  for (;;) {
    const n = randomUint32() >>> 0
    if (n < fair) return String(n % span).padStart(STAFF_CODE_LENGTH, '0')
  }
}

/** What the person typed, as six digits — or null when it cannot be a code. */
export function normalizeLoginCode(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null
  const text = String(raw)
  if (text.length > 32) return null
  const digits = text.replace(/[\s-]/g, '')
  return new RegExp(`^\\d{${STAFF_CODE_LENGTH}}$`).test(digits) ? digits : null
}

/**
 * What is stored instead of the code: SHA-256 over a server secret, the
 * person and the code. Tying in the person means one person's code can never
 * pass for another's; the secret means a leaked table cannot be reversed by
 * trying all million codes.
 */
export async function hashLoginCode(
  staffId: string,
  code: string,
  pepper: string,
): Promise<string> {
  const bytes = new TextEncoder().encode(
    `onfly-staff-login:v1:${pepper}:${staffId}:${code}`,
  )
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/** Compare two strings without stopping early at the first difference. */
export function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length
  const n = Math.max(a.length, b.length)
  for (let i = 0; i < n; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  }
  return diff === 0
}

export function codeExpiresAtMs(nowMs: number): number {
  return nowMs + STAFF_CODE_TTL_MS
}

/** Can this stored code still be tried? */
export function isCodeUsable(
  row: { expires_at: string | number; attempts: number; used_at?: string | null },
  nowMs: number,
): boolean {
  if (row.used_at) return false
  if (row.attempts >= STAFF_CODE_MAX_ATTEMPTS) return false
  const expires =
    typeof row.expires_at === 'number' ? row.expires_at : Date.parse(row.expires_at)
  return Number.isFinite(expires) && expires > nowMs
}

/** Tries left on a code after `attempts` have been spent. */
export function attemptsLeft(attempts: number): number {
  return Math.max(0, STAFF_CODE_MAX_ATTEMPTS - attempts)
}

/**
 * May this person be sent another code? `sentAtMs` is when their recent
 * codes were made. When not, `retryAfterMs` says how long until one frees up.
 */
export function codeRequestLimit(
  sentAtMs: number[],
  nowMs: number,
): { allowed: boolean; retryAfterMs: number } {
  const past = sentAtMs.filter((t) => t <= nowMs).sort((a, b) => a - b)
  const lastHour = past.filter((t) => t > nowMs - HOUR_MS)
  const lastDay = past.filter((t) => t > nowMs - DAY_MS)
  let retryAfterMs = 0
  if (lastHour.length >= STAFF_CODES_PER_HOUR) {
    const frees = lastHour[lastHour.length - STAFF_CODES_PER_HOUR]! + HOUR_MS
    retryAfterMs = Math.max(retryAfterMs, frees - nowMs)
  }
  if (lastDay.length >= STAFF_CODES_PER_DAY) {
    const frees = lastDay[lastDay.length - STAFF_CODES_PER_DAY]! + DAY_MS
    retryAfterMs = Math.max(retryAfterMs, frees - nowMs)
  }
  return { allowed: retryAfterMs === 0, retryAfterMs }
}

/** The text message. Plain, so phones offer the code above the keyboard. */
export function staffLoginSmsText(code: string): string {
  return `Your OnFly sign-in code is ${code}. It expires in 10 minutes.`
}

export function staffLoginEmail(code: string): { subject: string; text: string } {
  return {
    subject: 'Your OnFly sign-in code',
    text: `${staffLoginSmsText(code)}\n\nIf you did not ask for this, ignore this email.`,
  }
}

// ── Who is signing in ───────────────────────────────────────────────────────

/** A US mobile as ten digits, or null when it is not a whole number. */
export function loginPhoneDigits(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  let d = raw.replace(/\D/g, '')
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1)
  return d.length === 10 ? d : null
}

export function loginEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const e = raw.trim().toLowerCase()
  if (e.length > 200) return null
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null
}

/**
 * The one active roster row this request means, or null. A mobile or email
 * shared by two people matches nobody — they sign in by name instead.
 */
export function findLoginStaff<T extends StaffLoginRow>(
  rows: T[],
  who: StaffLoginWho | null | undefined,
): T | null {
  const active = rows.filter((r) => r.active !== false)
  const id = typeof who?.staff_id === 'string' ? who.staff_id.trim() : ''
  if (id) return active.find((r) => r.id === id) ?? null

  const phone = loginPhoneDigits(who?.phone)
  if (phone) {
    const hits = active.filter((r) => loginPhoneDigits(r.phone ?? '') === phone)
    return hits.length === 1 ? hits[0]! : null
  }

  const email = loginEmail(who?.email)
  if (email) {
    const hits = active.filter((r) => loginEmail(r.email ?? '') === email)
    return hits.length === 1 ? hits[0]! : null
  }
  return null
}

/**
 * Where a code for this person can go. The asked-for way wins when the row
 * has it; otherwise the other way; null when there is nowhere to send it.
 */
export function pickLoginChannel(
  row: Pick<StaffLoginRow, 'phone' | 'email'>,
  wanted: StaffLoginChannel = 'sms',
): StaffLoginChannel | null {
  const sms = loginPhoneDigits(row.phone ?? '') !== null
  const email = loginEmail(row.email ?? '') !== null
  if (wanted === 'email') return email ? 'email' : sms ? 'sms' : null
  return sms ? 'sms' : email ? 'email' : null
}

/**
 * The auth account a staff member signs in as. Null for a roster id that
 * cannot be written safely into an address.
 */
export function staffAuthEmailAddress(
  staffId: string,
  domain: string = STAFF_AUTH_EMAIL_DOMAIN,
): string | null {
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(staffId)) return null
  return `staff-${staffId}@${domain}`
}

/**
 * The roster id a signed-in user carries. Read from app_metadata only: that
 * is the part of a user the browser cannot write.
 */
export function staffIdFromAuthUser(
  user: { app_metadata?: Record<string, unknown> | null } | null | undefined,
): string | null {
  const id = user?.app_metadata?.staff_id
  return typeof id === 'string' && id.trim() ? id.trim() : null
}

/**
 * May this roster row open the section? The same answer as
 * public.staff_can(section) in the database, and as hasSection() in
 * staffAccess for every section that has a box of its own. (A tool that lives
 * inside another section follows that section's box there; see
 * SECTION_FOLLOWS.)
 */
export function staffCanSection(
  row: Pick<StaffLoginRow, 'is_admin' | 'sections' | 'active'> | null | undefined,
  section: string | null | undefined,
): boolean {
  if (!row || row.active === false) return false
  const wanted = (section ?? '').trim().toLowerCase()
  if (!wanted) return false
  if (row.is_admin) return true
  if (wanted === 'staff_access') return false
  return Array.isArray(row.sections) && row.sections.includes(wanted)
}

// ── Words on the screen ─────────────────────────────────────────────────────

/** "21" — the last two digits, enough to recognise your own number. */
export function phoneTail(phone: string | null | undefined): string {
  const d = loginPhoneDigits(phone ?? '')
  return d ? d.slice(-2) : ''
}

/** "s•••@example.com" */
export function maskEmail(email: string | null | undefined): string {
  const e = loginEmail(email ?? '')
  if (!e) return ''
  const at = e.indexOf('@')
  return `${e.slice(0, 1)}•••${e.slice(at)}`
}

export type RequestCodeFailure = 'send_failed' | 'too_many' | 'use_password' | 'unavailable' | 'off'

export type VerifyCodeFailure =
  | 'wrong_code'
  | 'expired'
  | 'too_many_attempts'
  | 'use_password'
  | 'session_failed'
  | 'unavailable'
  | 'off'

export function requestCodeFailureFrom(error: unknown): RequestCodeFailure {
  return error === 'send_failed' || error === 'too_many' || error === 'use_password' ? error : 'unavailable'
}

export function verifyCodeFailureFrom(error: unknown): VerifyCodeFailure {
  if (error === 'wrong_code' || error === 'expired' || error === 'too_many_attempts' || error === 'use_password') {
    return error
  }
  // The server only answers this once the code has been accepted and spent.
  if (error === 'server_error') return 'session_failed'
  return 'unavailable'
}

/** What to tell the person, in plain words. */
export function staffAuthMessage(
  reason: RequestCodeFailure | VerifyCodeFailure,
  detail: { attemptsLeft?: number } = {},
): string {
  switch (reason) {
    case 'send_failed':
      return 'We couldn’t send the code. Try again in a moment.'
    case 'too_many':
      return 'That’s a lot of codes. Use the last one we sent, or try again in an hour.'
    case 'wrong_code': {
      const left = detail.attemptsLeft
      if (left === undefined) return 'That code isn’t right. Check it and try again.'
      return `That code isn’t right. ${left} ${left === 1 ? 'try' : 'tries'} left.`
    }
    case 'expired':
      return 'That code has expired or was already used. Ask for a new one.'
    case 'too_many_attempts':
      return 'Too many wrong tries. Ask for a new code.'
    case 'use_password':
      return 'You have a password now. Go back and sign in with your email and password.'
    case 'session_failed':
      return 'The code was right, but we couldn’t finish signing you in. Ask for a new code.'
    case 'off':
      return 'Sign-in codes are not switched on here.'
    case 'unavailable':
      return 'We couldn’t reach sign-in. Check your connection and try again.'
  }
}

/** Only ever send someone back to a page inside this app. */
export function safeNextPath(raw: string | null | undefined, fallback = '/dispatch'): string {
  const next = (raw ?? '').trim()
  if (!next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return fallback
  if (next.startsWith('/staff/sign-in')) return fallback
  return next
}
