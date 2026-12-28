/**
 * Database side of the operator forms staff read (database update 0059).
 *
 * Staff only: the table and its files are closed to the public key, so these
 * calls return rows only for a dispatcher who signed in with a code. The
 * public page that adds a form is in src/lib/operatorFormSend.ts.
 *
 * Best effort: a failure is logged and the caller is told with a null.
 */

import {
  normalizeOperatorFormRow,
  type OperatorFormStatus,
  type OperatorFormSubmission,
} from '@/domain/operatorForm'
import { canPersist, db, safeQuery } from '@/lib/db/client'

const TABLE = 'operator_form_submissions'
const BUCKET = 'operator-form'

/** The newest forms. Null when the table cannot be read from here. */
export async function fetchOperatorForms(): Promise<OperatorFormSubmission[] | null> {
  if (!canPersist()) return null
  const rows = await safeQuery<unknown[]>(TABLE, () =>
    db().from(TABLE).select('*').order('created_at', { ascending: false }).limit(300),
  )
  if (!Array.isArray(rows)) return null
  const out: OperatorFormSubmission[] = []
  for (const row of rows) {
    const form = normalizeOperatorFormRow(row)
    if (form) out.push(form)
  }
  return out
}

/**
 * Mark a form filed on an operator, or dismissed. The database stamps who did
 * it. Returns the form as it now stands, or null when it did not save.
 */
export async function markOperatorForm(
  id: string,
  status: OperatorFormStatus,
  operatorId: string | null,
): Promise<OperatorFormSubmission | null> {
  if (!canPersist()) return null
  const rows = await safeQuery<unknown[]>(`${TABLE}.update`, () =>
    db().from(TABLE).update({ status, operator_id: operatorId }).eq('id', id).select('*'),
  )
  return Array.isArray(rows) && rows.length === 1 ? normalizeOperatorFormRow(rows[0]) : null
}

/** A link that opens one of a form's files for the next five minutes. Null when it is not there. */
export async function operatorFormFileUrl(path: string): Promise<string | null> {
  if (!canPersist()) return null
  try {
    const { data, error } = await db().storage.from(BUCKET).createSignedUrl(path, 300)
    if (error) {
      console.warn('[operator form] file link:', error.message)
      return null
    }
    return data?.signedUrl ?? null
  } catch (e) {
    console.warn('[operator form] file link:', e)
    return null
  }
}

/** The phone numbers already on an operator's contacts. Empty when they cannot be read. */
export async function fetchOperatorContactPhones(operatorId: string): Promise<string[]> {
  if (!canPersist()) return []
  const rows = await safeQuery<Array<{ cell: string | null }>>('operator_contacts.cells', () =>
    db().from('operator_contacts').select('cell').eq('operator_id', operatorId),
  )
  return (rows ?? []).map((r) => r.cell ?? '').filter(Boolean)
}

export type OperatorWriteResult = 'ok' | 'name_taken' | 'failed'

/** Add a new operator record. */
export async function insertOperatorRecord(row: Record<string, unknown>): Promise<OperatorWriteResult> {
  if (!canPersist()) return 'failed'
  try {
    const { data, error } = await db().from('operators').insert(row).select('id')
    if (error) {
      console.warn('[operator form] new operator:', error.message)
      return error.code === '23505' ? 'name_taken' : 'failed'
    }
    return Array.isArray(data) && data.length === 1 ? 'ok' : 'failed'
  } catch (e) {
    console.warn('[operator form] new operator:', e)
    return 'failed'
  }
}

/** Write changed columns on an existing operator record. */
export async function updateOperatorRecord(id: string, fields: Record<string, unknown>): Promise<boolean> {
  if (!canPersist()) return false
  if (!Object.keys(fields).length) return true
  const rows = await safeQuery<unknown[]>('operators.update', () =>
    db().from('operators').update(fields).eq('id', id).select('id'),
  )
  return Array.isArray(rows) && rows.length === 1
}

/** Add contacts to an operator record. */
export async function insertOperatorContacts(
  rows: Array<{ operator_id: string; name: string; role: string; cell: string; email: string | null }>,
): Promise<boolean> {
  if (!canPersist()) return false
  if (!rows.length) return true
  try {
    const { error } = await db().from('operator_contacts').insert(rows)
    if (error) console.warn('[operator form] contacts:', error.message)
    return !error
  } catch (e) {
    console.warn('[operator form] contacts:', e)
    return false
  }
}
