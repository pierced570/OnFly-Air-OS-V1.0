/**
 * Operator home — the private link an operator opens with no password.
 *
 * With Supabase the link is checked by a database function that returns only
 * that operator's own rows and only safe columns (migration 0047); the
 * operator's browser never reads a table. In dev (no Supabase) the same view
 * is cut from the in-memory trips (`operatorHomeLocal.ts`, loaded on demand so
 * the live pages stay free of the trip store), and links are kept in
 * localStorage.
 */

import {
  OPERATOR_INVOICE_DOC_KIND,
  parseOperatorSafeTrips,
  validateOperatorInvoice,
  type OperatorInvoiceErrors,
  type OperatorSafeTrip,
} from '@/domain/operatorStatement'
import { operatorNameKey } from '@/domain/rateAsk'
import { absoluteAppUrl } from '@/lib/appUrl'
import { canPersist, db } from '@/lib/db/client'
import { canUseStorage, uploadTripDocToStorage } from '@/lib/storage'

export type OperatorPortalToken = {
  token: string
  operator_name: string
  operator_key: string
  created_at: string
  expires_at: string
  revoked_at: string | null
}

const KEY = 'onfly.operator.tokens.v1'
const DEFAULT_LINK_DAYS = 180

let memoryTokens: OperatorPortalToken[] = []

function storageAvailable(): boolean {
  try {
    return typeof localStorage !== 'undefined'
  } catch {
    return false
  }
}

function readTokens(): OperatorPortalToken[] {
  if (!storageAvailable()) return memoryTokens
  try {
    const raw = localStorage.getItem(KEY)
    const list = raw ? (JSON.parse(raw) as OperatorPortalToken[]) : []
    return Array.isArray(list) ? list : []
  } catch {
    return memoryTokens
  }
}

function writeTokens(list: OperatorPortalToken[]): void {
  memoryTokens = list
  if (!storageAvailable()) return
  try {
    localStorage.setItem(KEY, JSON.stringify(list))
  } catch {
    /* quota — memory copy still works */
  }
}

function newToken(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function isLive(t: OperatorPortalToken, now: number): boolean {
  return !t.revoked_at && Date.parse(t.expires_at) > now
}

/**
 * Operator pages that read through token-checked database functions only
 * (`/op/…` and `/ask/…`). The app must not load desk data into the browser on
 * these paths — skip the boot hydrate when this is true. The check-in page
 * (`/t/…`) is not included: it still finds its trip through the trip store.
 */
export function isOperatorAppPath(pathname: string): boolean {
  return /^\/(op|ask)\//.test(pathname)
}

export function operatorHomeUrl(token: string): string {
  return absoluteAppUrl(`/op/${token}`)
}

export type OperatorHomeLinkResult =
  | { ok: true; url: string; token: string; expires_at: string }
  | { ok: false; reason: string }

/**
 * Make (or reuse) the private home link for an operator. Call it from any
 * dispatcher screen, then copy or send `url`.
 */
export async function createOperatorHomeLink(
  operatorName: string,
  opts?: { days?: number },
): Promise<OperatorHomeLinkResult> {
  const name = operatorName.replace(/\s+/g, ' ').trim()
  const key = operatorNameKey(name)
  if (!key) return { ok: false, reason: 'Operator name needed' }
  const days = Math.min(730, Math.max(1, Math.round(opts?.days ?? DEFAULT_LINK_DAYS)))

  if (canPersist()) {
    try {
      const { data, error } = await db().rpc('operator_portal_token_issue', {
        p_operator_name: name,
        p_days: days,
      })
      const row = (data ?? null) as { token?: string; expires_at?: string } | null
      if (error || !row?.token) {
        // 42501 = the database only lets signed-in staff create links.
        const denied = (error as { code?: string } | null)?.code === '42501'
        return {
          ok: false,
          reason: denied
            ? 'Links can only be created by signed-in staff. Ask an admin to create this operator link.'
            : `Could not create the link${error?.message ? ` — ${error.message}` : ''}`,
        }
      }
      return {
        ok: true,
        token: row.token,
        url: operatorHomeUrl(row.token),
        expires_at: String(row.expires_at ?? ''),
      }
    } catch (e) {
      return {
        ok: false,
        reason: e instanceof Error ? e.message : 'Could not create the link',
      }
    }
  }

  const now = Date.now()
  const list = readTokens()
  const existing = list.find((t) => t.operator_key === key && isLive(t, now))
  if (existing) {
    return {
      ok: true,
      token: existing.token,
      url: operatorHomeUrl(existing.token),
      expires_at: existing.expires_at,
    }
  }
  const row: OperatorPortalToken = {
    token: newToken(),
    operator_name: name,
    operator_key: key,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + days * 86400000).toISOString(),
    revoked_at: null,
  }
  writeTokens([...list, row])
  return { ok: true, token: row.token, url: operatorHomeUrl(row.token), expires_at: row.expires_at }
}

