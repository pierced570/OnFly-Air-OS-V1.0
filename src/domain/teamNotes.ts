/**
 * Team notes — one shared list of what the desk knows about an airport, an
 * aircraft, an operator, a carrier, an FBO, a client or a trip.
 *
 * The same list also carries what used to live in one browser only: tips,
 * "ready now" lines and call results. Each of those rides along whole in
 * `data.entry`, so the screens that already understand them need no new
 * shapes.
 *
 * Rules kept here:
 *   - A note is never deleted. Hiding sets `hiddenAt`; the row stays.
 *   - A note or a tip is "old" 60 days after it was written or last confirmed.
 *     Old ones stay on screen, marked.
 *   - A "ready now" line stops counting 24 hours after it was said.
 *
 * Internal only: nothing in this file may reach the client portal, an
 * operator link or an email. Pure TypeScript, UTC only.
 */

export const NOTE_SUBJECT_KINDS = [
  'airport',
  'aircraft',
  'operator',
  'ground_carrier',
  'big_lift_carrier',
  'fbo',
  'client',
  'trip',
  /** A "still true" on a tip that came with the tips file. */
  'tip',
] as const

export type NoteSubjectKind = (typeof NOTE_SUBJECT_KINDS)[number]

export const NOTE_KINDS = [
  /** Something a person typed for the team. */
  'note',
  /** A tip added in the app ("X usually has a plane at Y"). */
  'tip',
  /** Someone tapped "still true" on a tip. */
  'tip_confirm',
  /** The outcome of one call. */
  'call_result',
  /** An aircraft said to be ready. */
  'ready_now',
] as const

export type NoteKind = (typeof NOTE_KINDS)[number]

export type TeamNote = {
  id: string
  subjectKind: NoteSubjectKind
  /** Airport code, tail number, operator key, carrier key, client id, trip id. */
  subjectKey: string
  kind: NoteKind
  /** The words. Empty for a call with no note. */
  body: string
  /** Small extras: the original entry, a confirmation time. */
  data: Record<string, unknown>
  pinned: boolean
  /** Roster id of who wrote it; null when it was moved over from a device. */
  authorStaffId: string | null
  authorName: string
  /** ISO UTC. */
  createdAt: string
  /** ISO UTC. Set by the shared list when it is saved there. */
  updatedAt: string
  /** ISO UTC when someone hid it; null while it shows. */
  hiddenAt: string | null
}

export const NOTE_OLD_AFTER_DAYS = 60
export const READY_NOTE_TTL_HOURS = 24
export const NOTE_MAX_LENGTH = 2000

const SUBJECT_SET: ReadonlySet<string> = new Set(NOTE_SUBJECT_KINDS)
const KIND_SET: ReadonlySet<string> = new Set(NOTE_KINDS)

export function isNoteSubjectKind(v: unknown): v is NoteSubjectKind {
  return typeof v === 'string' && SUBJECT_SET.has(v)
}

export function isNoteKind(v: unknown): v is NoteKind {
  return typeof v === 'string' && KIND_SET.has(v)
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

/** Turns "iad" into "KIAD" when the airport is known; null leaves it alone. */
export type AirportCodeResolver = (code: string) => string | null | undefined

/**
 * One spelling per subject, so "n784tw", "N784TW " and "N-784TW" are the same
 * aircraft and "iad" and "KIAD" are the same airport.
 */
export function normalizeSubjectKey(
  kind: NoteSubjectKind,
  raw: unknown,
  airportIcao?: AirportCodeResolver,
): string {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  if (kind === 'airport') {
    const code = text.toUpperCase().replace(/[^A-Z0-9]/g, '')
    if (!code) return ''
    return (airportIcao?.(code) || code).toUpperCase()
  }
  if (kind === 'aircraft') {
    return text.toUpperCase().replace(/[^A-Z0-9]/g, '')
  }
  // Operator, carrier, FBO, client and trip keys are the app's own ids.
  return text
}

/** `kind:key`, for look-ups. */
export function subjectId(kind: NoteSubjectKind, key: string): string {
  return `${kind}:${key}`
}

// ---------------------------------------------------------------------------
// Reading a note from storage or from the shared list
// ---------------------------------------------------------------------------

function isoOr(v: unknown, fallback: string): string {
  if (typeof v !== 'string' || !v) return fallback
  const t = Date.parse(v)
  return Number.isFinite(t) ? new Date(t).toISOString() : fallback
}

function plain(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as Record<string, unknown>) } : {}
}

