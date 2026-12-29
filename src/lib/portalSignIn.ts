/**
 * Client portal sign-in: a code emailed to the client's own mailbox.
 *
 * The portal-login server function decides who gets in and answers with a
 * token kept in this browser. The token only means something to that
 * function; a client is never signed in to the database, and the client list
 * never comes down to their browser.
 */

import type { PortalSession } from '@/domain/portalAuth'
import { clearPortalClient, setPortalClientId } from '@/lib/clientOnboardStore'
import { rememberPortalClient } from '@/lib/clientStore'
import { isSupabaseConfigured, supabase } from '@/lib/supabase'

export type PortalCompany = { id: string; name: string }

export type PortalSignInInfo = {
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
  companies: PortalCompany[]
}

export type PortalSignInFailure =
  | 'bad_email'
  | 'send_failed'
  | 'too_many'
  | 'wrong_code'
  | 'expired'
  | 'too_many_attempts'
  | 'signed_out'
  /** No answer, or one that makes no sense. */
  | 'unavailable'

type Failed = { ok: false; reason: PortalSignInFailure; attemptsLeft?: number }

const KEY = 'onfly.portal.session.v2'
type Stored = { token: string; info: PortalSignInInfo }

const listeners = new Set<(s: PortalSession | null) => void>()

export function subscribePortalSignIn(fn: (s: PortalSession | null) => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

function read(): Stored | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Stored | null
    return raw?.token && raw.info?.email && raw.info.client?.id ? raw : null
  } catch {
    return null
  }
}

function toSession(info: PortalSignInInfo): PortalSession {
  return { userId: `portal:${info.email}`, email: info.email, clientId: info.client.id }
}

/** `quiet` = signed in, but the person still has to pick a company. */
function keep(token: string, info: PortalSignInInfo, quiet = false): PortalSession {
  try {
    localStorage.setItem(KEY, JSON.stringify({ token, info } satisfies Stored))
  } catch {
    /* private mode: signed in until the tab closes */
  }
  rememberPortalClient({ ...info.client, email: info.email })
  setPortalClientId(info.client.id)
  const session = toSession(info)
  if (!quiet) for (const l of listeners) l(session)
  return session
}

function forget(): void {
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* ignore */
  }
  clearPortalClient()
  for (const l of listeners) l(null)
}

async function ask(body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  if (!isSupabaseConfigured || !supabase) return null
  try {
    const { data, error } = await supabase.functions.invoke('portal-login', { body })
    return !error && data && typeof data === 'object' ? (data as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const REASONS: ReadonlySet<string> = new Set([
  'bad_email',
  'send_failed',
  'too_many',
  'wrong_code',
  'expired',
  'too_many_attempts',
  'signed_out',
])

function failed(res: Record<string, unknown> | null): Failed {
  const reason = String(res?.error ?? '')
  return {
    ok: false,
    reason: REASONS.has(reason) ? (reason as PortalSignInFailure) : 'unavailable',
    ...(typeof res?.attempts_left === 'number' ? { attemptsLeft: res.attempts_left } : {}),
  }
}

export async function requestPortalCode(
  email: string,
  opts: { company?: string | null; next?: string | null } = {},
): Promise<{ ok: true } | Failed> {
  const res = await ask({
    action: 'request_code',
    email,
    ...(opts.company ? { company: opts.company } : {}),
    ...(opts.next ? { next: opts.next } : {}),
  })
  return res?.ok === true ? { ok: true } : failed(res)
}

export async function verifyPortalCode(
  email: string,
  code: string,
  opts: { company?: string | null } = {},
): Promise<{ ok: true; session: PortalSession; companies: PortalCompany[] } | Failed> {
  const res = await ask({
    action: 'verify_code',
    email,
    code,
    ...(opts.company ? { company: opts.company } : {}),
  })
  const info = res?.session as PortalSignInInfo | undefined
  if (res?.ok !== true || typeof res.token !== 'string' || !info?.client?.id) return failed(res)
  const companies = info.companies ?? []
  const quiet = companies.length > 1 && !opts.company
  return { ok: true, session: keep(res.token, info, quiet), companies }
}

/** Who is signed in to the portal in this browser. */
export function readPortalSignIn(): PortalSession | null {
  const s = read()
  return s ? toSession(s.info) : null
}

export function portalCompanies(): PortalCompany[] {
  return read()?.info.companies ?? []
}

/**
 * Ask the server whether this sign-in still stands, and pick up changes the
 * desk made. With no answer the person stays signed in.
 */
export async function refreshPortalSignIn(): Promise<PortalSession | null> {
  const s = read()
  if (!s) return null
  const res = await ask({ action: 'session', token: s.token })
  if (res?.ok === true && res.session) return keep(s.token, res.session as PortalSignInInfo)
  if (res?.error === 'signed_out') {
    forget()
    return null
  }
  return toSession(s.info)
}

export async function choosePortalCompany(id: string): Promise<PortalSession | null> {
  const s = read()
  if (!s) return null
  const res = await ask({ action: 'choose_company', token: s.token, client: id })
  return res?.ok === true && res.session ? keep(s.token, res.session as PortalSignInInfo) : null
}

export async function fetchPortalTrips(view: 'active' | 'history'): Promise<Record<string, unknown>[]> {
  const s = read()
  if (!s) return []
  const res = await ask({ action: 'trips', token: s.token, view })
  if (res?.error === 'signed_out') forget()
  return Array.isArray(res?.trips) ? (res.trips as Record<string, unknown>[]) : []
}

export type PortalAccountPatch = {
  invoice_email: string
  front_desk_phone: string
  ops_callback_phone: string
  address?: { street: string; city: string; state: string; zip: string }
  update_channel?: 'email' | 'sms' | 'both'
}

/** Save account details to the desk's client record. Null = saved. */
export async function sendPortalAccount(patch: PortalAccountPatch): Promise<PortalSignInFailure | null> {
  const s = read()
  if (!s) return 'signed_out'
  const res = await ask({ action: 'save_account', token: s.token, ...patch })
  if (res?.ok === true && res.session) {
    keep(s.token, res.session as PortalSignInInfo)
    return null
  }
  const { reason } = failed(res)
  if (reason === 'signed_out') forget()
  return reason
}

export async function endPortalSignIn(): Promise<void> {
  const s = read()
  forget()
  if (s) await ask({ action: 'sign_out', token: s.token })
}

/** What to tell the person, in plain words. */
export function portalSignInMessage(f: Failed): string {
  switch (f.reason) {
    case 'bad_email':
      return 'Check the email address.'
    case 'wrong_code':
      return f.attemptsLeft === 1
        ? 'That is not the code. One try left.'
        : 'That is not the code. Check the email and try again.'
    case 'expired':
      return 'That code has run out. Send a new one.'
    case 'too_many_attempts':
      return 'Too many wrong tries. Send a new code.'
    case 'too_many':
      return 'Too many codes were sent. Wait an hour, or call us.'
    case 'send_failed':
      return 'The email would not send. Try again, or call us.'
    default:
      return 'Could not reach the sign-in service. Try again.'
  }
}