/** Dev only: turn a local link off. Live links are revoked in the database. */
export function revokeLocalOperatorLink(token: string): void {
  const now = new Date().toISOString()
  writeTokens(
    readTokens().map((t) => (t.token === token ? { ...t, revoked_at: now } : t)),
  )
}

export function __resetOperatorLinksForTests(): void {
  memoryTokens = []
  if (storageAvailable()) {
    try {
      localStorage.removeItem(KEY)
    } catch {
      /* ignore */
    }
  }
}

export type OperatorHomeData =
  | { ok: true; operator_name: string; trips: OperatorSafeTrip[] }
  | { ok: false; reason: 'not_found' | 'error' }

function localOperator(token: string): OperatorPortalToken | null {
  const hit = readTokens().find((t) => t.token === token)
  return hit && isLive(hit, Date.now()) ? hit : null
}

export async function loadOperatorHome(token: string): Promise<OperatorHomeData> {
  const t = token.trim()
  if (!t) return { ok: false, reason: 'not_found' }
  if (canPersist()) {
    try {
      const { data, error } = await db().rpc('operator_home', { p_token: t })
      if (error) {
        console.warn('[operator-home] lookup failed', error.message)
        return { ok: false, reason: 'error' }
      }
      const r = (data ?? null) as { operator_name?: string; trips?: unknown } | null
      if (!r?.operator_name) return { ok: false, reason: 'not_found' }
      return {
        ok: true,
        operator_name: String(r.operator_name),
        trips: parseOperatorSafeTrips(r.trips),
      }
    } catch (e) {
      console.warn('[operator-home] lookup failed', e)
      return { ok: false, reason: 'error' }
    }
  }
  const op = localOperator(t)
  if (!op) return { ok: false, reason: 'not_found' }
  const local = await import('@/lib/operatorHomeLocal')
  return {
    ok: true,
    operator_name: op.operator_name,
    trips: local.localOperatorTrips(op.operator_name),
  }
}

export type OperatorInvoiceInput = {
  trip_id: string
  file: File | null
  invoice_number: string
  amount: string | number
  due_date: string
}

export type OperatorInvoiceResult =
  | { ok: true }
  | { ok: false; reason: string; errors?: OperatorInvoiceErrors }

/**
 * An operator sends their invoice for a finished job. The file is stored the
 * same way proof-of-delivery photos are, and recorded as a trip document of
 * kind `operator_invoice` whose meta carries
 * `{ operator_name, invoice_number, amount, due_date }` for the finance inbox.
 */
export async function submitOperatorInvoice(
  token: string,
  input: OperatorInvoiceInput,
): Promise<OperatorInvoiceResult> {
  const checked = validateOperatorInvoice({
    hasFile: Boolean(input.file),
    fileType: input.file?.type,
    fileSize: input.file?.size,
    invoice_number: input.invoice_number,
    amount: input.amount,
    due_date: input.due_date,
  })
  if (!checked.ok || !input.file) {
    return { ok: false, reason: 'Check the details', errors: checked.errors }
  }
  const file = input.file

  if (canPersist()) {
    if (!canUseStorage()) {
      return { ok: false, reason: 'File upload is not available. Call OnFly dispatch.' }
    }
    try {
      const stored = await uploadTripDocToStorage({
        tripId: input.trip_id,
        kind: OPERATOR_INVOICE_DOC_KIND,
        file,
      })
      const { data, error } = await db().rpc('operator_invoice_submit', {
        p_token: token.trim(),
        p_trip_id: input.trip_id,
        p_storage_path: stored.path,
        p_invoice_number: checked.value.invoice_number,
        p_amount: checked.value.amount,
        p_due_date: checked.value.due_date,
        p_file_name: file.name,
      })
      if (error || !data) {
        return { ok: false, reason: 'Could not save the invoice. Call OnFly dispatch.' }
      }
      return { ok: true }
    } catch {
      return { ok: false, reason: 'Upload failed. Check your signal and try again.' }
    }
  }

  const op = localOperator(token.trim())
  if (!op) return { ok: false, reason: 'This link is not valid.' }
  const local = await import('@/lib/operatorHomeLocal')
  return local.storeLocalOperatorInvoice({
    operatorName: op.operator_name,
    tripId: input.trip_id,
    file,
    value: checked.value,
  })
}
