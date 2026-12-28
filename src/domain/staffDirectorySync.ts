/**
 * Merge staff directory rows: the cloud roster wins, except for an edit made
 * on this device that has not reached the cloud yet.
 * Pure TS for tests.
 */

import {
  ALL_SECTION_IDS,
  enforceOwnerRules,
  OWNER_STAFF_ID,
  type StaffMember,
  type StaffSectionId,
} from '@/domain/staffAccess'

const SECTION_SET = new Set<string>(ALL_SECTION_IDS)

export function parseStaffSections(raw: unknown): StaffSectionId[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map(String)
    .filter((id): id is StaffSectionId => SECTION_SET.has(id))
}

export function staffMemberFromDbRow(row: {
  id: string
  name: string
  phone?: string | null
  is_admin?: boolean | null
  sections?: unknown
  active?: boolean | null
  updated_at?: string | null
}): StaffMember {
  return enforceOwnerRules({
    id: String(row.id),
    name: String(row.name ?? '').trim() || 'Staff',
    phone: String(row.phone ?? ''),
    is_admin: Boolean(row.is_admin),
    sections: parseStaffSections(row.sections),
    active: row.active == null ? true : Boolean(row.active),
    updated_at: row.updated_at ? String(row.updated_at) : undefined,
  })
}

function ts(iso: string | undefined): number {
  if (!iso) return 0
  const n = Date.parse(iso)
  return Number.isFinite(n) ? n : 0
}

function sectionsEqual(a: StaffSectionId[], b: StaffSectionId[]): boolean {
  if (a.length !== b.length) return false
  const sa = [...a].sort().join(',')
  const sb = [...b].sort().join(',')
  return sa === sb
}

export type StaffMergeOptions = {
  /** People edited on this device whose change has not reached the cloud yet. */
  unsyncedIds?: Iterable<string>
  /** People removed on this device whose removal has not reached the cloud yet. */
  removedIds?: Iterable<string>
}

/**
 * The cloud roster is the truth: what the owner saved is what every device
 * gets. A copy sitting in this browser only wins for a person the owner
 * edited here whose change has not reached the cloud yet (`unsyncedIds`), and
 * only when the cloud row has not been changed since. A person the cloud does
 * not have is kept only when they were added here and not pushed yet, so a
 * removed person never comes back from an old copy.
 */
export function mergeStaffFromDbAndLocal(
  fromDb: StaffMember[],
  local: StaffMember[],
  opts: StaffMergeOptions = {},
): StaffMember[] {
  const unsynced = new Set(opts.unsyncedIds ?? [])
  const removed = new Set(opts.removedIds ?? [])
  removed.delete(OWNER_STAFF_ID)

  if (!fromDb.length) {
    return local.filter((s) => !removed.has(s.id)).map((s) => enforceOwnerRules(s))
  }

  const byId = new Map<string, StaffMember>()
  for (const row of fromDb) {
    if (removed.has(row.id)) continue
    byId.set(row.id, enforceOwnerRules(row))
  }

  for (const loc of local) {
    if (removed.has(loc.id) || !unsynced.has(loc.id)) continue
    const existing = byId.get(loc.id)
    // Added here and not pushed yet, or edited here and the cloud has not moved on.
    if (!existing || ts(loc.updated_at) >= ts(existing.updated_at)) {
      byId.set(loc.id, enforceOwnerRules(loc))
    }
  }

  // Owner always present
  if (!byId.has(OWNER_STAFF_ID)) {
    const owner = local.find((s) => s.id === OWNER_STAFF_ID)
    if (owner) byId.set(OWNER_STAFF_ID, enforceOwnerRules(owner))
  }

  return [...byId.values()].sort((a, b) => {
    if (a.id === OWNER_STAFF_ID) return -1
    if (b.id === OWNER_STAFF_ID) return 1
    return a.name.localeCompare(b.name)
  })
}

/**
 * Tidy a saved row: drop section ids the app no longer has. It never adds a
 * section, so a box the owner unticked stays unticked.
 */
export function dropRetiredSections(member: StaffMember): StaffMember {
  const cleaned = member.sections.filter((id) => SECTION_SET.has(id))
  return cleaned.length === member.sections.length
    ? member
    : { ...member, sections: cleaned }
}

/**
 * Rows in `merged` that differ from the cloud and should be saved there
 * (an edit made on this device that had not reached it). Rows that match are
 * left alone, so a plain seed list never overwrites the cloud.
 */
export function staffRowsNeedingFlush(
  fromDb: StaffMember[],
  merged: StaffMember[],
): StaffMember[] {
  if (!fromDb.length) {
    return merged.filter(
      (s) => s.phone.trim().length > 0 || ts(s.updated_at) > 0,
    )
  }
  const dbById = new Map(fromDb.map((r) => [r.id, r]))
  const out: StaffMember[] = []
  for (const row of merged) {
    const db = dbById.get(row.id)
    if (!db) {
      out.push(row)
      continue
    }
    if ((row.phone || '').trim() !== (db.phone || '').trim()) {
      out.push(row)
      continue
    }
    if (!sectionsEqual(row.sections, db.sections)) {
      out.push(row)
      continue
    }
    if (row.active !== db.active || row.name !== db.name) {
      out.push(row)
      continue
    }
    if (ts(row.updated_at) > ts(db.updated_at)) {
      out.push(row)
    }
  }
  return out
}
