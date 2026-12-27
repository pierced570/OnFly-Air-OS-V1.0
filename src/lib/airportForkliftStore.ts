/**
 * Forklifts by airport — the starter list plus what the desk adds or corrects.
 *
 * The starter list ships as a fixture pack and is loaded only when a staff
 * screen asks for it. What a dispatcher types is kept in this browser and
 * copied to the database the same best-effort way FBO edits are, so a refresh
 * of the list never overwrites it. Internal only.
 */

import {
  applyForkliftEdit,
  forkliftsForAirport,
  normalizeForklift,
  normalizeStaffForklift,
  type AirportForklift,
  type AirportForkliftPack,
  type AirportForkliftView,
  type StaffForklift,
} from '@/domain/airportForklifts'
import { lookupAirport } from '@/domain/airports'
import { listFbos, subscribeFbos } from '@/lib/fboStore'
import { getSession } from '@/lib/staffStore'

const KEY = 'onfly.airportForklifts.v1'

const listeners = new Set<() => void>()
let pack: AirportForklift[] = []
let packState: 'idle' | 'loading' | 'ready' | 'failed' = 'idle'
let packPromise: Promise<void> | null = null
let staff: StaffForklift[] = loadLocal()
let revision = 0
let remoteState: 'idle' | 'asked' | 'off' = 'idle'

function loadLocal(): StaffForklift[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const raw = localStorage.getItem(KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.map(normalizeStaffForklift).filter((r): r is StaffForklift => r != null)
  } catch {
    return []
  }
}

function persistLocal(): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(KEY, JSON.stringify(staff))
  } catch {
    /* ignore quota */
  }
}

function emit(): void {
  revision++
  for (const l of listeners) l()
}

