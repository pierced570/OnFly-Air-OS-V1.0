/**
 * The portal-login server function's rules, run against a made-up database,
 * plus a guard that its copy of the matching rules agrees with the app's.
 */

import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  PORTAL_CODE_MAX_ATTEMPTS,
  PORTAL_CODES_PER_HOUR,
  PORTAL_SESSION_TTL_MS,
  clientsForEmail,
  handlePortalLogin,
  portalDomainsOf,
  safeNext,
  slugOf,
  type ClientRow,
  type PortalLoginDeps,
  type TripCard,
} from '../../supabase/functions/portal-login/core.ts'
import { effectivePortalDomains, resolveAllClientIdsByPortalEmail } from './portalDomains'
import { portalSlugFromClient } from './portalShareLinks'

const client = (over: Partial<ClientRow> & { id: string; name: string }): ClientRow => ({
  legacy_key: null,
  invoice_email: null,
  contact_emails: [],
  profile: {},
  ...over,
})

const CLIENTS: ClientRow[] = [
  client({
    id: 'u-acme',
    legacy_key: 'client-acme0001',
    name: 'Acme Air',
    invoice_email: 'ap@acme.test',
    contact_emails: ['Dana@acme.test', 'shared@broker.test'],
    profile: { allowed_email_domains: ['acme.test'] },
  }),
  client({
    id: 'u-bravo',
    legacy_key: 'client-bravo002',
    name: 'Bravo & Sons',
    contact_emails: ['one@bravo.test', 'two@bravo.test', 'x@other.test', 'shared@broker.test'],
  }),
  client({ id: 'u-solo', name: 'Solo Owner', contact_emails: ['owner@gmail.com'] }),
  client({
    id: 'u-reg',
    name: 'Regional Co',
    invoice_email: 'bills@outside.test',
    contact_emails: ['one@parent.test', 'two@parent.test', 'bills@outside.test'],
    profile: { portal_people_only: true, allowed_email_domains: ['parent.test'] },
  }),
  client({
    id: 'u-twice',
    name: 'Twice Co',
    invoice_email: 'AP@billing.test',
    contact_emails: ['ops@twice.test', 'desk@twice.test', 'ap@billing.test'],
  }),
  client({ id: 'u-site', name: 'Site Co', profile: { website: 'https://www.siteco.test/about', dba: 'Site' } }),
]

type World = {
  deps: PortalLoginDeps
  mail: Array<{ to: string; subject: string; text: string; html: string }>
  codes: Array<{ id: string; email: string; client_id: string; code_hash: string; expires_at: string; at: number; attempts: number; used_at: string | null }>
  sessions: Array<{ id: string; token_hash: string; email: string; client_id: string; expires_at: string; last_seen_at: string; ended_at: string | null }>
  trips: Record<string, TripCard[]>
  saved: unknown[]
  logs: string[]
  clock: { now: number }
  clients: { list: ClientRow[] }
  mailOk: { ok: boolean }
}

