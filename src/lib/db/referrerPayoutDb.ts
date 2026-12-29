/**
 * Database side of a referrer's payout details and W-9s
 * (supabase/migrations/0063_referrer_payout.sql).
 *
 * Staff with Financials only: the database refuses everyone else.
 *
 * Bank details pass through here, so nothing in this file logs, and no error
 * text from the database is passed on. A caller gets a reason code and no more.
 */

import { cleanPayout, w9Path, type PayoutDetails, type SavedPayout, type W9File } from '@/domain/referrerPayout'
import { db } from '@/lib/db/client'

const PAYOUT = 'referrer_payout'
const W9 = 'referrer_w9'
const BUCKET = 'referrer-w9'
/** Seconds a link to a W-9 works for. */
const LINK_SECONDS = 120

export type PayoutProblem =
  /** No signed-in staff session. */
  | 'signed_out'
  /** Signed in, without the Financials section. */
  | 'no_access'
  /** The database update (0063) is not in yet. */
  | 'not_ready'
  /** The referrer has not reached the shared list. */
  | 'not_listed'
  | 'failed'

export type PayoutResult<T> = { ok: true; value: T } | { ok: false; problem: PayoutProblem }

type ErrorLike = { code?: string; statusCode?: string | number; status?: number } | null | undefined

function problemOf(error: ErrorLike): PayoutProblem {
  const code = String(error?.code ?? '')
  const status = String(error?.statusCode ?? error?.status ?? '')
  if (code === '42P01' || code === 'PGRST205' || code === 'PGRST204' || status === '404') return 'not_ready'
  if (code === '42501' || status === '401' || status === '403') return 'no_access'
  if (code === '23503') return 'not_listed'
  return 'failed'
}

async function guarded<T>(work: () => Promise<PayoutResult<T>>): Promise<PayoutResult<T>> {
  try {
    return await work()
  } catch {
    return { ok: false, problem: 'failed' }
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')

function payoutFromRow(r: Record<string, unknown>): SavedPayout {
  return { ...cleanPayout(r), updated_at: str(r.updated_at), updated_by_name: str(r.updated_by_name) }
}

function w9FromRow(r: Record<string, unknown>): W9File {
  return {
    id: str(r.id),
    file_name: str(r.file_name),
    mime_type: str(r.mime_type),
    received_on: str(r.received_on),
    uploaded_at: str(r.uploaded_at),
    uploaded_by_name: str(r.uploaded_by_name),
  }
}

/**
 * May this session see payout details? Asked first: without the section the
 * database returns no rows, which would read as "nothing on file".
 */
async function mayRead(): Promise<PayoutResult<null>> {
  const { data } = await db().auth.getSession()
  if (!data.session) return { ok: false, problem: 'signed_out' }
  const { data: can, error } = await db().rpc('staff_can', { section: 'financials' })
  if (error) return { ok: false, problem: 'failed' }
  return can === true ? { ok: true, value: null } : { ok: false, problem: 'no_access' }
}

export function fetchPayout(
  referrerId: string,
): Promise<PayoutResult<{ payout: SavedPayout | null; w9s: W9File[] }>> {
  return guarded(async () => {
    const may = await mayRead()
    if (!may.ok) return may
    const [payout, w9s] = await Promise.all([
      db().from(PAYOUT).select('*').eq('referrer_id', referrerId).maybeSingle(),
      db().from(W9).select('*').eq('referrer_id', referrerId).order('uploaded_at', { ascending: false }),
    ])
    const error = payout.error ?? w9s.error
    if (error) return { ok: false, problem: problemOf(error) }
    return {
      ok: true,
      value: {
        payout: payout.data ? payoutFromRow(payout.data) : null,
        w9s: (w9s.data ?? []).map(w9FromRow),
      },
    }
  })
}

export function writePayout(referrerId: string, details: PayoutDetails): Promise<PayoutResult<SavedPayout>> {
  return guarded(async () => {
    const changed = await db().from(PAYOUT).update(details).eq('referrer_id', referrerId).select('*').maybeSingle()
    if (changed.error) return { ok: false, problem: problemOf(changed.error) }
    if (changed.data) return { ok: true, value: payoutFromRow(changed.data) }
    const added = await db()
      .from(PAYOUT)
      .insert({ referrer_id: referrerId, ...details })
      .select('*')
      .single()
    if (added.error) return { ok: false, problem: problemOf(added.error) }
    return { ok: true, value: payoutFromRow(added.data) }
  })
}

/** The file goes up first, then its row, so a row never points at nothing. */
export function writeW9(
  referrerId: string,
  w9: { id: string; file: File; file_name: string; mime_type: string; received_on: string },
): Promise<PayoutResult<W9File>> {
  return guarded(async () => {
    const path = w9Path(w9.id, w9.mime_type)
    if (!path) return { ok: false, problem: 'failed' }
    const sent = await db().storage.from(BUCKET).upload(path, w9.file, {
      upsert: false,
      contentType: w9.mime_type,
      cacheControl: '0',
    })
    if (sent.error) return { ok: false, problem: problemOf(sent.error as ErrorLike) }
    const added = await db()
      .from(W9)
      .insert({
        id: w9.id,
        referrer_id: referrerId,
        path,
        file_name: w9.file_name,
        mime_type: w9.mime_type,
        size_bytes: w9.file.size,
        received_on: w9.received_on,
      })
      .select('*')
      .single()
    if (added.error) return { ok: false, problem: problemOf(added.error) }
    return { ok: true, value: w9FromRow(added.data) }
  })
}

/** A link that opens one W-9 for the next two minutes. */
export function w9Link(w9: Pick<W9File, 'id' | 'mime_type'>): Promise<PayoutResult<string>> {
  return guarded(async () => {
    const path = w9Path(w9.id, w9.mime_type)
    if (!path) return { ok: false, problem: 'failed' }
    const { data, error } = await db().storage.from(BUCKET).createSignedUrl(path, LINK_SECONDS)
    if (error || !data?.signedUrl) return { ok: false, problem: problemOf(error as ErrorLike) }
    return { ok: true, value: data.signedUrl }
  })
}
