/**
 * portal-login: the decisions, with no Deno and no Supabase in sight.
 *
 * A client types a work email. If it is on file, a 6-digit code goes to that
 * mailbox; the code is swapped for a session token that this function alone
 * understands. The browser never reads the client list, and typing someone
 * else's email gets nobody in.
 *
 * index.ts wires this to the database and the email sender. This file imports
 * nothing. The matching rules are a copy of src/domain/portalDomains.ts and
 * src/domain/portalShareLinks.ts; src/domain/portalLogin.function.test.ts
 * fails when they drift.
 */

export const PORTAL_CODE_LENGTH = 6
export const PORTAL_CODE_TTL_MS = 15 * 60_000
/** Also the `5` in public.portal_login_take_attempt (0066). */
export const PORTAL_CODE_MAX_ATTEMPTS = 5
export const PORTAL_CODES_PER_HOUR = 5
export const PORTAL_CODES_PER_DAY = 20
/** Every address of one company together, so a domain cannot be sprayed. */
export const PORTAL_CODES_PER_CLIENT_HOUR = 40
/** Signed in for this long after the last visit. */
export const PORTAL_SESSION_TTL_MS = 90 * 24 * 60 * 60_000

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS

// ── Who is on file (copy of the app's rules) ────────────────────────────────

const PUBLIC_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.uk',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'icloud.com',
  'me.com',
  'aol.com',
  'msn.com',
  'proton.me',
  'protonmail.com',
])
const OPERATOR_PORTAL_DOMAIN = 'onflyair.com'

type ProfileLike = {
  allowed_email_domains?: string[] | null
  /** Only the contacts on file, whatever their domain. */
  portal_people_only?: boolean | null
  website?: string | null
  portal_slug?: string | null
  dba?: string | null
  front_desk_phone?: string | null
  ops_callback_phone?: string | null
  update_channel?: string | null
  address?: { street?: string; city?: string; state?: string; zip?: string } | null
  bases?: Array<{
    emails?: string[]
    supervisor_emails?: string[]
    stores_emails?: string[]
  }> | null
}

export type ClientRow = {
  /** The database id. */
  id: string
  /** The id the desk uses, when it differs. */
  legacy_key: string | null
  name: string
  invoice_email: string | null
  contact_emails: string[]
  profile: ProfileLike
}

const list = <T>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v : [])

function domainOf(email: string): string | null {
  const e = email.trim().toLowerCase()
  const at = e.lastIndexOf('@')
  if (at < 1 || at === e.length - 1) return null
  const d = e.slice(at + 1).trim()
  if (!d.includes('.') || PUBLIC_EMAIL_DOMAINS.has(d)) return null
  return d
}

