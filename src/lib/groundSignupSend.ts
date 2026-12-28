/**
 * Ground carrier sign-up — carrier side.
 *
 * Two things happen when a carrier presses send:
 *   1. the sign-up is put on file (database update 0059), where staff find it
 *      in the Ground tab. The page runs with the public key and may only add
 *      a row; it can never read one back;
 *   2. the answers are emailed to OnFly dispatch, with a link that opens the
 *      same review card.
 *
 * Either one reaching OnFly is enough. When neither does, say so and hand
 * back a mailto link so the carrier can send it from their own mail app.
 * Kept apart from the directory code so the public page stays small.
 */

import { createEmailAdapter, isLiveEmailConfigured, type EmailMessage } from '@/adapters/email'
import {
  GROUND_JOIN_PATH,
  groundSignupEmailSubject,
  groundSignupEmailText,
  groundSignupReviewPath,
  type GroundSignup,
} from '@/domain/groundSignup'
import { groundSignupInsertRow } from '@/domain/groundSignupOnFile'
import { absoluteAppUrl } from '@/lib/appUrl'
import { canPersist, db } from '@/lib/db/client'
import { dispatchAlertEmail } from '@/lib/dispatchNotify'
import { readLocalGroundSignups, writeLocalGroundSignups } from '@/lib/groundSignupLocal'

/** The sign-up link, absolute — what a dispatcher texts to a carrier. */
export function groundJoinUrl(): string {
  return absoluteAppUrl(GROUND_JOIN_PATH)
}

/**
 * Where a sign-up was put on file: the shared list staff read, this browser
 * only (a build with no database, or a developer's machine), or nowhere.
 */
export type GroundSignupSaved = 'database' | 'browser' | null

export type GroundSignupSaveDeps = {
  /** True when a database is set up for this build. */
  canPersist: () => boolean
  /** True on a developer's machine. */
  isDev: boolean
  newId: () => string
  insert: (row: Record<string, unknown>) => Promise<boolean>
  keepLocal: (row: Record<string, unknown>) => boolean
  now: () => Date
}

function newUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // Old browsers: the same shape from random bytes.
  const b = new Uint8Array(16)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(b)
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256)
  b[6] = (b[6]! & 0x0f) | 0x40
  b[8] = (b[8]! & 0x3f) | 0x80
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

async function insertRow(row: Record<string, unknown>): Promise<boolean> {
  try {
    // No .select(): the public key cannot read the row back.
    const { error } = await db().from('ground_signups').insert(row)
    if (error) console.warn('[ground-signup] not put on file:', error.message)
    return !error
  } catch (e) {
    console.warn('[ground-signup] not put on file:', e)
    return false
  }
}

const liveSaveDeps: GroundSignupSaveDeps = {
  canPersist,
  isDev: import.meta.env.DEV === true,
  newId: newUuid,
  insert: insertRow,
  keepLocal: (row) => writeLocalGroundSignups([...readLocalGroundSignups(), row]),
  now: () => new Date(),
}

/**
 * Put a sign-up on file. Never throws.
 *
 * On the live site it is the shared list or nothing: when the database does
 * not take the row the answer is null, and the email is what reaches OnFly.
 * Only a build with no database, or a developer's machine, keeps it in the
 * browser, so the rest of the flow can be tried.
 */
export async function saveGroundSignupOnFile(
  signup: GroundSignup,
  deps: GroundSignupSaveDeps = liveSaveDeps,
): Promise<GroundSignupSaved> {
  const row = groundSignupInsertRow(deps.newId(), signup)
  if (!row) return null
  const hasDatabase = deps.canPersist()
  if (hasDatabase && (await deps.insert(row))) return 'database'
  if (hasDatabase && !deps.isDev) return null
  const kept = deps.keepLocal({ ...row, status: 'pending', created_at: deps.now().toISOString() })
  return kept ? 'browser' : null
}

export type GroundSignupSend = {
  /** Where the sign-up was put on file, if anywhere. */
  saved: GroundSignupSaved
  /** True only when the email adapter is live and accepted the message. */
  sent: boolean
  /** Why it was not sent — shown to the carrier in plain words. */
  reason: 'not_configured' | 'failed' | null
  to: string
  subject: string
  text: string
  /** Dispatcher link that opens the review card. */
  reviewUrl: string
  /** Opens the carrier's own mail app with the same message. */
  mailto: string
}

export type GroundSignupSendDeps = {
  emailLive: () => boolean
  send: (msg: EmailMessage) => Promise<{ id: string }>
  to: () => string
  absoluteUrl: (path: string) => string
  /** Put the sign-up on file for staff. Must not throw. */
  save: (signup: GroundSignup) => Promise<GroundSignupSaved>
}

const liveDeps: GroundSignupSendDeps = {
  emailLive: isLiveEmailConfigured,
  send: (msg) => createEmailAdapter().send(msg),
  to: dispatchAlertEmail,
  absoluteUrl: absoluteAppUrl,
  save: (signup) => saveGroundSignupOnFile(signup),
}

/** True when the sign-up reached OnFly: it is on the shared list, or the email went. */
export function groundSignupReachedOnFly(send: Pick<GroundSignupSend, 'saved' | 'sent'>): boolean {
  return send.sent || send.saved === 'database'
}

export async function submitGroundSignup(
  signup: GroundSignup,
  deps: GroundSignupSendDeps = liveDeps,
): Promise<GroundSignupSend> {
  const to = deps.to()
  const subject = groundSignupEmailSubject(signup)
  const reviewUrl = deps.absoluteUrl(groundSignupReviewPath(signup))
  const text = groundSignupEmailText(signup, reviewUrl)
  const mailto = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`
  let saved: GroundSignupSaved = null
  try {
    saved = await deps.save(signup)
  } catch (e) {
    console.warn('[ground-signup] not put on file', e)
  }
  const base = { saved, to, subject, text, reviewUrl, mailto }

  if (!deps.emailLive()) return { ...base, sent: false, reason: 'not_configured' }
  try {
    const res = await deps.send({ to, subject, text, reply_to: signup.email })
    // A mock adapter "succeeds" without sending anything — never count that.
    if (!res.id || res.id.startsWith('mock-')) {
      return { ...base, sent: false, reason: 'not_configured' }
    }
    return { ...base, sent: true, reason: null }
  } catch (e) {
    console.warn('[ground-signup] email to dispatch failed', e)
    return { ...base, sent: false, reason: 'failed' }
  }
}
