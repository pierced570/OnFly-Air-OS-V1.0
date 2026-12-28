/**
 * Call lists — the per-airport "who to call first" lists. UI calls the owners
 * of a list "groups" (clients or useful buckets). The Heavy Cargo Carriers
 * list is still kept here, but staff see it on the Big lift tab.
 *
 * What staff see is three layers: the starting lists that ship with the app,
 * then the team's shared lists, then the lists this device changed and has
 * not sent yet. It keeps working everywhere the same way team notes do:
 *   - A change is saved on this device first, so the screen never waits.
 *   - When a dispatcher is signed in with a code, the lists changed here are
 *     sent to the shared list (once each) and everyone else's are read back:
 *     on load, when the tab comes back, when the network returns and about
 *     once a minute.
 *   - When nobody is signed in, or the shared list cannot be reached, it keeps
 *     working on this device exactly as before and says so in one line.
 *
 * A whole list is saved at once. When two people change the same list, the
 * later save stays for the operators both hold, an operator either of them
 * added is kept and an operator either of them took off stays off. A list is
 * never deleted, and an operator taken off a list is kept on file. Internal
 * only: nothing here reaches the client portal or an operator, and nothing
 * here calls, texts or emails anyone.
 */

import fixture from '@/fixtures/basePriority.json'
import type { BasePriorityEntry, BasePriorityList } from '@/domain/basePriority'
import { listIdFor } from '@/domain/basePriority'
import {
  callListStampLine,
  changedCallLists,
  layerCallLists,
  mergeTeamCallList,
  normalizeCallList,
  normalizeSharedCallList,
  planCallListSync,
  removeCallListEntry,
  sameCallList,
  type SharedCallList,
} from '@/domain/callListShare'
import { teamShareStatus, type TeamShareMode, type TeamShareStatus } from '@/domain/teamShare'
import { getSession } from '@/lib/staffStore'

/** Where every list lived before call lists were shared. Read once, never written. */
const OLD_KEY = 'onfly.basePriority.v1'
/** Set once this browser's old lists were moved in. */
const MOVED_KEY = 'onfly.callLists.moved.v1'
/** The lists changed here that the shared list does not have yet. */
const UNSENT_KEY = 'onfly.callLists.unsent.v1'
/** The team's lists as this device last read them, so they show without a network. */
const SHARED_KEY = 'onfly.callLists.v1'
/** The newest change this device has seen on the shared list. */
const SEEN_KEY = 'onfly.callLists.seen.v1'

const POLL_MS = 60_000
const SEND_DELAY_MS = 400

/** The outside world, so tests can stand in for the sign-in and the database. */
export type CallListsRemote = {
  authState(): 'checking' | 'off' | 'signed_out' | 'signed_in'
  onAuthChange(fn: () => void): () => void
  /** Lists changed since `sinceIso` (all when null); null when out of reach. */
  pull(sinceIso: string | null): Promise<SharedCallList[] | null>
  /** Save one whole list. The row as the shared list now holds it; null when out of reach. */
  push(list: BasePriorityList): Promise<SharedCallList | null>
}

const listeners = new Set<() => void>()

function bundledLists(): BasePriorityList[] {
  return (fixture as { lists: BasePriorityList[] }).lists ?? []
}

let starting: BasePriorityList[] = bundledLists()
let shared = new Map<string, SharedCallList>()
/** Ids of the lists changed here and not sent yet. */
let unsent = new Set<string>()
/** Counts the changes to each list, to tell whether one changed again while it was being sent. */
const revs = new Map<string, number>()
let seen: string | null = null
let lists: BasePriorityList[] = []
let snapshot: BasePriorityList[] = []
let version = 0
let mode: TeamShareMode = 'checking'
let status: TeamShareStatus = teamShareStatus(mode)

function sortLists(rows: BasePriorityList[]): BasePriorityList[] {
  return [...rows].sort((a, b) => {
    if (a.client_name !== b.client_name) {
      return a.client_name.localeCompare(b.client_name)
    }
    return (a.base_icao ?? 'ZZZZ').localeCompare(b.base_icao ?? 'ZZZZ')
  })
}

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

function writeUnsent(): void {
  writeJson(UNSENT_KEY, lists.filter((l) => unsent.has(l.id)))
}

function writeShared(): void {
  writeJson(SHARED_KEY, [...shared.values()])
}