function domainOfWebsite(website: string | null | undefined): string | null {
  const raw = (website ?? '').trim()
  if (!raw) return null
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`)
    const host = url.hostname.replace(/^www\./i, '').toLowerCase()
    return host.includes('.') ? host : null
  } catch {
    return null
  }
}

function cleanDomain(raw: string): string | null {
  let s = raw.trim().toLowerCase()
  if (!s) return null
  if (s.startsWith('@')) s = s.slice(1)
  if (s.includes('://') || s.includes('/')) {
    const fromUrl = domainOfWebsite(s)
    if (!fromUrl) return null
    s = fromUrl
  }
  s = s.replace(/^www\./, '')
  if (!s.includes('.') || s.includes(' ') || s.includes('@')) return null
  if (PUBLIC_EMAIL_DOMAINS.has(s) || s === OPERATOR_PORTAL_DOMAIN) return null
  return s
}

function emailsOnFile(c: ClientRow): string[] {
  const all = [c.invoice_email ?? '', ...c.contact_emails]
  for (const b of list(c.profile.bases)) {
    all.push(...list(b.emails), ...list(b.supervisor_emails), ...list(b.stores_emails))
  }
  return all.map((e) => String(e ?? '').trim()).filter((e) => e.includes('@'))
}

/** Domains whose whole company may sign in. The desk's own list wins when it has one. */
export function portalDomainsOf(c: ClientRow): string[] {
  if (c.profile.portal_people_only) return []
  const manual = list(c.profile.allowed_email_domains)
    .map((d) => cleanDomain(String(d)))
    .filter((d): d is string => Boolean(d))
  if (manual.length) return [...new Set(manual)]

  const counts = new Map<string, number>()
  // Each address once, so a billing contact does not count twice.
  for (const e of new Set(emailsOnFile(c).map((x) => x.toLowerCase()))) {
    const d = cleanDomain(domainOf(e) ?? '')
    if (d) counts.set(d, (counts.get(d) ?? 0) + 1)
  }
  const out: string[] = []
  const site = cleanDomain(domainOfWebsite(c.profile.website) ?? '')
  if (site) out.push(site)
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1])
  for (const [d, n] of ranked) if (n >= 2 && !out.includes(d)) out.push(d)
  if (!out.length && ranked[0]) out.push(ranked[0][0])
  return out
}

/** Companies this address may open: named on file first, then by company domain. */
export function clientsForEmail(email: string, clients: ClientRow[]): ClientRow[] {
  const needle = email.trim().toLowerCase()
  const named = clients.filter((c) =>
    [c.invoice_email ?? '', ...c.contact_emails].some((e) => String(e ?? '').trim().toLowerCase() === needle),
  )
  if (named.length) return named
  const domain = domainOf(needle)
  return domain ? clients.filter((c) => portalDomainsOf(c).includes(domain)) : []
}

export function cleanSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
}

export function slugOf(c: ClientRow): string {
  const explicit = (c.profile.portal_slug ?? '').trim()
  if (explicit) return cleanSlug(explicit)
  for (const d of list(c.profile.allowed_email_domains)) {
    const s = cleanSlug(String(d).trim().toLowerCase().split('.')[0] ?? '')
    if (s) return s
  }
  return cleanSlug((c.profile.dba || c.name || '').trim()) || cleanSlug(deskId(c)) || 'client'
}

/** The id the rest of the app knows this company by. */
export function deskId(c: ClientRow): string {
  return c.legacy_key || c.id
}

// ── Codes and tokens ────────────────────────────────────────────────────────

export function readEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const e = raw.trim().toLowerCase()
  if (e.length > 200) return null
  return /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(e) ? e : null
}

export function makeCode(randomUint32: () => number): string {
  const span = 10 ** PORTAL_CODE_LENGTH
  const fair = Math.floor(0x1_0000_0000 / span) * span
  for (;;) {
    const n = randomUint32() >>> 0
    if (n < fair) return String(n % span).padStart(PORTAL_CODE_LENGTH, '0')
  }
}

export function readCode(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null
  const text = String(raw)
  if (text.length > 32) return null
  const digits = text.replace(/[\s-]/g, '')
  return new RegExp(`^\\d{${PORTAL_CODE_LENGTH}}$`).test(digits) ? digits : null
}

async function sha256(textIn: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(textIn))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function hashCode(email: string, code: string, pepper: string): Promise<string> {
  return sha256(`onfly-portal-login:v1:${pepper}:${email}:${code}`)
}

/** Tokens are 256 random bits, so a plain hash is enough. */
export function hashToken(token: string): Promise<string> {
  return sha256(`onfly-portal-session:v1:${token}`)
}

function sameText(a: string, b: string): boolean {
  let diff = a.length ^ b.length
  const n = Math.max(a.length, b.length)
  for (let i = 0; i < n; i += 1) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  return diff === 0
}

/** How long until another code may go to this address. 0 = now. */
export function codeWaitMs(sentAtMs: number[], nowMs: number): number {
  const past = sentAtMs.filter((t) => t <= nowMs).sort((a, b) => a - b)
  const wait = (windowMs: number, most: number) => {
    const inside = past.filter((t) => t > nowMs - windowMs)
    return inside.length >= most ? inside[inside.length - most]! + windowMs - nowMs : 0
  }
  return Math.max(0, wait(HOUR_MS, PORTAL_CODES_PER_HOUR), wait(DAY_MS, PORTAL_CODES_PER_DAY))
}

// ── The email ───────────────────────────────────────────────────────────────

const SAFE_NEXT =
  /^\/portal(?:\/(?:history|account|request|trips\/[A-Za-z0-9_-]+|track\/[A-Za-z0-9_-]+))?(?:\?[A-Za-z0-9_=&%.-]*)?$/

export function safeNext(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 300 || raw.includes('//')) return null
  return SAFE_NEXT.test(raw) ? raw : null
}

/** The button in the email. The code rides after #, so it never reaches a server log. */
export function signInLink(
  origin: string,
  opts: { email: string; code: string; company?: string | null; next?: string | null },
): string {
  const query = new URLSearchParams()
  if (opts.company) query.set('company', opts.company)
  if (opts.next) query.set('next', opts.next)
  const hash = new URLSearchParams({ email: opts.email, code: opts.code })
  const q = query.toString()
  return `${origin}/portal/login${q ? `?${q}` : ''}#${hash.toString()}`
}

