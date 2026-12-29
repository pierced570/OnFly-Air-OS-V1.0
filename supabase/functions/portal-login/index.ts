/**
 * Client portal sign-in: a code emailed to the client's own mailbox.
 *
 *   POST { action: 'request_code', email, company?, next? }
 *   POST { action: 'verify_code', email, code, company? } -> { token, session }
 *   POST { action: 'session' | 'trips' | 'save_account' | 'choose_company' | 'sign_out', token, ... }
 *
 * The rules are in core.ts. Deploy with JWT verification OFF: people call it
 * before they are signed in, and it checks everything itself. A portal
 * sign-in is not a database sign-in: the token means nothing outside this
 * function, so a client never becomes a signed-in database user.
 *
 * Needs migration 0066_portal_sign_in.sql.
 * Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (provided), RESEND_API_KEY
 * and EMAIL_FROM (same as send-email). Optional: PORTAL_LOGIN_PEPPER.
 *
 * Codes, tokens and email addresses are never logged.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1'
import {
  handlePortalLogin,
  type AccountPatch,
  type ClientRow,
  type PortalLoginDeps,
  type TripCard,
} from './core.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

/** The app's own addresses. A link in an email never points anywhere else. */
const APP_ORIGINS = [
  'https://ofaops.onflyair.com',
  'https://app.onflyair.com',
  'https://on-fly-air-os-v1-0.vercel.app',
]

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

type Row = Record<string, unknown>
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

