/**
 * Database side of team notes: the shared list of notes, tips, ready-now lines
 * and call results. Best effort — a failure is logged and the copy on this
 * device carries on.
 *
 * Staff only: the table is closed to the anonymous key, so these calls only
 * return rows for a dispatcher who signed in with a code.
 *
 * Table: team_notes (supabase/migrations/0053_team_notes.sql).
 */

import { normalizeTeamNote, teamNoteToRow, type TeamNote } from '@/domain/teamNotes'
import { canPersist, db, safeQuery } from '@/lib/db/client'

const TABLE = 'team_notes'
const PAGE = 1000
const MAX_PAGES = 50
const WRITE_CHUNK = 200

/**
 * Notes changed at or after `sinceIso` (all of them when null), oldest change
 * first. Null when the database cannot be reached, the table is not there
 * yet, or this session may not read it.
 */
export async function fetchTeamNotes(sinceIso: string | null): Promise<TeamNote[] | null> {
  if (!canPersist()) return null
  const out: TeamNote[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE
    const rows = await safeQuery<unknown[]>('team_notes', () => {
      const base = db().from(TABLE).select('*')
      const filtered = sinceIso ? base.gte('updated_at', sinceIso) : base
      return filtered
        .order('updated_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1)
    })
    if (!Array.isArray(rows)) return null
    for (const r of rows) {
      const note = normalizeTeamNote(r)
      if (note) out.push(note)
    }
    if (rows.length < PAGE) break
  }
  return out
}

/** Save notes to the shared list. Returns false when any of them did not get there. */
export async function persistTeamNotes(notes: readonly TeamNote[]): Promise<boolean> {
  if (!canPersist()) return false
  for (let i = 0; i < notes.length; i += WRITE_CHUNK) {
    const chunk = notes.slice(i, i + WRITE_CHUNK).map(teamNoteToRow)
    const saved = await safeQuery<unknown[]>('team_notes.upsert', () =>
      db().from(TABLE).upsert(chunk, { onConflict: 'id' }).select('id'),
    )
    if (!Array.isArray(saved) || saved.length !== chunk.length) return false
  }
  return true
}
