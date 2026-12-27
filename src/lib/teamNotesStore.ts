/**
 * Team notes — what the desk knows about an airport, an aircraft, an operator,
 * a carrier, an FBO, a client or a trip, plus the tips, ready-now lines and
 * call results that used to live in one browser.
 *
 * How it keeps working everywhere:
 *   - Every note is saved on this device first, so the screen never waits.
 *   - When a dispatcher is signed in with a code, the device's notes are sent
 *     to the shared list (once each, matched on id, so nothing doubles) and
 *     everyone else's are read back.
 *   - When nobody is signed in, or the shared list cannot be reached, it keeps
 *     working on this device exactly as before and says so in one line.
 *
 * Nothing is deleted: hiding a note marks it hidden. Internal only — nothing
 * here reaches the client portal, an operator link or an email, and nothing
 * here calls, texts or emails anyone.
 */

import { legacyDeviceNotes } from '@/domain/teamNoteEntries'
import {
  applyNoteMerge,
  deviceOnlyLine,
  newNote,
  normalizeTeamNote,
  planNoteMerge,
  pruneDeviceNotes,
  sortNotes,
  subjectId,
  type NoteKind,
  type NoteSubjectKind,
  type TeamNote,
} from '@/domain/teamNotes'
import { getSession } from '@/lib/staffStore'

const NOTES_KEY = 'onfly.teamNotes.v1'
/** Ids written or changed here that the shared list does not have yet. */
const UNSENT_KEY = 'onfly.teamNotes.unsent.v1'
/** The newest change this device has seen on the shared list. */
const SEEN_KEY = 'onfly.teamNotes.seen.v1'
/** Set once this browser's old tips, ready-now lines and call results are moved in. */
const MOVED_KEY = 'onfly.teamNotes.moved.v1'

/** Where each of those lived before notes were shared. Read once, never written. */
const OLD_KEYS = {
  tips: 'onfly.operatorTips.v1',
  ready: 'onfly.readyNow.v1',
  operatorCalls: 'onfly.operatorCalls.v1',
  groundCalls: 'onfly.groundCalls.v1',
  bigLiftCalls: 'onfly.bigLiftCalls.v1',
} as const

const POLL_MS = 60_000
const SEND_DELAY_MS = 400

export type TeamNotesMode = 'checking' | 'shared' | 'signed_out' | 'off' | 'unreachable'

export type TeamNotesStatus = {
  mode: TeamNotesMode
  /** True when notes written here reach the rest of the team. */
  shared: boolean
  /** One plain line to show when they do not; null when there is nothing to say. */
  line: string | null
}

/** What changed, so a store that only cares about call results can skip the rest. */
export type TeamNotesChange = {
  kinds: ReadonlySet<NoteKind>
  subjects: ReadonlySet<NoteSubjectKind>
}

function changeOf(list: Iterable<TeamNote>): { kinds: Set<NoteKind>; subjects: Set<NoteSubjectKind> } {
  const kinds = new Set<NoteKind>()
  const subjects = new Set<NoteSubjectKind>()
  for (const n of list) {
    kinds.add(n.kind)
    subjects.add(n.subjectKind)
  }
  return { kinds, subjects }
}

/** The outside world, so tests can stand in for the sign-in and the database. */
export type TeamNotesRemote = {
  authState(): 'checking' | 'off' | 'signed_out' | 'signed_in'
  onAuthChange(fn: () => void): () => void
  /** Notes changed since `sinceIso` (all when null); null when out of reach. */
  pull(sinceIso: string | null): Promise<TeamNote[] | null>
  push(notes: readonly TeamNote[]): Promise<boolean>
}

const EMPTY: readonly TeamNote[] = Object.freeze([])

const reactListeners = new Set<() => void>()
const changeListeners = new Set<(what: TeamNotesChange) => void>()

let notes = new Map<string, TeamNote>()
let unsent = new Set<string>()
let seen: string | null = null
let version = 0
let mode: TeamNotesMode = 'checking'
let status: TeamNotesStatus = makeStatus(mode)
let bySubject: Map<string, TeamNote[]> | null = null

function makeStatus(m: TeamNotesMode): TeamNotesStatus {
  if (m === 'shared') return { mode: m, shared: true, line: null }
  if (m === 'checking') return { mode: m, shared: false, line: null }
  return { mode: m, shared: false, line: deviceOnlyLine(m) }
}

// ---------------------------------------------------------------------------
// This device's copy
// ---------------------------------------------------------------------------

function readJson(key: string): unknown {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as unknown) : null
  } catch {
    return null
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* storage full or blocked — the in-memory copy still works this session */
  }
}

function persist(): void {
  writeJson(NOTES_KEY, [...notes.values()])
  writeJson(UNSENT_KEY, [...unsent])
}