/**
 * Accepts a note as this app saves it (camelCase) or as the shared list
 * returns it (snake_case). Returns null for anything that is not a note.
 */
export function normalizeTeamNote(raw: unknown): TeamNote | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' ? r.id.trim() : ''
  const subjectKind = r.subjectKind ?? r.subject_kind
  const kind = r.kind
  const subjectKey = String(r.subjectKey ?? r.subject_key ?? '').trim()
  if (!id || !isNoteSubjectKind(subjectKind) || !isNoteKind(kind) || !subjectKey) return null
  const createdAt = isoOr(r.createdAt ?? r.created_at, '')
  if (!createdAt) return null
  const hiddenRaw = r.hiddenAt ?? r.hidden_at
  const staffId = r.authorStaffId ?? r.author_staff_id
  return {
    id,
    subjectKind,
    subjectKey,
    kind,
    body: typeof r.body === 'string' ? r.body : '',
    data: plain(r.data),
    pinned: r.pinned === true,
    authorStaffId: typeof staffId === 'string' && staffId ? staffId : null,
    authorName: String(r.authorName ?? r.author_name ?? '').trim() || 'Dispatch',
    createdAt,
    updatedAt: isoOr(r.updatedAt ?? r.updated_at, createdAt),
    hiddenAt: typeof hiddenRaw === 'string' && hiddenRaw ? isoOr(hiddenRaw, createdAt) : null,
  }
}

/** The columns the shared list stores. `updated_at` is set there, not here. */
export function teamNoteToRow(note: TeamNote): Record<string, unknown> {
  return {
    id: note.id,
    subject_kind: note.subjectKind,
    subject_key: note.subjectKey,
    kind: note.kind,
    body: note.body,
    data: note.data,
    pinned: note.pinned,
    author_staff_id: note.authorStaffId,
    author_name: note.authorName,
    created_at: note.createdAt,
    hidden_at: note.hiddenAt,
  }
}

// ---------------------------------------------------------------------------
// Writing a note
// ---------------------------------------------------------------------------

/** One line, no stray spaces, never longer than the list allows. */
export function cleanNoteBody(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NOTE_MAX_LENGTH)
}

export type NewNoteInput = {
  id: string
  subjectKind: NoteSubjectKind
  subjectKey: string
  body: string
  authorStaffId?: string | null
  authorName?: string
  nowIso: string
}

/** A note a person typed. Returns null when there is nothing to save. */
export function newNote(input: NewNoteInput): TeamNote | null {
  const body = cleanNoteBody(input.body)
  const subjectKey = input.subjectKey.trim()
  if (!input.id || !body || !subjectKey) return null
  return {
    id: input.id,
    subjectKind: input.subjectKind,
    subjectKey,
    kind: 'note',
    body,
    data: {},
    pinned: false,
    authorStaffId: input.authorStaffId || null,
    authorName: input.authorName?.trim() || 'Dispatch',
    createdAt: input.nowIso,
    updatedAt: input.nowIso,
    hiddenAt: null,
  }
}

export type EntryNoteInput<T> = {
  id: string
  subjectKind: NoteSubjectKind
  subjectKey: string
  kind: Exclude<NoteKind, 'note'>
  /** The record as the screen that owns it keeps it. */
  entry: T
  body?: string
  authorName?: string
  authorStaffId?: string | null
  /** ISO UTC the thing happened: the call, the tip, when the plane was said to be ready. */
  at: string
}

/** Wraps a tip, a call result or a ready-now line as a note. */
export function entryNote<T>(input: EntryNoteInput<T>): TeamNote | null {
  const subjectKey = input.subjectKey.trim()
  const createdAt = isoOr(input.at, '')
  if (!input.id || !subjectKey || !createdAt) return null
  return {
    id: input.id,
    subjectKind: input.subjectKind,
    subjectKey,
    kind: input.kind,
    body: cleanNoteBody(input.body ?? ''),
    data: { entry: input.entry },
    pinned: false,
    authorStaffId: input.authorStaffId || null,
    authorName: input.authorName?.trim() || 'Dispatch',
    createdAt,
    updatedAt: createdAt,
    hiddenAt: null,
  }
}

