/**
 * All Time Info store — the rows of the automatic log.
 *
 * Nothing is typed in and no row is saved: every row is built from the trips
 * themselves each time the log is read.
 *
 *   Connected to the live database → every trip there (live, finished, lost,
 *     cancelled and deleted), read only, plus anything still only on this
 *     device.
 *   Not connected → the trips in this browser, plus the trips deleted here
 *     (kept in browser storage so a deleted trip stays in the log).
 */

import {
  buildLogRow,
  LOG_EVENT_KINDS,
  rowTime,
  type LogRow,
  type LogTripExtras,
  type LogTripInput,
} from '@/domain/allTimeInfo'
import { canPersist } from '@/lib/db/client'
import { listFinancials, subscribeFinancials } from '@/lib/financialsStore'
import { getRequest } from '@/lib/requestStore'
import { listTripsStable, subscribeTrips, type TripStoreRow } from '@/lib/tripStore'

const DELETED_KEY = 'onfly.all_time.deleted.v1'
/** Rows saved by the earlier version of this page — read once for trips deleted back then. */
const LEGACY_ROWS_KEY = 'onfly.all_time.rows.v1'
const MAX_DELETED = 1000

type DeletedTrip = { trip: LogTripInput; deleted_at: string }

export type AllTimeStatus = {
  /** Where the rows come from right now. */
  source: 'database' | 'device'
  loading: boolean
  /** The last read of the live database failed; the rows shown are this device's. */
  failed: boolean
  loaded_at: string | null
}

const listeners = new Set<() => void>()
const deleted = new Map<string, DeletedTrip>()
let legacyDeleted: LogRow[] = []

/** Rows for trips read from the database, built once per read. */
let dbRows: Map<string, LogRow> | null = null
let dbTrips: Array<{ trip: TripStoreRow; created_at: string | null; discarded_at: string | null }> = []

let rows: LogRow[] = []
let dirty = true
let status: AllTimeStatus = {
  source: 'device',
  loading: false,
  failed: false,
  loaded_at: null,
}
let wired = false
let loading: Promise<void> | null = null

/* ------------------------------------------------------------------ */
/* Deleted trips kept on this device                                   */
/* ------------------------------------------------------------------ */

const LOG_KINDS = new Set(LOG_EVENT_KINDS)

/** Only what the log reads — a deleted trip's photos and chat are not kept. */
function trimForLog(trip: TripStoreRow): LogTripInput {
  return {
    id: trip.id,
    ref: trip.ref,
    code: trip.code,
    state: trip.state,
    lane: trip.lane,
    client_name: trip.client_name ?? null,
    payload_summary: trip.payload_summary,
    lost_reason: trip.lost_reason,
    request_id: trip.request_id,
    quick: trip.quick ? structuredClone(trip.quick) : null,
    hard_quote: trip.hard_quote
      ? {
          total: trip.hard_quote.total,
          sent_at: trip.hard_quote.sent_at,
          client_decision: trip.hard_quote.client_decision,
          accepted_at: trip.hard_quote.accepted_at,
          options: (trip.hard_quote.options ?? []).map((o) => ({
            label: o.label,
            client_total: o.client_total,
            type_name: o.type_name ?? null,
            operator_name: o.operator_name,
            tail: o.tail ?? null,
          })),
        }
      : null,
    invoice: trip.invoice ? { total: trip.invoice.total } : null,
    offers: trip.offers.map((o) => ({
      state: o.state,
      operator_name: o.operator_name,
      tail: o.tail,
      type_name: o.type_name,
      price_net: o.price_net,
    })),
    events: trip.events
      .filter((e) => LOG_KINDS.has(e.kind))
      .map((e) => ({ at: e.at, actor: e.actor, kind: e.kind, payload: e.payload })),
    eta_chain: trip.eta_chain.map((l) => ({
      type: l.type,
      origin: l.from.icao,
      dest: l.to.icao,
      est_start: l.est_start,
      est_end: l.est_end,
      actual_start: l.actual_start ?? null,
      actual_end: l.actual_end ?? null,
    })),
    legs: trip.legs.map((l) => ({
      type: l.type,
      origin: l.origin,
      dest: l.dest,
      est_start: l.est_start,
      est_end: l.est_end,
      actual_start: l.actual_start,
      actual_end: l.actual_end,
    })),
    passengers: Array.from({ length: trip.passengers?.length ?? 0 }, () => null),
    portal_cargo: trip.portal_cargo ?? null,
    referral: trip.referral ?? null,
  }
}

