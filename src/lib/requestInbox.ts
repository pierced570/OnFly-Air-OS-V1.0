/**
 * Client requests, shared. The portal sends each one to the database
 * (migration 0070); every signed-in desk reads them from there, and one person
 * takes each. The existing request list (`requestStore`) is filled from here,
 * so the Active list, the email's Review link and New job all just work.
 */

import { useSyncExternalStore } from 'react'
import {
  deriveReadyAt,
  emptyTripRequestDraft,
  forkliftFromDraft,
  laneFromDraft,
  newLeg,
  summaryFromDraft,
  type TripRequestDraft,
  type TripRequestRecord,
} from '@/domain/tripRequest'
import { canPersist, db } from '@/lib/db/client'

export type RequestKind = 'estimate' | 'firm'
export type InboxStatus = 'new' | 'taken' | 'done' | 'dismissed'

export type InboxRequest = {
  id: string
  ref: number
  kind: RequestKind
  status: InboxStatus
  clientName: string
  email: string
  phone: string
  lane: string
  summary: string
  createdAt: string
  firmAt: string | null
  takenByName: string | null
  record: TripRequestRecord
}

const POLL_MS = 15_000
const WAITS_MS = [0, 1500, 4000]

const STORE_STATUS: Record<InboxStatus, TripRequestRecord['status']> = {
  new: 'submitted',
  taken: 'in_review',
  done: 'quoted',
  dismissed: 'withdrawn',
}

/**
 * From the portal. Returns the number the desk will see, or null when it could
 * not be sent (the email and the phone ring still go).
 */
export async function sendRequestToDesk(row: TripRequestRecord, kind: RequestKind): Promise<number | null> {
  if (!canPersist()) return null
  for (const wait of WAITS_MS) {
    if (wait) await new Promise((r) => setTimeout(r, wait))
    try {
      const { data, error } = await db().rpc('submit_trip_request', { p_id: row.id, p_kind: kind, p_record: row })
      if (!error) {
        const ref = Number((data as { ref?: unknown } | null)?.ref)
        return Number.isFinite(ref) ? ref : null
      }
      console.warn('[requests] could not reach the desk', error.message)
      // Refused for what it is: sending it again will not change the answer.
      if (/bad_request|too_many/.test(error.message)) return null
    } catch (e) {
      console.warn('[requests] could not reach the desk', e)
    }
  }
  return null
}