/** Starting lists, then the team's, then this device's unsent ones. */
function loadDevice(): void {
  shared = new Map()
  const savedShared = readJson(SHARED_KEY)
  if (Array.isArray(savedShared)) {
    for (const raw of savedShared) {
      const row = normalizeSharedCallList(raw)
      if (row) shared.set(row.list.id, row)
    }
  }
  // Without the saved copy there is nothing to add changes to: read it all again.
  const cursor = Array.isArray(savedShared) ? readJson(SEEN_KEY) : null
  seen = typeof cursor === 'string' && Number.isFinite(Date.parse(cursor)) ? cursor : null

  const mine: BasePriorityList[] = []
  const savedUnsent = readJson(UNSENT_KEY)
  if (Array.isArray(savedUnsent)) {
    for (const raw of savedUnsent) {
      const list = normalizeCallList(raw)
      if (list && !mine.some((m) => m.id === list.id)) mine.push(list)
    }
  }
  // Move this browser's old lists in, once: the ones it really changed.
  if (typeof localStorage !== 'undefined' && readJson(MOVED_KEY) !== 1) {
    let added = false
    for (const list of changedCallLists(readJson(OLD_KEY), starting)) {
      if (mine.some((m) => m.id === list.id)) continue
      mine.push(list)
      added = true
    }
    if (added) writeJson(UNSENT_KEY, mine)
    writeJson(MOVED_KEY, 1)
  }

  unsent = new Set(mine.map((l) => l.id))
  revs.clear()
  lists = layerCallLists(
    starting.map((l) => structuredClone(l)),
    [...shared.values()].map((row) => structuredClone(row.list)),
    mine,
  )
  snapshot = sortLists(lists)
}

function notify(): void {
  version++
  for (const l of listeners) l()
}

/** A list was changed on this device: keep it, show it, and send it when possible. */
function changedHere(listId: string): void {
  unsent.add(listId)
  revs.set(listId, (revs.get(listId) ?? 0) + 1)
  writeUnsent()
  snapshot = sortLists(lists)
  notify()
  queueSend()
}

function setMode(next: TeamShareMode): void {
  if (next === mode) return
  mode = next
  status = teamShareStatus(next)
  notify()
}

loadDevice()

function findList(listId: string): BasePriorityList | undefined {
  return lists.find((l) => l.id === listId)
}

/** For screens. Starts keeping up with the team list the first time it is used. */
export function subscribeBasePriority(fn: () => void): () => void {
  listeners.add(fn)
  startBasePrioritySync()
  return () => {
    listeners.delete(fn)
  }
}

/** Changes whenever a list, or a line about one, changes. */
export function basePriorityVersion(): number {
  return version
}

/** Saved on this device only, or shared with the team: one plain line. */
export function basePriorityStatus(): TeamShareStatus {
  return status
}

/** Under one list: who last changed it and when, or that it is waiting to be shared. */
export function basePriorityListStamp(listId: string, nowIso: string): string {
  return callListStampLine(shared.get(listId) ?? null, unsent.has(listId), nowIso)
}

export function listBasePriorityLists(): BasePriorityList[] {
  return snapshot
}

export function getBasePriorityList(listId: string): BasePriorityList | null {
  return findList(listId) ?? null
}

export function listBasePriorityClients(): string[] {
  return [...new Set(snapshot.map((l) => l.client_name))].sort()
}

/** Alias — Recommend UI labels these as groups, not always clients. */
export function listBasePriorityGroups(): string[] {
  return listBasePriorityClients()
}

export function confirmPriorityMatch(
  listId: string,
  entryId: string,
  operatorId: string,
  operatorName: string,
): void {
  const list = findList(listId)
  if (!list) return
  const e = list.entries.find((x) => x.id === entryId)
  if (!e) return
  e.operator_id = operatorId
  e.match_status = 'confirmed'
  e.match_candidate_name = operatorName
  e.suggested_operator_id = operatorId
  changedHere(list.id)
}

export function dismissPriorityMatch(listId: string, entryId: string): void {
  const list = findList(listId)
  if (!list) return
  const e = list.entries.find((x) => x.id === entryId)
  if (!e) return
  e.match_status = 'unmatched'
  e.operator_id = null
  e.suggested_operator_id = null
  e.match_candidate_name = undefined
  e.match_score = undefined
  changedHere(list.id)
}

export function movePriorityEntry(
  listId: string,
  entryId: string,
  direction: -1 | 1,
): void {
  const list = findList(listId)
  if (!list) return
  const i = list.entries.findIndex((x) => x.id === entryId)
  const j = i + direction
  if (i < 0 || j < 0 || j >= list.entries.length) return
  const tmp = list.entries[i]!
  list.entries[i] = list.entries[j]!
  list.entries[j] = tmp
  list.entries.forEach((e, idx) => {
    e.rank = idx + 1
  })
  changedHere(list.id)
}