function loadDeleted(): void {
  if (typeof localStorage === 'undefined') return
  try {
    const raw = localStorage.getItem(DELETED_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed)) {
        for (const item of parsed as DeletedTrip[]) {
          if (item?.trip?.id && typeof item.deleted_at === 'string') {
            deleted.set(item.trip.id, item)
          }
        }
      }
    }
  } catch {
    /* unreadable storage — start empty */
  }
  legacyDeleted = readLegacyDeleted()
}

function saveDeleted(): void {
  if (typeof localStorage === 'undefined') return
  try {
    const list = [...deleted.values()]
      .sort((a, b) => b.deleted_at.localeCompare(a.deleted_at))
      .slice(0, MAX_DELETED)
    localStorage.setItem(DELETED_KEY, JSON.stringify(list))
  } catch {
    /* storage full — the row stays for this session */
  }
}

/** Trips deleted while the earlier All Time Info page was in use, as it saved them. */
function readLegacyDeleted(): LogRow[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(LEGACY_ROWS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: LogRow[] = []
    for (const item of parsed as Array<Record<string, unknown>>) {
      const id = typeof item?.trip_id === 'string' ? item.trip_id : ''
      if (!id || item.discarded !== 'yes') continue
      const text = (k: string) => (typeof item[k] === 'string' ? (item[k] as string) : '')
      const base = buildLogRow(
        {
          id,
          code: text('trip_code'),
          state: 'draft',
          lane: text('lane'),
          client_name: text('client_name'),
          events: [],
        },
        {
          created_at: text('request_logged_at') || null,
          discarded_at: text('discarded_at') || text('logged_at') || null,
        },
      )
      const num = (k: string) => {
        const n = Number(text(k))
        return text(k) && Number.isFinite(n) && n > 0 ? n : null
      }
      out.push({
        ...base,
        operator: text('operator_name'),
        tail: text('tail'),
        aircraft_type: text('aircraft_type'),
        booked_at: text('booked_at'),
        quote_sent_at: text('quote_sent_at'),
        airborne_at: text('wheels_up_at'),
        landed_at: text('wheels_down_at'),
        delivered_at: text('delivered_at'),
        client_price: num('client_price'),
        operator_cost: num('vendor_cost'),
        margin:
          num('client_price') != null && num('vendor_cost') != null
            ? Math.round((num('client_price')! - num('vendor_cost')!) * 100) / 100
            : null,
        referral: text('referral_name'),
      })
    }
    return out
  } catch {
    return []
  }
}

/* ------------------------------------------------------------------ */
/* Building the rows                                                   */
/* ------------------------------------------------------------------ */

function financialFor(tripId: string): LogTripExtras['financial'] {
  const id = `trip-${tripId}`
  const fin = listFinancials().find((f) => f.id === id || f.id === tripId)
  if (!fin) return null
  return {
    client_price: fin.client_invoiced_amount,
    operator_cost: fin.vendor_amount,
    referral_name: fin.referral_name,
  }
}

function extrasFor(
  trip: LogTripInput,
  base?: { created_at?: string | null; discarded_at?: string | null },
): LogTripExtras {
  const request = trip.request_id ? getRequest(trip.request_id) : undefined
  return {
    created_at: base?.created_at ?? null,
    discarded_at: base?.discarded_at ?? null,
    request: request ? { source: request.source, created_at: request.created_at } : null,
    financial: financialFor(trip.id),
  }
}

function rebuildDbRows(): void {
  if (!dbRows) return
  const next = new Map<string, LogRow>()
  for (const item of dbTrips) {
    next.set(
      item.trip.id,
      buildLogRow(item.trip, extrasFor(item.trip, item)),
    )
  }
  dbRows = next
}