function world(): World {
  const clock = { now: Date.parse('2030-05-01T12:00:00Z') }
  const clients = { list: CLIENTS }
  const mailOk = { ok: true }
  const w: Omit<World, 'deps'> = {
    mail: [], codes: [], sessions: [], trips: {}, saved: [], logs: [], clock, clients, mailOk,
  }
  let n = 0
  const deps: PortalLoginDeps = {
    now: () => clock.now,
    randomUint32: () => 424_242 + n * 7,
    randomToken: () => `tok${String(++n).padStart(3, '0')}${'a'.repeat(40)}`,
    pepper: 'pepper',
    origin: 'https://ofaops.onflyair.com',
    listClients: async () => clients.list,
    codeTimes: async (email, since) => w.codes.filter((c) => c.email === email && c.at >= since).map((c) => c.at),
    codesForClientSince: async (id, since) => w.codes.filter((c) => c.client_id === id && c.at >= since).length,
    insertCode: async (row) => {
      const id = `code-${w.codes.length + 1}`
      w.codes.push({ ...row, id, at: clock.now, attempts: 0, used_at: null })
      return id
    },
    takeAttempt: async (email) =>
      w.codes
        .filter((c) => c.email === email && !c.used_at && Date.parse(c.expires_at) > clock.now && c.attempts < 5)
        .map((c) => {
          c.attempts += 1
          return { id: c.id, code_hash: c.code_hash, attempts: c.attempts }
        }),
    markCodeUsed: async (id, at) => {
      const c = w.codes.find((x) => x.id === id && !x.used_at)
      if (c) c.used_at = at
      return Boolean(c)
    },
    voidCodes: async (email, at) => {
      for (const c of w.codes) if (c.email === email && !c.used_at) c.used_at = at
    },
    prune: async () => {},
    insertSession: async (row) => {
      w.sessions.push({ ...row, id: `s-${w.sessions.length + 1}`, last_seen_at: new Date(clock.now).toISOString(), ended_at: null })
    },
    findSession: async (h) => w.sessions.find((s) => s.token_hash === h && !s.ended_at) ?? null,
    touchSession: async (id, patch) => {
      Object.assign(w.sessions.find((s) => s.id === id)!, patch)
    },
    endSession: async (h, at) => {
      const s = w.sessions.find((x) => x.token_hash === h)
      if (s) s.ended_at = at
    },
    tripsFor: async (c, view) => (view === 'active' ? w.trips[c.id] ?? [] : []),
    saveAccount: async (c, patch) => {
      w.saved.push({ id: c.id, patch })
      return true
    },
    sendEmail: async (to, mail) => {
      if (!mailOk.ok) return false
      w.mail.push({ to, ...mail })
      return true
    },
    log: (event, detail) => w.logs.push(`${event} ${JSON.stringify(detail ?? {})}`),
  }
  return { ...w, deps }
}

let w: World
const ask = (body: Record<string, unknown>) => handlePortalLogin(body, w.deps) as Promise<Record<string, any>>
const codeIn = () => w.mail.at(-1)!.text.match(/code is (\d{6})/)![1]!

async function signIn(email: string, more: Record<string, unknown> = {}) {
  await ask({ action: 'request_code', email, ...more })
  return ask({ action: 'verify_code', email, code: codeIn(), ...more })
}

beforeEach(() => {
  w = world()
})

describe('asking for a code', () => {
  it('emails one to an address on file, and to anyone at the company', async () => {
    expect(await ask({ action: 'request_code', email: ' Dana@Acme.test ' })).toEqual({ ok: true })
    expect(await ask({ action: 'request_code', email: 'new.hire@acme.test' })).toEqual({ ok: true })
    expect(w.mail.map((m) => m.to)).toEqual(['dana@acme.test', 'new.hire@acme.test'])
    expect(w.mail[0]!.subject).toMatch(/^\d{6} is your OnFly Air sign-in code$/)
  })

  it('answers a stranger the same way and sends nothing', async () => {
    for (const email of ['who@nowhere.test', 'someone@gmail.com', 'x@other.test.evil']) {
      expect(await ask({ action: 'request_code', email })).toEqual({ ok: true })
    }
    expect(w.mail).toEqual([])
    expect(w.codes).toEqual([])
  })

  it('puts the button on the app’s own address, with the code after the #', async () => {
    await ask({ action: 'request_code', email: 'dana@acme.test', company: 'acme', next: '/portal/history' })
    const link = w.mail[0]!.text.match(/https:\S+/)![0]
    const url = new URL(link)
    expect(url.origin + url.pathname).toBe('https://ofaops.onflyair.com/portal/login')
    expect(url.search).toBe('?company=acme&next=%2Fportal%2Fhistory')
    expect(url.search).not.toContain(codeIn())
    expect(new URLSearchParams(url.hash.slice(1)).get('code')).toBe(codeIn())
  })

  it('sends nothing to someone at the parent company who is not listed', async () => {
    await ask({ action: 'request_code', email: 'stranger@parent.test' })
    expect(w.mail).toEqual([])
    await ask({ action: 'request_code', email: 'one@parent.test' })
    expect(w.mail.map((m) => m.to)).toEqual(['one@parent.test'])
  })

  it('still works from a company link whose name has since changed', async () => {
    expect((await signIn('one@parent.test', { company: 'old-name' })).session.client.name).toBe('Regional Co')
    expect(await ask({ action: 'request_code', email: 'one@parent.test', company: 'acme' })).toEqual({ ok: true })
    expect(w.mail).toHaveLength(1)
  })

  it('stops after five in an hour, and says so when the email will not go', async () => {
    for (let i = 0; i < PORTAL_CODES_PER_HOUR; i += 1) {
      expect(await ask({ action: 'request_code', email: 'dana@acme.test' })).toEqual({ ok: true })
    }
    expect(await ask({ action: 'request_code', email: 'dana@acme.test' })).toMatchObject({ ok: false, error: 'too_many' })
    w.clock.now += 61 * 60_000
    w.mailOk.ok = false
    expect(await ask({ action: 'request_code', email: 'dana@acme.test' })).toMatchObject({ ok: false, error: 'send_failed' })
    expect(w.codes.at(-1)!.used_at).not.toBeNull()
  })

  it('never logs an address, a code or a token', async () => {
    const res = await signIn('dana@acme.test')
    const all = w.logs.join('\n')
    expect(all).not.toContain('@')
    expect(all).not.toContain(w.mail[0]!.subject.slice(0, 6))
    expect(all).not.toContain(res.token)
  })
})

