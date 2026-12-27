/**
 * Operator invoices by email → the ledger's invoice inbox.
 *
 * Point a mail forwarder (or an inbound-email route) at this function. It
 * takes one forwarded email as JSON, stores each attachment in the private
 * `operator-docs` bucket under `ledger-inbox/`, and adds one row per
 * attachment to `ledger_invoice_inbox`. The ledger reads the fields and
 * either accepts the invoice on its own or queues it for a person.
 *
 * This function never reads a mailbox and never sends anything.
 *
 * Who may call it (header `x-inbound-secret`), either of:
 *   - a mailbox key made on the ledger's Exceptions tab. Only its SHA-256
 *     hash is stored (`ledger_inbound_keys`, migration 0055); turning the
 *     mailbox off there refuses the key from then on.
 *   - OPERATOR_INVOICE_INBOUND_SECRET, when that secret is set (16+ chars).
 * With neither in place every request is refused.
 *
 * Request
 *   POST, header  x-inbound-secret: <mailbox key or the secret>
 *   { "ping": true }            checks the key and files nothing
 *   or
 *   {
 *     "from": "billing@example.com",
 *     "subject": "Invoice for PO 1234",
 *     "text": "plain-text body",
 *     "message_id": "<optional id from the mail system>",
 *     "attachments": [
 *       { "filename": "invoice.pdf", "content_type": "application/pdf", "content": "<base64>" }
 *     ]
 *   }
 *
 * Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY; optional
 * OPERATOR_INVOICE_INBOUND_SECRET.
 * Deploy without JWT verification: the caller is a mail system, not a person.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1'

const BUCKET = 'operator-docs'
const FOLDER = 'ledger-inbox'
const MAX_ATTACHMENTS = 10
const MAX_BYTES = 15 * 1024 * 1024
const MAX_TEXT = 20_000
const ALLOWED = /^(application\/pdf|image\/(png|jpe?g|heic|heif|webp|tiff?))$/i
const ALLOWED_EXT = /\.(pdf|png|jpe?g|heic|heif|webp|tiff?)$/i

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-inbound-secret',
}

type Loose = Record<string, unknown>

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'POST required' }, 405)

  const url = Deno.env.get('SUPABASE_URL')
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !service) return json({ error: 'Supabase env missing' }, 500)
  const sb = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } })

  // The key first. Nothing is read or filed for a caller without one.
  const allowed = await callerAllowed(sb, req.headers.get('x-inbound-secret') ?? '')
  if (allowed === 'not_set') {
    return json(
      { error: 'Invoices by email are not switched on. Make a mailbox key on the ledger (Money, Exceptions).' },
      503,
    )
  }
  if (allowed !== 'ok') return json({ error: 'Unauthorized' }, 401)

  let body: Loose
  try {
    body = obj(await req.json())
  } catch {
    return json({ error: 'Invalid JSON' }, 400)
  }

  // The mailbox script checks in with this before and between runs.
  if (body.ping === true) return json({ ok: true, pong: true })

  const from = sender(body.from)
  const subject = text(body.subject)?.slice(0, 500) ?? null
  const bodyText = text(body.text)?.slice(0, MAX_TEXT) ?? null
  const messageId = text(body.message_id)
  const attachments = Array.isArray(body.attachments) ? body.attachments.map(obj) : []
  if (!from && !subject && !bodyText && attachments.length === 0) {
    return json({ error: 'Nothing to file: no sender, subject, text or attachment.' }, 400)
  }

  const month = new Date().toISOString().slice(0, 7)
  const added: Array<{ file_name: string | null; dedupe_key: string }> = []
  const skipped: Array<{ file_name: string | null; reason: string }> = []
  const base = {
    source: 'email',
    status: 'new',
    email_from: from,
    email_subject: subject,
    email_text: bodyText,
    parsed: {},
  }

  for (const a of attachments.slice(0, MAX_ATTACHMENTS)) {
    const fileName = text(a.filename ?? a.name)
    const mime = text(a.content_type ?? a.mime_type ?? a.type) ?? guessMime(fileName)
    const encoded = text(a.content ?? a.content_base64 ?? a.data)
    if (!encoded) {
      skipped.push({ file_name: fileName, reason: 'no content' })
      continue
    }
    if (!(mime && ALLOWED.test(mime)) && !(fileName && ALLOWED_EXT.test(fileName))) {
      skipped.push({ file_name: fileName, reason: 'not a PDF or a photo' })
      continue
    }
    let bytes: Uint8Array
    try {
      bytes = fromBase64(encoded)
    } catch {
      skipped.push({ file_name: fileName, reason: 'content is not base64' })
      continue
    }
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) {
      skipped.push({ file_name: fileName, reason: bytes.byteLength ? 'larger than 15 MB' : 'empty file' })
      continue
    }

    // The file's own fingerprint: forwarding the same invoice twice adds nothing.
    const hash = await sha256Hex(bytes)
    const dedupe = `email:${hash}`
    const path = `${FOLDER}/${month}/${hash.slice(0, 16)}_${safeName(fileName ?? 'invoice')}`
    const up = await sb.storage.from(BUCKET).upload(path, bytes, {
      contentType: mime ?? 'application/octet-stream',
      upsert: false,
    })
    if (up.error && !/exists|duplicate/i.test(up.error.message)) {
      skipped.push({ file_name: fileName, reason: `could not store the file: ${up.error.message.slice(0, 120)}` })
      continue
    }
    const { data, error } = await sb
      .from('ledger_invoice_inbox')
      .upsert(
        { ...base, file_name: fileName, mime_type: mime, storage_bucket: BUCKET, storage_path: path, dedupe_key: dedupe },
        { onConflict: 'dedupe_key', ignoreDuplicates: true },
      )
      .select('id')
    if (error) {
      skipped.push({ file_name: fileName, reason: `could not queue it: ${error.message.slice(0, 120)}` })
      continue
    }
    if (data && data.length > 0) added.push({ file_name: fileName, dedupe_key: dedupe })
    else skipped.push({ file_name: fileName, reason: 'already in the inbox' })
  }
  for (const a of attachments.slice(MAX_ATTACHMENTS)) {
    skipped.push({ file_name: text(a.filename ?? a.name), reason: `more than ${MAX_ATTACHMENTS} attachments` })
  }

  // An email with no usable attachment is still queued, so a person sees it.
  if (added.length === 0 && !skipped.some((s) => s.reason === 'already in the inbox')) {
    const identity = messageId ?? (await sha256Hex(new TextEncoder().encode([from, subject, bodyText].join('\n'))))
    const dedupe = `email:msg:${identity}`.slice(0, 200)
    const { data, error } = await sb
      .from('ledger_invoice_inbox')
      .upsert({ ...base, dedupe_key: dedupe }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
      .select('id')
    if (error) return json({ error: `Could not queue the email: ${error.message.slice(0, 200)}`, skipped }, 500)
    if (data && data.length > 0) added.push({ file_name: null, dedupe_key: dedupe })
  }

  return json({ ok: true, added: added.length, skipped })
})

/**
 * Is this caller allowed in? `ok` for the configured secret or a mailbox key
 * that is still on; `not_set` when nothing at all has been set up; otherwise
 * `no`. A mailbox key that gets in has its last check-in time stamped, which
 * is what the ledger's setup card shows.
 */
