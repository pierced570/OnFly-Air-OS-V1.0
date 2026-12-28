/**
 * Referrer list and the "paid" marks for each referrer's month.
 *
 * Connected to the live database → the shared list every dispatcher sees
 * (tables `referrers` and `referrer_month_paid`). Not connected, or the tables
 * are not there yet → this browser's storage. A referrer is never deleted:
 * switching one off keeps their name on past trips.
 *
 * Trip money is not kept here. What a referrer earned is worked out from the
 * trips (All Time Info rows) each time it is shown.
 */

import {
  emptyReferralPerson,
  referrerKey,
  type ReferralPaidMark,
  type ReferralPerson,
  type ReferralShareMode,
} from '@/domain/referrals'

/**
 * The list is saved under a new key. The key before it (v2) can still hold
 * bank and tax-form details typed into the earlier page; it is read once to
 * carry the names across and is otherwise left exactly as it was.
 */
const STORAGE_KEY = 'onfly.referrals.v3'
const OLDER_KEYS = ['onfly.referrals.v2', 'onfly.referrals.v1'] as const
const PAID_KEY = 'onfly.referrals.paid.v1'

const people = new Map<string, ReferralPerson>()
const paid = new Map<string, ReferralPaidMark>()
const listeners = new Set<() => void>()
let snapshot: ReferralPerson[] = []
/** Cached active subset — stable for useSyncExternalStore getSnapshot. */
let activeSnapshot: ReferralPerson[] = []
let paidSnapshot: ReferralPaidMark[] = []
let synced = false
let syncing: Promise<void> | null = null
/** When the shared list was last tried, so a missing table is not asked for on every screen. */
let lastSyncTry = 0
const SYNC_RETRY_MS = 60_000

function newer(a: string | undefined, b: string | undefined): boolean {
  return (Date.parse(a ?? '') || 0) >= (Date.parse(b ?? '') || 0)
}

function normalizePerson(
  row: Partial<ReferralPerson> & { id: string; name: string },
): ReferralPerson {
  const base = emptyReferralPerson()
  return {
    id: row.id,
    name: row.name.trim(),
    email: String(row.email ?? base.email).trim(),
    cell: String(row.cell ?? base.cell).trim(),
    share_mode: row.share_mode === 'flat' ? 'flat' : 'percent_margin',
    share_value: Math.max(0, Number(row.share_value ?? base.share_value) || 0),
    notes: String(row.notes ?? base.notes).trim(),
    active: row.active !== false,
    created_at: row.created_at || new Date().toISOString(),
    updated_at: row.updated_at || row.created_at || new Date().toISOString(),
  }
}

function paidKey(mark: Pick<ReferralPaidMark, 'referrer_key' | 'month'>): string {
  return `${mark.referrer_key}|${mark.month}`
}

function rebuild() {
  snapshot = [...people.values()].sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  activeSnapshot = snapshot.filter((p) => p.active)
  paidSnapshot = [...paid.values()]
}

function persistLocal() {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...people.values()]))
    localStorage.setItem(PAID_KEY, JSON.stringify([...paid.values()]))
  } catch {
    /* quota */
  }
}

function loadLocal() {
  if (typeof localStorage === 'undefined') return
  try {
    let raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      for (const key of OLDER_KEYS) {
        raw = localStorage.getItem(key)
        if (raw) break
      }
    }
    if (raw) {
      const parsed = JSON.parse(raw) as ReferralPerson[]
      if (Array.isArray(parsed)) {
        for (const row of parsed) {
          if (!row?.id || !row.name) continue
          people.set(row.id, normalizePerson(row))
        }
      }
    }
    const rawPaid = localStorage.getItem(PAID_KEY)
    if (rawPaid) {
      const parsed = JSON.parse(rawPaid) as ReferralPaidMark[]
      if (Array.isArray(parsed)) {
        for (const mark of parsed) {
          if (!mark?.referrer_key || !mark.month) continue
          paid.set(paidKey(mark), mark)
        }
      }
    }
  } catch {
    /* ignore */
  }
}

function bump() {
  rebuild()
  persistLocal()
  for (const l of listeners) l()
}

loadLocal()
rebuild()

/**
 * Bring this device in step with the shared list: take what the database has
 * that is newer, and send up anything only this device has. Runs once; safe
 * to call again. Quietly does nothing when the shared list cannot be reached.
 */
