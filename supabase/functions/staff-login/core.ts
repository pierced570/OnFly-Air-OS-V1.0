/**
 * staff-login — the decisions, with no Deno and no Supabase in sight.
 *
 * index.ts wires this to the database, the text and email senders and the
 * auth admin API. Keeping the rules here, behind `StaffLoginDeps`, is what
 * lets the repo's tests run them (src/domain/staffAuth.function.test.ts).
 *
 * This file imports nothing. The small pure helpers at the top are a copy of
 * src/domain/staffAuth.ts — keep in sync; src/domain/staffAuth.parity.test.ts
 * fails when they drift.
 */

// ── Keep in sync with src/domain/staffAuth.ts ───────────────────────────────

export const STAFF_CODE_LENGTH = 6
export const STAFF_CODE_TTL_MS = 10 * 60_000
/** Also the `5` in public.staff_login_take_attempt (0045_staff_auth.sql). */
export const STAFF_CODE_MAX_ATTEMPTS = 5
export const STAFF_CODES_PER_HOUR = 5
export const STAFF_CODES_PER_DAY = 20
export const STAFF_AUTH_EMAIL_DOMAIN = 'staff.onfly.invalid'

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS

export type StaffLoginChannel = 'sms' | 'email'

export type StaffLoginWho = {
  staff_id?: string
  phone?: string
  email?: string
}

export function generateLoginCode(randomUint32: () => number): string {
  const span = 10 ** STAFF_CODE_LENGTH
  const fair = Math.floor(0x1_0000_0000 / span) * span
  for (;;) {
    const n = randomUint32() >>> 0
    if (n < fair) return String(n % span).padStart(STAFF_CODE_LENGTH, '0')
  }
}

export function normalizeLoginCode(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null
  const text = String(raw)
  if (text.length > 32) return null
  const digits = text.replace(/[\s-]/g, '')
  return new RegExp(`^\\d{${STAFF_CODE_LENGTH}}$`).test(digits) ? digits : null
}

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

export function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length
  const n = Math.max(a.length, b.length)
  for (let i = 0; i < n; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  }
  return diff === 0
}

export function attemptsLeft(attempts: number): number {
  return Math.max(0, STAFF_CODE_MAX_ATTEMPTS - attempts)
}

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

export function staffLoginSmsText(code: string): string {
  return `Your OnFly sign-in code is ${code}. It expires in 10 minutes.`
}

export function staffLoginEmail(code: string): { subject: string; text: string } {
  return {
    subject: 'Your OnFly sign-in code',
    text: `${staffLoginSmsText(code)}\n\nIf you did not ask for this, ignore this email.`,
  }
}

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

export type StaffRow = {
  id: string
  name: string
  phone: string | null
  email: string | null
  is_admin: boolean
  active: boolean
}

export function findLoginStaff<T extends { id: string; phone?: string | null; email?: string | null; active?: boolean | null }>(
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

export function pickLoginChannel(
  row: { phone?: string | null; email?: string | null },
  wanted: StaffLoginChannel = 'sms',
): StaffLoginChannel | null {
  const sms = loginPhoneDigits(row.phone ?? '') !== null
  const email = loginEmail(row.email ?? '') !== null
  if (wanted === 'email') return email ? 'email' : sms ? 'sms' : null
  return sms ? 'sms' : email ? 'email' : null
}

export function staffAuthEmailAddress(
  staffId: string,
  domain: string = STAFF_AUTH_EMAIL_DOMAIN,
): string | null {
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(staffId)) return null
  return `staff-${staffId}@${domain}`
}

export function staffIdFromAuthUser(
  user: { app_metadata?: Record<string, unknown> | null } | null | undefined,
): string | null {
  const id = user?.app_metadata?.staff_id
  return typeof id === 'string' && id.trim() ? id.trim() : null
}

// ── End of the shared copy ──────────────────────────────────────────────────

export type CodeRow = { id: string; code_hash: string; attempts: number }

export type AuthUser = {
  id: string
  email?: string | null
  app_metadata?: Record<string, unknown> | null
  user_metadata?: Record<string, unknown> | null
}

export type AuthUserInput = {
  app_metadata: { staff_id: string; is_admin: boolean }
  user_metadata: { staff_name: string }
}