function buildDeps(url: string, serviceKey: string, origin: string): PortalLoginDeps {
  const sb = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
    if (r.error) throw new Error(`${what}: ${r.error.message}`)
    return r.data
  }

  return {
    now: () => Date.now(),
    randomUint32: () => crypto.getRandomValues(new Uint32Array(1))[0]!,
    randomToken: () =>
      btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, ''),
    pepper: Deno.env.get('PORTAL_LOGIN_PEPPER')?.trim() || serviceKey,
    origin,

    async listClients(): Promise<ClientRow[]> {
      const rows = must(
        'client list',
        await sb
          .from('clients')
          .select('id,legacy_key,name,invoice_email,profile,client_contacts(email)')
          .order('name')
          .limit(1000),
      ) as Row[]
      return (rows ?? []).map((r) => ({
        id: String(r.id),
        legacy_key: text(r.legacy_key),
        name: String(r.name ?? ''),
        invoice_email: text(r.invoice_email),
        contact_emails: [
          ...((r.client_contacts as Row[] | null) ?? []).map((c) => text(c.email)),
          text((r.profile as Row | null)?.primary_email),
        ].filter((e): e is string => Boolean(e)),
        profile: r.profile && typeof r.profile === 'object' ? (r.profile as ClientRow['profile']) : {},
      }))
    },

    async codeTimes(email, sinceMs) {
      const rows = must(
        'code history',
        await sb
          .from('portal_login_codes')
          .select('created_at')
          .eq('email', email)
          .gte('created_at', new Date(sinceMs).toISOString()),
      ) as Row[]
      return rows.map((r) => Date.parse(String(r.created_at))).filter(Number.isFinite)
    },

    async codesForClientSince(clientId, sinceMs) {
      const { count, error } = await sb
        .from('portal_login_codes')
        .select('id', { count: 'exact', head: true })
        .eq('client_id', clientId)
        .gte('created_at', new Date(sinceMs).toISOString())
      if (error) throw new Error(`code count: ${error.message}`)
      return count ?? 0
    },

    async insertCode(row) {
      const saved = must(
        'code save',
        await sb.from('portal_login_codes').insert(row).select('id').single(),
      ) as Row
      return String(saved.id)
    },

    async takeAttempt(email) {
      const rows = must(
        'attempt',
        await sb.rpc('portal_login_take_attempt', { p_email: email }),
      ) as Row[] | null
      return (rows ?? []).map((r) => ({
        id: String(r.id),
        code_hash: String(r.code_hash),
        attempts: Number(r.attempts),
      }))
    },

    async markCodeUsed(id, usedAt) {
      const rows = must(
        'code close',
        await sb
          .from('portal_login_codes')
          .update({ used_at: usedAt })
          .eq('id', id)
          .is('used_at', null)
          .select('id'),
      ) as Row[]
      return rows.length === 1
    },

    async voidCodes(email, usedAt) {
      must(
        'code clear',
        await sb
          .from('portal_login_codes')
          .update({ used_at: usedAt })
          .eq('email', email)
          .is('used_at', null),
      )
    },

    async prune(olderThan) {
      await sb.from('portal_login_codes').delete().lt('created_at', olderThan)
      await sb.from('portal_sessions').delete().lt('expires_at', olderThan)
    },

    async insertSession(row) {
      must('session save', await sb.from('portal_sessions').insert(row))
    },

    async findSession(tokenHash) {
      const r = must(
        'session read',
        await sb
          .from('portal_sessions')
          .select('id,email,client_id,expires_at,last_seen_at')
          .eq('token_hash', tokenHash)
          .is('ended_at', null)
          .maybeSingle(),
      ) as Row | null
      return r
        ? {
            id: String(r.id),
            email: String(r.email),
            client_id: String(r.client_id),
            expires_at: String(r.expires_at),
            last_seen_at: String(r.last_seen_at),
          }
        : null
    },

    async touchSession(id, patch) {
      must('session touch', await sb.from('portal_sessions').update(patch).eq('id', id))
    },

    async endSession(tokenHash, at) {
      must(
        'session end',
        await sb
          .from('portal_sessions')
          .update({ ended_at: at })
          .eq('token_hash', tokenHash)
          .is('ended_at', null),
      )
    },

    async tripsFor(client, view): Promise<TripCard[]> {
      // Only what a client may see is named here. A trip saved before its
      // client reached the database carries the desk's id instead.
      const keys = client.keys.filter((k) => /^[A-Za-z0-9_-]{1,100}$/.test(k))
      const byKey = keys.length
        ? `,and(client_id.is.null,session_meta->>client_key.in.(${keys.join(',')}))`
        : ''
      let q = sb
        .from('trips')
        .select(
          'id,ref,state,lane_label,payload_summary,ready_label,updated_at,po_number,code:session_meta->>code',
        )
        .is('discarded_at', null)
        .or(`client_id.eq.${client.id}${byKey}`)
      q =
        view === 'history'
          ? q.in('state', ['delivered', 'invoiced', 'closed', 'lost', 'cancelled'])
          : q.not('state', 'in', '(closed,lost,cancelled)')
      const rows = must(
        'trips',
        await q.order('ref', { ascending: false }).limit(view === 'history' ? 100 : 50),
      ) as Row[]
      return rows.map((r) => ({
        id: String(r.id),
        ref: Number(r.ref ?? 0),
        state: String(r.state ?? ''),
        lane_label: text(r.lane_label),
        payload_summary: text(r.payload_summary),
        ready_label: text(r.ready_label),
        updated_at: text(r.updated_at),
        po_number: text(r.po_number),
        code: text(r.code),
        client_id: client.keys[0] ?? client.id,
      }))
    },

    async saveAccount(client, patch: AccountPatch) {
      const { invoice_email, ...profile } = patch
      const { error } = await sb
        .from('clients')
        .update({
          ...(invoice_email ? { invoice_email } : {}),
          profile: { ...client.profile, ...profile },
        })
        .eq('id', client.id)
      if (error) console.error('[portal-login] account save failed', error.message)
      return !error
    },

    /** Straight to Resend, with the secrets send-email already uses. */
    async sendEmail(to, mail) {
      const apiKey = Deno.env.get('RESEND_API_KEY')
      if (!apiKey) {
        console.error('[portal-login] RESEND_API_KEY not configured')
        return false
      }
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: Deno.env.get('EMAIL_FROM') ?? 'OnFly Air <onboarding@resend.dev>',
          to: [to],
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
        }),
      })
      if (!res.ok) {
        const why = (await res.json().catch(() => ({}))) as { name?: string }
        console.error('[portal-login] email refused', res.status, String(why.name ?? '').slice(0, 60))
        return false
      }
      return true
    },

    log(event, detail) {
      console.info('[portal-login]', event, JSON.stringify(detail ?? {}))
    },
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ ok: false, error: 'bad_request' }, 405)

  const url = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!url || !serviceKey) {
    console.error('[portal-login] Supabase env missing')
    return json({ ok: false, error: 'server_error' }, 500)
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return json({ ok: false, error: 'bad_request' })
  }

  const asked = req.headers.get('Origin') ?? ''
  const origin = APP_ORIGINS.includes(asked) ? asked : APP_ORIGINS[0]!
  try {
    return json(await handlePortalLogin(body, buildDeps(url, serviceKey, origin)))
  } catch (e) {
    console.error('[portal-login]', e instanceof Error ? e.message : 'failed')
    return json({ ok: false, error: 'server_error' }, 500)
  }
})
