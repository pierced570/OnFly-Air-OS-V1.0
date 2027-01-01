/**
 * Staff sign-in by one-time code.
 *
 *   POST { action: 'request_code', staff_id | phone | email, channel?: 'sms' | 'email' }
 *     -> { ok: true }                         always, unless a real person's
 *                                             code could not go out
 *     -> { ok: false, error: 'send_failed' | 'too_many' }
 *
 *   POST { action: 'verify_code', staff_id | phone | email, code }
 *     -> { ok: true, token_hash, staff: { id, name } }
 *     -> { ok: false, error: 'wrong_code' | 'expired' | 'too_many_attempts' | 'server_error' }
 *
 * Email and password (rules in password.ts):
 *   password | password_code | password_resend | setup_request | setup_finish
 * Needs migration 0071_staff_passwords.sql.
 *
 * The browser finishes with
 *   supabase.auth.verifyOtp({ token_hash, type: 'magiclink' })
 * which gives a real session whose token carries app_metadata.staff_id —
 * what public.is_staff() and public.staff_can() look for. Supabase sends no
 * email at any point: the token comes from the admin API.
 *
 * Deploy with JWT verification OFF (people call this before they have a
 * session); it checks everything itself and works with the service role
 * inside:
 *   npx supabase functions deploy staff-login --no-verify-jwt
 * or add to supabase/config.toml:
 *   [functions.staff-login]
 *   verify_jwt = false
 *
 * Needs migration 0045_staff_auth.sql, and send-sms deployed.
 *
 * Secrets:
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   provided by Supabase
 *   RESEND_API_KEY, EMAIL_FROM                same as send-email; only used
 *                                             for people who have an email
 *   (texts go through send-sms, which holds the RINGCENTRAL_* secrets)
 * Optional:
 *   STAFF_LOGIN_PEPPER       secret mixed into stored code hashes
 *                            (default: the service role key)
 *   STAFF_AUTH_EMAIL_DOMAIN  domain of the internal sign-in addresses
 *                            (default staff.onfly.invalid). Must be a domain
 *                            that can never receive mail.
 *
 * Codes, code hashes and tokens are never logged.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1'
import {
  STAFF_AUTH_EMAIL_DOMAIN,
  handleStaffLogin,
  type AuthUser,
  type AuthUserInput,
  type CodeRow,
  type StaffRow,
} from './core.ts'
import { handlePasswordLogin, type Credential, type PasswordDeps } from './password.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function asAuthUser(raw: unknown): AuthUser | null {
  if (!raw || typeof raw !== 'object') return null
  const u = raw as Record<string, unknown>
  if (typeof u.id !== 'string' || !u.id) return null
  return {
    id: u.id,
    email: typeof u.email === 'string' ? u.email : null,
    app_metadata: (u.app_metadata as Record<string, unknown> | null) ?? null,
    user_metadata: (u.user_metadata as Record<string, unknown> | null) ?? null,
  }
}

function buildDeps(url: string, serviceKey: string): PasswordDeps {
  const sb = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const credential = async (column: 'email' | 'staff_id', value: string): Promise<Credential | null> => {
    const { data, error } = await sb
      .from('staff_credentials')
      .select('staff_id,email,password_hash,locked_until')
      .eq(column, value)
      .maybeSingle()
    if (error) throw new Error(`sign-in read failed: ${error.message}`)
    return (data as Credential | null) ?? null
  }
  const must = (what: string, error: { message: string } | null) => {
    if (error) throw new Error(`${what}: ${error.message}`)
  }

  return {
    randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
    credentialByEmail: (email) => credential('email', email),
    credentialByStaff: (id) => credential('staff_id', id),
    async hasPassword(staffId) {
      return Boolean((await credential('staff_id', staffId))?.password_hash)
    },
    async savePassword(staffId, hash) {
      const at = new Date().toISOString()
      const { error } = await sb
        .from('staff_credentials')
        .update({ password_hash: hash, password_set_at: at, failed_count: 0, locked_until: null, updated_at: at })
        .eq('staff_id', staffId)
      must('password save failed', error)
    },
    async countFailure(staffId) {
      const { data, error } = await sb.rpc('staff_login_failed', { p_staff_id: staffId })
      must('failure count failed', error)
      return typeof data === 'string' ? data : null
    },
    async clearFailures(staffId) {
      const { error } = await sb.from('staff_credentials').update({ failed_count: 0, locked_until: null }).eq('staff_id', staffId)
      must('failure clear failed', error)
    },
    async trustedDevice(tokenHash) {
      const { data, error } = await sb
        .from('staff_trusted_devices')
        .update({ last_used_at: new Date().toISOString() })
        .eq('token_hash', tokenHash)
        .is('revoked_at', null)
        .select('staff_id,expires_at')
        .maybeSingle()
      must('device read failed', error)
      return (data as { staff_id: string; expires_at: string } | null) ?? null
    },
    async trustDevice(row) {
      const { error } = await sb.from('staff_trusted_devices').insert(row)
      must('device save failed', error)
    },
    async revokeDevices(staffId) {
      const { error } = await sb
        .from('staff_trusted_devices')
        .update({ revoked_at: new Date().toISOString() })
        .eq('staff_id', staffId)
        .is('revoked_at', null)
      must('device clear failed', error)
    },

    now: () => Date.now(),
    randomUint32: () => crypto.getRandomValues(new Uint32Array(1))[0]!,
    pepper: Deno.env.get('STAFF_LOGIN_PEPPER')?.trim() || serviceKey,
    emailDomain:
      Deno.env.get('STAFF_AUTH_EMAIL_DOMAIN')?.trim().toLowerCase() ||
      STAFF_AUTH_EMAIL_DOMAIN,

    async listActiveStaff(): Promise<StaffRow[]> {
      const { data, error } = await sb
        .from('staff_directory')
        .select('id,name,phone,email,is_admin,active')
        .eq('active', true)
      if (error) throw new Error(`roster read failed: ${error.message}`)
      return (data ?? []).map((r: Record<string, unknown>) => ({
        id: String(r.id),
        name: String(r.name ?? ''),
        phone: typeof r.phone === 'string' ? r.phone : null,
        email: typeof r.email === 'string' ? r.email : null,
        is_admin: r.is_admin === true,
        active: r.active !== false,
      }))
    },

    async recentCodeTimes(staffId, sinceMs) {
      const { data, error } = await sb
        .from('staff_login_codes')
        .select('created_at')
        .eq('staff_id', staffId)
        .gte('created_at', new Date(sinceMs).toISOString())
      if (error) throw new Error(`code history read failed: ${error.message}`)
      return (data ?? [])
        .map((r: Record<string, unknown>) => Date.parse(String(r.created_at)))
        .filter((t: number) => Number.isFinite(t))
    },

    async insertCode(row) {
      const { data, error } = await sb
        .from('staff_login_codes')
        .insert(row)
        .select('id')
        .single()
      if (error || !data) {
        throw new Error(`code save failed: ${error?.message ?? 'no row'}`)
      }
      return String((data as Record<string, unknown>).id)
    },

    async takeAttempt(staffId): Promise<CodeRow[]> {
      const { data, error } = await sb.rpc('staff_login_take_attempt', {
        p_staff_id: staffId,
      })
      if (error) throw new Error(`attempt count failed: ${error.message}`)
      return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
        id: String(r.id),
        code_hash: String(r.code_hash),
        attempts: Number(r.attempts),
      }))
    },

    async markCodeUsed(id, usedAt) {
      const { data, error } = await sb
        .from('staff_login_codes')
        .update({ used_at: usedAt })
        .eq('id', id)
        .is('used_at', null)
        .select('id')
      if (error) throw new Error(`code close failed: ${error.message}`)
      return (data ?? []).length === 1
    },

    async voidCodes(staffId, usedAt) {
      const { error } = await sb
        .from('staff_login_codes')
        .update({ used_at: usedAt })
        .eq('staff_id', staffId)
        .is('used_at', null)
      if (error) throw new Error(`code clear failed: ${error.message}`)
    },

    async pruneCodes(olderThan) {
      await sb.from('staff_login_codes').delete().lt('created_at', olderThan)
    },

    /** Through the project's own send-sms function (RingCentral). */
    async sendSms(toDigits, body) {
      const res = await fetch(`${url}/functions/v1/send-sms`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${serviceKey}`,
          apikey: serviceKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ to: toDigits, body }),
      })
      const result = (await res.json().catch(() => ({}))) as {
        id?: string
        error?: string
      }
      if (!res.ok || !result.id) {
        console.error(
          '[staff-login] send-sms failed',
          res.status,
          String(result.error ?? '').slice(0, 120),
        )
        return false
      }
      return true
    },

    /** Straight to Resend, with the secrets send-email already uses. */
    async sendEmail(to, subject, text) {
      const apiKey = Deno.env.get('RESEND_API_KEY')
      if (!apiKey) {
        console.error('[staff-login] RESEND_API_KEY not configured')
        return false
      }
      const from =
        Deno.env.get('EMAIL_FROM') ?? 'OnFly Air <onboarding@resend.dev>'
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ from, to: [to], subject, text }),
      })
      if (!res.ok) {
        console.error('[staff-login] Resend failed', res.status)
        return false
      }
      return true
    },

    async createAuthUser(email, input: AuthUserInput) {
      const { data, error } = await sb.auth.admin.createUser({
        email,
        email_confirm: true,
        app_metadata: input.app_metadata,
        user_metadata: input.user_metadata,
      })
      if (error) {
        // "Already registered" is the normal case on every sign-in after the
        // first. Anything else (for example the address being refused) is
        // worth seeing in the function log.
        const known =
          (error as { code?: string }).code === 'email_exists' ||
          /already/i.test(error.message)
        if (!known) {
          console.error('[staff-login] createUser failed', error.message)
        }
        return null
      }
      return asAuthUser(data?.user)
    },

    async generateMagicLink(email) {
      const { data, error } = await sb.auth.admin.generateLink({
        type: 'magiclink',
        email,
      })
      if (error) {
        console.error('[staff-login] generateLink failed', error.message)
        return null
      }
      const user = asAuthUser(data?.user)
      const hashedToken = data?.properties?.hashed_token
      if (!user || typeof hashedToken !== 'string' || !hashedToken) return null
      return {
        user,
        hashedToken,
        type: String(data?.properties?.verification_type ?? ''),
      }
    },

    async updateAuthUser(id, input: AuthUserInput) {
      const { error } = await sb.auth.admin.updateUserById(id, {
        app_metadata: input.app_metadata,
        user_metadata: input.user_metadata,
      })
      return !error
    },

    async deleteAuthUser(id) {
      const { error } = await sb.auth.admin.deleteUser(id)
      return !error
    },

    log(event, detail) {
      console.info('[staff-login]', event, JSON.stringify(detail ?? {}))
    },
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }
  if (req.method !== 'POST') {
    return json({ ok: false, error: 'bad_request' }, 405)
  }

  const url = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!url || !serviceKey) {
    console.error('[staff-login] Supabase env missing')
    return json({ ok: false, error: 'server_error' }, 500)
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return json({ ok: false, error: 'bad_request' })
  }

  try {
    const deps = buildDeps(url, serviceKey)
    return json((await handlePasswordLogin(body, deps)) ?? (await handleStaffLogin(body, deps)))
  } catch (e) {
    console.error('[staff-login]', e instanceof Error ? e.message : 'failed')
    return json({ ok: false, error: 'server_error' }, 500)
  }
})
