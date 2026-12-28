import { describe, expect, it } from 'vitest'
import {
  clientSignupEmailText,
  clientSignupInsertRow,
  emptyClientFormDraft,
  normalizeClientSignupRow,
  pendingClientSignups,
  validateClientForm,
  type ClientFormDraft,
} from './clientForm'

// Made-up data only.
const ID = '11111111-2222-4333-8444-555555555555'

function draft(over: Partial<ClientFormDraft> = {}): ClientFormDraft {
  return {
    ...emptyClientFormDraft(),
    company: 'Northfield MRO',
    contact: 'Dana Example',
    email: 'Dana@Northfield.test',
    phone: '(555) 010-0142',
    ...over,
  }
}

function answers(over: Partial<ClientFormDraft> = {}) {
  const r = validateClientForm(draft(over))
  if (!r.ok) throw new Error('bad fixture')
  return r.value
}

describe('the new client form', () => {
  it('stays short: six boxes a person can see', () => {
    const boxes = Object.keys(emptyClientFormDraft()).filter((k) => k !== 'website')
    expect(boxes).toEqual(['company', 'contact', 'email', 'phone', 'invoiceEmail', 'notes'])
  })

  it('needs only company, name, email and phone', () => {
    const empty = validateClientForm(emptyClientFormDraft())
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(Object.keys(empty.errors)).toEqual(['company', 'contact', 'email', 'phone'])
    expect(answers()).toEqual({
      company: 'Northfield MRO',
      contact: 'Dana Example',
      email: 'dana@northfield.test',
      phone: '(555) 010-0142',
      invoiceEmail: '',
      notes: '',
    })
  })

  it('catches a bad email or a phone with no area code', () => {
    const r = validateClientForm(draft({ email: 'dana@northfield', phone: '010-0142', invoiceEmail: 'ap' }))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(Object.keys(r.errors)).toEqual(['email', 'phone', 'invoiceEmail'])
  })

  it('treats the same invoice address as "same email"', () => {
    expect(answers({ invoiceEmail: 'DANA@northfield.test' }).invoiceEmail).toBe('')
    expect(answers({ invoiceEmail: 'ap@northfield.test' }).invoiceEmail).toBe('ap@northfield.test')
  })

  it('keeps typed text inert', () => {
    const a = answers({ company: '<b>North</b>\nfield', notes: 'Line 1\n<script>x' })
    expect(a.company).toBe('bNorth/b field')
    expect(a.notes).toBe('Line 1\nscriptx')
  })

  it('goes to the database and back unchanged', () => {
    const a = answers({ invoiceEmail: 'ap@northfield.test', notes: 'Two pilots only' })
    const row = clientSignupInsertRow(ID, a)
    expect(Object.keys(row)).toEqual([
      'id',
      'company_name',
      'contact_name',
      'email',
      'phone',
      'invoice_email',
      'notes',
    ])
    const back = normalizeClientSignupRow({ ...row, status: 'pending', created_at: '2026-12-28T06:00:00Z' })
    expect(back).toMatchObject({ ...a, id: ID, status: 'pending', clientId: null })
  })

  it('ignores rows that are not sign-ups', () => {
    const row = { ...clientSignupInsertRow(ID, answers()), created_at: '2026-12-28T06:00:00Z' }
    expect(normalizeClientSignupRow(null)).toBeNull()
    expect(normalizeClientSignupRow({ ...row, id: 'x' })).toBeNull()
    expect(normalizeClientSignupRow({ ...row, created_at: '' })).toBeNull()
    expect(normalizeClientSignupRow({ ...row, email: 'nope' })).toBeNull()
  })

  it('lists what is waiting, newest first', () => {
    const at = (id: string, created_at: string, status: string) =>
      normalizeClientSignupRow({ ...clientSignupInsertRow(id, answers()), created_at, status })!
    const a = at('aaaaaaaa-2222-4333-8444-555555555555', '2026-12-27T06:00:00Z', 'pending')
    const b = at('bbbbbbbb-2222-4333-8444-555555555555', '2026-12-28T06:00:00Z', 'pending')
    const c = at('cccccccc-2222-4333-8444-555555555555', '2026-12-28T07:00:00Z', 'added')
    expect(pendingClientSignups([a, c, b]).map((r) => r.id[0])).toEqual(['b', 'a'])
  })

  it('tells the desk who to call', () => {
    const text = clientSignupEmailText(answers({ notes: 'Two pilots only' }), 'https://app.test/clients')
    for (const s of ['Northfield MRO', 'Dana Example', '(555) 010-0142', 'Two pilots only', 'https://app.test/clients']) {
      expect(text).toContain(s)
    }
    expect(text).toContain('Invoices to: dana@northfield.test')
  })
})
