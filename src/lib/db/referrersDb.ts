/**
 * Database side of the referrer list and its "paid" marks. Best effort — a
 * failure is logged and the copy on this device carries on.
 *
 * Staff only: both tables are closed to the anonymous key, so these calls only
 * return rows for a dispatcher who signed in with a code.
 *
 * Tables: referrers, referrer_month_paid
 * (supabase/migrations/0061_referrers.sql).
 */

import type { ReferralPaidMark, ReferralPerson } from '@/domain/referrals'
import { canPersist, db, safeQuery } from '@/lib/db/client'

const PEOPLE = 'referrers'
const PAID = 'referrer_month_paid'

function text(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function personFromRow(r: Record<string, unknown>): ReferralPerson | null {
  const id = text(r.id)
  const name = text(r.name).trim()
  if (!id || !name) return null
  return {
    id,
    name,
    email: text(r.email),
    cell: text(r.phone),
    share_mode: r.share_mode === 'flat' ? 'flat' : 'percent_margin',
    share_value: Number(r.share_value) || 0,
    notes: text(r.note),
    active: r.active !== false,
    created_at: text(r.created_at) || new Date().toISOString(),
    updated_at: text(r.updated_at) || undefined,
  }
}

function paidFromRow(r: Record<string, unknown>): ReferralPaidMark | null {
  const key = text(r.referrer_key)
  const month = text(r.month)
  if (!key || !/^\d{4}-\d{2}$/.test(month)) return null
  return {
    referrer_key: key,
    referrer_name: text(r.referrer_name),
    month,
    amount_cents: Math.round(Number(r.amount_cents) || 0),
    paid_at: text(r.paid_at) || null,
    paid_by: text(r.paid_by),
    updated_at: text(r.updated_at) || new Date().toISOString(),
  }
}

/** Every referrer. Null when the list cannot be read (not connected, no table yet, not signed in). */
export async function fetchReferrers(): Promise<ReferralPerson[] | null> {
  if (!canPersist()) return null
  const rows = await safeQuery<Record<string, unknown>[]>('referrers', () =>
    db().from(PEOPLE).select('*').order('name', { ascending: true }).limit(2000),
  )
  if (!Array.isArray(rows)) return null
  return rows.map(personFromRow).filter((p): p is ReferralPerson => p !== null)
}

/** Save one referrer. False when it did not get there. */
export async function persistReferrer(person: ReferralPerson): Promise<boolean> {
  if (!canPersist()) return false
  const saved = await safeQuery<unknown[]>('referrers.upsert', () =>
    db()
      .from(PEOPLE)
      .upsert(
        {
          id: person.id,
          name: person.name,
          email: person.email,
          phone: person.cell,
          share_mode: person.share_mode,
          share_value: person.share_value,
          note: person.notes,
          active: person.active,
          created_at: person.created_at,
        },
        { onConflict: 'id' },
      )
      .select('id'),
  )
  return Array.isArray(saved) && saved.length === 1
}

/** Every paid mark. Null when they cannot be read. */
export async function fetchReferralPaid(): Promise<ReferralPaidMark[] | null> {
  if (!canPersist()) return null
  const rows = await safeQuery<Record<string, unknown>[]>('referrer_month_paid', () =>
    db().from(PAID).select('*').limit(5000),
  )
  if (!Array.isArray(rows)) return null
  return rows.map(paidFromRow).filter((m): m is ReferralPaidMark => m !== null)
}

/** Save one paid mark (or its undo). False when it did not get there. */
export async function persistReferralPaid(mark: ReferralPaidMark): Promise<boolean> {
  if (!canPersist()) return false
  const saved = await safeQuery<unknown[]>('referrer_month_paid.upsert', () =>
    db()
      .from(PAID)
      .upsert(
        {
          id: `${mark.referrer_key}|${mark.month}`,
          referrer_key: mark.referrer_key,
          referrer_name: mark.referrer_name,
          month: mark.month,
          amount_cents: mark.amount_cents,
          paid_at: mark.paid_at,
          paid_by: mark.paid_by,
        },
        { onConflict: 'id' },
      )
      .select('id'),
  )
  return Array.isArray(saved) && saved.length === 1
}
