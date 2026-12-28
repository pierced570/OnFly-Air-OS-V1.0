import { describe, expect, it, vi } from 'vitest'
import type { EmailMessage } from '@/adapters/email'
import {
  GROUND_JOIN_PATH,
  decodeGroundSignup,
  emptyGroundSignupDraft,
  validateGroundSignup,
  type GroundSignup,
} from '@/domain/groundSignup'
import { normalizeGroundSignupRow } from '@/domain/groundSignupOnFile'
import {
  groundJoinUrl,
  groundSignupReachedOnFly,
  saveGroundSignupOnFile,
  submitGroundSignup,
  type GroundSignupSaveDeps,
  type GroundSignupSendDeps,
} from './groundSignupSend'

function signup(): GroundSignup {
  const r = validateGroundSignup({
    ...emptyGroundSignupDraft(),
    company: 'Rubber City Hotshot LLC',
    contact: 'Dana Whitlock',
    phone: '(330) 555-0142',
    email: 'dana@rubbercity.example',
    home: 'Akron, OH',
    vehicles: { cargo_van: 2 },
    ratePerMile: '2.85',
  })
  if (!r.ok) throw new Error('bad fixture')
  return r.value
}

function deps(over: Partial<GroundSignupSendDeps> = {}): GroundSignupSendDeps {
  return {
    emailLive: () => true,
    send: async () => ({ id: 're_123' }),
    to: () => 'dispatch@ops.example',
    absoluteUrl: (path) => `https://ops.example${path}`,
    save: async () => null,
    ...over,
  }
}

const ID = '11111111-2222-4333-8444-555555555555'

function saveDeps(over: Partial<GroundSignupSaveDeps> = {}): GroundSignupSaveDeps & {
  inserted: Array<Record<string, unknown>>
  kept: Array<Record<string, unknown>>
} {
  const inserted: Array<Record<string, unknown>> = []
  const kept: Array<Record<string, unknown>> = []
  return {
    inserted,
    kept,
    canPersist: () => true,
    isDev: false,
    newId: () => ID,
    insert: async (row) => {
      inserted.push(row)
      return true
    },
    keepLocal: (row) => {
      kept.push(row)
      return true
    },
    now: () => new Date('2026-12-20T15:04:00Z'),
    ...over,
  }
}

