/**
 * The ground carrier sign-ups staff see in the Ground tab.
 *
 * Where they come from:
 *   - the shared table (database update 0059), once a dispatcher is signed in
 *     with a code: only staff can read it;
 *   - this browser, for sign-ups sent on a build with no database (a
 *     developer's machine).
 *
 * Nothing here approves a carrier, and nothing here calls, texts or emails
 * anyone.
 */

import {
  normalizeGroundSignupRow,
  sortGroundSignups,
  type GroundSignupOnFile,
  type GroundSignupStatus,
} from '@/domain/groundSignupOnFile'
import { canPersist } from '@/lib/db/client'
import { readLocalGroundSignups, writeLocalGroundSignups } from '@/lib/groundSignupLocal'

export type GroundSignupsSource =
  /** Still finding out. */
  | 'checking'
  /** Read from the shared list. */
  | 'database'
  /** No database on this build: only sign-ups kept in this browser. */
  | 'browser'
  /** There is a shared list, but nobody is signed in with a code on this device. */
  | 'signed_out'
  /** Signed in, but the shared list could not be read (database update 0059 not run yet, or no network). */
  | 'not_ready'

export type GroundSignupsSnapshot = {
  source: GroundSignupsSource
  rows: GroundSignupOnFile[]
  /** Ids of the sign-ups that live in this browser only. */
  localIds: ReadonlySet<string>
}

/** The outside world, so tests can stand in for the sign-in and the database. */
export type GroundSignupsRemote = {
  canPersist(): boolean
  authState(): 'checking' | 'off' | 'signed_out' | 'signed_in'
  onAuthChange(fn: () => void): () => void
  pull(): Promise<GroundSignupOnFile[] | null>
  mark(id: string, status: GroundSignupStatus): Promise<GroundSignupOnFile | null>
  staffName(): string
}

let snapshot: GroundSignupsSnapshot = { source: 'checking', rows: [], localIds: new Set() }
const listeners = new Set<() => void>()
let remote: GroundSignupsRemote | null = null
let remoteLoading: Promise<GroundSignupsRemote> | null = null
let started = false
let shared: GroundSignupOnFile[] = []
let sharedSource: GroundSignupsSource = 'checking'

function localRows(): GroundSignupOnFile[] {
  const out: GroundSignupOnFile[] = []
  for (const row of readLocalGroundSignups()) {
    const signup = normalizeGroundSignupRow(row)
    if (signup) out.push(signup)
  }
  return out
}

function publish(): void {
  const local = localRows()
  const localIds = new Set(local.map((r) => r.id))
  snapshot = {
    source: sharedSource,
    rows: sortGroundSignups([...shared.filter((r) => !localIds.has(r.id)), ...local]),
    localIds,
  }
  for (const l of listeners) l()
}

async function loadRemote(): Promise<GroundSignupsRemote> {
  if (remote) return remote
  if (!remoteLoading) {
    remoteLoading = Promise.all([
      import('@/lib/staffAuth'),
      import('@/lib/db/groundSignupDb'),
      import('@/lib/staffStore'),
    ]).then(([auth, db, staff]) => {
      const live: GroundSignupsRemote = {
        canPersist,
        authState() {
          const snap = auth.getStaffAuth()
          if (snap.state === 'off') return 'off'
          if (!snap.ready) return 'checking'
          return snap.state
        },
        onAuthChange: (fn) => auth.subscribeStaffAuth(fn),
        pull: db.fetchGroundSignups,
        mark: db.markGroundSignup,
        staffName: () => staff.getSession()?.name ?? '',
      }
      remote ??= live
      return remote
    })
  }
  return remoteLoading
}

/** Read the sign-ups again. Safe to call often. */
export async function refreshGroundSignups(): Promise<void> {
  const r = await loadRemote()
  if (!r.canPersist()) {
    shared = []
    sharedSource = 'browser'
    publish()
    return
  }
  const auth = r.authState()
  if (auth === 'checking') return
  if (auth !== 'signed_in') {
    shared = []
    sharedSource = 'signed_out'
    publish()
    return
  }
  const rows = await r.pull()
  if (rows) {
    shared = rows
    sharedSource = 'database'
  } else {
    shared = []
    sharedSource = 'not_ready'
  }
  publish()
}

/** Begin keeping the list fresh: on load, on sign-in, and when the tab comes back. */
export function startGroundSignups(): void {
  if (started) return
  if (!remote && typeof window === 'undefined') return
  started = true
  void loadRemote().then((r) => {
    r.onAuthChange(() => void refreshGroundSignups())
    void refreshGroundSignups()
  })
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && listeners.size > 0) void refreshGroundSignups()
    })
  }
}

export function subscribeGroundSignups(fn: () => void): () => void {
  listeners.add(fn)
  startGroundSignups()
  return () => {
    listeners.delete(fn)
  }
}

export function getGroundSignups(): GroundSignupsSnapshot {
  return snapshot
}

/**
 * Mark a sign-up added to the directory, dismissed, or waiting again. True
 * when it was saved where the sign-up lives.
 */
export async function setGroundSignupStatus(id: string, status: GroundSignupStatus): Promise<boolean> {
  const r = await loadRemote()
  if (snapshot.localIds.has(id)) {
    const rows = readLocalGroundSignups().map((row) => {
      const rec = row as Record<string, unknown>
      if (rec?.id !== id) return row
      return { ...rec, status, reviewed_by_name: r.staffName(), reviewed_at: new Date().toISOString() }
    })
    const ok = writeLocalGroundSignups(rows)
    publish()
    return ok
  }
  const saved = await r.mark(id, status)
  if (!saved) return false
  shared = shared.map((row) => (row.id === id ? saved : row))
  publish()
  return true
}

export function __resetGroundSignupsForTests(next?: GroundSignupsRemote): void {
  remote = next ?? null
  remoteLoading = null
  started = false
  shared = []
  sharedSource = 'checking'
  snapshot = { source: 'checking', rows: [], localIds: new Set() }
  listeners.clear()
}
