/**
 * Operator marks — what the team knows about an operator in "Who to call"
 * (lead status, the name we call them, phone, notes), and the switch that
 * says who may change a status.
 *
 * How it keeps working everywhere, the same way team notes do:
 *   - A change is saved on this device first, so the screen never waits.
 *   - When a dispatcher is signed in with a code, the device's changes are
 *     sent to the shared list (once each) and everyone else's are read back:
 *     on load, when the tab comes back, when the network returns and about
 *     once a minute.
 *   - When nobody is signed in, or the shared list cannot be reached, it keeps
 *     working on this device exactly as before and says so in one line.
 *
 * Nothing is deleted. Marks are keyed apart from the FAA directory, so a
 * directory refresh never touches them. A status here is a lead label: nothing
 * in this file reads or writes the app's operator records or makes anyone
 * bookable. Internal only: nothing here reaches the client portal or an
 * operator, and nothing here calls, texts or emails anyone.
 */

import type { OwnerFields, OwnerSeed } from '@/domain/operatorDirectory'
import {
  allowedOwnerPatch,
  canChangeStatus,
  cleanOwnerFields,
  cleanOwnerSeed,
  marksToSeed,
  normalizeOperatorMark,
  normalizeStatusRuleSetting,
  planMarkSync,
  STATUS_RULE_DEFAULT,
  type OperatorMark,
  type PendingStatus,
  type StatusRule,
  type StatusRuleSetting,
} from '@/domain/operatorMarks'
import { teamShareStatus, type TeamShareMode, type TeamShareStatus } from '@/domain/teamShare'
import { getSession } from '@/lib/staffStore'

/** This device's changes the shared list does not have yet. */
const EDITS_KEY = 'onfly.operatorOwner.v1'
/** Who changed a status here, and when, for changes not sent yet. */
const STAMPS_KEY = 'onfly.operatorOwner.statusAt.v1'
/** Set once this device's old saved forms were cut down to what they really changed. */
const TRIMMED_KEY = 'onfly.operatorOwner.trimmed.v1'
/** The team's marks as this device last read them, so they show without a network. */
const SHARED_KEY = 'onfly.operatorMarks.v1'
/** The newest change this device has seen on the shared list. */
const SEEN_KEY = 'onfly.operatorMarks.seen.v1'
const RULE_KEY = 'onfly.finderStatusRule.v1'
const RULE_UNSENT_KEY = 'onfly.finderStatusRule.unsent.v1'

const POLL_MS = 60_000
const SEND_DELAY_MS = 400

/** The outside world, so tests can stand in for the sign-in and the database. */
export type OperatorMarksRemote = {
  authState(): 'checking' | 'off' | 'signed_out' | 'signed_in'
  onAuthChange(fn: () => void): () => void
  /** Marks changed since `sinceIso` (all when null); null when out of reach. */
  pull(sinceIso: string | null): Promise<OperatorMark[] | null>
  /**
   * Save one operator's changed fields. The mark as the shared list now holds
   * it; `'refused'` when a status change was turned down; null when out of reach.
   */
  push(operatorKey: string, patch: OwnerFields): Promise<OperatorMark | 'refused' | null>
  /** Who may change a status; null when out of reach. */
  pullStatusRule(): Promise<StatusRuleSetting | null>
  pushStatusRule(setting: StatusRuleSetting): Promise<boolean>
}

export type OperatorMarkLayers = {
  /** The team's marks, by operator key. */
  shared: OwnerSeed
  /** What this device changed and has not sent yet. Stands over the team's. */
  edits: OwnerSeed
}

const reactListeners = new Set<() => void>()
const changeListeners = new Set<() => void>()

let shared = new Map<string, OperatorMark>()
let edits: OwnerSeed = {}
let stamps: Record<string, PendingStatus> = {}
let layers: OperatorMarkLayers = { shared: {}, edits }
let seen: string | null = null
let trimmed = false
let rule: StatusRuleSetting = STATUS_RULE_DEFAULT
let ruleUnsent = false
/** The shared list turned a status change from this person down. */
let statusRefused = false
let mode: TeamShareMode = 'checking'
let status: TeamShareStatus = teamShareStatus(mode)
let trimEdits: ((raw: OwnerSeed) => OwnerSeed) | null = null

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

function persistEdits(): void {
  writeJson(EDITS_KEY, edits)
  writeJson(STAMPS_KEY, stamps)
}

function persistShared(): void {
  writeJson(SHARED_KEY, [...shared.values()])
}

function persistRule(): void {
  writeJson(RULE_KEY, rule)
  writeJson(RULE_UNSENT_KEY, ruleUnsent ? 1 : 0)
}

