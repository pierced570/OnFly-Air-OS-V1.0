/**
 * Database side of the ground carrier sign-ups staff read (database update 0059).
 *
 * Staff only: the table is closed to the public key, so these calls return
 * rows only for a dispatcher who signed in with a code. The public page that
 * adds a sign-up is in src/lib/groundSignupSend.ts.
 *
 * Best effort: a failure is logged and the caller is told with a null.
 */

import {
  normalizeGroundSignupRow,
  type GroundSignupOnFile,
  type GroundSignupStatus,
} from '@/domain/groundSignupOnFile'
import { canPersist, db, safeQuery } from '@/lib/db/client'

const TABLE = 'ground_signups'

/** The newest sign-ups. Null when the table cannot be read from here. */
export async function fetchGroundSignups(): Promise<GroundSignupOnFile[] | null> {
  if (!canPersist()) return null
  const rows = await safeQuery<unknown[]>(TABLE, () =>
    db().from(TABLE).select('*').order('created_at', { ascending: false }).limit(300),
  )
  if (!Array.isArray(rows)) return null
  const out: GroundSignupOnFile[] = []
  for (const row of rows) {
    const signup = normalizeGroundSignupRow(row)
    if (signup) out.push(signup)
  }
  return out
}

/**
 * Mark a sign-up added to the directory, dismissed, or waiting again. The
 * database stamps who did it. Returns the row as it now stands, or null when
 * it did not save.
 */
export async function markGroundSignup(
  id: string,
  status: GroundSignupStatus,
): Promise<GroundSignupOnFile | null> {
  if (!canPersist()) return null
  const rows = await safeQuery<unknown[]>(`${TABLE}.update`, () =>
    db().from(TABLE).update({ status }).eq('id', id).select('*'),
  )
  return Array.isArray(rows) && rows.length === 1 ? normalizeGroundSignupRow(rows[0]) : null
}
