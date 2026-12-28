/**
 * The operator forms staff see in Operator records.
 *
 * Where they come from:
 *   - the shared table (database update 0059), once a dispatcher is signed in
 *     with a code: only staff can read it;
 *   - this browser, for forms sent on a build with no database (a developer's
 *     machine). Those are marked so nobody mistakes them for the shared list.
 *
 * Nothing here approves an operator, and nothing here calls, texts or emails
 * anyone.
 */

import {
  normalizeOperatorFormRow,
  sortOperatorForms,
  type OperatorFormFile,
  type OperatorFormStatus,
  type OperatorFormSubmission,
} from '@/domain/operatorForm'
import { canPersist } from '@/lib/db/client'
import { readLocalForms, writeLocalForms } from '@/lib/operatorFormSend'

export type OperatorFormsSource =
  /** Still finding out. */
  | 'checking'
  /** Read from the shared list. */
  | 'database'
  /** No database on this build: only forms kept in this browser. */
  | 'browser'
  /** There is a shared list, but nobody is signed in with a code on this device. */
  | 'signed_out'
  /** Signed in, but the shared list could not be read (database update 0059 not run yet, or no network). */
  | 'not_ready'

export type OperatorFormsSnapshot = {
  source: OperatorFormsSource
  forms: OperatorFormSubmission[]
  /** Ids of the forms that live in this browser only. */
  localIds: ReadonlySet<string>
}

/** The outside world, so tests can stand in for the sign-in and the database. */
export type OperatorFormsRemote = {
  canPersist(): boolean
  authState(): 'checking' | 'off' | 'signed_out' | 'signed_in'
  onAuthChange(fn: () => void): () => void
  pull(): Promise<OperatorFormSubmission[] | null>
  mark(id: string, status: OperatorFormStatus, operatorId: string | null): Promise<OperatorFormSubmission | null>
  fileUrl(path: string): Promise<string | null>
  staffName(): string
}

let snapshot: OperatorFormsSnapshot = { source: 'checking', forms: [], localIds: new Set() }
const listeners = new Set<() => void>()
let remote: OperatorFormsRemote | null = null
let remoteLoading: Promise<OperatorFormsRemote> | null = null
let started = false
let shared: OperatorFormSubmission[] = []
let sharedSource: OperatorFormsSource = 'checking'

function localForms(): OperatorFormSubmission[] {
  const out: OperatorFormSubmission[] = []
  for (const row of readLocalForms()) {
    const form = normalizeOperatorFormRow(row)
    if (form) out.push(form)
  }
  return out
}

function publish(): void {
  const local = localForms()
  const localIds = new Set(local.map((f) => f.id))
  snapshot = {
    source: sharedSource,
    forms: sortOperatorForms([...shared.filter((f) => !localIds.has(f.id)), ...local]),
    localIds,
  }
  for (const l of listeners) l()
}

async function loadRemote(): Promise<OperatorFormsRemote> {
  if (remote) return remote
  if (!remoteLoading) {
    remoteLoading = Promise.all([
      import('@/lib/staffAuth'),
      import('@/lib/db/operatorFormDb'),
      import('@/lib/staffStore'),
    ]).then(([auth, db, staff]) => {
      const live: OperatorFormsRemote = {
        canPersist,
        authState() {
          const snap = auth.getStaffAuth()
          if (snap.state === 'off') return 'off'
          if (!snap.ready) return 'checking'
          return snap.state
        },
        onAuthChange: (fn) => auth.subscribeStaffAuth(fn),
        pull: db.fetchOperatorForms,
        mark: db.markOperatorForm,
        fileUrl: db.operatorFormFileUrl,
        staffName: () => staff.getSession()?.name ?? '',
      }
      remote ??= live
      return remote
    })
  }
  return remoteLoading
}

/** Read the forms again. Safe to call often. */
export async function refreshOperatorForms(): Promise<void> {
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
export function startOperatorForms(): void {
  if (started) return
  if (!remote && typeof window === 'undefined') return
  started = true
  void loadRemote().then((r) => {
    r.onAuthChange(() => void refreshOperatorForms())
    void refreshOperatorForms()
  })
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && listeners.size > 0) void refreshOperatorForms()
    })
  }
}

export function subscribeOperatorForms(fn: () => void): () => void {
  listeners.add(fn)
  startOperatorForms()
  return () => {
    listeners.delete(fn)
  }
}

export function getOperatorForms(): OperatorFormsSnapshot {
  return snapshot
}

/**
 * Mark a form filed on an operator, or dismissed, or pending again. True when
 * it was saved where the form lives.
 */
export async function setOperatorFormStatus(
  id: string,
  status: OperatorFormStatus,
  operatorId: string | null,
): Promise<boolean> {
  const r = await loadRemote()
  if (snapshot.localIds.has(id)) {
    const rows = readLocalForms().map((row) => {
      const rec = row as Record<string, unknown>
      if (rec?.id !== id) return row
      return {
        ...rec,
        status,
        operator_id: operatorId,
        reviewed_by_name: r.staffName(),
        reviewed_at: new Date().toISOString(),
      }
    })
    const ok = writeLocalForms(rows)
    publish()
    return ok
  }
  const saved = await r.mark(id, status, operatorId)
  if (!saved) return false
  shared = shared.map((f) => (f.id === id ? saved : f))
  publish()
  return true
}

/**
 * A link that opens one file of a form. For a form in the shared list it is a
 * short-lived link from the database; for a form kept in this browser it is
 * made from the copy held here. Null when the file is not there.
 */
export async function openOperatorFormFile(file: OperatorFormFile): Promise<string | null> {
  if (file.dataUrl) {
    try {
      const blob = await (await fetch(file.dataUrl)).blob()
      // The type is one of the few the form takes (checked when the row was read).
      return URL.createObjectURL(new Blob([blob], { type: file.type }))
    } catch {
      return null
    }
  }
  if (!file.arrived) return null
  const r = await loadRemote()
  return r.fileUrl(file.path)
}

export function __resetOperatorFormsForTests(next?: OperatorFormsRemote): void {
  remote = next ?? null
  remoteLoading = null
  started = false
  shared = []
  sharedSource = 'checking'
  snapshot = { source: 'checking', forms: [], localIds: new Set() }
  listeners.clear()
}