export function portalCodeEmail(
  code: string,
  link: string,
): { subject: string; text: string; html: string } {
  const href = link.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  return {
    subject: `${code} is your OnFly Air sign-in code`,
    text: [
      `Your OnFly Air sign-in code is ${code}.`,
      '',
      `Or open this link to sign in: ${link}`,
      '',
      'It works for 15 minutes. If you did not ask for this, ignore this email.',
    ].join('\n'),
    html: `<!doctype html><html><body style="margin:0;background:#141416;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#F4F2EC">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#141416"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#232327;border:1px solid #3A3A40;border-radius:18px"><tr><td style="padding:28px 24px;text-align:center">
<div style="font-size:15px;color:#C9A227;font-weight:600">OnFly Air</div>
<div style="font-size:17px;line-height:24px;margin-top:14px">Your sign-in code</div>
<div style="font-size:38px;line-height:46px;font-weight:700;letter-spacing:8px;margin:10px 0 20px;color:#F4F2EC">${code}</div>
<a href="${href}" style="display:inline-block;background:#C9A227;color:#141416;text-decoration:none;font-weight:600;font-size:16px;padding:14px 28px;border-radius:12px">Sign in</a>
<div style="font-size:13px;line-height:20px;color:#A8A8AE;margin-top:20px">Works for 15 minutes. If you did not ask for this, ignore this email.</div>
</td></tr></table></td></tr></table></body></html>`,
  }
}

// ── The conversation ────────────────────────────────────────────────────────

export type CodeRow = { id: string; code_hash: string; attempts: number }

export type SessionRow = {
  id: string
  email: string
  client_id: string
  expires_at: string
  last_seen_at: string
}

/** A trip as a client may see it: no cost, no margin, no operator. */
export type TripCard = {
  id: string
  ref: number
  state: string
  lane_label: string | null
  payload_summary: string | null
  ready_label: string | null
  updated_at: string | null
  po_number: string | null
  code: string | null
  client_id: string
}

export type AccountPatch = {
  invoice_email?: string
  front_desk_phone?: string
  ops_callback_phone?: string
  address?: { street: string; city: string; state: string; zip: string }
  update_channel?: 'email' | 'sms' | 'both'
}

export type PortalLoginDeps = {
  now(): number
  randomUint32(): number
  /** 32 random bytes as text. */
  randomToken(): string
  pepper: string
  /** Where links point: one of the app's own addresses, never the caller's word. */
  origin: string

  listClients(): Promise<ClientRow[]>
  /** When codes went to this address since `sinceMs` (epoch ms). */
  codeTimes(email: string, sinceMs: number): Promise<number[]>
  codesForClientSince(clientId: string, sinceMs: number): Promise<number>
  insertCode(row: { email: string; client_id: string; code_hash: string; expires_at: string }): Promise<string>
  /** Spend one attempt on each usable code and return them (atomic). */
  takeAttempt(email: string): Promise<CodeRow[]>
  /** False when it had already been used. */
  markCodeUsed(id: string, usedAt: string): Promise<boolean>
  voidCodes(email: string, usedAt: string): Promise<void>
  prune(olderThan: string): Promise<void>

  insertSession(row: { token_hash: string; email: string; client_id: string; expires_at: string }): Promise<void>
  findSession(tokenHash: string): Promise<SessionRow | null>
  touchSession(id: string, patch: { last_seen_at?: string; expires_at?: string; client_id?: string }): Promise<void>
  endSession(tokenHash: string, at: string): Promise<void>

  /** Trips of one company, newest first. Deleted trips never come back. */
  tripsFor(client: { id: string; keys: string[] }, view: 'active' | 'history'): Promise<TripCard[]>
  saveAccount(client: ClientRow, patch: AccountPatch): Promise<boolean>

  sendEmail(to: string, mail: { subject: string; text: string; html: string }): Promise<boolean>
  /** Never pass a code, a token or an email address here. */
  log(event: string, detail?: Record<string, string | number | boolean>): void
}