/** Take an operator off a list. It is kept on file, with who took it off and when. */
export function removePriorityEntry(listId: string, entryId: string): void {
  const list = findList(listId)
  if (!list) return
  const by = getSession()?.name ?? 'Dispatch'
  if (!removeCallListEntry(list, entryId, by, new Date().toISOString())) return
  changedHere(list.id)
}

export type PriorityEntryPatch = Partial<
  Pick<
    BasePriorityEntry,
    | 'company_name'
    | 'general_email'
    | 'contact_phone'
    | 'company_phone'
    | 'phone_24hr'
    | 'call_lines'
    | 'notes'
    | 'call_out_time'
    | 'operator_base_icao'
    | 'fleet_types_csv'
    | 'aircraft_locations_csv'
    | 'caps'
  >
>

/** Desk edits on a priority card (phones, notes, fleet snapshot, etc.). */
export function updatePriorityEntry(
  listId: string,
  entryId: string,
  patch: PriorityEntryPatch,
): BasePriorityEntry | null {
  const list = findList(listId)
  if (!list) return null
  const e = list.entries.find((x) => x.id === entryId)
  if (!e) return null
  if (patch.company_name != null) e.company_name = patch.company_name.trim()
  if (patch.general_email != null) e.general_email = patch.general_email.trim()
  if (patch.contact_phone != null) e.contact_phone = patch.contact_phone.trim()
  if (patch.company_phone != null) e.company_phone = patch.company_phone.trim()
  if (patch.phone_24hr != null) e.phone_24hr = patch.phone_24hr.trim()
  if (patch.call_lines != null) {
    e.call_lines = patch.call_lines
      .map((c) => ({
        label: c.label.trim() || 'Phone',
        phone: c.phone.trim(),
      }))
      .filter((c) => c.phone)
  }
  if (patch.notes != null) e.notes = patch.notes.trim()
  if (patch.call_out_time != null) e.call_out_time = patch.call_out_time.trim()
  if (patch.operator_base_icao != null) {
    e.operator_base_icao = patch.operator_base_icao.trim().toUpperCase()
  }
  if (patch.fleet_types_csv != null) {
    e.fleet_types_csv = patch.fleet_types_csv.trim()
  }
  if (patch.aircraft_locations_csv != null) {
    e.aircraft_locations_csv = patch.aircraft_locations_csv.trim()
  }
  if (patch.caps != null) e.caps = { ...e.caps, ...patch.caps }
  changedHere(list.id)
  return e
}

export function addPriorityEntry(
  listId: string,
  input: {
    company_name: string
    operator_id: string
    general_email?: string
    contact_phone?: string
  },
): BasePriorityEntry | null {
  const list = findList(listId)
  if (!list) return null
  const entry: BasePriorityEntry = {
    id: crypto.randomUUID(),
    rank: list.entries.length + 1,
    company_name: input.company_name.trim(),
    operator_id: input.operator_id,
    match_status: 'confirmed',
    match_candidate_name: input.company_name.trim(),
    suggested_operator_id: input.operator_id,
    general_email: input.general_email?.trim() ?? '',
    contact_phone: input.contact_phone?.trim() ?? '',
    company_phone: '',
    phone_24hr: '',
    call_lines: [],
    notes: '',
    caps: { pax: true, cargo: true, hazmat: false, medevac: false, hrs24: false },
    call_out_time: '',
    usefulness: null,
    approval_tier: '',
    operator_base_icao: '',
    fleet_types_csv: '',
    aircraft_locations_csv: '',
  }
  list.entries.push(entry)
  changedHere(list.id)
  return entry
}

export function ensureBasePriorityList(input: {
  client_name: string
  base_icao: string | null
  base_label?: string
}): BasePriorityList {
  const id = listIdFor(input.client_name, input.base_icao)
  const existing = findList(id)
  if (existing) return existing
  const row: BasePriorityList = {
    id,
    client_name: input.client_name.trim(),
    base_icao: input.base_icao,
    base_label:
      input.base_label?.trim() ||
      input.base_icao ||
      input.client_name.trim(),
    entries: [],
  }
  lists = [...lists, row]
  changedHere(row.id)
  return row
}

/** Put these lists in place of the ones with the same id. Other lists stay: nothing is deleted. */
export function replaceBasePriorityFromFixture(next: BasePriorityList[]): void {
  for (const list of structuredClone(next)) {
    const i = lists.findIndex((l) => l.id === list.id)
    if (i >= 0) lists[i] = list
    else lists.push(list)
    changedHere(list.id)
  }
}

// ---------------------------------------------------------------------------
// Keeping up with the team list
// ---------------------------------------------------------------------------

