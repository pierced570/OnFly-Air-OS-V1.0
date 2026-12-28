import { describe, expect, it } from 'vitest'
import type { ClientSignup } from './clientForm'
import { planClientFiling, suggestClientsForSignup, type ClientOnRecord } from './clientSignupFiling'

// Made-up data only.
function signup(over: Partial<ClientSignup> = {}): ClientSignup {
  return {
    id: '11111111-2222-4333-8444-555555555555',
    sentAt: '2026-12-28T06:00:00.000Z',
    company: 'Northfield MRO',
    contact: 'Dana Example',
    email: 'dana@northfield.test',
    phone: '(555) 010-0142',
    invoiceEmail: '',
    notes: '',
    status: 'pending',
    clientId: null,
    reviewedByName: '',
    reviewedAt: null,
    ...over,
  }
}

function client(over: Partial<ClientOnRecord> = {}): ClientOnRecord {
  return {
    id: 'client-1',
    name: 'Northfield MRO LLC',
    email: 'ops@northfield.test',
    invoice_email: 'ap@northfield.test',
    notes: '',
    contacts: [{ id: 'c1', name: 'Ops', email: 'ops@northfield.test', cell: '555-010-0100' }],
    profile: { front_desk_phone: '555-010-0100', allowed_email_domains: ['northfield.test'] },
    ...over,
  }
}

describe('which client a sign-up belongs to', () => {
  const other = client({ id: 'client-2', name: 'Bluewater Air', contacts: [], email: '', invoice_email: '', profile: {} })

  it('finds the client by email address, company email, or name', () => {
    expect(suggestClientsForSignup(signup({ email: 'ops@northfield.test' }), [other, client()])[0]).toMatchObject({
      why: 'Same email',
      client: { id: 'client-1' },
    })
    expect(suggestClientsForSignup(signup({ company: 'NF' }), [other, client()])[0]?.why).toBe(
      'Same company email, @northfield.test',
    )
    expect(suggestClientsForSignup(signup({ email: 'dana@elsewhere.test' }), [other, client()])[0]?.why).toBe('Same name')
  })

  it('does not match two companies because both use a public mailbox', () => {
    const gmail = client({ name: 'Bluewater Air', email: 'a@gmail.com', contacts: [], profile: {} })
    expect(suggestClientsForSignup(signup({ email: 'dana@gmail.com' }), [gmail])).toEqual([])
  })
})

describe('what filing a sign-up will do', () => {
  it('makes a new client with no aircraft limits assumed', () => {
    const plan = planClientFiling(signup({ invoiceEmail: 'ap@northfield.test', notes: 'Two pilots only' }), null)
    expect(plan.changes.join('\n')).toContain('Invoices go to ap@northfield.test')
    expect(plan.addInvoiceContact).toBe(true)
    expect(plan.note).toBe('From their sign-up, 2026-12-28: Two pilots only')
    expect(plan.warning).toBeNull()
  })

  it('never changes where an existing client is invoiced', () => {
    const plan = planClientFiling(signup({ invoiceEmail: 'new-ap@northfield.test' }), client())
    expect(plan.invoiceEmail).toBeNull()
    expect(plan.leftAlone.join('\n')).toContain('Invoices keep going to ap@northfield.test')
    expect(plan.warning).toBeNull()
    expect(plan.addContact).toBe(true)
  })

  it('warns before someone from outside the company is added to a client', () => {
    expect(planClientFiling(signup({ email: 'dana@elsewhere.test' }), client()).warning).toContain('shipments')
    expect(planClientFiling(signup({ email: 'dana@gmail.com' }), client()).warning).toContain('shipments')
  })

  it('only fills the blanks on someone already there', () => {
    const c = client({ contacts: [{ id: 'c9', name: 'Dana', email: 'Dana@northfield.test', cell: '' }] })
    const plan = planClientFiling(signup(), c)
    expect(plan).toMatchObject({ addContact: false, fillCellOn: 'c9', warning: null })
    const full = planClientFiling(signup(), client({ contacts: [{ id: 'c9', name: 'Dana', email: 'dana@northfield.test', cell: '5550100999' }] }))
    expect(full).toMatchObject({ addContact: false, fillCellOn: null, changes: [] })
    expect(full.leftAlone[0]).toContain('The form says (555) 010-0142')
  })

  it('does not add the same note twice', () => {
    const s = signup({ notes: 'Two pilots only' })
    const first = planClientFiling(s, client())
    expect(planClientFiling(s, client({ notes: `Old note\n${first.note}` })).note).toBeNull()
  })
})
