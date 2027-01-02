/**
 * team-alert — what to say, to which phones, and what Apple's answer means.
 * No Deno and no network here: src/domain/teamAlert.test.ts runs it.
 */

export type AlertKind = 'ring' | 'estimate' | 'taken'

export type AlertRequest = {
  id: string
  kind: 'estimate' | 'firm'
  status: string
  client_name: string | null
  email: string | null
  lane: string
  summary: string
  taken_by_name: string | null
}

export type Phone = { id: string; staff_id: string; push_token: string; sandbox: boolean; alerts: { requests?: boolean; estimates?: boolean } | null }

export type ApnsMessage = { headers: Record<string, string>; body: Record<string, unknown> }

export function alertKind(v: unknown): AlertKind | null {
  return v === 'ring' || v === 'estimate' || v === 'taken' ? v : null
}

/** A ring for a request someone just took is worse than no ring. */
export function stillTrue(kind: AlertKind, r: AlertRequest): boolean {
  if (kind === 'ring') return r.kind === 'firm' && r.status === 'new'
  if (kind === 'estimate') return r.kind === 'estimate' && r.status === 'new'
  return r.status !== 'new'
}

export function phonesFor(kind: AlertKind, phones: Phone[], activeStaff: ReadonlySet<string>): Phone[] {
  return phones.filter((p) => activeStaff.has(p.staff_id) && (kind === 'estimate' ? p.alerts?.estimates !== false : p.alerts?.requests !== false))
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

export function buildMessage(kind: AlertKind, r: AlertRequest, opts: { topic: string; nowS: number; waiting: number }): ApnsMessage {
  const who = clip(r.client_name?.trim() || r.email?.trim() || 'A client', 60)
  const what = clip([r.lane.trim(), r.summary.trim()].filter(Boolean).join(' · '), 140)
  const aps: Record<string, unknown> = { 'thread-id': 'requests', badge: opts.waiting }
  if (kind === 'ring') {
    Object.assign(aps, {
      alert: { title: `New request: ${who}`, body: what || 'Tap to see it.' },
      // 28 seconds long, inside the app. The next one starts as it ends.
      sound: 'ring.wav',
      category: 'REQUEST',
      'interruption-level': 'time-sensitive',
      'relevance-score': 1,
    })
  } else if (kind === 'estimate') {
    Object.assign(aps, { alert: { title: `${who} asked for an estimate`, body: what }, sound: 'default', 'interruption-level': 'active' })
  } else {
    const by = r.taken_by_name?.trim().split(/\s+/)[0]
    Object.assign(aps, { alert: { title: by ? `${by} has it` : 'Request closed', body: [who, what].filter(Boolean).join(' · ') }, 'interruption-level': 'passive' })
  }
  return {
    headers: {
      'apns-topic': opts.topic,
      'apns-push-type': 'alert',
      'apns-priority': kind === 'taken' ? '5' : '10',
      // A phone that was off must not start ringing an hour later.
      'apns-expiration': String(opts.nowS + (kind === 'ring' ? 40 : 3600)),
      // One banner per request: each new word replaces the last.
      'apns-collapse-id': r.id,
    },
    body: { aps, request_id: r.id, kind },
  }
}

export type ApnsOutcome = 'sent' | 'gone' | 'other_server' | 'failed'

export function readAnswer(status: number, reason: string): ApnsOutcome {
  if (status === 200) return 'sent'
  if (status === 410 || reason === 'Unregistered') return 'gone'
  // The token belongs to Apple's other server (a test build, or a real one).
  if (reason === 'BadDeviceToken' || reason === 'BadEnvironmentKeyInToken') return 'other_server'
  return 'failed'
}

const b64url = (b: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** The key file exactly as Apple gives it, or pasted onto one line. */
export function pemBytes(pem: string): Uint8Array {
  return Uint8Array.from(atob(pem.replace(/-----[A-Z ]+-----/g, '').replace(/\\n|\s/g, '')), (c) => c.charCodeAt(0))
}

/** The pass Apple wants with every message. Good for an hour. */
export async function appleToken(key: { pem: string; keyId: string; teamId: string }, nowS: number): Promise<string> {
  const enc = new TextEncoder()
  const head = b64url(enc.encode(JSON.stringify({ alg: 'ES256', kid: key.keyId })))
  const body = b64url(enc.encode(JSON.stringify({ iss: key.teamId, iat: nowS })))
  const k = await crypto.subtle.importKey('pkcs8', pemBytes(key.pem) as BufferSource, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k, enc.encode(`${head}.${body}`))
  return `${head}.${body}.${b64url(sig)}`
}

/** What Apple's answer about a made-up phone says of our key. */
export function readCheck(status: number, reason: string): string {
  if (status === 200 || reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic' || reason === 'Unregistered') return 'ok'
  if (reason === 'InvalidProviderToken') return 'Apple does not know this key: the key, its id and the team id do not belong together'
  if (reason === 'TopicDisallowed') return 'the key is not for this app'
  if (/Environment/.test(reason)) return 'the key is not for this kind of build'
  return `${status} ${reason}`.trim()
}

/** Values in the wrong box, said plainly and without showing them. Null when they look right. */
export function keyProblem(key: { pem: string; keyId: string; teamId: string }): string | null {
  const said = (name: string, v: string) =>
    /^[A-Z0-9]{10}$/.test(v)
      ? []
      : [`${name} should be ten capital letters and numbers, and ${/BEGIN|^MIG/.test(v) ? 'looks like the key file' : /^[0-9a-f]{8}-/i.test(v) ? 'looks like the issuer id' : /\s/.test(v) ? `has spaces in it (${v.length} characters)` : /^[A-Za-z0-9]{10}$/.test(v) ? 'has small letters' : `has ${v.length} characters`}`]
  const all = [...said('APNS_KEY_ID', key.keyId), ...said('APNS_TEAM_ID', key.teamId)]
  if (!/^(-----BEGIN PRIVATE KEY-----)?\s*MIG/.test(key.pem)) all.push('APNS_KEY does not look like the text of a key file')
  if (!all.length && key.keyId === key.teamId) all.push('APNS_KEY_ID and APNS_TEAM_ID are the same value')
  return all.length ? all.join('. ') : null
}