describe('using the code', () => {
  it('signs in to the right company and stores no code or token in the clear', async () => {
    const res = await signIn('dana@acme.test')
    expect(res).toMatchObject({
      ok: true,
      session: { email: 'dana@acme.test', client: { id: 'client-acme0001', db_id: 'u-acme', name: 'Acme Air' } },
    })
    expect(JSON.stringify(w.sessions)).not.toContain(res.token)
    expect(w.codes[0]!.code_hash).not.toContain(codeIn())
  })

  it('works once', async () => {
    await signIn('dana@acme.test')
    expect(await ask({ action: 'verify_code', email: 'dana@acme.test', code: codeIn() })).toMatchObject({ error: 'expired' })
  })

  it('does not work for another address, or after 15 minutes', async () => {
    await ask({ action: 'request_code', email: 'dana@acme.test' })
    expect(await ask({ action: 'verify_code', email: 'ap@acme.test', code: codeIn() })).toMatchObject({ error: 'expired' })
    w.clock.now += 15 * 60_000 + 1
    expect(await ask({ action: 'verify_code', email: 'dana@acme.test', code: codeIn() })).toMatchObject({ error: 'expired' })
  })

  it('gives up after five wrong guesses, even if the sixth is right', async () => {
    await ask({ action: 'request_code', email: 'dana@acme.test' })
    const wrong = codeIn() === '000001' ? '000002' : '000001'
    for (let left = PORTAL_CODE_MAX_ATTEMPTS - 1; left > 0; left -= 1) {
      expect(await ask({ action: 'verify_code', email: 'dana@acme.test', code: wrong })).toEqual({ ok: false, error: 'wrong_code', attempts_left: left })
    }
    expect(await ask({ action: 'verify_code', email: 'dana@acme.test', code: wrong })).toMatchObject({ error: 'too_many_attempts' })
    expect(await ask({ action: 'verify_code', email: 'dana@acme.test', code: codeIn() })).toMatchObject({ error: 'expired' })
  })

  it('keeps a company link to that company', async () => {
    await ask({ action: 'request_code', email: 'one@bravo.test', company: 'acme' })
    expect(w.mail).toEqual([])
    expect((await signIn('shared@broker.test', { company: 'bravo-and-sons' })).session.client.name).toBe('Bravo & Sons')
  })
})