export type PortalLoginError =
  | 'bad_request'
  | 'bad_email'
  | 'send_failed'
  | 'too_many'
  | 'wrong_code'
  | 'expired'
  | 'too_many_attempts'
  | 'signed_out'
  | 'server_error'

type Fail = { ok: false; error: PortalLoginError; attempts_left?: number; retry_after_s?: number }

export type PortalSessionInfo = {
  email: string
  client: {
    id: string
    db_id: string
    name: string
    invoice_email: string
    front_desk_phone: string
    ops_callback_phone: string
    address: { street: string; city: string; state: string; zip: string } | null
  }
  /** Every company this address may open. */
  companies: Array<{ id: string; name: string }>
}

export type PortalLoginResponse =
  | { ok: true }
  | { ok: true; token: string; session: PortalSessionInfo }
  | { ok: true; session: PortalSessionInfo }
  | { ok: true; trips: TripCard[] }
  | Fail

const fail = (error: PortalLoginError, more?: Partial<Fail>): Fail => ({ ok: false, error, ...more })

export async function handlePortalLogin(
  body: unknown,
  deps: PortalLoginDeps,
): Promise<PortalLoginResponse> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('bad_request')
  const req = body as Record<string, unknown>
  switch (req.action) {
    case 'request_code':
      return requestCode(req, deps)
    case 'verify_code':
      return verifyCode(req, deps)
    case 'session':
      return withSession(req, deps, async (s) => ({ ok: true, session: info(s) }))
    case 'choose_company':
      return chooseCompany(req, deps)
    case 'trips':
      return withSession(req, deps, async (s) => ({
        ok: true,
        trips: await deps.tripsFor(
          { id: s.client.id, keys: [...new Set([deskId(s.client), s.client.id])] },
          req.view === 'history' ? 'history' : 'active',
        ),
      }))
    case 'save_account':
      return saveAccount(req, deps)
    case 'sign_out': {
      const token = readToken(req.token)
      if (token) await deps.endSession(await hashToken(token), new Date(deps.now()).toISOString())
      return { ok: true }
    }
    default:
      return fail('bad_request')
  }
}

/**
 * A company link (/portal/c/…) only opens that company. A link name no company
 * uses any more (it was renamed) is ignored: the person still only gets into
 * their own companies.
 */
function allowed(email: string, company: unknown, clients: ClientRow[]): ClientRow[] {
  const mine = clientsForEmail(email, clients)
  const slug = typeof company === 'string' ? cleanSlug(company) : ''
  if (!slug || !clients.some((c) => slugOf(c) === slug)) return mine
  return mine.filter((c) => slugOf(c) === slug)
}

/**
 * Send a code. An address that is not on file gets the same answer as one
 * that is, so the box never tells a stranger who OnFly's clients are.
 */
