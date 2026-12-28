/**
 * Call lists shared by the team — the per-airport "who to call first" lists
 * (`BasePriorityList`), kept in one place instead of one browser.
 *
 * What staff see is three layers, weakest first:
 *   1. the starting lists that ship with the app,
 *   2. the team's shared lists,
 *   3. the lists this device changed and has not sent yet.
 *
 * One list is one row everywhere, matched on its id, and the whole list is
 * saved at once. When two people change the same list, the later save stays
 * for the operators both hold, an operator one of them added is kept, and an
 * operator one of them took off stays off. A list is never deleted, and an
 * operator taken off a list is kept on file under `removed`.
 *
 * Internal only. Pure TypeScript, UTC only.
 */

import type {
  BasePriorityEntry,
  BasePriorityList,
  PriorityCallLine,
  PriorityCaps,
  PriorityMatchStatus,
  RemovedPriorityEntry,
} from '@/domain/basePriority'
import { formatNoteAge } from '@/domain/teamNotes'

/** One list as the team holds it. */
export type SharedCallList = {
  list: BasePriorityList
  /** Roster id of who last changed it; null when it was not a person. */
  updatedById: string | null
  updatedByName: string
  /** ISO UTC, set by the shared list. */
  updatedAt: string
}

function record(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function text(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function iso(v: unknown): string | null {
  if (typeof v !== 'string' || !v) return null
  const t = Date.parse(v)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

const MATCH: ReadonlySet<string> = new Set(['confirmed', 'suggested', 'unmatched'])

function normalizeCaps(raw: unknown): PriorityCaps {
  const r = record(raw) ?? {}
  return {
    pax: r.pax === true,
    cargo: r.cargo === true,
    hazmat: r.hazmat === true,
    medevac: r.medevac === true,
    hrs24: r.hrs24 === true,
  }
}

function normalizeCallLines(raw: unknown): PriorityCallLine[] {
  if (!Array.isArray(raw)) return []
  const out: PriorityCallLine[] = []
  for (const item of raw) {
    const r = record(item)
    if (r && typeof r.phone === 'string') out.push({ label: text(r.label), phone: r.phone })
  }
  return out
}

/** One operator on a list, with every field in place. Null for anything else. */
export function normalizeCallListEntry(raw: unknown): BasePriorityEntry | null {
  const r = record(raw)
  if (!r || typeof r.id !== 'string' || !r.id) return null
  const entry: BasePriorityEntry = {
    id: r.id,
    rank: typeof r.rank === 'number' && Number.isFinite(r.rank) ? r.rank : 0,
    company_name: text(r.company_name),
    operator_id: typeof r.operator_id === 'string' && r.operator_id ? r.operator_id : null,
    match_status: (MATCH.has(text(r.match_status)) ? r.match_status : 'unmatched') as PriorityMatchStatus,
    general_email: text(r.general_email),
    contact_phone: text(r.contact_phone),
    company_phone: text(r.company_phone),
    phone_24hr: text(r.phone_24hr),
    call_lines: normalizeCallLines(r.call_lines),
    notes: text(r.notes),
    caps: normalizeCaps(r.caps),
    call_out_time: text(r.call_out_time),
    usefulness: typeof r.usefulness === 'number' && Number.isFinite(r.usefulness) ? r.usefulness : null,
    approval_tier: text(r.approval_tier),
    operator_base_icao: text(r.operator_base_icao),
    fleet_types_csv: text(r.fleet_types_csv),
    aircraft_locations_csv: text(r.aircraft_locations_csv),
  }
  if (typeof r.match_score === 'number' && Number.isFinite(r.match_score)) entry.match_score = r.match_score
  if (typeof r.match_candidate_name === 'string') entry.match_candidate_name = r.match_candidate_name
  if (typeof r.suggested_operator_id === 'string' && r.suggested_operator_id) {
    entry.suggested_operator_id = r.suggested_operator_id
  } else if (r.suggested_operator_id === null) {
    entry.suggested_operator_id = null
  }
  return entry
}

function normalizeRemoved(raw: unknown): RemovedPriorityEntry[] {
  if (!Array.isArray(raw)) return []
  const out: RemovedPriorityEntry[] = []
  for (const item of raw) {
    const entry = normalizeCallListEntry(item)
    const r = record(item)
    if (entry && r) out.push({ ...entry, removed_at: iso(r.removed_at) ?? '', removed_by: text(r.removed_by) })
  }
  return out
}

/**
 * A list as this app keeps it on a device, as the bundle ships it, or as the
 * shared list returns it. Null for anything that is not a list. Damaged
 * operators are dropped and the rest renumbered, so a bad row can never break
 * the screen.
 */
export function normalizeCallList(raw: unknown): BasePriorityList | null {
  const r = record(raw)
  if (!r || typeof r.id !== 'string' || !r.id.trim()) return null
  const entries: BasePriorityEntry[] = []
  if (Array.isArray(r.entries)) {
    for (const item of r.entries) {
      const entry = normalizeCallListEntry(item)
      if (entry) entries.push({ ...entry, rank: entries.length + 1 })
    }
  }
  const list: BasePriorityList = {
    id: r.id.trim(),
    client_name: text(r.client_name).trim(),
    base_icao: typeof r.base_icao === 'string' && r.base_icao.trim() ? r.base_icao.trim().toUpperCase() : null,
    base_label: text(r.base_label),
    entries,
  }
  const removed = normalizeRemoved(r.removed)
  if (removed.length) list.removed = removed
  return list
}

/** A row from the shared list, or the copy of one kept on a device. */
export function normalizeSharedCallList(raw: unknown): SharedCallList | null {
  const r = record(raw)
  if (!r) return null
  const list = normalizeCallList(record(r.list) ?? r)
  const updatedAt = iso(r.updatedAt ?? r.updated_at)
  if (!list || !updatedAt) return null
  return {
    list,
    updatedById: text(r.updatedById ?? r.updated_by).trim() || null,
    updatedByName: text(r.updatedByName ?? r.updated_by_name).trim(),
    updatedAt,
  }
}

/** The columns to send for one list. Who and when are stamped by the shared list. */
export function callListToRow(list: BasePriorityList): Record<string, unknown> {
  return {
    id: list.id,
    client_name: list.client_name,
    base_icao: list.base_icao,
    base_label: list.base_label,
    entries: list.entries,
    removed: list.removed ?? [],
  }
}

/** True when two lists say the same thing, whatever order their fields are in. */
export function sameCallList(a: BasePriorityList, b: BasePriorityList): boolean {
  return JSON.stringify(normalizeCallList(a)) === JSON.stringify(normalizeCallList(b))
}

/**
 * The lists staff see: starting lists, then the team's, then this device's
 * unsent ones. A later layer replaces a whole list with the same id.
 */
export function layerCallLists(
  starting: readonly BasePriorityList[],
  shared: Iterable<BasePriorityList>,
  unsent: Iterable<BasePriorityList>,
): BasePriorityList[] {
  const byId = new Map<string, BasePriorityList>()
  for (const l of starting) byId.set(l.id, l)
  for (const l of shared) byId.set(l.id, l)
  for (const l of unsent) byId.set(l.id, l)
  return [...byId.values()]
}

/**
 * The lists a device changed before call lists were shared. The old app saved
 * every list each time, so only the ones that differ from the starting lists
 * (or are not among them) count as this device's changes. It also kept no
 * record of an operator taken off a list, so one that was on the starting
 * list and is gone from the saved one is put under `removed` here.
 */
export function changedCallLists(saved: unknown, starting: readonly BasePriorityList[]): BasePriorityList[] {
  if (!Array.isArray(saved)) return []
  const seeded = new Map(starting.map((l) => [l.id, l]))
  const out: BasePriorityList[] = []
  const seen = new Set<string>()
  for (const raw of saved) {
    const list = normalizeCallList(raw)
    if (!list || seen.has(list.id)) continue
    seen.add(list.id)
    const start = seeded.get(list.id)
    if (start && sameCallList(list, start)) continue
    if (start) {
      const held = new Set([...list.entries, ...(list.removed ?? [])].map((e) => e.id))
      const gone = start.entries.filter((e) => !held.has(e.id))
      if (gone.length) {
        list.removed = [
          ...(list.removed ?? []),
          ...gone.map((e) => ({ ...structuredClone(e), removed_at: '', removed_by: '' })),
        ]
      }
    }
    out.push(list)
  }
  return out
}

/**
 * Someone else changed a list this device has also changed and not sent yet.
 * Bring their change into this device's copy, in place, so sending it does
 * not undo theirs:
 *   - an operator they added (not on this copy, and not taken off here) joins
 *     the bottom of the list
 *   - an operator they took off comes off here too
 *   - for an operator on both, this device's version stands (last write wins)
 * True when this device's copy changed.
 */
export function mergeTeamCallList(mine: BasePriorityList, theirs: BasePriorityList): boolean {
  let changed = false
  const theirRemoved = theirs.removed ?? []
  const offThere = new Set(theirRemoved.map((e) => e.id))
  const kept = mine.entries.filter((e) => !offThere.has(e.id))
  if (kept.length !== mine.entries.length) changed = true

  const heldHere = new Set([...mine.entries, ...(mine.removed ?? [])].map((e) => e.id))
  const added = theirs.entries.filter((e) => !heldHere.has(e.id)).map((e) => structuredClone(e))
  if (added.length) changed = true

  const onFile = new Set((mine.removed ?? []).map((e) => e.id))
  const moreRemoved = theirRemoved.filter((e) => !onFile.has(e.id)).map((e) => structuredClone(e))
  if (moreRemoved.length) changed = true

  if (!changed) return false
  mine.entries = [...kept, ...added]
  mine.entries.forEach((e, idx) => {
    e.rank = idx + 1
  })
  if (moreRemoved.length) mine.removed = [...(mine.removed ?? []), ...moreRemoved]
  return true
}

/** Take an operator off a list. It is kept on file under `removed`, with who and when. */
export function removeCallListEntry(list: BasePriorityList, entryId: string, by: string, nowIso: string): boolean {
  const gone = list.entries.find((e) => e.id === entryId)
  if (!gone) return false
  list.entries = list.entries.filter((e) => e.id !== entryId)
  list.entries.forEach((e, idx) => {
    e.rank = idx + 1
  })
  list.removed = [...(list.removed ?? []), { ...gone, removed_at: nowIso, removed_by: by }]
  return true
}

export type CallListSyncPlan = {
  /** Team copies this device should take: new here, or changed there. */
  adopt: SharedCallList[]
  /** Team copies to bring into this device's own unsent copy, which stays on screen. */
  remember: SharedCallList[]
}

/**
 * Join what the team holds with what one device holds.
 *
 *  - On the team list, untouched here            -> the device takes it when it differs.
 *  - On the team list, changed here (`unsent`)   -> this device's copy stands, takes in
 *                                                   their change (`mergeTeamCallList`)
 *                                                   and is sent.
 *
 * `incoming` may be the whole team list or only the rows changed since the
 * last look; the answer is the same either way.
 */
export function planCallListSync(
  incoming: Iterable<SharedCallList>,
  known: ReadonlyMap<string, SharedCallList>,
  unsent: ReadonlySet<string>,
): CallListSyncPlan {
  const adopt = new Map<string, SharedCallList>()
  const remember = new Map<string, SharedCallList>()
  for (const theirs of incoming) {
    const id = theirs.list.id
    if (known.get(id)?.updatedAt === theirs.updatedAt) continue
    if (unsent.has(id)) remember.set(id, theirs)
    else adopt.set(id, theirs)
  }
  return { adopt: [...adopt.values()], remember: [...remember.values()] }
}

/** Under a list: who last changed it and when, or that it is waiting to be shared. */
export function callListStampLine(shared: SharedCallList | null, unsent: boolean, nowIso: string): string {
  if (unsent) return 'Changed on this device. Not shared with the team yet.'
  if (!shared) return ''
  const age = formatNoteAge(shared.updatedAt, nowIso)
  const when = /^\d{4}-/.test(age) ? `on ${age}` : age
  return `Last changed by ${shared.updatedByName || 'the team'}, ${when}.`
}