function loadDevice(): void {
  edits = cleanOwnerSeed(readJson(EDITS_KEY))
  stamps = {}
  const savedStamps = readJson(STAMPS_KEY)
  if (savedStamps && typeof savedStamps === 'object' && !Array.isArray(savedStamps)) {
    for (const [key, raw] of Object.entries(savedStamps as Record<string, unknown>)) {
      const r = raw as { by?: unknown; at?: unknown } | null
      if (!r || edits[key]?.status === undefined) continue
      stamps[key] = { by: typeof r.by === 'string' ? r.by : '', at: typeof r.at === 'string' ? r.at : '' }
    }
  }
  shared = new Map()
  const savedShared = readJson(SHARED_KEY)
  if (Array.isArray(savedShared)) {
    for (const raw of savedShared) {
      const mark = normalizeOperatorMark(raw)
      if (mark) shared.set(mark.operatorKey, mark)
    }
  }
  // Without the saved copy there is nothing to add changes to: read it all again.
  const cursor = Array.isArray(savedShared) ? readJson(SEEN_KEY) : null
  seen = typeof cursor === 'string' && Number.isFinite(Date.parse(cursor)) ? cursor : null
  trimmed = readJson(TRIMMED_KEY) === 1
  rule = normalizeStatusRuleSetting(readJson(RULE_KEY))
  ruleUnsent = readJson(RULE_UNSENT_KEY) === 1
  statusRefused = false
  layers = { shared: marksToSeed(shared.values()), edits }
}

/** The marks themselves changed: cards must be rebuilt. */
function dataChanged(): void {
  layers = { shared: marksToSeed(shared.values()), edits }
  for (const l of changeListeners) l()
  for (const l of reactListeners) l()
}

/** Only a line on screen changed (shared or not, who may change a status). */
function lineChanged(): void {
  for (const l of reactListeners) l()
}

function setMode(next: TeamShareMode): void {
  if (next === mode) return
  mode = next
  status = teamShareStatus(next)
  lineChanged()
}

loadDevice()

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** For screens. Starts keeping up with the team list the first time it is used. */
export function subscribeOperatorMarks(fn: () => void): () => void {
  reactListeners.add(fn)
  startOperatorMarksSync()
  return () => {
    reactListeners.delete(fn)
  }
}

/** For the finder store: told when the marks themselves change. */
export function onOperatorMarksChange(fn: () => void): () => void {
  changeListeners.add(fn)
  return () => {
    changeListeners.delete(fn)
  }
}

/** The two layers that go over the starting list. Same object until something changes. */
export function operatorMarkLayers(): OperatorMarkLayers {
  return layers
}

/** Saved on this device only, or shared with the team: one plain line. */
export function operatorMarksStatus(): TeamShareStatus {
  return status
}

/** The team's mark for one operator; null when the team never changed anything. */
export function getOperatorMark(operatorKey: string): OperatorMark | null {
  return shared.get(operatorKey) ?? null
}

/** A status changed here that the team does not have yet; null when there is none. */
export function pendingOperatorStatus(operatorKey: string): PendingStatus | null {
  if (edits[operatorKey]?.status === undefined) return null
  return stamps[operatorKey] ?? { by: '', at: '' }
}

// ---------------------------------------------------------------------------
// Who may change a status
// ---------------------------------------------------------------------------

export function getStatusRule(): StatusRuleSetting {
  return rule
}

/** May the person signed in on this device change an operator status right now? */
export function mayChangeOperatorStatus(): boolean {
  return canChangeStatus(rule.rule, getSession()?.is_admin === true) && !statusRefused
}

/** An admin flips the switch. Returns false for anyone else. */
export function setStatusRule(next: StatusRule): boolean {
  const who = getSession()
  if (!who?.is_admin) return false
  rule = { rule: next, by: who.name.trim() || 'Staff', at: new Date().toISOString() }
  ruleUnsent = true
  if (next === 'everyone') statusRefused = false
  persistRule()
  lineChanged()
  queueSend()
  return true
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/**
 * Save what one person changed about one operator. Pass only the fields that
 * really changed. A status change from someone who may not make it is left
 * out. Returns false when nothing was left to save.
 */
export function saveOperatorEdit(operatorKey: string, patch: OwnerFields): boolean {
  const clean = cleanOwnerFields(allowedOwnerPatch(patch, mayChangeOperatorStatus()))
  if (!operatorKey || !Object.keys(clean).length) return false
  edits = { ...edits, [operatorKey]: { ...edits[operatorKey], ...clean } }
  if (clean.status !== undefined) {
    stamps = { ...stamps, [operatorKey]: { by: getSession()?.name ?? '', at: new Date().toISOString() } }
  }
  persistEdits()
  dataChanged()
  queueSend()
  return true
}

/**
 * How to cut this device's old saved forms down to what they really changed,
 * given by the finder store (it holds the directory). Used once per device.
 */
export function setOperatorEditTrim(fn: ((raw: OwnerSeed) => OwnerSeed) | null): void {
  trimEdits = fn
}

// ---------------------------------------------------------------------------
// Keeping up with the team list
// ---------------------------------------------------------------------------

let remote: OperatorMarksRemote | null = null
let remoteLoading: Promise<OperatorMarksRemote> | null = null
let started = false
let running: Promise<void> | null = null
let runAgain = false
let sendTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null

async function loadRemote(): Promise<OperatorMarksRemote> {
  if (remote) return remote
  if (!remoteLoading) {
    remoteLoading = Promise.all([import('@/lib/staffAuth'), import('@/lib/db/operatorMarksDb')]).then(
      ([auth, db]) => {
        const live: OperatorMarksRemote = {
          authState() {
            const snap = auth.getStaffAuth()
            if (snap.state === 'off') return 'off'
            if (!snap.ready) return 'checking'
            return snap.state
          },
          onAuthChange: (fn) => auth.subscribeStaffAuth(fn),
          pull: db.fetchOperatorMarks,
          push: db.persistOperatorMark,
          pullStatusRule: db.fetchStatusRule,
          pushStatusRule: db.persistStatusRule,
        }
        remote ??= live
        return remote
      },
    )
  }
  return remoteLoading
}

/** Begin keeping up with the team list. Safe to call many times. */
export function startOperatorMarksSync(): void {
  if (started) return
  // Only in a browser (or a test that hands in its own stand-in).
  if (!remote && typeof window === 'undefined') return
  started = true
  void loadRemote().then((r) => {
    r.onAuthChange(() => void syncOperatorMarks())
    void syncOperatorMarks()
  })
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void syncOperatorMarks()
    })
    pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && reactListeners.size > 0) void syncOperatorMarks()
    }, POLL_MS)
  }
  if (typeof window !== 'undefined') window.addEventListener('online', () => void syncOperatorMarks())
}

