/**
 * Operator invoices by email: making and turning off the mailbox key.
 *
 * The key is made in the browser, shown once inside the mailbox script, and
 * never stored anywhere: the database keeps only its SHA-256 hash (table
 * `ledger_inbound_keys`, migration 0055, Financials staff only). The
 * `operator-invoice-inbound` function checks that hash before it files
 * anything.
 */

import {
  INBOUND_KEY_PREFIX,
  inboundEndpoint,
  mailboxScript,
  type InboundKey,
} from '@/domain/ledger/inboundMail'
import { isMissingTableError } from '@/lib/db/ledgerDb'
import { getSession } from '@/lib/staffStore'
import { supabase } from '@/lib/supabase'

const TABLE = 'ledger_inbound_keys'
const COLUMNS = 'id,label,created_by,created_at,last_used_at,revoked_at,revoked_by'

type Row = Record<string, unknown>

export type MailboxKeys =
  | { ready: true; keys: InboundKey[] }
  /** `not_installed`: migration 0055 has not been applied to this database. */
  | { ready: false; reason: 'not_installed' | 'error'; message: string }

export type MadeMailboxKey =
  | { ok: true; key: InboundKey; script: string }
  | { ok: false; message: string }

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null
}

function keyFromRow(r: Row): InboundKey {
  return {
    id: String(r.id ?? ''),
    label: str(r.label),
    created_by: str(r.created_by),
    created_at: str(r.created_at) ?? '',
    last_used_at: str(r.last_used_at),
    revoked_at: str(r.revoked_at),
    revoked_by: str(r.revoked_by),
  }
}

function actor(): string {
  return getSession()?.name?.trim() || 'staff'
}

function explain(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e)
  if (/permission denied|row-level security|JWT|not authorized/i.test(message)) {
    return 'Your sign-in does not include Financials, so this cannot be changed here.'
  }
  return message
}

function supabaseUrl(): string | null {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
  return url && url.trim() ? url : null
}

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** SHA-256 of the key as lower-case hex: what the database stores. */
export async function hashInboundKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/** A new random key. 32 random bytes after our prefix. */
export function newInboundKey(): string {
  return INBOUND_KEY_PREFIX + base64Url(crypto.getRandomValues(new Uint8Array(32)))
}

/** Every mailbox key, newest first. Never the keys themselves. */
export async function loadMailboxKeys(): Promise<MailboxKeys> {
  if (!supabase) return { ready: false, reason: 'error', message: 'The live database is not connected.' }
  const { data, error } = await supabase
    .from(TABLE)
    .select(COLUMNS)
    .order('created_at', { ascending: false })
    .limit(50)
  if (error) {
    if (isMissingTableError(new Error(error.message))) {
      return {
        ready: false,
        reason: 'not_installed',
        message: 'Invoices by email need one database update first (migration 0055).',
      }
    }
    return { ready: false, reason: 'error', message: explain(new Error(error.message)) }
  }
  return { ready: true, keys: ((data ?? []) as Row[]).map(keyFromRow) }
}

/**
 * Make a key for one mailbox and the script that carries it. The key is
 * returned this once; only its hash is saved.
 */
export async function makeMailboxKey(label: string): Promise<MadeMailboxKey> {
  const url = supabaseUrl()
  if (!supabase || !url) return { ok: false, message: 'The live database is not connected.' }
  const secret = newInboundKey()
  const { data, error } = await supabase
    .from(TABLE)
    .insert({
      key_hash: await hashInboundKey(secret),
      label: label.trim().slice(0, 80) || null,
      created_by: actor(),
    })
    .select(COLUMNS)
    .single()
  if (error || !data) {
    return { ok: false, message: `Could not make the key: ${explain(new Error(error?.message ?? 'no row returned'))}` }
  }
  return {
    ok: true,
    key: keyFromRow(data as Row),
    script: mailboxScript({ endpoint: inboundEndpoint(url), key: secret }),
  }
}

/** Turn one mailbox off. The ledger refuses its key from then on. */
export async function turnOffMailboxKey(id: string): Promise<{ ok: boolean; message?: string }> {
  if (!supabase) return { ok: false, message: 'The live database is not connected.' }
  const { error } = await supabase
    .from(TABLE)
    .update({ revoked_at: new Date().toISOString(), revoked_by: actor() })
    .eq('id', id)
    .is('revoked_at', null)
  if (error) return { ok: false, message: `Could not turn it off: ${explain(new Error(error.message))}` }
  return { ok: true }
}