describe('staying signed in', () => {
  it('shows only that company’s trips', async () => {
    const card = { id: 't1', ref: 7, client_id: 'client-acme0001' } as TripCard
    w.trips['u-acme'] = [card]
    const { token } = await signIn('dana@acme.test')
    expect(await ask({ action: 'trips', token })).toEqual({ ok: true, trips: [card] })
    const other = await signIn('one@bravo.test')
    expect(await ask({ action: 'trips', token: other.token })).toEqual({ ok: true, trips: [] })
    expect(await ask({ action: 'trips', token: 'x'.repeat(43) })).toMatchObject({ error: 'signed_out' })
    expect(await ask({ action: 'trips' })).toMatchObject({ error: 'signed_out' })
  })

  it('ends when they sign out, when 90 quiet days pass, and when the desk takes them off', async () => {
    const a = await signIn('dana@acme.test')
    await ask({ action: 'sign_out', token: a.token })
    expect(await ask({ action: 'session', token: a.token })).toMatchObject({ error: 'signed_out' })

    const b = await signIn('owner@gmail.com')
    w.clients.list = CLIENTS.map((c) => (c.id === 'u-solo' ? { ...c, contact_emails: [] } : c))
    expect(await ask({ action: 'session', token: b.token })).toMatchObject({ error: 'signed_out' })

    const c = await signIn('ap@acme.test')
    w.clock.now += 60 * 24 * 60 * 60_000
    expect(await ask({ action: 'session', token: c.token })).toMatchObject({ ok: true })
    w.clock.now += 60 * 24 * 60 * 60_000
    expect(await ask({ action: 'session', token: c.token })).toMatchObject({ ok: true })
    w.clock.now += PORTAL_SESSION_TTL_MS + 1
    expect(await ask({ action: 'session', token: c.token })).toMatchObject({ error: 'signed_out' })
  })

  it('opens the company with a trip going, and can switch between their own only', async () => {
    w.trips['u-bravo'] = [{ id: 't2' } as TripCard]
    const res = await signIn('shared@broker.test')
    expect(res.session.client.name).toBe('Bravo & Sons')
    expect(res.session.companies.map((c: { name: string }) => c.name)).toEqual(['Acme Air', 'Bravo & Sons'])
    const moved = await ask({ action: 'choose_company', token: res.token, client: 'client-acme0001' })
    expect(moved.session.client.name).toBe('Acme Air')
    expect(await ask({ action: 'choose_company', token: res.token, client: 'u-solo' })).toMatchObject({ error: 'bad_request' })
    expect((await ask({ action: 'session', token: res.token })).session.client.name).toBe('Acme Air')
  })

  it('saves account details, but not the company name', async () => {
    const { token } = await signIn('dana@acme.test')
    const res = await ask({ action: 'save_account', token, name: 'Hacked', front_desk_phone: '555 0100', invoice_email: 'Bills@acme.test' })
    expect(w.saved).toEqual([{ id: 'u-acme', patch: { invoice_email: 'bills@acme.test', front_desk_phone: '555 0100' } }])
    expect(res.session.client).toMatchObject({ name: 'Acme Air', front_desk_phone: '555 0100', invoice_email: 'bills@acme.test' })
    expect(await ask({ action: 'save_account', token, invoice_email: 'not an email' })).toMatchObject({ error: 'bad_email' })
  })
})

describe('the copied rules', () => {
  const forApp = (c: ClientRow) => ({
    id: c.id,
    name: c.name,
    invoice_email: c.invoice_email,
    contacts: c.contact_emails.map((email) => ({ email })),
    profile: c.profile as never,
  })

  it('match people to companies exactly as the app does', () => {
    const app = CLIENTS.map(forApp)
    for (const c of CLIENTS) {
      expect(portalDomainsOf(c), c.name).toEqual(effectivePortalDomains(forApp(c)))
      expect(slugOf(c), c.name).toBe(portalSlugFromClient(forApp(c)))
    }
    for (const email of ['dana@acme.test', 'new@acme.test', 'three@bravo.test', 'x@other.test', 'y@other.test', 'owner@gmail.com', 'me@gmail.com', 'shared@broker.test', 'a@siteco.test', 'pierce@onflyair.com', 'one@parent.test', 'stranger@parent.test', 'new@twice.test', 'someone@billing.test', 'ap@billing.test']) {
      expect(clientsForEmail(email, CLIENTS).map((c) => c.id), email).toEqual(resolveAllClientIdsByPortalEmail(email, app))
    }
  })

  it('agree with the database on how many guesses', () => {
    const sql = readFileSync(new URL('../../supabase/migrations/0066_portal_sign_in.sql', import.meta.url), 'utf8')
    expect(sql).toContain(`c.attempts < ${PORTAL_CODE_MAX_ATTEMPTS}`)
  })

  it('only ever send people to a portal page', () => {
    for (const ok of ['/portal', '/portal/history', '/portal/trips/ab-1', '/portal/request?mode=book']) expect(safeNext(ok)).toBe(ok)
    for (const bad of ['//evil.test', 'https://evil.test', '/portal//x', '/dispatch', '/portal/../dispatch', '/portal#x', null]) expect(safeNext(bad)).toBeNull()
  })
})