function compute(): LogRow[] {
  const byId = new Map<string, LogRow>()

  if (dbRows) for (const [id, row] of dbRows) byId.set(id, row)

  // A trip open on this device is fresher than the copy read from the database.
  const created = new Map(dbTrips.map((t) => [t.trip.id, t.created_at]))
  for (const trip of listTripsStable()) {
    byId.set(trip.id, buildLogRow(trip, extrasFor(trip, { created_at: created.get(trip.id) ?? null })))
  }

  // Deleted here: the row stays, marked Deleted, even before (or without) the database.
  for (const item of deleted.values()) {
    const fromDb = byId.get(item.trip.id)
    if (fromDb?.outcome === 'deleted') continue
    byId.set(
      item.trip.id,
      buildLogRow(item.trip, extrasFor(item.trip, {
        created_at: created.get(item.trip.id) ?? null,
        discarded_at: item.deleted_at,
      })),
    )
  }
  for (const row of legacyDeleted) {
    if (!byId.has(row.trip_id)) byId.set(row.trip_id, row)
  }

  return [...byId.values()].sort((a, b) => rowTime(b).localeCompare(rowTime(a)))
}

function markDirty(): void {
  dirty = true
  for (const l of listeners) l()
}

function setStatus(patch: Partial<AllTimeStatus>): void {
  status = { ...status, ...patch }
}

/** Rebuild the rows whenever a trip or a money line changes. */
function wire(): void {
  if (wired) return
  wired = true
  subscribeTrips(markDirty)
  subscribeFinancials(() => {
    rebuildDbRows()
    markDirty()
  })
}

/* ------------------------------------------------------------------ */
/* Public                                                              */
/* ------------------------------------------------------------------ */

/** Every row of the log, newest first. Stable until something changes. */
export function listAllTimeRows(): LogRow[] {
  wire()
  if (dirty) {
    rows = compute()
    dirty = false
  }
  return rows
}

export function getAllTimeStatus(): AllTimeStatus {
  return status
}

export function subscribeAllTime(fn: () => void): () => void {
  wire()
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/**
 * Read every trip from the live database (read only). Safe to call again to
 * refresh. Does nothing when not connected — the device's trips are the log.
 */
export function refreshAllTime(): Promise<void> {
  if (!canPersist()) {
    setStatus({ source: 'device', loading: false, failed: false })
    markDirty()
    return Promise.resolve()
  }
  if (loading) return loading
  setStatus({ loading: true })
  markDirty()
  loading = (async () => {
    try {
      const { loadTripsForLog } = await import('@/lib/db/hydrateTrips')
      const loaded = await loadTripsForLog(LOG_EVENT_KINDS)
      if (loaded) {
        dbTrips = loaded
        dbRows = new Map()
        rebuildDbRows()
        setStatus({
          source: 'database',
          loading: false,
          failed: false,
          loaded_at: new Date().toISOString(),
        })
      } else {
        setStatus({ loading: false, failed: true })
      }
    } catch (e) {
      console.warn('[all time info] could not read trips', e)
      setStatus({ loading: false, failed: true })
    } finally {
      loading = null
      markDirty()
    }
  })()
  return loading
}

/**
 * Keep a deleted trip in the log. Called by the trip store just before a trip
 * is removed from the desk.
 */
export function recordTripDiscarded(trip: TripStoreRow, atIso?: string): void {
  deleted.set(trip.id, {
    trip: trimForLog(trip),
    deleted_at: atIso ?? new Date().toISOString(),
  })
  saveDeleted()
  markDirty()
}

/**
 * Kept for the app shell, which calls this at start. The log no longer keeps
 * its own copy of the trips to keep in step, so there is nothing to start.
 */
export function ensureAllTimeSync(): () => void {
  return () => {}
}

export function __resetAllTimeForTests(): void {
  deleted.clear()
  legacyDeleted = []
  dbRows = null
  dbTrips = []
  dirty = true
  status = { source: 'device', loading: false, failed: false, loaded_at: null }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(DELETED_KEY)
    } catch {
      /* ignore */
    }
  }
}

loadDeleted()
