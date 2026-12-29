import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyPayout, type PayoutDetails } from '@/domain/referrerPayout'
import type { ReferralPerson } from '@/domain/referrals'

/**
 * Bank details must go to the database or stay in memory, and nowhere else.
 * Everything here is made up.
 */

const fake = vi.hoisted(() => ({
  configured: false,
  can: true,
  client: null as unknown,
  persistReferrer: vi.fn(async () => true),
}))

vi.mock('@/lib/db/client', () => ({ canPersist: () => fake.configured, db: () => fake.client }))
vi.mock('@/lib/staffStore', () => ({
  sessionCan: (s: string) => s === 'financials' && fake.can,
  getSession: () => ({ id: 's1', name: 'Money Example' }),
}))
vi.mock('@/lib/db/referrersDb', () => ({ persistReferrer: fake.persistReferrer }))

const { __resetPayoutForTests, addW9, loadPayout, openW9, savePayout } = await import('@/lib/referrerPayoutStore')

const ACCOUNT = '000111222333'
const jordan: ReferralPerson = {
  id: 'ref-1',
  name: 'Jordan Example',
  email: '',
  cell: '',
  share_mode: 'percent_margin',
  share_value: 8,
  notes: '',
  active: true,
  created_at: '2026-01-01T00:00:00.000Z',
}
const details: PayoutDetails = {
  ...emptyPayout(),
  payee_name: 'Jordan Example',
  routing_number: '123456780',
  account_number: ACCOUNT,
}
const pdf = () => new File(['%PDF-1.4'], 'w9 signed.pdf', { type: 'application/pdf' })

const stored = new Map<string, string>()
const logged: unknown[] = []

beforeEach(() => {
  __resetPayoutForTests()
  Object.assign(fake, { configured: false, can: true, client: null })
  fake.persistReferrer.mockClear()
  stored.clear()
  logged.length = 0
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => void stored.set(k, v),
    removeItem: (k: string) => void stored.delete(k),
  })
  for (const how of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, how).mockImplementation((...args) => void logged.push(...args))
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const nothingLeaked = () => {
  expect(logged).toEqual([])
  expect([...stored.values()]).toEqual([])
}

describe('with no database', () => {
  it('keeps details and W-9s in memory only, newest W-9 first', async () => {
    const saved = await savePayout(jordan, details)
    expect(saved).toMatchObject({ ok: true, value: { account_number: ACCOUNT, updated_by_name: 'Money Example' } })
    await addW9(jordan, pdf(), '2026-03-01')
    const second = await addW9(jordan, pdf(), '2026-06-01')
    const onFile = await loadPayout('ref-1')
    if (!onFile.ok || !second.ok) throw new Error('should load')
    expect(onFile.value.payout!.account_number).toBe(ACCOUNT)
    expect(onFile.value.w9s.map((w) => w.received_on)).toEqual(['2026-06-01', '2026-03-01'])
    expect((await openW9(second.value)).ok).toBe(true)
    nothingLeaked()
  })

  it('turns away staff without Financials', async () => {
    await savePayout(jordan, details)
    fake.can = false
    const refused = { ok: false, problem: 'no_access' }
    expect(await loadPayout('ref-1')).toEqual(refused)
    expect(await savePayout(jordan, details)).toEqual(refused)
    expect(await addW9(jordan, pdf(), '2026-03-01')).toEqual(refused)
  })

  it('takes a PDF or a photo and nothing else', async () => {
    const page = new File(['<script>'], 'w9.html', { type: 'text/html' })
    expect(await addW9(jordan, page, '2026-03-01')).toEqual({ ok: false, problem: 'failed' })
  })
})

type Answer = { data?: unknown; error?: { code?: string; message?: string; details?: string } | null }

