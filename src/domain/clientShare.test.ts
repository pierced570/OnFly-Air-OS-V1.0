import { describe, expect, it } from 'vitest'
import { planClientShare, type SharableClient } from './clientShare'

const contact = (email: string, over = {}) => ({ name: email.split('@')[0]!, email, cell: '', role: 'requester', ...over })
const client = (id: string, name: string, over: Partial<SharableClient> = {}): SharableClient => ({
  id,
  name,
  invoice_email: '',
  pay_terms: 'Net 30',
  po_prefix: null,
  notes: '',
  contacts: [],
  profile: {},
  ...over,
})
const plan = (o: Partial<Parameters<typeof planClientShare>[0]>) =>
  planClientShare({ local: [], shared: [], stock: [], unsaved: new Set(), firstTime: true, ...o })

const STOCK = client('stock', 'Acme Air', { contacts: [contact('ops@acme.test')] })

describe('sharing the client list a computer kept to itself', () => {
  it('saves every client the shared list does not have, the first time', () => {
    const mine = [client('client-1', 'Acme Air'), client('client-2', 'New Co')]
    expect(plan({ local: mine }).save.map((c) => c.id)).toEqual(['client-1', 'client-2'])
  })

  it('does not add a company twice when two computers know it by different ids', () => {
    const out = plan({
      local: [client('client-mine', 'Acme Air LLC', { contacts: [contact('ops@acme.test')] })],
      shared: [client('client-theirs', 'Acme Air LLC', { supabase_id: 'u1', contacts: [contact('ops@acme.test')] })],
    })
    expect(out.save).toEqual([])
    expect(out.renamed).toEqual([{ from: 'client-mine', to: 'client-theirs' }])
  })

  it('keeps an edit made here when the shared copy is still the one the app came with', () => {
    const mine = client('client-mine', 'Acme Air', { invoice_email: 'bills@acme.test', contacts: [contact('ops@acme.test', { cell: '555 0100' })] })
    const out = plan({ local: [mine], shared: [{ ...STOCK, id: 'client-theirs', supabase_id: 'u1' }], stock: [STOCK] })
    expect(out.save).toEqual([{ ...mine, id: 'client-theirs', supabase_id: 'u1' }])
  })

  it('leaves someone else’s edits alone, and only adds contacts they lack', () => {
    const theirs = client('client-theirs', 'Acme Air', { invoice_email: 'theirs@acme.test', contacts: [contact('ops@acme.test'), contact('b@acme.test')] })
    const mine = client('client-mine', 'Acme Air', { invoice_email: 'mine@acme.test', contacts: [contact('ops@acme.test'), contact('c@acme.test')] })
    const [saved] = plan({ local: [mine], shared: [theirs], stock: [STOCK] }).save
    expect(saved).toMatchObject({ id: 'client-theirs', invoice_email: 'theirs@acme.test' })
    expect(saved!.contacts.map((c) => c.email)).toEqual(['ops@acme.test', 'b@acme.test', 'c@acme.test'])
  })

  it('does not bring back a stock contact someone removed from the shared list', () => {
    const theirs = client('client-theirs', 'Acme Air', { contacts: [contact('b@acme.test')] })
    expect(plan({ local: [{ ...STOCK, id: 'client-mine' }], shared: [theirs], stock: [STOCK] }).save).toEqual([])
  })

  it('goes by the name, not the id, when two computers used one id for two companies', () => {
    const psa = [contact('a@psa.test'), contact('b@psa.test')]
    const stock = client('stock', 'Big Air', { contacts: psa })
    const shared = [client('fin-1', 'Our Own Co', { supabase_id: 'u1' }), client('fin-2', 'Big Air', { supabase_id: 'u2', contacts: psa })]
    const out = plan({ local: [client('fin-1', 'Big Air', { contacts: psa })], shared, stock: [stock] })
    expect(out.save).toEqual([])
    expect(out.renamed).toEqual([{ from: 'fin-1', to: 'fin-2' }])
  })

  it('does not put a company’s shipped contacts back on a client they were taken off', () => {
    const psa = [contact('a@psa.test'), contact('b@psa.test')]
    const stock = client('stock', 'Big Air', { contacts: psa })
    const shared = [client('fin-1', 'Our Own Co', { contacts: [contact('me@ours.test')] })]
    const local = [client('fin-1', 'Our Own Co', { contacts: [...psa, contact('me@ours.test')] })]
    expect(plan({ local, shared, stock: [stock] }).save).toEqual([])
  })

  it('after the first time, saves only what changed here while signed out', () => {
    const shared = [client('a', 'Acme Air', { contacts: [contact('ops@acme.test')] }), client('b', 'Bravo')]
    const local = [client('a', 'Acme Air', { notes: 'old copy' }), client('b', 'Bravo', { notes: 'call first' }), client('c', 'Fresh Co')]
    const out = plan({ local, shared, unsaved: new Set(['b', 'c']), firstTime: false })
    expect(out.save.map((c) => [c.id, c.notes])).toEqual([['b', 'call first'], ['c', '']])
  })

  it('never loses a contact the shared list gained in the meantime', () => {
    const shared = [client('a', 'Acme Air', { contacts: [contact('ops@acme.test'), contact('new@acme.test')] })]
    const local = [client('a', 'Acme Air', { contacts: [contact('ops@acme.test', { cell: '555 0100' })] })]
    const [saved] = plan({ local, shared, unsaved: new Set(['a']), firstTime: false }).save
    expect(saved!.contacts.map((c) => [c.email, c.cell])).toEqual([['ops@acme.test', '555 0100'], ['new@acme.test', '']])
  })
})