/** Everything the rules need from the outside world. */
export type StaffLoginDeps = {
  now(): number
  randomUint32(): number
  /** Server-side secret mixed into every stored hash. */
  pepper: string
  /** Domain of the internal sign-in addresses. */
  emailDomain: string

  listActiveStaff(): Promise<StaffRow[]>

  /** When this person's codes since `sinceMs` were made (epoch ms). */
  recentCodeTimes(staffId: string, sinceMs: number): Promise<number[]>
  insertCode(row: {
    staff_id: string
    code_hash: string
    channel: StaffLoginChannel
    expires_at: string
  }): Promise<string>
  /** Spend one attempt on each usable code and return them (atomic). */
  takeAttempt(staffId: string): Promise<CodeRow[]>
  /** Mark one code used. False when it had already been used. */
  markCodeUsed(id: string, usedAt: string): Promise<boolean>
  /** Kill every code this person still has out. */
  voidCodes(staffId: string, usedAt: string): Promise<void>
  pruneCodes(olderThan: string): Promise<void>

  sendSms(toDigits: string, body: string): Promise<boolean>
  sendEmail(to: string, subject: string, text: string): Promise<boolean>

  createAuthUser(email: string, input: AuthUserInput): Promise<AuthUser | null>
  /** A one-time sign-in token for an existing user. Sends nothing. */
  generateMagicLink(
    email: string,
  ): Promise<{ user: AuthUser; hashedToken: string; type: string } | null>
  updateAuthUser(id: string, input: AuthUserInput): Promise<boolean>
  deleteAuthUser(id: string): Promise<boolean>

  /** True once this person has a password: a code alone no longer lets them in. */
  hasPassword?(staffId: string): Promise<boolean>

  /** Never pass a code, a hash or a token here. */
  log(event: string, detail?: Record<string, string | number | boolean>): void
}

export type StaffLoginError =
  | 'bad_request'
  | 'send_failed'
  | 'too_many'
  | 'wrong_code'
  | 'expired'
  | 'too_many_attempts'
  | 'use_password'
  | 'server_error'

export type StaffLoginResponse =
  | { ok: true }
  | { ok: true; token_hash: string; staff: { id: string; name: string } }
  | { ok: false; error: StaffLoginError; attempts_left?: number; retry_after_s?: number }

function text(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.length <= max ? v : undefined
}

function readWho(body: Record<string, unknown>): StaffLoginWho {
  return {
    staff_id: text(body.staff_id, 100),
    phone: text(body.phone, 40),
    email: text(body.email, 200),
  }
}

export async function handleStaffLogin(
  body: unknown,
  deps: StaffLoginDeps,
): Promise<StaffLoginResponse> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'bad_request' }
  }
  const req = body as Record<string, unknown>
  if (req.action === 'request_code') return requestCode(req, deps)
  if (req.action === 'verify_code') return verifyCode(req, deps)
  return { ok: false, error: 'bad_request' }
}

/**
 * Send a code. Someone who is not on the roster, is switched off, or has no
 * mobile or email on file gets the same `{ ok: true }` as a code that went
 * out — the answer never says whether the person exists. Only a real, active
 * person can see `send_failed` or `too_many`.
 */
async function requestCode(
  req: Record<string, unknown>,
  deps: StaffLoginDeps,
): Promise<StaffLoginResponse> {
  const staff = findLoginStaff(await deps.listActiveStaff(), readWho(req))
  if (!staff) return { ok: true }

  const channel = pickLoginChannel(staff, req.channel === 'email' ? 'email' : 'sms')
  if (!channel) {
    deps.log('request_code.no_contact', { staff: staff.id })
    return { ok: true }
  }

  if (await deps.hasPassword?.(staff.id)) return { ok: false, error: 'use_password' }
  return issueCode(staff.id, channel, channel === 'sms' ? loginPhoneDigits(staff.phone)! : loginEmail(staff.email)!, deps)
}

type CodeFailure = Extract<StaffLoginResponse, { ok: false }>

/**
 * What a code was sent for. It works for that and nothing else: a texted
 * sign-in code can never set a password.
 */
export type CodePurpose = 'login' | 'second_step' | 'set_password'

const codeScope = (staffId: string, purpose: CodePurpose) => (purpose === 'login' ? staffId : `${staffId}#${purpose}`)

/** Make a code for this person and send it. `to` is ten digits or an email. */
export async function issueCode(
  staffId: string,
  channel: StaffLoginChannel,
  to: string,
  deps: StaffLoginDeps,
  purpose: CodePurpose = 'login',
): Promise<{ ok: true } | CodeFailure> {
  const now = deps.now()
  const limit = codeRequestLimit(await deps.recentCodeTimes(staffId, now - DAY_MS), now)
  if (!limit.allowed) {
    deps.log('request_code.too_many', { staff: staffId })
    return {
      ok: false,
      error: 'too_many',
      retry_after_s: Math.ceil(limit.retryAfterMs / 1000),
    }
  }

  const code = generateLoginCode(deps.randomUint32)
  const codeId = await deps.insertCode({
    staff_id: staffId,
    code_hash: await hashLoginCode(codeScope(staffId, purpose), code, deps.pepper),
    channel,
    expires_at: new Date(now + STAFF_CODE_TTL_MS).toISOString(),
  })

  let sent = false
  try {
    if (channel === 'sms') {
      sent = await deps.sendSms(to, staffLoginSmsText(code))
    } else {
      const mail = staffLoginEmail(code)
      sent = await deps.sendEmail(to, mail.subject, mail.text)
    }
  } catch {
    sent = false
  }

  if (!sent) {
    // Nobody received it, so nobody should be able to guess it. The row stays
    // (used) so failed sends still count toward the hourly limit. A code that
    // did arrive earlier keeps working.
    await deps.markCodeUsed(codeId, new Date(now).toISOString())
    deps.log('request_code.send_failed', { staff: staffId, channel })
    return { ok: false, error: 'send_failed' }
  }

  try {
    await deps.pruneCodes(new Date(now - 2 * DAY_MS).toISOString())
  } catch {
    // Housekeeping only.
  }
  deps.log('request_code.sent', { staff: staffId, channel })
  return { ok: true }
}

