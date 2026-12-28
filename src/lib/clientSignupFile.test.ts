import { beforeEach, describe, expect, it } from 'vitest'
import type { ClientSignup } from '@/domain/clientForm'
import { fileClientSignup } from './clientSignupFile'
import { __resetClientsForTests, addClient, getClient, listInvoiceEmails } from './clientStore'

const signup: ClientSignup = {
  id: '11111111-2222-4333-8444-555555555555',
  sentAt: '2026-12-28T06:00:00.000Z',
  company: 'Northfield MRO',
  contact: 'Dana Example',
  email: 'dana@northfield.test',
  phone: '(555) 010-0142',
  invoiceEmail: 'ap@northfield.test',
  notes: 'Two pilots only',
  status: 'pending',
  clientId: null,
  reviewedByName: '',
  reviewedAt: null,
}

describe('putting a sign-up on the client list', () => {
  beforeEach(() => __resetClientsForTests())

  it('makes a client the rest of the app can use', async () => {
    const marks: unknown[] = []
    const r = await fileClientSignup(signup, { kind: 'new' }, async (...a) => {
      marks.push(a)
      return true
    })
    if (!r.ok) throw new Error(r.message)
    const c = getClient(r.clientId)!
    expect(c.name).toBe('Northfield MRO')
    expect(c.contacts.map((x) => [x.email, x.role])).toEqual([
      ['dana@northfield.test', 'requester'],
      ['ap@northfield.test', 'ap'],
    ])
    expect(listInvoiceEmails(c.id)).toEqual(['ap@northfield.test'])
    expect(c.profile.front_desk_phone).toBe('(555) 010-0142')
    expect(c.notes).toContain('Two pilots only')
    // The long form used to mark everyone "freight only" unless they said otherwise.
    expect(c.rules.freight_only).toBe(false)
    // Nothing is created in QuickBooks.
    expect(c.qb_customer_id).toBeNull()
    expect(marks).toEqual([[signup.id, 'added', c.id]])
  })

  it('adds to a client already there without touching what is on it', async () => {
    const c = addClient({
      name: 'Northfield MRO LLC',
      invoice_email: 'billing@northfield.test',
      notes: 'Old note',
      contacts: [{ name: 'Ops', email: 'ops@northfield.test', cell: '555-010-0100' }],
      profile: { front_desk_phone: '555-010-0100' },
    })
    const r = await fileClientSignup(signup, { kind: 'existing', clientId: c.id }, async () => true)
    expect(r).toMatchObject({ ok: true, clientId: c.id, marked: true })
    const now = getClient(c.id)!
    expect(now.contacts.map((x) => x.email)).toEqual(['ops@northfield.test', 'dana@northfield.test'])
    expect(now.invoice_email).toBe('billing@northfield.test')
    expect(now.profile.front_desk_phone).toBe('555-010-0100')
    expect(now.notes).toBe('Old note\nFrom their sign-up, 2026-12-28: Two pilots only')
  })

  it('says so when the client is gone', async () => {
    expect(await fileClientSignup(signup, { kind: 'existing', clientId: 'nope' }, async () => true)).toMatchObject({ ok: false })
  })
})