let fboHooked = false
export function subscribeAirportForklifts(fn: () => void): () => void {
  if (!fboHooked) {
    fboHooked = true
    // FBO directory rows flagged with a forklift show up here too.
    subscribeFbos(() => emit())
  }
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/** Changes whenever the list, a staff row or the FBO directory changes. */
export function getAirportForkliftRevision(): number {
  return revision
}

export function airportForkliftPackState(): typeof packState {
  return packState
}

/** Load the starter list (once) and pick up rows other dispatchers saved. */
export function loadAirportForklifts(): Promise<void> {
  if (packPromise) return packPromise
  packState = 'loading'
  packPromise = import('@/fixtures/airport_forklifts.json')
    .then((m) => {
      const data = (m.default ?? m) as unknown as AirportForkliftPack
      pack = (data.rows ?? [])
        .map(normalizeForklift)
        .filter((r): r is AirportForklift => r != null)
      packState = 'ready'
      emit()
    })
    .catch(() => {
      packState = 'failed'
      emit()
    })
  void pullFromDb()
  return packPromise
}

/** Airport code as the list files it: ICAO when the catalogue knows the airport. */
export function forkliftAirportCode(code: string): string {
  const c = String(code ?? '').trim().toUpperCase()
  if (!c) return ''
  return lookupAirport(c)?.icao ?? c
}

/** Who has (or may have) a forklift at one airport — called first. */
export function listForkliftsAt(code: string): AirportForkliftView[] {
  const icao = forkliftAirportCode(code)
  if (!icao) return []
  return forkliftsForAirport({ icao, pack, staff, fbos: listFbos() })
}

function who(): string {
  return getSession()?.name ?? 'Dispatch'
}

function upsertStaff(row: StaffForklift): void {
  staff = [...staff.filter((s) => s.id !== row.id), row]
  persistLocal()
  emit()
  void pushToDb(row)
}

/** Correct a row that is already on the list (starter, staff or FBO-directory row). */
export function saveForklift(
  current: AirportForklift,
  patch: Partial<Omit<AirportForklift, 'id' | 'icao'>>,
): StaffForklift {
  const base = normalizeForklift(current)
  if (!base) throw new Error('Forklift row needs an airport and a name')
  const next = applyForkliftEdit(base, patch, { by: who(), nowIso: new Date().toISOString() })
  upsertStaff(next)
  return next
}

/** Add someone new at an airport. */
export function addForklift(
  code: string,
  fields: Partial<Omit<AirportForklift, 'id' | 'icao'>> & { name: string },
): StaffForklift {
  const icao = forkliftAirportCode(code)
  const name = fields.name.trim()
  if (!icao) throw new Error('Pick an airport first')
  if (!name) throw new Error('Who has the forklift? Add a name')
  const id =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? `s:${crypto.randomUUID()}`
      : `s:${Date.now()}-${Math.round(Math.random() * 1e6)}`
  const blank = normalizeForklift({ id, icao, name })!
  const next = applyForkliftEdit(blank, { ...fields, name }, { by: who(), nowIso: new Date().toISOString() })
  upsertStaff(next)
  return next
}

/** Take a row off the airport (wrong or closed). Kept as hidden, never deleted. */
export function removeForklift(row: AirportForklift): void {
  const base = normalizeForklift(row)
  if (!base) return
  upsertStaff({ ...base, updatedAt: new Date().toISOString(), updatedBy: who(), removed: true })
}

// ---------------------------------------------------------------------------
// Database copy — best effort, the way FBO edits sync
// ---------------------------------------------------------------------------

async function pushToDb(row: StaffForklift): Promise<void> {
  if (remoteState === 'off') return
  try {
    const { canPersist, db, safeQuery } = await import('@/lib/db/client')
    if (!canPersist()) return
    await safeQuery('airport_forklifts.upsert', () =>
      db()
        .from('airport_forklifts')
        .upsert({
          id: row.id,
          icao: row.icao,
          name: row.name,
          phone: row.phone || null,
          contact: row.contact || null,
          status: row.status,
          said: row.said || null,
          found: row.found || null,
          fee: row.fee || null,
          hours: row.hours || null,
          capacity_lb: row.capacityLb,
          fork_length_in: row.forkLengthIn,
          after_hours_operator: row.afterHoursOperator || null,
          confirmed_by: row.confirmedBy || null,
          confirmed_on: row.confirmedOn || null,
          source: row.source || null,
          removed: row.removed === true,
          updated_by: row.updatedBy || null,
          updated_at: row.updatedAt || new Date().toISOString(),
        })
        .select('id'),
    )
  } catch {
    /* local copy stands */
  }
}

async function pullFromDb(): Promise<void> {
  if (remoteState !== 'idle') return
  remoteState = 'asked'
  try {
    const { canPersist, db, safeQuery } = await import('@/lib/db/client')
    if (!canPersist()) return
    const rows = await safeQuery<Array<Record<string, unknown>>>('airport_forklifts', () =>
      db().from('airport_forklifts').select('*'),
    )
    if (!rows) {
      // Table not there yet (or no access) — stop asking for this session.
      remoteState = 'off'
      return
    }
    const byId = new Map(staff.map((s) => [s.id, s]))
    let changed = false
    for (const r of rows) {
      const remote = normalizeStaffForklift({
        id: r.id,
        icao: r.icao,
        name: r.name,
        phone: r.phone,
        contact: r.contact,
        status: r.status,
        said: r.said,
        found: r.found,
        fee: r.fee,
        hours: r.hours,
        capacityLb: r.capacity_lb,
        forkLengthIn: r.fork_length_in,
        afterHoursOperator: r.after_hours_operator,
        confirmedBy: r.confirmed_by,
        confirmedOn: r.confirmed_on,
        source: r.source,
        removed: r.removed === true,
        updatedBy: r.updated_by,
        updatedAt: typeof r.updated_at === 'string' ? r.updated_at : '',
      })
      if (!remote) continue
      const local = byId.get(remote.id)
      // Newest edit wins; a local edit made since the last sync is kept.
      if (!local || Date.parse(remote.updatedAt || '') > Date.parse(local.updatedAt || '')) {
        byId.set(remote.id, remote)
        changed = true
      }
    }
    if (changed) {
      staff = [...byId.values()]
      persistLocal()
      emit()
    }
  } catch {
    /* local copy stands */
  }
}

export function __resetAirportForkliftsForTests(rows: AirportForklift[] = []): void {
  pack = rows
  packState = 'ready'
  packPromise = Promise.resolve()
  staff = []
  remoteState = 'off'
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(KEY)
  } catch {
    /* ignore */
  }
  emit()
}
