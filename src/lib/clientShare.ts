/**
 * Keeps the client list the same on every computer, and in the client portal.
 *
 * The list lives in the database, which only answers a dispatcher who signed
 * in with a code. So:
 *   - a change made while signed in is saved right away;
 *   - a change made while signed out is remembered as unsaved, and saved the
 *     moment someone signs in on this computer;
 *   - the first time a computer signs in, clients it had been keeping to
 *     itself are added to the shared list (rules: src/domain/clientShare.ts).
 *
 * Nothing here deletes a client.
 */

import { useSyncExternalStore } from 'react'
import { planClientShare, type SharableClient } from '@/domain/clientShare'
import {
  clientListIsShared,
  ensureClientsDirectorySeeded,
  getClient,
  listClients,
  markClientListShared,
  rememberRenamedClients,
  replaceClientsFromDb,
  type ClientProfile,
} from '@/lib/clientStore'
import { canPersist } from '@/lib/db/client'
import { hasStaffSession } from '@/lib/db/staffSession'

export type ClientSharing = {
  /** Clients changed on this computer that are not on the shared list yet. */
  unsaved: number
  busy: boolean
  /** The last try did not go through while signed in. */
  failed: boolean
}

const UNSAVED_KEY = 'onfly.clients.unsaved.v1'

const unsaved = new Set<string>(readUnsaved())
const listeners = new Set<() => void>()
let snapshot: ClientSharing = { unsaved: unsaved.size, busy: false, failed: false }

function readUnsaved(): string[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = JSON.parse(localStorage.getItem(UNSAVED_KEY) ?? '[]') as unknown
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function publish(patch: Partial<ClientSharing> = {}): void {
  snapshot = { ...snapshot, ...patch, unsaved: unsaved.size }
  for (const l of listeners) l()
}

function setUnsaved(id: string, on: boolean): void {
  if (unsaved.has(id) === on) return
  if (on) unsaved.add(id)
  else unsaved.delete(id)
  try {
    localStorage.setItem(UNSAVED_KEY, JSON.stringify([...unsaved]))
  } catch {
    /* private mode */
  }
  publish()
}

export function getClientSharing(): ClientSharing {
  return snapshot
}

export function subscribeClientSharing(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function useClientSharing(): ClientSharing {
  return useSyncExternalStore(subscribeClientSharing, getClientSharing, getClientSharing)
}

/** Clients being written now. True = changed again since that write began. */
const writing = new Map<string, boolean>()

/**
 * Save one client after a change. Several quick changes to the same client
 * (add a contact, then its phone) go out one after another, never on top of
 * each other.
 */
export async function saveClient(id: string): Promise<void> {
  if (!canPersist()) return
  setUnsaved(id, true)
  if (writing.has(id)) {
    writing.set(id, true)
    return
  }
  writing.set(id, false)
  try {
    if (!(await hasStaffSession())) return
    const { persistClient } = await import('@/lib/db/persist')
    for (;;) {
      writing.set(id, false)
      const row = getClient(id)
      if (!row) return
      const saved = await persistClient(row)
      if (writing.get(id)) continue
      if (saved) setUnsaved(id, false)
      publish({ failed: !saved })
      return
    }
  } finally {
    writing.delete(id)
  }
}

/**
 * Load the shared list at page load. 0 when nobody is signed in with a code,
 * or when this computer still has clients of its own to add first.
 */
export async function loadSharedClients(): Promise<number> {
  if (!canPersist() || !clientListIsShared() || unsaved.size) return 0
  if (!(await hasStaffSession())) return clientListIsShared() ? listClients().length : 0
  const { fetchSharedClients } = await import('@/lib/db/clientsDb')
  const rows = await fetchSharedClients()
  if (rows?.length) replaceClientsFromDb(rows)
  return listClients().length
}

let running: Promise<boolean> | null = null

/** Save what this computer has kept to itself, then load the shared list. */
export function shareClients(): Promise<boolean> {
  running ??= run().finally(() => {
    running = null
  })
  return running
}

async function run(): Promise<boolean> {
  if (!canPersist() || !(await hasStaffSession())) return false
  publish({ busy: true })
  try {
    const [{ fetchSharedClients, pointTripsAtClient }, { persistClient }, seed] = await Promise.all([
      import('@/lib/db/clientsDb'),
      import('@/lib/db/persist'),
      import('@/lib/clientExportSeed'),
    ])
    const shared = await fetchSharedClients()
    if (!shared) {
      publish({ failed: true })
      return false
    }

    const firstTime = !clientListIsShared()
    if (firstTime && !shared.length) {
      // Nobody has shared a list yet: start from the one the app ships with.
      await seed.ensureClientsExportHydrated()
      await ensureClientsDirectorySeeded()
      await seed.ensureClientsExportHydrated()
    }

    const plan = planClientShare<ClientProfile>({
      local: listClients(),
      shared,
      stock: firstTime ? (seed.stockClients() as SharableClient[]) : [],
      unsaved,
      firstTime,
    })

    const stuck: ClientProfile[] = []
    for (const row of plan.save) if (!(await persistClient(row))) stuck.push(row)

    const now = (await fetchSharedClients()) ?? shared
    for (const { from, to } of plan.renamed) {
      const dbId = now.find((c) => c.id === to)?.supabase_id
      if (dbId) await pointTripsAtClient(from, dbId)
    }

    // A client that would not save stays on this computer, still marked.
    const stuckIds = new Set(stuck.map((c) => c.id))
    if (now.length || stuck.length) {
      replaceClientsFromDb([...now.filter((c) => !stuckIds.has(c.id)), ...stuck])
    }
    rememberRenamedClients(plan.renamed)
    for (const id of [...unsaved]) if (!stuckIds.has(id) && !writing.has(id)) setUnsaved(id, false)
    for (const id of stuckIds) setUnsaved(id, true)
    if (!stuck.length) markClientListShared()
    publish({ failed: stuck.length > 0 })
    return !stuck.length
  } catch (e) {
    console.warn('[clients] could not share the client list', e)
    publish({ failed: true })
    return false
  } finally {
    publish({ busy: false })
  }
}

let started = false

/** From the desk: share and reload the list whenever someone is signed in with a code. */
export function startClientSharing(): void {
  if (started || !canPersist() || typeof window === 'undefined') return
  started = true
  void import('@/lib/staffAuth').then((auth) => {
    let was = ''
    const check = () => {
      const snap = auth.getStaffAuth()
      const now = snap.ready && snap.state === 'signed_in' ? (snap.staff?.id ?? '') : ''
      if (now && now !== was) void shareClients()
      was = now
    }
    auth.subscribeStaffAuth(check)
    check()
  })
}