/** Just enough of the client: each table call answers with the next thing queued for it. */
function client(answers: Record<string, Answer[]>, can = true, signedIn = true) {
  const calls: Array<{ on: string; what: string; body?: unknown }> = []
  const next = (key: string) => {
    const a = answers[key]?.shift() ?? { data: null, error: null }
    return { data: a.data ?? null, error: a.error ?? null }
  }
  const from = (table: string) => {
    let what = 'select'
    const chain: Record<string, unknown> = {}
    const end = () => Promise.resolve(next(`${table}.${what}`))
    for (const step of ['select', 'eq', 'order']) chain[step] = () => chain
    for (const write of ['insert', 'update'] as const) {
      chain[write] = (body: unknown) => {
        what = write
        calls.push({ on: table, what, body })
        return chain
      }
    }
    chain.maybeSingle = end
    chain.single = end
    chain.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => end().then(ok, no)
    return chain
  }
  return {
    calls,
    from,
    rpc: async (name: string, args: unknown) => {
      calls.push({ on: name, what: 'rpc', body: args })
      return { data: can, error: null }
    },
    auth: { getSession: async () => ({ data: { session: signedIn ? {} : null } }) },
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, _file: File, options: unknown) => {
          calls.push({ on: bucket, what: 'upload', body: { path, options } })
          return next(`${bucket}.upload`)
        },
        createSignedUrl: async (path: string, seconds: number) => {
          calls.push({ on: bucket, what: 'link', body: { path, seconds } })
          return next(`${bucket}.link`)
        },
      }),
    },
  }
}

describe('with a database', () => {
  beforeEach(() => {
    fake.configured = true
  })

  it('asks the database who this is before reading, so "no access" never looks like "none on file"', async () => {
    fake.client = client({}, true, false)
    expect(await loadPayout('ref-1')).toEqual({ ok: false, problem: 'signed_out' })
    const c = client({}, false)
    fake.client = c
    expect(await loadPayout('ref-1')).toEqual({ ok: false, problem: 'no_access' })
    expect(c.calls).toEqual([{ on: 'staff_can', what: 'rpc', body: { section: 'financials' } }])
  })

  it('changes the row, or adds one when there is none, and never sends the stamp', async () => {
    const c = client({ 'referrer_payout.insert': [{ data: { ...details, updated_at: 'now', updated_by_name: 'Money Example' } }] })
    fake.client = c
    expect((await savePayout(jordan, details)).ok).toBe(true)
    expect(c.calls.map((x) => x.what)).toEqual(['update', 'insert'])
    for (const call of c.calls) expect(Object.keys(call.body as object).join()).not.toMatch(/updated/)
    nothingLeaked()
  })

  it('passes on a reason and never what the database said', async () => {
    const loud = { code: '23514', message: `bad row ${ACCOUNT}`, details: `Failing row contains (${ACCOUNT})` }
    fake.client = client({ 'referrer_payout.update': [{ error: loud }] })
    const r = await savePayout(jordan, details)
    expect(r).toEqual({ ok: false, problem: 'failed' })
    fake.client = {
      from: () => {
        throw new Error(`network ${ACCOUNT}`)
      },
    }
    expect(await savePayout(jordan, details)).toEqual({ ok: false, problem: 'failed' })
    nothingLeaked()
  })

  it('says when the database update is not in yet', async () => {
    fake.client = client({ 'referrer_payout.select': [{ error: { code: 'PGRST205' } }] })
    expect(await loadPayout('ref-1')).toEqual({ ok: false, problem: 'not_ready' })
  })

  it('sends a brand new referrer up first when their row is not there yet', async () => {
    fake.client = client({
      'referrer_payout.insert': [{ error: { code: '23503' } }, { data: details }],
    })
    expect((await savePayout(jordan, details)).ok).toBe(true)
    expect(fake.persistReferrer).toHaveBeenCalledTimes(1)
  })

  it('stores a W-9 privately under its id, never over another, and opens it for two minutes', async () => {
    const c = client({
      'referrer_w9.insert': [{ data: { id: '11111111-1111-4111-8111-111111111111', mime_type: 'application/pdf' } }],
      'referrer-w9.link': [{ data: { signedUrl: 'https://files.test/w9' } }],
    })
    fake.client = c
    const r = await addW9(jordan, pdf(), '2026-03-01')
    if (!r.ok) throw new Error('should save')
    const upload = c.calls[0]!.body as { path: string; options: { upsert: boolean } }
    expect(upload.path).toMatch(/^[0-9a-f-]{36}\.pdf$/)
    expect(upload.options.upsert).toBe(false)
    expect(await openW9(r.value)).toEqual({ ok: true, value: 'https://files.test/w9' })
    expect((c.calls.at(-1)!.body as { seconds: number }).seconds).toBe(120)
    nothingLeaked()
  })
})