function text(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/** `given`, but only the fields `base` has and only where the kind of value is the same. */
function likeBase<T extends object>(base: T, given: unknown): T {
  if (!given || typeof given !== 'object') return base
  const out = { ...base } as Record<string, unknown>
  for (const [key, was] of Object.entries(base)) {
    const now = (given as Record<string, unknown>)[key]
    if (now == null) continue
    const numberOrBlank = was === '' && typeof now === 'number' && Number.isFinite(now)
    if (numberOrBlank || (was === null && typeof now === 'string') || (typeof now === typeof was && Array.isArray(now) === Array.isArray(was))) out[key] = now
  }
  return out as T
}

/**
 * Anyone on the internet can send a request, so the desk never uses it as it
 * came: it is built again from the fields a request has.
 */
function draftFromPublic(record: Record<string, unknown>): TripRequestDraft | null {
  if (!Array.isArray(record.legs)) return null
  const legs = (v: unknown) => (Array.isArray(v) ? v : []).filter((l) => l && typeof l === 'object').slice(0, 12).map((l) => likeBase(newLeg(), l))
  const draft = likeBase(emptyTripRequestDraft(), record)
  const pax = draft.pax.filter((p) => p && typeof p === 'object' && typeof p.name === 'string').slice(0, 40)
  return { ...draft, legs: legs(record.legs), return_legs: legs(record.return_legs), pax }
}

export function mapInboxRow(r: Record<string, unknown>): InboxRequest | null {
  const draft = r.id && r.record && typeof r.record === 'object' ? draftFromPublic(r.record as Record<string, unknown>) : null
  if (!draft?.legs.length) return null
  const status = (['new', 'taken', 'done', 'dismissed'] as const).find((s) => s === r.status) ?? 'new'
  const firmAt = text(r.firm_at) || null
  const id = String(r.id)
  const ref = Number(r.ref)
  const createdAt = text(r.created_at) || new Date().toISOString()
  const lane = laneFromDraft(draft)
  const summary = summaryFromDraft(draft)
  return {
    id,
    ref,
    kind: r.kind === 'firm' ? 'firm' : 'estimate',
    status,
    clientName: text(r.client_name),
    email: text(r.email),
    phone: text(r.phone),
    lane,
    summary,
    createdAt,
    firmAt,
    takenByName: text(r.taken_by_name) || null,
    record: {
      ...draft,
      id,
      ref,
      source: 'portal',
      status: STORE_STATUS[status],
      created_at: createdAt,
      ready_at: deriveReadyAt(draft),
      lane,
      summary,
      hard_quote_requested_at: firmAt,
      forklift: forkliftFromDraft(draft),
    },
  }
}

// ── The desk ────────────────────────────────────────────────────────────────

let rows: InboxRequest[] = []
const listeners = new Set<() => void>()
let timer: number | null = null

function publish(next: InboxRequest[]): void {
  rows = next
  for (const l of listeners) l()
}

/** Read the open requests now. False when they could not be read. */
export async function refreshRequestInbox(): Promise<boolean> {
  if (!canPersist()) return false
  const { data, error } = await db()
    .from('trip_requests')
    .select('*')
    .in('status', ['new', 'taken'])
    .order('created_at', { ascending: false })
    .limit(100)
  if (error || !Array.isArray(data)) return false
  const next = data.map((r) => mapInboxRow(r as Record<string, unknown>)).filter((r): r is InboxRequest => r !== null)
  const { adoptDeskRequests } = await import('@/lib/requestStore')
  adoptDeskRequests(next.map((r) => r.record))
  publish(next)
  return true
}

/** Keep the list fresh while someone is signed in. Safe to call more than once. */
export function startRequestInbox(): void {
  if (timer !== null || !canPersist() || typeof window === 'undefined') return
  const tick = () => void refreshRequestInbox().catch(() => undefined)
  timer = window.setInterval(tick, POLL_MS)
  window.addEventListener('focus', tick)
  void import('@/lib/staffAuth').then((auth) => {
    let was = ''
    const check = () => {
      const snap = auth.getStaffAuth()
      const now = snap.ready && snap.state === 'signed_in' ? (snap.staff?.id ?? '') : ''
      if (now && now !== was) tick()
      was = now
    }
    auth.subscribeStaffAuth(check)
    check()
  })
}

export type TakeResult = { ok: true } | { ok: false; takenBy: string | null; message: string }

/** "Take it". Someone else may have been a second faster. */
export async function takeRequest(id: string): Promise<TakeResult> {
  const { data, error } = await db().rpc('take_trip_request', { p_id: id })
  if (error) return { ok: false, takenBy: null, message: error.message }
  const got = data as { mine?: boolean; taken_by_name?: string | null } | null
  void refreshRequestInbox().catch(() => undefined)
  if (got?.mine) return { ok: true }
  const by = got?.taken_by_name ?? null
  return { ok: false, takenBy: by, message: by ? `${by} already has this one.` : 'This one is already closed.' }
}

/** Quoted or dismissed on this desk: take it off everyone's. */
export function closeDeskRequest(id: string, status: 'done' | 'dismissed'): void {
  if (!rows.some((r) => r.id === id)) return
  publish(rows.filter((r) => r.id !== id))
  void db()
    .rpc('close_trip_request', { p_id: id, p_status: status })
    .then(({ error }) => {
      if (error) console.warn('[requests] could not close', error.message)
    })
}

const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function useRequestInbox(): InboxRequest[] {
  return useSyncExternalStore(subscribe, () => rows, () => rows)
}
