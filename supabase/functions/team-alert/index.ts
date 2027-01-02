/**
 * Sends one alert to the team's iPhones through Apple.
 *
 *   POST { kind: 'ring' | 'estimate' | 'taken', request_id }   with x-team-knock
 *   POST { kind: 'check' }   does Apple accept the key? Rings nobody.
 *
 * Called only by the database (migration 0073), which proves itself with a
 * secret from the vault. Deploy with JWT verification OFF.
 *
 * Secrets, typed in by the owner from the Apple Developer account:
 *   APNS_KEY        the text of the .p8 key file
 *   APNS_KEY_ID     ten characters, shown next to the key
 *   APNS_TEAM_ID    ten characters, the account's team id
 *   APNS_TOPIC      the app's id (default com.skyiq.onflydispatch)
 * Without them it answers { sent: 0, off: true } and nothing else happens.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1'
import { alertKind, appleToken, buildMessage, keyProblem, phonesFor, readAnswer, readCheck, stillTrue, type AlertRequest, type Phone } from './core.ts'

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
const env = (k: string) => Deno.env.get(k)?.trim() ?? ''

let pass: { token: string; at: number } | null = null

async function send(token: string, sandbox: boolean, auth: string, msg: ReturnType<typeof buildMessage>) {
  const host = sandbox ? 'api.sandbox.push.apple.com' : 'api.push.apple.com'
  const res = await fetch(`https://${host}/3/device/${token}`, {
    method: 'POST',
    headers: { authorization: `bearer ${auth}`, 'content-type': 'application/json', ...msg.headers },
    body: JSON.stringify(msg.body),
  })
  const body = res.status === 200 ? {} : ((await res.json().catch(() => ({}))) as { reason?: string })
  const reason = String(body.reason ?? '')
  if (res.status !== 200) console.warn('[team-alert]', res.status, reason)
  return readAnswer(res.status, reason)
}

/** Asks Apple about a phone that does not exist: a good key is told just that. */
async function check() {
  const key = { pem: env('APNS_KEY'), keyId: env('APNS_KEY_ID'), teamId: env('APNS_TEAM_ID') }
  const missing = Object.entries({ APNS_KEY: key.pem, APNS_KEY_ID: key.keyId, APNS_TEAM_ID: key.teamId }).flatMap(([k, v]) => (v ? [] : [k]))
  // Names only, never values: a typo in a name shows here.
  if (missing.length) return { missing, similar: Object.keys(Deno.env.toObject()).filter((k) => /APN|APPLE|P8|ASC_|TEAM_ID|KEY_ID/i.test(k)) }
  const shape = keyProblem(key)
  if (shape) return { key: shape }
  const now = Math.floor(Date.now() / 1000)
  let auth: string
  try {
    auth = await appleToken(key, now)
  } catch {
    return { key: 'APNS_KEY is not a whole key' }
  }
  // A made-up phone each time, and Apple's own hiccups asked again.
  const ask = async (host: string, pass: string) => {
    for (let n = 0; ; n++) {
      const phone = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('')
      const res = await fetch(`https://${host}/3/device/${phone}`, {
        method: 'POST',
        headers: { authorization: `bearer ${pass}`, 'content-type': 'application/json', 'apns-topic': env('APNS_TOPIC') || 'com.skyiq.onflydispatch', 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-expiration': '0' },
        body: '{"aps":{"alert":"Check"}}',
      })
      const reason = String(((await res.json().catch(() => ({}))) as { reason?: string }).reason ?? '')
      if (res.status >= 500 && n < 2) {
        await new Promise((r) => setTimeout(r, 700))
        continue
      }
      return readCheck(res.status, reason)
    }
  }
  // The same question with a wrong key id: shows what Apple says to a stranger.
  const wrong = await appleToken({ ...key, keyId: 'AAAAAAAAAA' }, now)
  const [store, test, stranger] = await Promise.all([ask('api.push.apple.com', auth), ask('api.sandbox.push.apple.com', auth), ask('api.push.apple.com', wrong)])
  return { store, test, stranger }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST required' }, 405)
  const url = env('SUPABASE_URL')
  const sb = createClient(url, env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } })
  try {
    const { data: ok } = await sb.rpc('team_alert_knock_ok', { p_knock: req.headers.get('x-team-knock') ?? '' })
    if (ok !== true) return json({ error: 'not allowed' }, 401)

    const body = (await req.json().catch(() => ({}))) as { kind?: unknown; request_id?: unknown }
    if (body.kind === 'check') return json(await check())
    const kind = alertKind(body.kind)
    if (!kind || typeof body.request_id !== 'string') return json({ error: 'bad request' }, 400)

    const key = { pem: env('APNS_KEY'), keyId: env('APNS_KEY_ID'), teamId: env('APNS_TEAM_ID') }
    if (!key.pem || !key.keyId || !key.teamId) return json({ sent: 0, off: true })

    const [request, phones, staff, waiting] = await Promise.all([
      sb.from('trip_requests').select('id,kind,status,client_name,email,lane,summary,taken_by_name').eq('id', body.request_id).maybeSingle(),
      sb.from('staff_phones').select('id,staff_id,push_token,sandbox,alerts').is('gone_at', null),
      sb.from('staff_directory').select('id').eq('active', true),
      sb.from('trip_requests').select('id', { count: 'exact', head: true }).eq('status', 'new').eq('kind', 'firm'),
    ])
    const r = request.data as AlertRequest | null
    if (!r || !stillTrue(kind, r)) return json({ sent: 0, moot: true })

    const nowS = Math.floor(Date.now() / 1000)
    if (!pass || nowS - pass.at > 45 * 60) pass = { token: await appleToken(key, nowS), at: nowS }
    const auth = pass.token
    const msg = buildMessage(kind, r, { topic: env('APNS_TOPIC') || 'com.skyiq.onflydispatch', nowS, waiting: waiting.count ?? 0 })
    const to = phonesFor(kind, (phones.data ?? []) as Phone[], new Set((staff.data ?? []).map((s: { id: string }) => s.id)))

    let sent = 0
    await Promise.all(
      to.map(async (p) => {
        let sandbox = p.sandbox
        let got = await send(p.push_token, sandbox, auth, msg)
        if (got === 'other_server') {
          sandbox = !sandbox
          got = await send(p.push_token, sandbox, auth, msg)
          if (got === 'sent') await sb.from('staff_phones').update({ sandbox }).eq('id', p.id)
          // Neither server knows it: the app was removed from that phone.
          if (got === 'other_server') got = 'gone'
        }
        if (got === 'gone') await sb.from('staff_phones').update({ gone_at: new Date().toISOString() }).eq('id', p.id)
        if (got === 'sent') sent += 1
      }),
    )
    return json({ sent, phones: to.length })
  } catch (e) {
    console.error('[team-alert]', e instanceof Error ? e.message : 'failed')
    return json({ error: 'server error' }, 500)
  }
})