function queueSend(): void {
  if (!started || sendTimer) return
  sendTimer = setTimeout(() => {
    sendTimer = null
    void syncOperatorMarks()
  }, SEND_DELAY_MS)
}

/** Read what the team changed, then send what this device has not sent yet. */
export function syncOperatorMarks(): Promise<void> {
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

/** The switch first: it decides whether a status change may be sent at all. */
async function syncStatusRule(r: OperatorMarksRemote): Promise<boolean> {
  if (ruleUnsent) {
    const sending = rule
    if (!(await r.pushStatusRule(sending))) return false
    if (rule === sending) {
      ruleUnsent = false
      persistRule()
    }
    return true
  }
  const theirs = await r.pullStatusRule()
  if (!theirs) return true
  if (theirs.rule === 'everyone') statusRefused = false
  if (theirs.rule !== rule.rule || theirs.by !== rule.by || theirs.at !== rule.at) {
    rule = theirs
    persistRule()
    lineChanged()
  }
  return true
}

async function syncOnce(): Promise<void> {
  const r = await loadRemote()
  const auth = r.authState()
  if (auth !== 'signed_in') {
    setMode(auth)
    return
  }

  let allSent = await syncStatusRule(r)

  const incoming = await r.pull(seen)
  if (!incoming) {
    setMode('unreachable')
    return
  }
  let touched = false
  for (const mark of incoming) {
    const here = shared.get(mark.operatorKey)
    if (!here || here.updatedAt !== mark.updatedAt) {
      shared.set(mark.operatorKey, mark)
      touched = true
    }
    if (!seen || mark.updatedAt > seen) seen = mark.updatedAt
  }
  writeJson(SEEN_KEY, seen)

  // Once per device: an old saved form sends only what it really changed.
  if (!trimmed) {
    if (trimEdits && Object.keys(edits).length) {
      edits = trimEdits(edits)
      touched = true
    }
    trimmed = true
    writeJson(TRIMMED_KEY, 1)
  }

  const plan = planMarkSync(shared, edits, mayChangeOperatorStatus())
  const before = edits
  edits = plan.edits
  if (
    Object.keys(before).length !== Object.keys(edits).length ||
    Object.keys(edits).some((key) => edits[key] !== before[key])
  ) {
    touched = true
  }

  for (const item of plan.upload) {
    const saved = await r.push(item.operatorKey, item.patch)
    if (saved === 'refused' && item.patch.status !== undefined) {
      // The shared list has the last word on who may change a status.
      statusRefused = true
      runAgain = true
      allSent = false
      break
    }
    if (!saved || saved === 'refused') {
      allSent = false
      break
    }
    shared.set(item.operatorKey, saved)
    touched = true
    // Anything changed again while it was being sent stays on the list to send.
    if (edits[item.operatorKey] === item.patch) {
      const { [item.operatorKey]: _sent, ...rest } = edits
      edits = rest
    }
  }

  const keptStamps: Record<string, PendingStatus> = {}
  for (const [key, stamp] of Object.entries(stamps)) {
    if (edits[key]?.status !== undefined) keptStamps[key] = stamp
  }
  stamps = keptStamps

  if (touched) {
    persistEdits()
    persistShared()
    dataChanged()
  }
  setMode(allSent ? 'shared' : 'unreachable')
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

/** Start again from what is in storage, optionally with a stand-in for the outside world. */
export function __resetOperatorMarksForTests(opts?: { remote?: OperatorMarksRemote; wipe?: boolean }): void {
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
        for (const key of [EDITS_KEY, STAMPS_KEY, TRIMMED_KEY, SHARED_KEY, SEEN_KEY, RULE_KEY, RULE_UNSENT_KEY]) {
          localStorage.removeItem(key)
        }
      }
    } catch {
      /* ignore */
    }
  }
  mode = 'checking'
  status = teamShareStatus(mode)
  loadDevice()
  for (const l of changeListeners) l()
}
