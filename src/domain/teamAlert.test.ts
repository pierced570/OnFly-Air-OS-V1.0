/** What the team's phones are told, and when they stay quiet. Made-up people. */
import { describe, expect, it } from 'vitest'
import { alertKind, appleToken, buildMessage, keyProblem, pemBytes, phonesFor, readAnswer, readCheck, stillTrue, type AlertRequest, type Phone } from '../../supabase/functions/team-alert/core'

const R: AlertRequest = { id: 'r1', kind: 'firm', status: 'new', client_name: 'Northwind', email: 'ops@northwind.test', lane: 'KCAK→KMDW', summary: '2 skids', taken_by_name: null }
const opts = { topic: 'com.example.app', nowS: 1000, waiting: 2 }
const phone = (id: string, staff_id: string, alerts: Phone['alerts'] = {}): Phone => ({ id, staff_id, push_token: id, sandbox: false, alerts })

describe('team alert', () => {
  it('rings loudly, breaks through a quiet phone, and never rings late', () => {
    const m = buildMessage('ring', R, opts)
    expect(m.body).toMatchObject({ request_id: 'r1', aps: { alert: { title: 'New request: Northwind', body: 'KCAK→KMDW · 2 skids' }, sound: 'ring.wav', category: 'REQUEST', 'interruption-level': 'time-sensitive', badge: 2 } })
    expect(m.headers).toMatchObject({ 'apns-priority': '10', 'apns-expiration': '1040', 'apns-collapse-id': 'r1', 'apns-topic': 'com.example.app' })
  })

  it('says who took it, with no sound, in place of the ring', () => {
    const m = buildMessage('taken', { ...R, status: 'taken', taken_by_name: 'Sam Example' }, opts)
    const aps = (m.body as { aps: Record<string, unknown> }).aps
    expect(aps.alert).toMatchObject({ title: 'Sam has it' })
    expect(aps).not.toHaveProperty('sound')
    expect(m.headers['apns-collapse-id']).toBe('r1')
  })

  it('does not ring for a request that was just taken, or an estimate', () => {
    expect(stillTrue('ring', R)).toBe(true)
    expect(stillTrue('ring', { ...R, status: 'taken' })).toBe(false)
    expect(stillTrue('ring', { ...R, kind: 'estimate' })).toBe(false)
    expect(stillTrue('estimate', { ...R, kind: 'estimate' })).toBe(true)
    expect(stillTrue('taken', R)).toBe(false)
  })

  it('reaches active staff who want it, and nobody who left', () => {
    const phones = [phone('a', 'amy'), phone('b', 'bo', { requests: false }), phone('c', 'left'), phone('d', 'amy', { estimates: false }), phone('e', 'amy', null)]
    expect(phonesFor('ring', phones, new Set(['amy', 'bo'])).map((p) => p.id)).toEqual(['a', 'd', 'e'])
    expect(phonesFor('estimate', phones, new Set(['amy', 'bo'])).map((p) => p.id)).toEqual(['a', 'b', 'e'])
  })

  it('reads Apple’s answers', () => {
    expect([readAnswer(200, ''), readAnswer(410, 'Unregistered'), readAnswer(400, 'BadDeviceToken'), readAnswer(503, 'x')]).toEqual(['sent', 'gone', 'other_server', 'failed'])
    expect([alertKind('ring'), alertKind('boom'), alertKind(null)]).toEqual(['ring', null, null])
  })

  it('signs a pass Apple can check, from the key file pasted either way', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const raw = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))))
    const pem = `-----BEGIN PRIVATE KEY-----\n${raw.replace(/(.{64})/g, '$1\n')}\n-----END PRIVATE KEY-----\n`
    expect([...pemBytes(pem.replace(/\n/g, '\\n'))]).toEqual([...pemBytes(pem)])
    const jwt = await appleToken({ pem, keyId: 'KEY1234567', teamId: 'TEAM123456' }, 1000)
    const [h, b, s] = jwt.split('.') as [string, string, string]
    const un = (x: string) => Uint8Array.from(atob(x.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
    expect(JSON.parse(new TextDecoder().decode(un(h)))).toEqual({ alg: 'ES256', kid: 'KEY1234567' })
    expect(JSON.parse(new TextDecoder().decode(un(b)))).toEqual({ iss: 'TEAM123456', iat: 1000 })
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, un(s), new TextEncoder().encode(`${h}.${b}`))).toBe(true)
  })

  it('reads whether Apple accepts the key, without ringing anyone', () => {
    expect(readCheck(400, 'BadDeviceToken')).toBe('ok')
    expect(readCheck(403, 'InvalidProviderToken')).toMatch(/does not know this key/)
    expect(readCheck(403, 'BadEnvironmentKeyInToken')).toMatch(/kind of build/)
    expect(readCheck(503, '')).toBe('503')
  })

  it('spots a value in the wrong box', () => {
    const k = { pem: '-----BEGIN PRIVATE KEY-----\nMIGTAgEAMBMG', keyId: 'ABCDE12345', teamId: 'ZYXWV98765' }
    expect(keyProblem(k)).toBeNull()
    expect(keyProblem({ ...k, keyId: 'OnFly alerts' })).toMatch(/APNS_KEY_ID should be ten.*spaces/)
    expect(keyProblem({ ...k, teamId: k.keyId })).toMatch(/same value/)
    expect(keyProblem({ ...k, keyId: k.pem, pem: k.keyId })).toMatch(/looks like the key file.*APNS_KEY does not look/)
  })
})
