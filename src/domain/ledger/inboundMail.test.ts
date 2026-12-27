import { describe, expect, it } from 'vitest'
import {
  checkInAgo,
  inboundEndpoint,
  INBOUND_KEY_PREFIX,
  looksLikeInboundKey,
  MAILBOX_DONE_LABEL,
  MAILBOX_QUIET_MINUTES,
  MAILBOX_SEND_LABEL,
  mailboxScript,
  mailboxSearch,
  mailboxStatus,
  type InboundKey,
} from './inboundMail'

const NOW = Date.parse('2027-01-05T12:00:00Z')

function key(over: Partial<InboundKey> = {}): InboundKey {
  return {
    id: 'k1',
    label: 'Accounts mailbox',
    created_by: 'Sam',
    created_at: '2027-01-05T10:00:00Z',
    last_used_at: null,
    revoked_at: null,
    revoked_by: null,
    ...over,
  }
}

describe('inboundEndpoint', () => {
  it('points at the invoice function and tolerates a trailing slash', () => {
    expect(inboundEndpoint('https://abc.supabase.co/')).toBe(
      'https://abc.supabase.co/functions/v1/operator-invoice-inbound',
    )
    expect(inboundEndpoint(' https://abc.supabase.co ')).toBe(
      'https://abc.supabase.co/functions/v1/operator-invoice-inbound',
    )
  })
})

describe('mailboxSearch', () => {
  it('looks for recent attachments that read like an invoice or were labelled by hand', () => {
    const q = mailboxSearch()
    expect(q).toContain('has:attachment')
    expect(q).toContain('newer_than:14d')
    expect(q).toContain(`label:${MAILBOX_SEND_LABEL}`)
    expect(q).toContain('invoice')
  })

  it('leaves out mail the ledger already has, and mail this mailbox sent', () => {
    const q = mailboxSearch(7)
    expect(q).toContain(`-label:${MAILBOX_DONE_LABEL}`)
    expect(q).toContain('-in:sent')
    expect(q).toContain('-in:trash')
    expect(q).toContain('newer_than:7d')
  })

  it('never looks back less than a day', () => {
    expect(mailboxSearch(0)).toContain('newer_than:1d')
  })
})

describe('looksLikeInboundKey', () => {
  it('wants our prefix and a long random tail', () => {
    expect(looksLikeInboundKey(`${INBOUND_KEY_PREFIX}${'a'.repeat(43)}`)).toBe(true)
    expect(looksLikeInboundKey(`${INBOUND_KEY_PREFIX}short`)).toBe(false)
    expect(looksLikeInboundKey('a'.repeat(60))).toBe(false)
    expect(looksLikeInboundKey(`${INBOUND_KEY_PREFIX}${'a'.repeat(42)}!`)).toBe(false)
  })
})

describe('mailboxStatus', () => {
  it('is off with no key, or only keys that were turned off', () => {
    expect(mailboxStatus([], NOW)).toEqual({ state: 'off' })
    expect(mailboxStatus([key({ revoked_at: '2027-01-05T11:00:00Z' })], NOW)).toEqual({ state: 'off' })
  })

  it('waits until the mailbox has checked in', () => {
    const k = key()
    expect(mailboxStatus([k], NOW)).toEqual({ state: 'waiting', key: k })
  })

  it('is on once the mailbox has checked in', () => {
    const k = key({ last_used_at: '2027-01-05T11:55:00Z' })
    expect(mailboxStatus([k], NOW)).toEqual({
      state: 'on',
      key: k,
      last_seen_at: '2027-01-05T11:55:00Z',
      quiet_minutes: null,
    })
  })

  it('says so when the mailbox has gone quiet', () => {
    const quietFor = MAILBOX_QUIET_MINUTES + 30
    const k = key({ last_used_at: new Date(NOW - quietFor * 60_000).toISOString() })
    const status = mailboxStatus([k], NOW)
    expect(status.state).toBe('on')
    expect(status.state === 'on' ? status.quiet_minutes : null).toBe(quietFor)
  })

  it('prefers a key that has checked in over a newer one that has not', () => {
    const older = key({ id: 'old', created_at: '2027-01-01T00:00:00Z', last_used_at: '2027-01-05T11:58:00Z' })
    const newer = key({ id: 'new', created_at: '2027-01-05T11:00:00Z' })
    const status = mailboxStatus([newer, older], NOW)
    expect(status.state === 'on' ? status.key.id : null).toBe('old')
  })

  it('ignores a key that was turned off even if it checked in before', () => {
    const off = key({ id: 'off', last_used_at: '2027-01-05T11:58:00Z', revoked_at: '2027-01-05T11:59:00Z' })
    const fresh = key({ id: 'fresh', created_at: '2027-01-05T11:59:30Z' })
    const status = mailboxStatus([off, fresh], NOW)
    expect(status).toEqual({ state: 'waiting', key: fresh })
  })
})

describe('checkInAgo', () => {
  it('reads like a person would say it', () => {
    expect(checkInAgo(new Date(NOW - 20_000).toISOString(), NOW)).toBe('just now')
    expect(checkInAgo(new Date(NOW - 60_000).toISOString(), NOW)).toBe('1 minute ago')
    expect(checkInAgo(new Date(NOW - 9 * 60_000).toISOString(), NOW)).toBe('9 minutes ago')
    expect(checkInAgo(new Date(NOW - 3 * 3_600_000).toISOString(), NOW)).toBe('3 hours ago')
    expect(checkInAgo(new Date(NOW - 5 * 86_400_000).toISOString(), NOW)).toBe('5 days ago')
    expect(checkInAgo('not a date', NOW)).toBe('at an unknown time')
  })
})

describe('mailboxScript', () => {
  const endpoint = 'https://abc.supabase.co/functions/v1/operator-invoice-inbound'
  const secret = `${INBOUND_KEY_PREFIX}${'x'.repeat(43)}`
  const script = mailboxScript({ endpoint, key: secret })

  it('carries the address and the key as plain strings', () => {
    expect(script).toContain(`var LEDGER_URL = ${JSON.stringify(endpoint)};`)
    expect(script).toContain(`var LEDGER_KEY = ${JSON.stringify(secret)};`)
  })

  it('has the two functions a person runs or the timer calls', () => {
    expect(script).toContain('function setUp()')
    expect(script).toContain('function sendInvoicesToLedger()')
    expect(script).toContain("newTrigger('sendInvoicesToLedger')")
    expect(script).toContain('everyMinutes(CHECK_EVERY_MINUTES)')
  })

  it('sends the key in the header the function reads', () => {
    expect(script).toContain("'x-inbound-secret': LEDGER_KEY")
  })

  it('only reads mail and adds a label', () => {
    for (const forbidden of [
      'sendEmail',
      '.reply(',
      '.replyAll(',
      '.forward(',
      'moveToTrash',
      'moveToArchive',
      'markRead',
      'markUnread',
      'moveToSpam',
      'createDraft',
    ]) {
      expect(script).not.toContain(forbidden)
    }
    expect(script).toContain('thread.addLabel(done)')
  })

  it('is valid JavaScript', () => {
    expect(() => new Function(script)).not.toThrow()
  })

  it('escapes anything odd in the address or key', () => {
    const odd = mailboxScript({ endpoint: 'https://x.test/a"b', key: "k'\\n" })
    expect(() => new Function(odd)).not.toThrow()
    expect(odd).toContain(JSON.stringify('https://x.test/a"b'))
  })
})