async function callerAllowed(
  sb: ReturnType<typeof createClient>,
  supplied: string,
): Promise<'ok' | 'no' | 'not_set'> {
  const secret = Deno.env.get('OPERATOR_INVOICE_INBOUND_SECRET') ?? ''
  const secretSet = secret.length >= 16
  if (secretSet && sameText(supplied, secret)) return 'ok'

  if (supplied.length >= 32 && supplied.length <= 200) {
    const hash = await sha256Hex(new TextEncoder().encode(supplied))
    const { data } = await sb
      .from('ledger_inbound_keys')
      .select('id, revoked_at')
      .eq('key_hash', hash)
      .maybeSingle()
    const row = data as { id?: string; revoked_at?: string | null } | null
    if (row?.id && !row.revoked_at) {
      await sb.from('ledger_inbound_keys').update({ last_used_at: new Date().toISOString() }).eq('id', row.id)
      return 'ok'
    }
  }

  if (secretSet) return 'no'
  // No secret: is any mailbox key on? A missing table counts as none.
  const { count, error } = await sb
    .from('ledger_inbound_keys')
    .select('id', { count: 'exact', head: true })
    .is('revoked_at', null)
  return !error && (count ?? 0) > 0 ? 'no' : 'not_set'
}

function obj(v: unknown): Loose {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Loose) : {}
}

function text(v: unknown): string | null {
  if (v == null || typeof v === 'object') return null
  const s = String(v).trim()
  return s || null
}

/** "Name <a@b.com>", a plain address, or { address, name }. */
function sender(v: unknown): string | null {
  if (v && typeof v === 'object') {
    const o = v as Loose
    const address = text(o.address ?? o.email)
    const name = text(o.name)
    return name && address ? `${name} <${address}>` : (address ?? name)
  }
  return text(v)?.slice(0, 320) ?? null
}

function guessMime(name: string | null): string | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name ?? '')?.[1]?.toLowerCase()
  if (!ext) return null
  if (ext === 'pdf') return 'application/pdf'
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (['png', 'heic', 'heif', 'webp', 'tiff'].includes(ext)) return `image/${ext}`
  if (ext === 'tif') return 'image/tiff'
  return null
}

/** Letters, digits, dot, dash and underscore only; never a path. */
function safeName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(-80)
  return cleaned || 'invoice'
}

function fromBase64(encoded: string): Uint8Array {
  const clean = encoded.replace(/^data:[^,]*,/, '').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(clean)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const exact = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const digest = await crypto.subtle.digest('SHA-256', exact)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Compare two strings without stopping at the first difference. */
function sameText(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  let diff = x.length ^ y.length
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return diff === 0
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
