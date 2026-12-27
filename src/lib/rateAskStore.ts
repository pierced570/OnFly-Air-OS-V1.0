/**
 * Rate ask records — the stated terms and the operator's answer for each trip
 * offer that carries a fixed rate.
 *
 * The trip offer itself stays in the trip store. This store holds only what a
 * rate ask adds, keyed by offer id, so the trip hydrate loop cannot drop it.
 * It lives in memory + localStorage, and in the nullable `ask_*` columns on
 * `offers` when Supabase is configured (migration 0047).
 */

import type {
  RateAskAnswer,
  RateAskChannel,
  RateAskRecord,
} from '@/domain/rateAsk'
import { canPersist, db, safeQuery } from '@/lib/db/client'

const KEY = 'onfly.rateasks.v1'

const records = new Map<string, RateAskRecord>()
const listeners = new Set<() => void>()
let version = 0
let loaded = false

function storageAvailable(): boolean {
  try {
    return typeof localStorage !== 'undefined'
  } catch {
    return false
  }
}

function load(): void {
  if (loaded) return
  loaded = true
  if (!storageAvailable()) return
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return
    const list = JSON.parse(raw) as RateAskRecord[]
    if (!Array.isArray(list)) return
    for (const r of list) {
      if (r && typeof r.offer_id === 'string' && typeof r.trip_id === 'string') {
        records.set(r.offer_id, r)
      }
    }
  } catch {
    /* unreadable — start empty */
  }
}

function save(): void {
  if (!storageAvailable()) return
  try {
    localStorage.setItem(KEY, JSON.stringify([...records.values()]))
  } catch {
    /* quota — the in-memory copy still works for this session */
  }
}

function bump(): void {
  version += 1
  save()
  for (const fn of listeners) fn()
}

export function subscribeRateAsks(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Snapshot for `useSyncExternalStore` — changes whenever any record does. */
export function rateAskVersion(): number {
  load()
  return version
}

export function getRateAsk(offerId: string): RateAskRecord | null {
  load()
  return records.get(offerId) ?? null
}

export function listRateAsksForTrip(tripId: string): RateAskRecord[] {
  load()
  return [...records.values()].filter((r) => r.trip_id === tripId)
}

export function listAllRateAsks(): RateAskRecord[] {
  load()
  return [...records.values()]
}

export function putRateAsk(record: RateAskRecord): void {
  load()
  records.set(record.offer_id, record)
  bump()
}

export function patchRateAsk(
  offerId: string,
  patch: Partial<RateAskRecord>,
): RateAskRecord | null {
  load()
  const cur = records.get(offerId)
  if (!cur) return null
  const next = { ...cur, ...patch }
  records.set(offerId, next)
  bump()
  return next
}

export function __resetRateAsksForTests(): void {
  records.clear()
  loaded = true
  version += 1
  if (storageAvailable()) {
    try {
      localStorage.removeItem(KEY)
    } catch {
      /* ignore */
    }
  }
}

// ---------------------------------------------------------------------------
// Database — the `ask_*` columns on `offers`
// ---------------------------------------------------------------------------

const ASK_COLUMNS =
  'id,trip_id,ask_rate,ask_distance_nm,ask_flight_min,ask_aircraft_class,' +
  'ask_when_label,ask_route,ask_prepared_at,ask_sent_at,ask_sent_via,' +
  'ask_answer,ask_answered_at,ask_tail,ask_position_min'

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
}

/** Write the stated terms next to the offer row. Never touches offer state. */
export async function pushRateAskToDb(record: RateAskRecord): Promise<boolean> {
  if (!canPersist() || !isUuid(record.offer_id)) return false
  const res = await safeQuery('offers.rate_ask.update', () =>
    db()
      .from('offers')
      .update({
        ask_rate: record.rate,
        ask_distance_nm: record.distance_nm,
        ask_flight_min: record.flight_min,
        ask_aircraft_class: record.aircraft_class,
        ask_when_label: record.when_label,
        ask_route: record.route,
        ask_prepared_at: record.prepared_at,
        ask_sent_at: record.sent_at,
        ask_sent_via: record.sent_via.join(','),
      })
      .eq('id', record.offer_id)
      .select('id'),
  )
  return Array.isArray(res) && res.length > 0
}

function answerOf(raw: unknown): RateAskAnswer | null {
  return raw === 'yes' || raw === 'no' ? raw : null
}

/** Map one `offers` row (ask columns) to a record; null when it has no ask. */
export function rateAskFromDbRow(row: Record<string, unknown>): RateAskRecord | null {
  const rate = Number(row.ask_rate)
  const id = String(row.id ?? '')
  const tripId = String(row.trip_id ?? '')
  if (!id || !tripId || row.ask_rate == null || !Number.isFinite(rate)) return null
  const via = String(row.ask_sent_via ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter((v): v is RateAskChannel => v === 'sms' || v === 'email' || v === 'copied')
  const pos = row.ask_position_min == null ? null : Number(row.ask_position_min)
  return {
    offer_id: id,
    trip_id: tripId,
    route: String(row.ask_route ?? ''),
    distance_nm: Number(row.ask_distance_nm) || 0,
    flight_min: Number(row.ask_flight_min) || 0,
    aircraft_class: String(row.ask_aircraft_class ?? ''),
    when_label: String(row.ask_when_label ?? ''),
    rate,
    prepared_at: String(row.ask_prepared_at ?? '') || new Date(0).toISOString(),
    sent_at: row.ask_sent_at ? String(row.ask_sent_at) : null,
    sent_via: via,
    answer: answerOf(row.ask_answer),
    answered_at: row.ask_answered_at ? String(row.ask_answered_at) : null,
    answer_tail: row.ask_tail ? String(row.ask_tail) : null,
    answer_position_min: pos != null && Number.isFinite(pos) ? pos : null,
  }
}

/**
 * Merge database rows into the store. The database wins on the answer (the
 * operator writes it there); a local "sent" that has not synced yet is kept.
 */
export function mergeRateAsksFromDb(rows: Record<string, unknown>[]): number {
  load()
  let changed = 0
  for (const row of rows) {
    const remote = rateAskFromDbRow(row)
    if (!remote) continue
    const local = records.get(remote.offer_id)
    const next: RateAskRecord = local
      ? {
          ...remote,
          sent_at: remote.sent_at ?? local.sent_at,
          sent_via: remote.sent_via.length ? remote.sent_via : local.sent_via,
          answer: remote.answer ?? local.answer,
          answered_at: remote.answered_at ?? local.answered_at,
          answer_tail: remote.answer_tail ?? local.answer_tail,
          answer_position_min:
            remote.answer_position_min ?? local.answer_position_min,
        }
      : remote
    if (JSON.stringify(local) !== JSON.stringify(next)) {
      records.set(next.offer_id, next)
      changed += 1
    }
  }
  if (changed) bump()
  return changed
}

/** Pull the ask columns for one trip. No-op without Supabase. */
export async function pullRateAsksForTrip(tripId: string): Promise<number> {
  if (!canPersist() || !isUuid(tripId)) return 0
  const rows = await safeQuery<Record<string, unknown>[]>(
    'offers.rate_ask.select',
    () =>
      db()
        .from('offers')
        .select(ASK_COLUMNS)
        .eq('trip_id', tripId)
        .not('ask_rate', 'is', null) as unknown as PromiseLike<{
        data: Record<string, unknown>[] | null
        error: { message: string } | null
      }>,
  )
  return rows ? mergeRateAsksFromDb(rows) : 0
}