let remote: CallListsRemote | null = null
let remoteLoading: Promise<CallListsRemote> | null = null
let started = false
let running: Promise<void> | null = null
let runAgain = false
let sendTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null

async function loadRemote(): Promise<CallListsRemote> {
  if (remote) return remote
  if (!remoteLoading) {
    remoteLoading = Promise.all([import('@/lib/staffAuth'), import('@/lib/db/callListsDb')]).then(([auth, db]) => {
      const live: CallListsRemote = {
        authState() {
          const snap = auth.getStaffAuth()
          if (snap.state === 'off') return 'off'
          if (!snap.ready) return 'checking'
          return snap.state
        },
        onAuthChange: (fn) => auth.subscribeStaffAuth(fn),
        pull: db.fetchCallLists,
        push: db.persistCallList,
      }
      remote ??= live
      return remote
    })
  }
  return remoteLoading
}

/** Begin keeping up with the team list. Safe to call many times. */
export function startBasePrioritySync(): void {
  if (started) return
  // Only in a browser (or a test that hands in its own stand-in).
  if (!remote && typeof window === 'undefined') return
  started = true
  void loadRemote().then((r) => {
    r.onAuthChange(() => void syncBasePriority())
    void syncBasePriority()
  })
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void syncBasePriority()
    })
    pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && listeners.size > 0) void syncBasePriority()
    }, POLL_MS)
  }
  if (typeof window !== 'undefined') window.addEventListener('online', () => void syncBasePriority())
}

function queueSend(): void {
  if (!started || sendTimer) return
  sendTimer = setTimeout(() => {
    sendTimer = null
    void syncBasePriority()
  }, SEND_DELAY_MS)
}

/** Read what the team changed, then send the lists this device has not sent yet. */
export function syncBasePriority(): Promise<void> {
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
  const plan = planCallListSync(incoming, shared, unsent)
  let merged = false
  for (const row of plan.remember) {
    shared.set(row.list.id, row)
    // Changed here and there: take their change into this device's copy before sending it.
    const mine = findList(row.list.id)
    if (mine && mergeTeamCallList(mine, row.list)) merged = true
  }
  for (const row of plan.adopt) {
    shared.set(row.list.id, row)
    // The team's copy takes the place of the one on screen.
    const copy = structuredClone(row.list)
    const i = lists.findIndex((l) => l.id === copy.id)
    if (i >= 0) lists[i] = copy
    else lists.push(copy)
  }
  for (const row of incoming) if (!seen || row.updatedAt > seen) seen = row.updatedAt
  writeJson(SEEN_KEY, seen)
  const shown = plan.adopt.length > 0 || merged
  let stored = shown || plan.remember.length > 0

  let sentAll = true
  for (const id of Array.from(unsent)) {
    const list = findList(id)
    const theirs = shared.get(id)
    // Nothing to send when it already says what the team's says.
    if (!list || (theirs && sameCallList(list, theirs.list))) {
      unsent.delete(id)
      stored = true
      continue
    }
    const rev = revs.get(id) ?? 0
    const saved = await r.push(structuredClone(list))
    if (!saved) {
      sentAll = false
      break
    }
    shared.set(id, saved)
    stored = true
    // A list changed again while it was being sent stays on the list to send.
    if ((revs.get(id) ?? 0) === rev) unsent.delete(id)
  }

  if (stored) {
    writeShared()
    writeUnsent()
  }
  if (shown) snapshot = sortLists(lists)
  if (stored) notify()
  setMode(sentAll ? 'shared' : 'unreachable')
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

/**
 * Start again, optionally from other starting lists and with a stand-in for
 * the outside world. `wipe: false` keeps what is in storage, as a reload does.
 */
export function __resetBasePriorityForTests(
  seed?: BasePriorityList[],
  opts?: { remote?: CallListsRemote; wipe?: boolean },
): void {
  if (sendTimer) clearTimeout(sendTimer)
  if (pollTimer) clearInterval(pollTimer)
  sendTimer = null
  pollTimer = null
  started = false
  running = null
  runAgain = false
  remote = opts?.remote ?? null
  remoteLoading = null
  starting = seed ? structuredClone(seed) : bundledLists()
  if (opts?.wipe !== false) {
    try {
      if (typeof localStorage !== 'undefined') {
        for (const key of [OLD_KEY, MOVED_KEY, UNSENT_KEY, SHARED_KEY, SEEN_KEY]) localStorage.removeItem(key)
      }
    } catch {
      /* ignore */
    }
  }
  mode = 'checking'
  status = teamShareStatus(mode)
  loadDevice()
  notify()
}