describe('submitGroundSignup', () => {
  it('sends every answer and the review link to dispatch, reply-to the carrier', async () => {
    const send = vi.fn(async (_msg: EmailMessage) => ({ id: 're_123' }))
    const res = await submitGroundSignup(signup(), deps({ send }))
    expect(res.sent).toBe(true)
    expect(res.reason).toBeNull()
    expect(send).toHaveBeenCalledTimes(1)
    const msg = send.mock.calls[0]![0]
    expect(msg.to).toBe('dispatch@ops.example')
    expect(msg.reply_to).toBe('dana@rubbercity.example')
    expect(msg.subject).toBe('Ground carrier sign-up — Rubber City Hotshot LLC')
    expect(msg.text).toContain('Dana Whitlock')
    expect(msg.text).toContain('$2.85 per loaded mile')
    expect(msg.text).toContain(res.reviewUrl)
  })

  it('builds a review link the dispatcher side can read back', async () => {
    const s = signup()
    const res = await submitGroundSignup(s, deps())
    const url = new URL(res.reviewUrl)
    expect(url.origin).toBe('https://ops.example')
    expect(url.pathname).toBe('/network')
    expect(url.searchParams.get('tab')).toBe('couriers')
    expect(decodeGroundSignup(url.searchParams.get('signup'))).toEqual({ ok: true, value: s })
  })

  it('does not claim success when email is not live, and never calls the adapter', async () => {
    const send = vi.fn(async (_msg: EmailMessage) => ({ id: 'mock-email-1' }))
    const res = await submitGroundSignup(signup(), deps({ emailLive: () => false, send }))
    expect(res.sent).toBe(false)
    expect(res.reason).toBe('not_configured')
    expect(send).not.toHaveBeenCalled()
  })

  it('does not count a mock adapter id as sent', async () => {
    const res = await submitGroundSignup(
      signup(),
      deps({ send: async () => ({ id: 'mock-email-7' }) }),
    )
    expect(res.sent).toBe(false)
    expect(res.reason).toBe('not_configured')
  })

  it('reports a failed send and hands back a mailto with the same message', async () => {
    const res = await submitGroundSignup(
      signup(),
      deps({
        send: async () => {
          throw new Error('send-email 500')
        },
      }),
    )
    expect(res.sent).toBe(false)
    expect(res.reason).toBe('failed')
    expect(res.mailto.startsWith('mailto:dispatch@ops.example?subject=')).toBe(true)
    const q = new URLSearchParams(res.mailto.slice(res.mailto.indexOf('?') + 1))
    expect(q.get('subject')).toBe(res.subject)
    expect(q.get('body')).toBe(res.text)
  })

  it('puts the sign-up on file before it emails, and says where', async () => {
    const order: string[] = []
    const res = await submitGroundSignup(
      signup(),
      deps({
        save: async () => {
          order.push('save')
          return 'database'
        },
        send: async () => {
          order.push('email')
          return { id: 're_123' }
        },
      }),
    )
    expect(order).toEqual(['save', 'email'])
    expect(res.saved).toBe('database')
    expect(res.sent).toBe(true)
  })

  it('still emails when the sign-up could not be put on file, even if saving blows up', async () => {
    const res = await submitGroundSignup(
      signup(),
      deps({
        save: async () => {
          throw new Error('no table')
        },
      }),
    )
    expect(res.saved).toBeNull()
    expect(res.sent).toBe(true)
  })

  it('counts as received when it is on the shared list or the email went, and not otherwise', () => {
    expect(groundSignupReachedOnFly({ saved: 'database', sent: false })).toBe(true)
    expect(groundSignupReachedOnFly({ saved: null, sent: true })).toBe(true)
    expect(groundSignupReachedOnFly({ saved: null, sent: false })).toBe(false)
    // Kept in this browser only: nothing has reached OnFly.
    expect(groundSignupReachedOnFly({ saved: 'browser', sent: false })).toBe(false)
  })

  it('lives at /ground/join', () => {
    expect(GROUND_JOIN_PATH).toBe('/ground/join')
    expect(groundJoinUrl().endsWith('/ground/join')).toBe(true)
  })
})

describe('saveGroundSignupOnFile', () => {
  it('adds one row with only what the public key may write', async () => {
    const d = saveDeps()
    expect(await saveGroundSignupOnFile(signup(), d)).toBe('database')
    expect(d.inserted).toHaveLength(1)
    const row = d.inserted[0]!
    expect(Object.keys(row).sort()).toEqual(['answers', 'company', 'id', 'phone'])
    expect(row.id).toBe(ID)
    expect(row.company).toBe('Rubber City Hotshot LLC')
    expect(d.kept).toEqual([])
    // Staff read back exactly what was sent.
    expect(normalizeGroundSignupRow({ ...row, created_at: '2026-12-20T15:04:00Z' })?.signup).toEqual(signup())
  })

  it('on the live site, does not pretend when the database will not take it', async () => {
    const d = saveDeps({ insert: async () => false })
    expect(await saveGroundSignupOnFile(signup(), d)).toBeNull()
    expect(d.kept).toEqual([])
  })

  it('keeps it in this browser when there is no database at all', async () => {
    const d = saveDeps({ canPersist: () => false })
    expect(await saveGroundSignupOnFile(signup(), d)).toBe('browser')
    expect(d.inserted).toEqual([])
    expect(d.kept).toHaveLength(1)
    expect(d.kept[0]).toMatchObject({ id: ID, status: 'pending', created_at: '2026-12-20T15:04:00.000Z' })
  })

  it('on a developer machine, falls back to this browser when the table is not there yet', async () => {
    const d = saveDeps({ isDev: true, insert: async () => false })
    expect(await saveGroundSignupOnFile(signup(), d)).toBe('browser')
    expect(d.kept).toHaveLength(1)
  })

  it('says nowhere when the browser cannot keep it either', async () => {
    const d = saveDeps({ canPersist: () => false, keepLocal: () => false })
    expect(await saveGroundSignupOnFile(signup(), d)).toBeNull()
  })
})
