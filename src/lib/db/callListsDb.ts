/**
 * Database side of the shared call lists (the per-airport "who to call first"
 * lists). Best effort: a failure is logged and the copy on this device
 * carries on.
 *
 * Staff only: the table is closed to the anonymous key, so these calls only
 * return rows for a dispatcher who signed in with a code.
 *
 * Table: finder_call_lists (supabase/migrations/0057_shared_finder.sql).
 */

import type { BasePriorityList } from '@/domain/basePriority'
import { callListToRow, normalizeSharedCallList, type SharedCallList } from '@/domain/callListShare'
import { canPersist, db, safeQuery } from '@/lib/db/client'

const TABLE = 'finder_call_lists'
const PAGE = 500
const MAX_PAGES = 20

/**
 * Lists changed at or after `sinceIso` (all of them when null), oldest change
 * first. Null when the database cannot be reached, the table is not there
 * yet, or this session may not read it.
 */
export async function fetchCallLists(sinceIso: string | null): Promise<SharedCallList[] | null> {
  if (!canPersist()) return null
  const out: SharedCallList[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE
    const rows = await safeQuery<unknown[]>('finder_call_lists', () => {
      const base = db().from(TABLE).select('*')
      const filtered = sinceIso ? base.gte('updated_at', sinceIso) : base
      return filtered
        .order('updated_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1)
    })
    if (!Array.isArray(rows)) return null
    for (const r of rows) {
      const list = normalizeSharedCallList(r)
      if (list) out.push(list)
    }
    if (rows.length < PAGE) break
  }
  return out
}

/** Save one whole list. The row as the shared list now holds it; null when it did not get there. */
export async function persistCallList(list: BasePriorityList): Promise<SharedCallList | null> {
  if (!canPersist()) return null
  const saved = await safeQuery<unknown[]>('finder_call_lists.upsert', () =>
    db().from(TABLE).upsert(callListToRow(list), { onConflict: 'id' }).select('*'),
  )
  return Array.isArray(saved) && saved.length === 1 ? normalizeSharedCallList(saved[0]) : null
}