export function syncReferrals(): Promise<void> {
  if (synced) return Promise.resolve()
  if (syncing) return syncing
  if (Date.now() - lastSyncTry < SYNC_RETRY_MS) return Promise.resolve()
  lastSyncTry = Date.now()
  syncing = (async () => {
    try {
      const db = await import('@/lib/db/referrersDb')
      const remote = await db.fetchReferrers()
      if (!remote) return
      const remoteIds = new Set<string>()
      for (const r of remote) {
        remoteIds.add(r.id)
        const local = people.get(r.id)
        if (!local || newer(r.updated_at, local.updated_at)) {
          people.set(r.id, normalizePerson(r))
        } else {
          void db.persistReferrer(local)
        }
      }
      for (const local of people.values()) {
        if (!remoteIds.has(local.id)) void db.persistReferrer(local)
      }

      const remotePaid = await db.fetchReferralPaid()
      if (remotePaid) {
        const seen = new Set<string>()
        for (const m of remotePaid) {
          seen.add(paidKey(m))
          const local = paid.get(paidKey(m))
          if (!local || newer(m.updated_at, local.updated_at)) paid.set(paidKey(m), m)
          else void db.persistReferralPaid(local)
        }
        for (const local of paid.values()) {
          if (!seen.has(paidKey(local))) void db.persistReferralPaid(local)
        }
      }
      synced = true
      bump()
    } catch (e) {
      console.warn('[referrals] sync failed', e)
    } finally {
      syncing = null
    }
  })()
  return syncing
}

function pushPerson(row: ReferralPerson): void {
  void import('@/lib/db/referrersDb').then((db) => db.persistReferrer(row)).catch(() => {})
}

export function subscribeReferrals(fn: () => void): () => void {
  listeners.add(fn)
  void syncReferrals()
  return () => {
    listeners.delete(fn)
  }
}

export function listReferrals(): ReferralPerson[] {
  return snapshot
}

/** Stable snapshot of active referrers — do not allocate a new array each read. */
export function listActiveReferrals(): ReferralPerson[] {
  return activeSnapshot
}

export function getReferral(id: string): ReferralPerson | undefined {
  return people.get(id)
}

export function getReferralByName(name: string): ReferralPerson | undefined {
  const needle = name.trim().toLowerCase()
  if (!needle) return undefined
  return snapshot.find((p) => p.name.trim().toLowerCase() === needle)
}

export function addReferral(
  input: Partial<Omit<ReferralPerson, 'id' | 'created_at'>> & { name: string },
): ReferralPerson {
  const id = `ref-${crypto.randomUUID().slice(0, 8)}`
  const now = new Date().toISOString()
  const row = normalizePerson({
    ...emptyReferralPerson(),
    ...input,
    id,
    name: input.name.trim(),
    created_at: now,
    updated_at: now,
  })
  people.set(id, row)
  bump()
  pushPerson(row)
  return row
}

export function updateReferral(
  id: string,
  patch: Partial<Omit<ReferralPerson, 'id' | 'created_at'>>,
): ReferralPerson | undefined {
  const row = people.get(id)
  if (!row) return undefined
  const next = normalizePerson({
    ...row,
    ...(patch.name != null ? { name: patch.name } : {}),
    ...(patch.email != null ? { email: patch.email } : {}),
    ...(patch.cell != null ? { cell: patch.cell } : {}),
    ...(patch.share_mode != null ? { share_mode: patch.share_mode } : {}),
    ...(patch.share_value != null ? { share_value: patch.share_value } : {}),
    ...(patch.notes != null ? { notes: patch.notes } : {}),
    ...(patch.active != null ? { active: patch.active } : {}),
    updated_at: new Date().toISOString(),
  })
  if (!next.name) next.name = row.name
  people.set(id, next)
  bump()
  pushPerson(next)
  return next
}

/** Every paid mark, for every month. Stable until something changes. */
export function listReferralPaid(): ReferralPaidMark[] {
  return paidSnapshot
}

/**
 * Mark a referrer's month paid, or undo it. A record in the app only: it does
 * not move money or tell anyone.
 */
export function setReferralMonthPaid(opts: {
  referrer_id: string
  referrer_name: string
  /** YYYY-MM */
  month: string
  amount_cents: number
  paid: boolean
  paid_by: string
}): ReferralPaidMark {
  const now = new Date().toISOString()
  const mark: ReferralPaidMark = {
    referrer_key: referrerKey(opts.referrer_id, opts.referrer_name),
    referrer_name: opts.referrer_name.trim(),
    month: opts.month,
    amount_cents: Math.round(opts.amount_cents),
    paid_at: opts.paid ? now : null,
    paid_by: opts.paid_by,
    updated_at: now,
  }
  paid.set(paidKey(mark), mark)
  bump()
  void import('@/lib/db/referrersDb')
    .then((db) => db.persistReferralPaid(mark))
    .catch(() => {})
  return mark
}

export function __resetReferralsForTests(): void {
  people.clear()
  paid.clear()
  synced = false
  lastSyncTry = 0
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(STORAGE_KEY)
      localStorage.removeItem(PAID_KEY)
      for (const key of OLDER_KEYS) localStorage.removeItem(key)
    } catch {
      /* ignore */
    }
  }
  rebuild()
  for (const l of listeners) l()
}

export type { ReferralShareMode }
