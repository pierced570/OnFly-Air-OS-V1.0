import { describe, expect, it, vi } from 'vitest'
import type { EmailMessage } from '@/adapters/email'
import {
  GROUND_JOIN_PATH,
  decodeGroundSignup,
  emptyGroundSignupDraft,
  validateGroundSignup,
  type GroundSignup,
} from '@/domain/groundSignup'
import { groundJoinUrl, submitGroundSignup, type GroundSignupSendDeps } from './groundSignupSend'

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

  it('lives at /ground/join', () => {
    expect(GROUND_JOIN_PATH).toBe('/ground/join')
    expect(groundJoinUrl().endsWith('/ground/join')).toBe(true)
  })
})