/** The record inside a wrapped note, or null when there is none. */
export function noteEntry<T>(note: TeamNote): T | null {
  const e = note.data.entry
  return e && typeof e === 'object' ? (e as T) : null
}

// ---------------------------------------------------------------------------
// Age
// ---------------------------------------------------------------------------

/** When the note was written or last confirmed as still true. */
export function noteLastConfirmed(note: TeamNote): string {
  const c = note.data.confirmedAt
  if (typeof c === 'string' && Date.parse(c) > Date.parse(note.createdAt)) return c
  return note.createdAt
}

export function noteAgeDays(note: TeamNote, nowIso: string): number {
  const ms = Date.parse(nowIso) - Date.parse(noteLastConfirmed(note))
  return Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 86_400_000)) : 0
}

/** Old notes and tips stay on screen, marked. They are never removed. */
export function isNoteOld(note: TeamNote, nowIso: string): boolean {
  if (note.kind !== 'note' && note.kind !== 'tip') return false
  return noteAgeDays(note, nowIso) > NOTE_OLD_AFTER_DAYS
}

/** A ready-now line counts for 24 hours after it was said. */
export function isReadyNoteLive(note: TeamNote, nowIso: string): boolean {
  if (note.kind !== 'ready_now' || note.hiddenAt) return false
  const age = Date.parse(nowIso) - Date.parse(note.createdAt)
  return Number.isFinite(age) && age < READY_NOTE_TTL_HOURS * 3_600_000
}

