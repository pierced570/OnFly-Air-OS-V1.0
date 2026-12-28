/**
 * Ground carrier sign-ups kept on file (database update 0059).
 *
 * The public sign-up page adds one row: the company, the phone, and the
 * answers packed exactly as the email link carries them. Staff read the rows
 * in the Ground tab and add the carrier to the directory, or dismiss it.
 *
 * A sign-up is a lead. Adding one to the directory never approves the
 * carrier, and its insurance stays unverified.
 *
 * Pure: no React, no I/O. Every stored row is treated as untrusted and read
 * back through the same checks as the link.
 */

import {
  GROUND_SIGNUP_LIMITS,
  decodeGroundSignup,
  encodeGroundSignup,
  sameGroundCarrier,
  type GroundSignup,
} from './groundSignup'

export type GroundSignupStatus = 'pending' | 'added' | 'dismissed'

export type GroundSignupOnFile = {
  id: string
  /** When it was sent, UTC. */
  sentAt: string
  status: GroundSignupStatus
  /** The answers as the form packed them. */
  answers: string
  signup: GroundSignup
  /** Who added or dismissed it, when someone has. */
  reviewedByName: string
  reviewedAt: string | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function isGroundSignupId(id: unknown): id is string {
  return typeof id === 'string' && UUID.test(id)
}

/**
 * The row the public page adds. It names only what the public key may write:
 * never a status and never a reviewer. Null when the answers are too long to
 * be read back.
 */
export function groundSignupInsertRow(
  id: string,
  signup: GroundSignup,
): { id: string; company: string; phone: string; answers: string } | null {
  if (!isGroundSignupId(id)) return null
  const answers = encodeGroundSignup(signup)
  if (answers.length > GROUND_SIGNUP_LIMITS.encoded) return null
  return { id, company: signup.company, phone: signup.phone, answers }
}

function text(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : ''
}

function isoOrEmpty(v: unknown): string {
  if (typeof v !== 'string' || !v) return ''
  const t = Date.parse(v)
  return Number.isNaN(t) ? '' : new Date(t).toISOString()
}

/** One stored row, checked. Null when it is not a sign-up we can read. */
export function normalizeGroundSignupRow(raw: unknown): GroundSignupOnFile | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (!isGroundSignupId(r.id)) return null
  const decoded = decodeGroundSignup(r.answers)
  if (!decoded.ok) return null
  const status: GroundSignupStatus =
    r.status === 'added' || r.status === 'dismissed' ? r.status : 'pending'
  return {
    id: r.id,
    sentAt: isoOrEmpty(r.created_at),
    status,
    answers: r.answers as string,
    signup: decoded.value,
    reviewedByName: text(r.reviewed_by_name, 80),
    reviewedAt: isoOrEmpty(r.reviewed_at) || null,
  }
}

/** Newest first. */
export function sortGroundSignups(rows: GroundSignupOnFile[]): GroundSignupOnFile[] {
  return [...rows].sort((a, b) => (a.sentAt < b.sentAt ? 1 : a.sentAt > b.sentAt ? -1 : 0))
}

export type GroundSignupToReview = {
  row: GroundSignupOnFile
  /**
   * 'new': nobody has looked at it.
   * 'added_elsewhere': someone added it on another device, but the carrier
   * is not in the directory on this one. The directory is kept per device, so
   * it is offered again here rather than lost.
   */
  why: 'new' | 'added_elsewhere'
}

/**
 * The sign-ups a dispatcher should see on this device, newest first: every
 * pending one, and any already added that this device's directory does not
 * hold. Dismissed ones are left out.
 */
export function groundSignupsToReview(
  rows: GroundSignupOnFile[],
  directory: ReadonlyArray<{ name: string; phone: string }>,
): GroundSignupToReview[] {
  const out: GroundSignupToReview[] = []
  for (const row of sortGroundSignups(rows)) {
    if (row.status === 'pending') out.push({ row, why: 'new' })
    else if (row.status === 'added' && !directory.some((v) => sameGroundCarrier(row.signup, v))) {
      out.push({ row, why: 'added_elsewhere' })
    }
  }
  return out
}

/** The stored sign-up a review link points at, if it is one we hold. */
export function groundSignupForLink(
  rows: GroundSignupOnFile[],
  encoded: string | null,
): GroundSignupOnFile | undefined {
  if (!encoded) return undefined
  return rows.find((r) => r.answers === encoded)
}