async function requestCode(
  req: Record<string, unknown>,
  deps: PortalLoginDeps,
): Promise<PortalLoginResponse> {
  const email = readEmail(req.email)
  if (!email) return fail('bad_email')

  const client = allowed(email, req.company, await deps.listClients())[0]
  if (!client) {
    deps.log('request_code.not_on_file')
    return { ok: true }
  }

  const now = deps.now()
  const waitMs = codeWaitMs(await deps.codeTimes(email, now - DAY_MS), now)
  if (waitMs > 0) return fail('too_many', { retry_after_s: Math.ceil(waitMs / 1000) })
  if ((await deps.codesForClientSince(client.id, now - HOUR_MS)) >= PORTAL_CODES_PER_CLIENT_HOUR) {
    deps.log('request_code.client_limit', { client: client.id })
    return fail('too_many', { retry_after_s: 3600 })
  }

  const code = makeCode(deps.randomUint32)
  const codeId = await deps.insertCode({
    email,
    client_id: client.id,
    code_hash: await hashCode(email, code, deps.pepper),
    expires_at: new Date(now + PORTAL_CODE_TTL_MS).toISOString(),
  })

  let sent = false
  try {
    const link = signInLink(deps.origin, {
      email,
      code,
      company: typeof req.company === 'string' ? cleanSlug(req.company) : null,
      next: safeNext(req.next),
    })
    sent = await deps.sendEmail(email, portalCodeEmail(code, link))
  } catch {
    sent = false
  }
  if (!sent) {
    await deps.markCodeUsed(codeId, new Date(now).toISOString())
    deps.log('request_code.send_failed', { client: client.id })
    return fail('send_failed')
  }

  try {
    await deps.prune(new Date(now - 2 * DAY_MS).toISOString())
  } catch {
    // Housekeeping only.
  }
  deps.log('request_code.sent', { client: client.id })
  return { ok: true }
}

async function verifyCode(
  req: Record<string, unknown>,
  deps: PortalLoginDeps,
): Promise<PortalLoginResponse> {
  const email = readEmail(req.email)
  if (!email) return fail('bad_email')
  const code = readCode(req.code)
  if (!code) return fail('wrong_code')

  // The attempt is spent before the guess is looked at, in one statement, so
  // a burst of guesses cannot share an attempt.
  const usable = await deps.takeAttempt(email)
  if (!usable.length) return fail('expired')

  const hash = await hashCode(email, code, deps.pepper)
  let match: CodeRow | null = null
  for (const row of usable) if (sameText(row.code_hash, hash)) match = row
  if (!match) {
    const left = Math.max(...usable.map((r) => Math.max(0, PORTAL_CODE_MAX_ATTEMPTS - r.attempts)))
    return left > 0 ? fail('wrong_code', { attempts_left: left }) : fail('too_many_attempts')
  }

  const now = deps.now()
  const at = new Date(now).toISOString()
  // Single use: only the request that flips used_at goes on.
  if (!(await deps.markCodeUsed(match.id, at))) return fail('expired')
  await deps.voidCodes(email, at)

  // Read again: access may have changed since the code went out.
  const clients = allowed(email, req.company, await deps.listClients())
  const client = await pickCompany(clients, deps)
  if (!client) return fail('expired')

  const token = deps.randomToken()
  await deps.insertSession({
    token_hash: await hashToken(token),
    email,
    client_id: client.id,
    expires_at: new Date(now + PORTAL_SESSION_TTL_MS).toISOString(),
  })
  deps.log('verify_code.ok', { client: client.id })
  return { ok: true, token, session: info({ email, client, companies: clients }) }
}

/** On several companies: the one with a trip going right now, else the first. */
async function pickCompany(clients: ClientRow[], deps: PortalLoginDeps): Promise<ClientRow | null> {
  if (clients.length < 2) return clients[0] ?? null
  for (const c of clients) {
    const open = await deps.tripsFor({ id: c.id, keys: [...new Set([deskId(c), c.id])] }, 'active')
    if (open.length) return c
  }
  return clients[0]!
}

type Live = { email: string; client: ClientRow; companies: ClientRow[] }

function readToken(raw: unknown): string | null {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{40,100}$/.test(raw) ? raw : null
}

/**
 * Who this token belongs to right now. Access is checked against the client
 * list every time, so taking someone off a client signs them out.
 */
