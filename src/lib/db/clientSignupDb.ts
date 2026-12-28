/**
 * Database side of the new client sign-ups staff read (database update 0062).
 *
 * Staff only: the table is closed to the public key, so these calls return
 * rows only for a dispatcher who signed in with a code. The public page that
 * adds a sign-up is in src/lib/clientFormSend.ts.
 *
 * Best effort: a failure is logged and the caller is told with a null.
 */

import {
  normalizeClientSignupRow,
  type ClientSignup,
  type ClientSignupStatus,
} from '@/domain/clientForm'
import { canPersist, db, safeQuery } from '@/lib/db/client'

const TABLE = 'client_signups'

/** The newest sign-ups. Null when the table cannot be read from here. */
export async function fetchClientSignups(): Promise<ClientSignup[] | null> {
  if (!canPersist()) return null
  const rows = await safeQuery<unknown[]>(TABLE, () =>
    db().from(TABLE).select('*').order('created_at', { ascending: false }).limit(300),
  )
  if (!Array.isArray(rows)) return null
  const out: ClientSignup[] = []
  for (const row of rows) {
    const signup = normalizeClientSignupRow(row)
    if (signup) out.push(signup)
  }
  return out
}

/**
 * Mark a sign-up added to a client, dismissed, or waiting again. The database
 * stamps who did it. Returns the row as it now stands, or null when it did
 * not save.
 */
export async function markClientSignup(
  id: string,
  status: ClientSignupStatus,
  clientId: string | null,
): Promise<ClientSignup | null> {
  if (!canPersist()) return null
  const rows = await safeQuery<unknown[]>(`${TABLE}.update`, () =>
    db().from(TABLE).update({ status, client_id: clientId }).eq('id', id).select('*'),
  )
  return Array.isArray(rows) && rows.length === 1 ? normalizeClientSignupRow(rows[0]) : null
}