function loadDevice(): void {
  notes = new Map()
  const saved = readJson(NOTES_KEY)
  if (Array.isArray(saved)) {
    for (const raw of saved) {
      const n = normalizeTeamNote(raw)
      if (n) notes.set(n.id, n)
    }
  }
  const ids = readJson(UNSENT_KEY)
  unsent = new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && notes.has(id)) : [])
  const cursor = readJson(SEEN_KEY)
  seen = typeof cursor === 'string' && Number.isFinite(Date.parse(cursor)) ? cursor : null

  // Move this browser's old tips, ready-now lines and call results in, once.
  if (typeof localStorage === 'undefined' || readJson(MOVED_KEY) === 1) return
  const old = legacyDeviceNotes({
    tips: readJson(OLD_KEYS.tips),
    ready: readJson(OLD_KEYS.ready),
    operatorCalls: readJson(OLD_KEYS.operatorCalls),
    groundCalls: readJson(OLD_KEYS.groundCalls),
    bigLiftCalls: readJson(OLD_KEYS.bigLiftCalls),
  })
  let added = false
  for (const n of old) {
    if (notes.has(n.id)) continue
    notes.set(n.id, n)
    unsent.add(n.id)
    added = true
  }
  if (added) {
    trim()
    persist()
  }
  writeJson(MOVED_KEY, 1)
}

/** Keep the device's copy inside what a browser can hold. */
function trim(): void {
  const kept = pruneDeviceNotes([...notes.values()], unsent, new Date().toISOString())
  if (kept.length !== notes.size) {
    notes = new Map(kept.map((n) => [n.id, n]))
    for (const id of unsent) if (!notes.has(id)) unsent.delete(id)
  }
}

function changed(what: TeamNotesChange): void {
  trim()
  persist()
  version++
  bySubject = null
  for (const l of changeListeners) l(what)
  for (const l of reactListeners) l()
}

function setMode(next: TeamNotesMode): void {
  if (next === mode) return
  mode = next
  status = makeStatus(next)
  for (const l of reactListeners) l()
}

loadDevice()

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** For screens. Starts keeping up with the team list the first time it is used. */
export function subscribeTeamNotes(fn: () => void): () => void {
  reactListeners.add(fn)
  startTeamNotesSync()
  return () => {
    reactListeners.delete(fn)
  }
}

/** For other stores: told which kinds of note changed, and about what. */
export function onTeamNotesChange(fn: (what: TeamNotesChange) => void): () => void {
  changeListeners.add(fn)
  return () => {
    changeListeners.delete(fn)
  }
}

export function teamNotesVersion(): number {
  return version
}

export function teamNotesStatus(): TeamNotesStatus {
  return status
}

/** Every note on this device, hidden ones included. */
export function allTeamNotes(): IterableIterator<TeamNote> {
  return notes.values()
}

function index(): Map<string, TeamNote[]> {
  if (bySubject) return bySubject
  const groups = new Map<string, TeamNote[]>()
  for (const n of notes.values()) {
    if (n.hiddenAt || n.kind !== 'note') continue
    const key = subjectId(n.subjectKind, n.subjectKey)
    const list = groups.get(key)
    if (list) list.push(n)
    else groups.set(key, [n])
  }
  for (const [key, list] of groups) groups.set(key, sortNotes(list))
  bySubject = groups
  return groups
}

/** The notes people typed about one thing: pinned first, then newest. */
export function listNotes(subjectKind: NoteSubjectKind, subjectKey: string): readonly TeamNote[] {
  if (!subjectKey) return EMPTY
  return index().get(subjectId(subjectKind, subjectKey)) ?? EMPTY
}

export function countNotes(subjectKind: NoteSubjectKind, subjectKey: string): number {
  return listNotes(subjectKind, subjectKey).length
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? `note:${crypto.randomUUID()}`
    : `note:${Date.now()}-${Math.round(Math.random() * 1e9)}`
}

function put(list: readonly TeamNote[]): void {
  if (!list.length) return
  for (const note of list) {
    notes.set(note.id, note)
    unsent.add(note.id)
  }
  changed(changeOf(list))
  queueSend()
}

/** Add one line about an airport, aircraft, operator, carrier, FBO, client or trip. */
export function addNote(subjectKind: NoteSubjectKind, subjectKey: string, body: string): TeamNote | null {
  const session = getSession()
  const note = newNote({
    id: newId(),
    subjectKind,
    subjectKey,
    body,
    authorStaffId: session?.id ?? null,
    authorName: session?.name,
    nowIso: new Date().toISOString(),
  })
  if (!note) return null
  put([note])
  return note
}

/**
 * Save a tip, a ready-now line or a call result (already wrapped as a note).
 * Saving the same id again replaces it, so a corrected record never doubles.
 */
export function saveTeamNote(note: TeamNote): void {
  saveTeamNotes([note])
}

/** The same for several at once: one save, one redraw. */
export function saveTeamNotes(list: readonly TeamNote[]): void {
  const now = new Date().toISOString()
  put(list.map((note) => ({ ...note, updatedAt: now })))
}

/** Keep a note on top, or let it go back into date order. */
export function setNotePinned(id: string, pinned: boolean): boolean {
  const note = notes.get(id)
  if (!note || note.hiddenAt || note.pinned === pinned) return false
  put([{ ...note, pinned, updatedAt: new Date().toISOString() }])
  return true
}