async function liveSession(
  req: Record<string, unknown>,
  deps: PortalLoginDeps,
): Promise<{ row: SessionRow; live: Live } | null> {
  const token = readToken(req.token)
  if (!token) return null
  const row = await deps.findSession(await hashToken(token))
  const now = deps.now()
  if (!row || Date.parse(row.expires_at) <= now) return null

  const companies = clientsForEmail(row.email, await deps.listClients())
  const client = companies.find((c) => c.id === row.client_id) ?? companies[0]
  if (!client) return null

  if (now - Date.parse(row.last_seen_at) > 12 * HOUR_MS || client.id !== row.client_id) {
    await deps.touchSession(row.id, {
      last_seen_at: new Date(now).toISOString(),
      expires_at: new Date(now + PORTAL_SESSION_TTL_MS).toISOString(),
      ...(client.id !== row.client_id ? { client_id: client.id } : {}),
    })
  }
  return { row, live: { email: row.email, client, companies } }
}

async function withSession(
  req: Record<string, unknown>,
  deps: PortalLoginDeps,
  run: (s: Live) => Promise<PortalLoginResponse>,
): Promise<PortalLoginResponse> {
  const found = await liveSession(req, deps)
  return found ? run(found.live) : fail('signed_out')
}

async function chooseCompany(
  req: Record<string, unknown>,
  deps: PortalLoginDeps,
): Promise<PortalLoginResponse> {
  const found = await liveSession(req, deps)
  if (!found) return fail('signed_out')
  const next = found.live.companies.find((c) => deskId(c) === req.client || c.id === req.client)
  if (!next) return fail('bad_request')
  await deps.touchSession(found.row.id, { client_id: next.id })
  return { ok: true, session: info({ ...found.live, client: next }) }
}

function info(s: Live): PortalSessionInfo {
  const p = s.client.profile
  const a = p.address
  return {
    email: s.email,
    client: {
      id: deskId(s.client),
      db_id: s.client.id,
      name: s.client.name,
      invoice_email: s.client.invoice_email ?? '',
      front_desk_phone: p.front_desk_phone ?? '',
      ops_callback_phone: p.ops_callback_phone ?? '',
      address: a
        ? { street: a.street ?? '', city: a.city ?? '', state: a.state ?? '', zip: a.zip ?? '' }
        : null,
    },
    companies: s.companies.map((c) => ({ id: deskId(c), name: c.name })),
  }
}

async function saveAccount(
  req: Record<string, unknown>,
  deps: PortalLoginDeps,
): Promise<PortalLoginResponse> {
  const found = await liveSession(req, deps)
  if (!found) return fail('signed_out')
  const { client } = found.live
  const patch: AccountPatch = {}

  const phone = (v: unknown) => (typeof v === 'string' && v.trim().length <= 40 ? v.trim() : undefined)
  const line = (v: unknown, max: number) =>
    typeof v === 'string' ? v.trim().slice(0, max) : undefined

  if (typeof req.invoice_email === 'string' && req.invoice_email.trim()) {
    const e = readEmail(req.invoice_email)
    if (!e) return fail('bad_email')
    patch.invoice_email = e
  }
  const desk = phone(req.front_desk_phone)
  if (desk !== undefined) patch.front_desk_phone = desk
  const back = phone(req.ops_callback_phone)
  if (back !== undefined) patch.ops_callback_phone = back
  if (req.address && typeof req.address === 'object') {
    const a = req.address as Record<string, unknown>
    patch.address = {
      street: line(a.street, 200) ?? '',
      city: line(a.city, 80) ?? '',
      state: line(a.state, 40) ?? '',
      zip: line(a.zip, 20) ?? '',
    }
  }
  if (req.update_channel === 'email' || req.update_channel === 'sms' || req.update_channel === 'both') {
    patch.update_channel = req.update_channel
  }
  if (!Object.keys(patch).length) return fail('bad_request')
  if (!(await deps.saveAccount(client, patch))) return fail('server_error')

  const { invoice_email, ...profile } = patch
  const next: ClientRow = {
    ...client,
    invoice_email: invoice_email ?? client.invoice_email,
    profile: { ...client.profile, ...profile },
  }
  return { ok: true, session: info({ ...found.live, client: next }) }
}
