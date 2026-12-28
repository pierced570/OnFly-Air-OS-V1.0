/**
 * The new client sign-ups staff see on the Clients page.
 *
 * Where they come from:
 *   - the shared table (database update 0062), once a dispatcher is signed in
 *     with a code: only staff can read it;
 *   - this browser, for sign-ups sent on a build with no database (a
 *     developer's machine).
 *
 * Nothing here contacts a client.
 */

import {
  normalizeClientSignupRow,
  sortClientSignups,
  type ClientSignup,
  type ClientSignupStatus,
} from '@/domain/clientForm'
import { readLocalClientSignups, writeLocalClientSignups } from '@/lib/clientSignupLocal'
import { canPersist } from '@/lib/db/client'

export type ClientSignupsSource =
  /** Still finding out. */
  | 'checking'
  /** Read from the shared list. */
  | 'database'
  /** No database on this build: only sign-ups kept in this browser. */
  | 'browser'
  /** There is a shared list, but nobody is signed in with a code on this device. */
  | 'signed_out'
  /** Signed in, but the shared list could not be read. */
  | 'not_ready'

export type ClientSignupsSnapshot = {
  source: ClientSignupsSource
  rows: ClientSignup[]
  /** Ids of the sign-ups that live in this browser only. */
  localIds: ReadonlySet<string>
}

/** The outside world, so tests can stand in for the sign-in and the database. */
export type ClientSignupsRemote = {
  canPersist(): boolean
  authState(): 'checking' | 'off' | 'signed_out' | 'signed_in'
  onAuthChange(fn: () => void): () => void
  pull(): Promise<ClientSignup[] | null>
  mark(id: string, status: ClientSignupStatus, clientId: string | null): Promise<ClientSignup | null>
  staffName(): string
}

let snapshot: ClientSignupsSnapshot = { source: 'checking', rows: [], localIds: new Set() }
const listeners = new Set<() => void>()
let remote: ClientSignupsRemote | null = null
let remoteLoading: Promise<ClientSignupsRemote> | null = null
let started = false
let shared: ClientSignup[] = []
let sharedSource: ClientSignupsSource = 'checking'

function publish(): void {
  const local: ClientSignup[] = []
  for (const row of readLocalClientSignups()) {
    const signup = normalizeClientSignupRow(row)
    if (signup) local.push(signup)
  }
  const localIds = new Set(local.map((r) => r.id))
  snapshot = {
    source: sharedSource,
    rows: sortClientSignups([...shared.filter((r) => !localIds.has(r.id)), ...local]),
    localIds,
  }
  for (const l of listeners) l()
}

async function loadRemote(): Promise<ClientSignupsRemote> {
  if (remote) return remote
  if (!remoteLoading) {
    remoteLoading = Promise.all([
      import('@/lib/staffAuth'),
      import('@/lib/db/clientSignupDb'),
      import('@/lib/staffStore'),
    ]).then(([auth, db, staff]) => {
      const live: ClientSignupsRemote = {
        canPersist,
        authState() {
          const snap = auth.getStaffAuth()
          if (snap.state === 'off') return 'off'
          if (!snap.ready) return 'checking'
          return snap.state
        },
        onAuthChange: (fn) => auth.subscribeStaffAuth(fn),
        pull: db.fetchClientSignups,
        mark: db.markClientSignup,
        staffName: () => staff.getSession()?.name ?? '',
      }
      remote ??= live
      return remote
    })
  }
  return remoteLoading
}

/** Read the sign-ups again. Safe to call often. */
export async function refreshClientSignups(): Promise<void> {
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
  shared = rows ?? []
  sharedSource = rows ? 'database' : 'not_ready'
  publish()
}

/** Begin keeping the list fresh: on load, on sign-in, and when the tab comes back. */
export function startClientSignups(): void {
  if (started) return
  if (!remote && typeof window === 'undefined') return
  started = true
  void loadRemote().then((r) => {
    r.onAuthChange(() => void refreshClientSignups())
    void refreshClientSignups()
  })
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && listeners.size > 0) void refreshClientSignups()
    })
  }
}

export function subscribeClientSignups(fn: () => void): () => void {
  listeners.add(fn)
  startClientSignups()
  return () => {
    listeners.delete(fn)
  }
}

export function getClientSignups(): ClientSignupsSnapshot {
  return snapshot
}

/**
 * Mark a sign-up added to a client, dismissed, or waiting again. True when it
 * was saved where the sign-up lives.
 */
export async function setClientSignupStatus(
  id: string,
  status: ClientSignupStatus,
  clientId: string | null,
): Promise<boolean> {
  const r = await loadRemote()
  if (snapshot.localIds.has(id)) {
    const rows = readLocalClientSignups().map((row) => {
      const rec = row as Record<string, unknown>
      if (rec?.id !== id) return row
      return {
        ...rec,
        status,
        client_id: clientId,
        reviewed_by_name: r.staffName(),
        reviewed_at: new Date().toISOString(),
      }
    })
    const ok = writeLocalClientSignups(rows)
    publish()
    return ok
  }
  const saved = await r.mark(id, status, clientId)
  if (!saved) return false
  shared = shared.map((row) => (row.id === id ? saved : row))
  publish()
  return true
}

export function __resetClientSignupsForTests(next?: ClientSignupsRemote): void {
  remote = next ?? null
  remoteLoading = null
  started = false
  shared = []
  sharedSource = 'checking'
  snapshot = { source: 'checking', rows: [], localIds: new Set() }
  listeners.clear()
}