async function verifyCode(
  req: Record<string, unknown>,
  deps: StaffLoginDeps,
): Promise<StaffLoginResponse> {
  if (!normalizeLoginCode(req.code)) return { ok: false, error: 'wrong_code' }

  const staff = findLoginStaff(await deps.listActiveStaff(), readWho(req))
  // Same answer as a real person with no code out.
  if (!staff) return { ok: false, error: 'expired' }

  if (await deps.hasPassword?.(staff.id)) return { ok: false, error: 'use_password' }
  const checked = await redeemCode(staff.id, req.code, deps)
  if (!checked.ok) return checked

  const token = await signInToken(staff, deps)
  if (!token) {
    deps.log('verify_code.session_failed', { staff: staff.id })
    return { ok: false, error: 'server_error' }
  }
  deps.log('verify_code.ok', { staff: staff.id })
  return { ok: true, token_hash: token, staff: { id: staff.id, name: staff.name } }
}

/** Check a code against the ones this person has out, and spend it. */
export async function redeemCode(
  staffId: string,
  raw: unknown,
  deps: StaffLoginDeps,
  purpose: CodePurpose = 'login',
): Promise<{ ok: true } | CodeFailure> {
  const code = normalizeLoginCode(raw)
  if (!code) return { ok: false, error: 'wrong_code' }
  // The attempt is spent before the guess is looked at, in one statement, so
  // a burst of guesses cannot share an attempt.
  const usable = await deps.takeAttempt(staffId)
  if (!usable.length) return { ok: false, error: 'expired' }

  const hash = await hashLoginCode(codeScope(staffId, purpose), code, deps.pepper)
  let match: CodeRow | null = null
  for (const row of usable) {
    if (constantTimeEqual(row.code_hash, hash)) match = row
  }

  if (!match) {
    const left = Math.max(...usable.map((r) => attemptsLeft(r.attempts)))
    deps.log('verify_code.wrong', { staff: staffId, attempts_left: left })
    return left > 0
      ? { ok: false, error: 'wrong_code', attempts_left: left }
      : { ok: false, error: 'too_many_attempts' }
  }

  const usedAt = new Date(deps.now()).toISOString()
  // Single use: only the request that flips used_at goes on.
  if (!(await deps.markCodeUsed(match.id, usedAt))) {
    return { ok: false, error: 'expired' }
  }
  await deps.voidCodes(staffId, usedAt)
  return { ok: true }
}

/**
 * A one-time token the browser swaps for a session as this staff member.
 *
 * The auth user is only ever trusted when its app_metadata — writable with
 * the service role alone — already names this staff member. A user sitting at
 * the address without that mark was not made here (someone signed up with the
 * address first), so it is removed and made again rather than adopted.
 */
export async function signInToken(staff: StaffRow, deps: StaffLoginDeps): Promise<string | null> {
  const email = staffAuthEmailAddress(staff.id, deps.emailDomain)
  if (!email) {
    deps.log('verify_code.unsupported_id', { staff: staff.id })
    return null
  }
  const input: AuthUserInput = {
    app_metadata: { staff_id: staff.id, is_admin: staff.is_admin },
    user_metadata: { staff_name: staff.name },
  }

  try {
    // Fails harmlessly when the user is already there.
    await deps.createAuthUser(email, input)
    let link = await deps.generateMagicLink(email)
    if (!link) return null

    if (staffIdFromAuthUser(link.user) !== staff.id) {
      deps.log('verify_code.replaced_foreign_user', { staff: staff.id })
      if (!(await deps.deleteAuthUser(link.user.id))) return null
      if (!(await deps.createAuthUser(email, input))) return null
      link = await deps.generateMagicLink(email)
      if (!link || staffIdFromAuthUser(link.user) !== staff.id) return null
    }

    const meta = link.user.app_metadata ?? {}
    const named = link.user.user_metadata?.staff_name
    if (meta.is_admin !== staff.is_admin || named !== staff.name) {
      // Informational only — the database reads the live roster row. The
      // link is issued again afterwards, so the token handed back is always
      // the newest one and cannot have been put out by the change.
      if (await deps.updateAuthUser(link.user.id, input)) {
        link = await deps.generateMagicLink(email)
        if (!link || staffIdFromAuthUser(link.user) !== staff.id) return null
      }
    }

    // The browser redeems the token as a sign-in link; any other kind (a
    // sign-up or recovery token) would be refused there, so stop here.
    if (!link.hashedToken || (link.type && link.type !== 'magiclink')) return null
    return link.hashedToken
  } catch {
    return null
  }
}