/** Take a note off the screen. It is kept on file, marked hidden. */
export function hideNote(id: string): boolean {
  const note = notes.get(id)
  if (!note || note.hiddenAt) return false
  const now = new Date().toISOString()
  put([{ ...note, hiddenAt: now, pinned: false, updatedAt: now }])
  return true
}

// ---------------------------------------------------------------------------
// Keeping up with the team list
// ---------------------------------------------------------------------------

let remote: TeamNotesRemote | null = null
let remoteLoading: Promise<TeamNotesRemote> | null = null
let started = false
let running: Promise<void> | null = null
let runAgain = false
let sendTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null

async function loadRemote(): Promise<TeamNotesRemote> {
  if (remote) return remote
  if (!remoteLoading) {
    remoteLoading = Promise.all([import('@/lib/staffAuth'), import('@/lib/db/teamNotesDb')]).then(([auth, db]) => {
      const live: TeamNotesRemote = {
        authState() {
          const snap = auth.getStaffAuth()
          if (snap.state === 'off') return 'off'
          if (!snap.ready) return 'checking'
          return snap.state
        },
        onAuthChange: (fn) => auth.subscribeStaffAuth(fn),
        pull: db.fetchTeamNotes,
        push: db.persistTeamNotes,
      }
      remote ??= live
      return remote
    })
  }
  return remoteLoading
}

/** Begin keeping up with the team list. Safe to call many times. */
export function startTeamNotesSync(): void {
  if (started) return
  // Only in a browser (or a test that hands in its own stand-in).
  if (!remote && typeof window === 'undefined') return
  started = true
  void loadRemote().then((r) => {
    r.onAuthChange(() => void syncTeamNotes())
    void syncTeamNotes()
  })
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void syncTeamNotes()
    })
    pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && reactListeners.size > 0) void syncTeamNotes()
    }, POLL_MS)
  }
  if (typeof window !== 'undefined') window.addEventListener('online', () => void syncTeamNotes())
}

function queueSend(): void {
  if (!started || sendTimer) return
  sendTimer = setTimeout(() => {
    sendTimer = null
    void syncTeamNotes()
  }, SEND_DELAY_MS)
}

/** Read what the team changed, then send what this device has not sent yet. */
export function syncTeamNotes(): Promise<void> {
  if (running) {
    runAgain = true
    return running
  }
  running = (async () => {
    do {
      runAgain = false
      await syncOnce()
    } while (runAgain)
  })().finally(() => {
    running = null
  })
  return running
}

async function syncOnce(): Promise<void> {
  const r = await loadRemote()
  const auth = r.authState()
  if (auth !== 'signed_in') {
    setMode(auth)
    return
  }

  const incoming = await r.pull(seen)
  if (!incoming) {
    setMode('unreachable')
    return
  }

  const before = [...notes.values()]
  const plan = planNoteMerge(incoming, before, unsent)
  const touched: TeamNote[] = [...plan.adopt]
  if (plan.adopt.length || plan.drop.length) {
    for (const id of plan.drop) {
      const gone = notes.get(id)
      if (gone) touched.push(gone)
      unsent.delete(id)
    }
    notes = new Map(applyNoteMerge(before, plan).map((n) => [n.id, n]))
  }
  for (const n of incoming) if (!seen || n.updatedAt > seen) seen = n.updatedAt
  writeJson(SEEN_KEY, seen)

  let sentAll = true
  if (plan.upload.length) {
    sentAll = await r.push(plan.upload)
    if (sentAll) {
      // Anything changed again while it was being sent stays on the list to send.
      for (const n of plan.upload) if (notes.get(n.id) === n) unsent.delete(n.id)
    }
  }

  if (touched.length) changed(changeOf(touched))
  else if (plan.upload.length && sentAll) {
    trim()
    persist()
  }
  setMode(sentAll ? 'shared' : 'unreachable')
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

/** Start again from what is in storage, optionally with a stand-in for the outside world. */
export function __resetTeamNotesForTests(opts?: { remote?: TeamNotesRemote; wipe?: boolean }): void {
  if (sendTimer) clearTimeout(sendTimer)
  if (pollTimer) clearInterval(pollTimer)
  sendTimer = null
  pollTimer = null
  started = false
  running = null
  runAgain = false
  remote = opts?.remote ?? null
  remoteLoading = null
  if (opts?.wipe !== false) {
    try {
      if (typeof localStorage !== 'undefined') {
        for (const key of [NOTES_KEY, UNSENT_KEY, SEEN_KEY, MOVED_KEY]) localStorage.removeItem(key)
      }
    } catch {
      /* ignore */
    }
  }
  mode = 'checking'
  status = makeStatus(mode)
  bySubject = null
  loadDevice()
  version++
}

/** Forget some notes outright (other stores' test resets). */
export function __dropTeamNotesForTests(match: (note: TeamNote) => boolean): void {
  let dropped = false
  // A copy, because rows are removed while walking the list.
  for (const n of Array.from(notes.values())) {
    if (!match(n)) continue
    notes.delete(n.id)
    unsent.delete(n.id)
    dropped = true
  }
  if (!dropped) return
  persist()
  version++
  bySubject = null
}