/** "just now", "12 min ago", "3 hr ago", "5 days ago", then the UTC date. */
export function formatNoteAge(iso: string, nowIso: string): string {
  const ms = Date.parse(nowIso) - Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  if (ms < 60_000) return 'just now'
  const min = Math.floor(ms / 60_000)
  if (min < 60) return `${min} min ago`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr} hr ago`
  const days = Math.floor(hr / 24)
  if (days === 1) return 'yesterday'
  if (days <= 30) return `${days} days ago`
  return new Date(Date.parse(iso)).toISOString().slice(0, 10)
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

/** Pinned first, then newest. Stable for equal times. */
export function sortNotes(list: readonly TeamNote[]): TeamNote[] {
  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    const t = b.createdAt.localeCompare(a.createdAt)
    return t !== 0 ? t : a.id.localeCompare(b.id)
  })
}

/** What shows for one subject: not hidden, one kind, pinned first then newest. */
export function notesFor(
  all: Iterable<TeamNote>,
  subjectKind: NoteSubjectKind,
  subjectKey: string,
  kind: NoteKind = 'note',
): TeamNote[] {
  if (!subjectKey) return []
  const out: TeamNote[] = []
  for (const n of all) {
    if (n.hiddenAt || n.kind !== kind) continue
    if (n.subjectKind === subjectKind && n.subjectKey === subjectKey) out.push(n)
  }
  return sortNotes(out)
}

export type NoteMergePlan = {
  /** Team copies this device should take: new here, or changed there. */
  adopt: TeamNote[]
  /** Ids the team hid: this device lets its copy go and stops sending it. */
  drop: string[]
  /** What this device still has to send: written or changed here, not hidden by the team. */
  upload: TeamNote[]
}

/**
 * Join what the team holds with what one device holds, without duplicates.
 * A note is one row everywhere, matched on its id.
 *
 *  - On the team list, not on the device      -> the device takes it.
 *  - On both, untouched here                  -> the team's copy is used when it differs.
 *  - On both, changed here since (`dirty`)    -> this device's copy stands and is sent.
 *  - Hidden by the team                       -> the device drops its copy. Hide wins.
 *  - Written here and never sent (`dirty`)    -> sent once.
 *
 * `incoming` may be the whole team list or only the rows changed since the
 * last look; the answer is the same either way.
 */
export function planNoteMerge(
  incoming: Iterable<TeamNote>,
  local: readonly TeamNote[],
  dirty: ReadonlySet<string> = new Set(),
): NoteMergePlan {
  const mine = new Map<string, TeamNote>()
  for (const n of local) if (!mine.has(n.id)) mine.set(n.id, n)

  const adopt = new Map<string, TeamNote>()
  const drop = new Set<string>()
  for (const theirs of incoming) {
    const here = mine.get(theirs.id)
    if (theirs.hiddenAt) {
      adopt.delete(theirs.id)
      if (here) drop.add(theirs.id)
      continue
    }
    drop.delete(theirs.id)
    if (!here) adopt.set(theirs.id, theirs)
    else if (dirty.has(theirs.id)) adopt.delete(theirs.id)
    else if (here.updatedAt !== theirs.updatedAt) adopt.set(theirs.id, theirs)
  }

  const upload: TeamNote[] = []
  for (const [id, n] of mine) if (dirty.has(id) && !drop.has(id)) upload.push(n)
  return { adopt: [...adopt.values()], drop: [...drop], upload }
}

/** Apply a plan to a device's list: take the team's copies, drop what the team hid. */
export function applyNoteMerge(local: readonly TeamNote[], plan: NoteMergePlan): TeamNote[] {
  const drop = new Set(plan.drop)
  const byId = new Map<string, TeamNote>()
  for (const n of local) if (!drop.has(n.id) && !byId.has(n.id)) byId.set(n.id, n)
  for (const n of plan.adopt) byId.set(n.id, n)
  return [...byId.values()]
}

/** How much one device keeps of the team list. The team list itself keeps everything. */
export const DEVICE_KEEP = {
  /** Ready-now lines older than this are dropped from the device (seven days). */
  readyHours: READY_NOTE_TTL_HOURS * 7,
  /** Newest call results kept per kind of carrier. */
  callResults: 5000,
  tips: 2000,
  notes: 5000,
} as const

/**
 * Trim a device's copy so it never outgrows the browser's storage. Nothing is
 * removed from the team list by this. A hidden note is kept on the device only
 * until the team list knows it is hidden (while it is `dirty`).
 */
export function pruneDeviceNotes(
  list: readonly TeamNote[],
  dirty: ReadonlySet<string>,
  nowIso: string,
): TeamNote[] {
  const now = Date.parse(nowIso)
  const readyCutoff = (Number.isFinite(now) ? now : 0) - DEVICE_KEEP.readyHours * 3_600_000
  const kept = list.filter((n) => {
    if (n.hiddenAt && !dirty.has(n.id)) return false
    if (n.kind === 'ready_now' && Date.parse(n.createdAt) <= readyCutoff) return false
    return true
  })

  const cap = (group: (n: TeamNote) => string | null, max: number, from: TeamNote[]): TeamNote[] => {
    const seen = new Map<string, number>()
    const newestFirst = [...from].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    const over = new Set<string>()
    for (const n of newestFirst) {
      const g = group(n)
      if (g == null) continue
      const count = (seen.get(g) ?? 0) + 1
      seen.set(g, count)
      if (count > max) over.add(n.id)
    }
    return over.size ? from.filter((n) => !over.has(n.id)) : from
  }

  let out = cap((n) => (n.kind === 'call_result' ? n.subjectKind : null), DEVICE_KEEP.callResults, kept)
  out = cap((n) => (n.kind === 'tip' ? 'tip' : null), DEVICE_KEEP.tips, out)
  out = cap((n) => (n.kind === 'note' && !n.hiddenAt ? 'note' : null), DEVICE_KEEP.notes, out)
  return out
}

// ---------------------------------------------------------------------------
// Words on screen
// ---------------------------------------------------------------------------

export function noteCountLabel(count: number): string {
  if (count <= 0) return ''
  return count === 1 ? '1 note' : `${count} notes`
}

/** The one line under the box when notes are not reaching the team. */
export function deviceOnlyLine(reason: 'signed_out' | 'off' | 'unreachable'): string {
  if (reason === 'unreachable') return 'Saved on this device only for now. The team list could not be reached.'
  return 'Saved on this device only. Sign in with a code to share with the team.'
}
