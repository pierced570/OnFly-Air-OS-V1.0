/**
 * Reads the app's own operator list for "Who to call". Read only: this file
 * never writes to the operators table. Best effort: a failure is logged and
 * the finder carries on with the FAA directory alone, as before.
 *
 * Only called for a dispatcher who signed in with a code.
 */

import { normalizeOurOperator, type OurOperator } from '@/domain/ourOperators'
import { canPersist, db, safeQuery } from '@/lib/db/client'

const PAGE = 1000
const MAX_PAGES = 5

/** Every operator on our list, by name. Null when the table cannot be read. */
export async function fetchOurOperators(): Promise<OurOperator[] | null> {
  if (!canPersist()) return null
  const out: OurOperator[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE
    const rows = await safeQuery<unknown[]>('operators.finder', () =>
      db()
        .from('operators')
        .select('id,name,base_icao,certificate_no,onboarding_status,capabilities')
        .order('name', { ascending: true })
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1),
    )
    if (!Array.isArray(rows)) return null
    for (const r of rows) {
      const our = normalizeOurOperator(r)
      if (our) out.push(our)
    }
    if (rows.length < PAGE) break
  }
  return out
}
