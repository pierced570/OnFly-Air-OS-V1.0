/**
 * Freight-lead store — what staff add to each lane on the sales list: owner,
 * next step, due day, status and notes.
 *
 * Same arrangement as the people leads: this browser's storage is the working
 * copy, with a best-effort copy in the database so the team sees the same
 * list. The lanes themselves come from the pack and are never written here,
 * so a new import cannot overwrite anything typed on the screen.
 *
 * When both copies exist the row edited last wins, lane by lane; an empty or
 * unreachable database never clears local work.
 */

import {
  cleanDueDate,
  emptyTracking,
  isFreightLeadStatus,
  mergeTracking,
  normalizeTracking,
  type FreightLeadStatus,
  type FreightLeadTracking,
  type FreightTrackingMap,
} from '@/domain/freightLeads'
import { getSession } from '@/lib/staffStore'

const STORAGE_KEY = 'onfly.freightLeads.v1'

/** off = no database configured; local = configured but not reachable yet; synced = both copies agree. */
export type FreightLeadSync = 'off' | 'local' | 'synced'

const listeners = new Set<() => void>()

function readLocal(): FreightTrackingMap {
  const out: FreightTrackingMap = {}
  try {
    if (typeof localStorage === 'undefined') return out
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return out
    const parsed = JSON.parse(raw) as unknown
    const rows = Array.isArray(parsed) ? parsed : Object.values((parsed ?? {}) as Record<string, unknown>)
    for (const r of rows) {
      const row = normalizeTracking(r)
      if (row) out[row.laneKey] = row
    }
  } catch {
    /* unreadable — start clean, nothing is lost that we could have read */
  }
  return out
}

function writeLocal(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(tracking))
  } catch {
    /* storage full or blocked — the in-memory copy still works this session */
  }
}

let tracking: FreightTrackingMap = readLocal()
let sync: FreightLeadSync = 'off'
let version = 0

function emit(): void {
  version++
  for (const l of listeners) l()
}

export function subscribeFreightLeads(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function freightLeadsVersion(): number {
  return version
}

/** Stable between changes — safe for useSyncExternalStore. */
export function getFreightTracking(): FreightTrackingMap {
  return tracking
}

export function freightLeadSync(): FreightLeadSync {
  return sync
}

export type FreightLeadPatch = {
  ownerId?: string
  ownerName?: string
  nextStep?: string
  dueDate?: string
  status?: FreightLeadStatus
  notes?: string
}

async function push(row: FreightLeadTracking): Promise<void> {
  try {
    const m = await import('@/lib/db/freightLeadsDb')
    const ok = await m.persistFreightLeadTracking(row)
    if (!ok && sync === 'synced') {
      sync = 'local'
      emit()
    }
  } catch {
    /* best effort */
  }
}

/** Save what a person changed on one lane. Stamps who and when. */
export function saveFreightLead(laneKey: string, patch: FreightLeadPatch): FreightLeadTracking {
  const prev = tracking[laneKey] ?? emptyTracking(laneKey)
  const next: FreightLeadTracking = {
    ...prev,
    ...(patch.ownerId !== undefined ? { ownerId: patch.ownerId } : {}),
    ...(patch.ownerName !== undefined ? { ownerName: patch.ownerName.trim() } : {}),
    ...(patch.nextStep !== undefined ? { nextStep: patch.nextStep.trim() } : {}),
    ...(patch.dueDate !== undefined ? { dueDate: cleanDueDate(patch.dueDate) } : {}),
    ...(patch.status !== undefined && isFreightLeadStatus(patch.status) ? { status: patch.status } : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes.trim() } : {}),
    updatedAt: new Date().toISOString(),
    updatedBy: getSession()?.name ?? 'Dispatch',
  }
  tracking = { ...tracking, [laneKey]: next }
  writeLocal()
  emit()
  // Only send once the database has answered — before that the next sync sends it.
  if (sync === 'synced') void push(next)
  return next
}

let syncing: Promise<FreightLeadSync> | null = null

/**
 * Pull the team's copy and merge it with this browser's. Called when the
 * sales list opens. Safe to call again; calls made while one is running share it.
 */
export function syncFreightLeads(): Promise<FreightLeadSync> {
  if (syncing) return syncing
  syncing = (async () => {
    try {
      const m = await import('@/lib/db/freightLeadsDb')
      const remote = await m.fetchFreightLeadTracking()
      if (remote == null) {
        const { canPersist } = await import('@/lib/db/client')
        sync = canPersist() ? 'local' : 'off'
        emit()
        return sync
      }
      const { merged, toPush } = mergeTracking(tracking, remote)
      tracking = merged
      writeLocal()
      sync = 'synced'
      emit()
      for (const row of toPush) await push(row)
      return sync
    } catch {
      sync = 'local'
      emit()
      return sync
    } finally {
      syncing = null
    }
  })()
  return syncing
}

export function __resetFreightLeadsForTests(): void {
  tracking = {}
  sync = 'off'
  syncing = null
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* ignore */
  }
  emit()
}
