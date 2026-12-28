/**
 * Sending the new client form from the public page (/client).
 *
 * The page runs with the public key and no sign-in. All it may do is add one
 * row (database update 0062). It can never read a sign-up back, so nothing
 * here asks for the row after writing it. Once the row is on file, OnFly
 * dispatch gets a short email so a new client is not left waiting unseen.
 *
 * When the database cannot take the form:
 *   - on a build with no database at all, or a developer's own machine, it is
 *     kept in this browser so the rest of the flow can be tried, and the page
 *     says so;
 *   - on the live site the page says plainly that it did not send. It never
 *     says "you're set up" for a form nobody will see.
 */

import { createEmailAdapter, type EmailMessage } from '@/adapters/email'
import {
  CLIENT_SIGNUPS_PATH,
  clientSignupEmailSubject,
  clientSignupEmailText,
  clientSignupInsertRow,
  type ClientFormAnswers,
} from '@/domain/clientForm'
import { absoluteAppUrl } from '@/lib/appUrl'
import { readLocalClientSignups, writeLocalClientSignups } from '@/lib/clientSignupLocal'
import { canPersist, db } from '@/lib/db/client'
import { dispatchAlertEmail } from '@/lib/dispatchNotify'

export type ClientFormSendResult =
  /** 'database': staff can see it. 'browser': kept on this device only (no database here). */
  { ok: true; where: 'database' | 'browser' } | { ok: false; reason: 'full' | 'failed' }

export type ClientFormSendDeps = {
  /** True when a database is set up for this build. */
  canPersist: () => boolean
  /** True on a developer's machine. */
  isDev: boolean
  newId: () => string
  /** 'ok', 'full' when today's limit is reached, or 'failed'. */
  insert: (row: Record<string, unknown>) => Promise<'ok' | 'full' | 'failed'>
  keepLocal: (row: Record<string, unknown>) => boolean
  /** Tell OnFly dispatch. Best effort: the sign-up is already on file. */
  tellDispatch: (msg: EmailMessage) => Promise<unknown>
  now: () => Date
}

function newUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // Old browsers: the same shape from random bytes.
  const b = new Uint8Array(16)
  crypto.getRandomValues(b)
  b[6] = (b[6]! & 0x0f) | 0x40
  b[8] = (b[8]! & 0x3f) | 0x80
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

async function insertRow(row: Record<string, unknown>): Promise<'ok' | 'full' | 'failed'> {
  try {
    // No .select(): the public key cannot read the row back.
    const { error } = await db().from('client_signups').insert(row)
    if (!error) return 'ok'
    console.warn('[client form] not saved:', error.message)
    // The table turns a row away with a row-level-security error when today's
    // limit is reached. Anything else is a real failure.
    return error.code === '42501' && /row-level security/i.test(error.message) ? 'full' : 'failed'
  } catch (e) {
    console.warn('[client form] not saved:', e)
    return 'failed'
  }
}

const liveDeps: ClientFormSendDeps = {
  canPersist,
  isDev: import.meta.env.DEV === true,
  newId: newUuid,
  insert: insertRow,
  keepLocal: (row) => writeLocalClientSignups([...readLocalClientSignups(), row]),
  tellDispatch: (msg) => createEmailAdapter().send(msg),
  now: () => new Date(),
}

/** Send a checked form. Never throws. */
export async function sendClientForm(
  answers: ClientFormAnswers,
  deps: ClientFormSendDeps = liveDeps,
): Promise<ClientFormSendResult> {
  const row = clientSignupInsertRow(deps.newId(), answers)
  const hasDatabase = deps.canPersist()

  if (hasDatabase) {
    const saved = await deps.insert(row)
    if (saved === 'ok') {
      // Not waited for: a slow or failed email must not hold up the client,
      // and the sign-up is on the Clients page either way.
      void Promise.resolve()
        .then(() =>
          deps.tellDispatch({
            to: dispatchAlertEmail(),
            subject: clientSignupEmailSubject(answers),
            text: clientSignupEmailText(answers, absoluteAppUrl(CLIENT_SIGNUPS_PATH)),
            reply_to: answers.email,
          }),
        )
        .catch((e) => console.warn('[client form] dispatch was not emailed:', e))
      return { ok: true, where: 'database' }
    }
    if (!deps.isDev) return { ok: false, reason: saved }
  }

  const kept = deps.keepLocal({ ...row, status: 'pending', created_at: deps.now().toISOString() })
  return kept ? { ok: true, where: 'browser' } : { ok: false, reason: 'failed' }
}
