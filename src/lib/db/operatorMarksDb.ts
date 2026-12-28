/**
 * Database side of the operator marks in "Who to call": the team's shared
 * lead status, phone, notes and so on, and the switch that says who may
 * change a status. Best effort: a failure is logged and the copy on this
 * device carries on.
 *
 * Staff only: the table is closed to the anonymous key, so these calls only
 * return rows for a dispatcher who signed in with a code. Nothing here reads
 * or writes the app's operator records: a status here is a lead label, never
 * the booking approval.
 *
 * Tables: finder_operator_marks (supabase/migrations/0057_shared_finder.sql)
 * and staff_settings (0051).
 */

import type { OwnerFields } from '@/domain/operatorDirectory'
import {
  normalizeOperatorMark,
  normalizeStatusRuleSetting,
  ownerPatchToRow,
  STATUS_RULE_DEFAULT,
  STATUS_RULE_SETTING_KEY,
  statusRuleValue,
  type OperatorMark,
  type StatusRuleSetting,
} from '@/domain/operatorMarks'
import { canPersist, db, safeQuery } from '@/lib/db/client'

const TABLE = 'finder_operator_marks'
const PAGE = 1000
const MAX_PAGES = 20

/**
 * Marks changed at or after `sinceIso` (all of them when null), oldest change
 * first. Null when the database cannot be reached, the table is not there
 * yet, or this session may not read it.
 */
export async function fetchOperatorMarks(sinceIso: string | null): Promise<OperatorMark[] | null> {
  if (!canPersist()) return null
  const out: OperatorMark[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE
    const rows = await safeQuery<unknown[]>('finder_operator_marks', () => {
      const base = db().from(TABLE).select('*')
      const filtered = sinceIso ? base.gte('updated_at', sinceIso) : base
      return filtered
        .order('updated_at', { ascending: true })
        .order('operator_key', { ascending: true })
        .range(from, from + PAGE - 1)
    })
    if (!Array.isArray(rows)) return null
    for (const r of rows) {
      const mark = normalizeOperatorMark(r)
      if (mark) out.push(mark)
    }
    if (rows.length < PAGE) break
  }
  return out
}

/**
 * Save the changed fields of one operator. Only the columns in the patch are
 * written, so a new phone never overwrites a status someone else set.
 *
 * Returns the row as the shared list now holds it; `'refused'` when the shared
 * list turned a status change down because only an admin may make it; null
 * when it could not be saved for any other reason.
 */
export async function persistOperatorMark(
  operatorKey: string,
  patch: OwnerFields,
): Promise<OperatorMark | 'refused' | null> {
  if (!canPersist()) return null
  try {
    const { data, error } = await db()
      .from(TABLE)
      .upsert(ownerPatchToRow(operatorKey, patch), { onConflict: 'operator_key' })
      .select('*')
    if (error) {
      console.warn('[db] finder_operator_marks.upsert:', error.message)
      return /only an admin/i.test(error.message) ? 'refused' : null
    }
    const row: unknown = Array.isArray(data) ? data[0] : null
    return normalizeOperatorMark(row)
  } catch (e) {
    console.warn('[db] finder_operator_marks.upsert:', e)
    return null
  }
}

/**
 * Who may change a status, as the shared list holds it. "Everyone" when the
 * switch was never set. Null when it could not be read.
 */
export async function fetchStatusRule(): Promise<StatusRuleSetting | null> {
  if (!canPersist()) return null
  const rows = await safeQuery<unknown[]>('staff_settings.finder_status_editors', () =>
    db()
      .from('staff_settings')
      .select('key,value,updated_by,updated_at')
      .eq('key', STATUS_RULE_SETTING_KEY)
      .limit(1),
  )
  if (!Array.isArray(rows)) return null
  return rows.length ? normalizeStatusRuleSetting(rows[0]) : STATUS_RULE_DEFAULT
}

/** Save the switch. False when it did not get there. */
export async function persistStatusRule(setting: StatusRuleSetting): Promise<boolean> {
  if (!canPersist()) return false
  const saved = await safeQuery<unknown[]>('staff_settings.finder_status_editors.upsert', () =>
    db()
      .from('staff_settings')
      .upsert(
        {
          key: STATUS_RULE_SETTING_KEY,
          value: statusRuleValue(setting.rule),
          updated_by: setting.by || 'Staff',
          updated_at: setting.at || new Date().toISOString(),
        },
        { onConflict: 'key' },
      )
      .select('key'),
  )
  return Array.isArray(saved) && saved.length === 1
}
