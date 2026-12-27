/**
 * Database side of the freight-lead sales list: one row per lane holding what
 * staff typed (owner, next step, due day, status, notes). Best effort, like
 * the people leads — a failure is logged and the browser copy carries on.
 *
 * Table: freight_lead_tracking (supabase/migrations/0050_freight_lead_tracking.sql).
 */

import { normalizeTracking, type FreightLeadTracking } from '@/domain/freightLeads'
import { canPersist, db, safeQuery } from '@/lib/db/client'

const TABLE = 'freight_lead_tracking'

/** Every tracked lane, or null when the database cannot be reached (or the table is not there yet). */
export async function fetchFreightLeadTracking(): Promise<FreightLeadTracking[] | null> {
  if (!canPersist()) return null
  const rows = await safeQuery<unknown[]>('freight_lead_tracking', () =>
    db().from(TABLE).select('*').limit(2000),
  )
  if (!Array.isArray(rows)) return null
  const out: FreightLeadTracking[] = []
  for (const r of rows) {
    const row = normalizeTracking(r)
    if (row) out.push(row)
  }
  return out
}

/** Save one lane's tracking. Returns false when it did not reach the database. */
export async function persistFreightLeadTracking(row: FreightLeadTracking): Promise<boolean> {
  if (!canPersist()) return false
  const saved = await safeQuery<unknown[]>('freight_lead_tracking.upsert', () =>
    db()
      .from(TABLE)
      .upsert(
        {
          lane_key: row.laneKey,
          owner_id: row.ownerId,
          owner_name: row.ownerName,
          next_step: row.nextStep,
          due_date: row.dueDate || null,
          status: row.status,
          notes: row.notes,
          updated_at: row.updatedAt || new Date().toISOString(),
          updated_by: row.updatedBy,
        },
        { onConflict: 'lane_key' },
      )
      .select('lane_key'),
  )
  return Array.isArray(saved)
}
