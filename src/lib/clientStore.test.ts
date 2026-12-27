import { beforeEach, describe, expect, it } from 'vitest'
import {
  __resetClientsForTests,
  addClient,
  addClientContact,
  getClient,
  listMixedDirectoryContacts,
  recordPoUsed,
  suggestNextPo,
  updateClientContact,
} from './clientStore'

describe('suggestNextPo', () => {
  it('starts at 00001 when empty', () => {
    expect(suggestNextPo(null)).toBe('00001')
    expect(suggestNextPo('')).toBe('00001')
  })

  it('increments zero-padded numbers', () => {
    expect(suggestNextPo('00001')).toBe('00002')
    expect(suggestNextPo('00099')).toBe('00100')
  })

  it('bumps trailing digits', () => {
    expect(suggestNextPo('PSA-12')).toBe('PSA-13')
  })
})

describe('recordPoUsed', () => {
  it('stores last PO and trip ref on the client', () => {
    __resetClientsForTests()
    const c = addClient({ name: 'Hint Co', invoice_email: 'ap@hint.test' })
    recordPoUsed(c.id, 'EDW0042', { tripRef: 'T-118' })
    const row = getClient(c.id)!
    expect(row.last_po).toBe('EDW0042')
    expect(row.profile.last_po_trip_ref).toBe('T-118')
    expect(suggestNextPo(row.last_po)).toBe('EDW0043')
  })
})

describe('updateClientContact title', () => {
  it('keeps title while typing and refreshes mixed directory copies', () => {
    __resetClientsForTests()
    const c = addClient({ name: 'Endeavor Air' })
    const contact = addClientContact(
      c.id,
      'Accounts Payable',
      'ap@endeavor.test',
      'ap',
    )!
    const before = c.contacts
    updateClientContact(c.id, contact.id, { title: 'A' })
    updateClientContact(c.id, contact.id, { title: 'AP Desk' })
    const row = getClient(c.id)!
    expect(row.contacts).not.toBe(before)
    expect(row.contacts.find((x) => x.id === contact.id)?.title).toBe('AP Desk')
    const mixed = listMixedDirectoryContacts(c.id)
    expect(mixed.find((x) => x.id === contact.id)?.title).toBe('AP Desk')
  })
})

describe('updateClientContact flags', () => {
  beforeEach(() => {
    __resetClientsForTests()
  })

  it('toggles Quotes / Always ETA without wiping the other', () => {
    const c = addClient({ name: 'Piedmont' })
    const contact = addClientContact(
      c.id,
      'Adam',
      'adam@piedmont.test',
      'requester',
    )!
    expect(contact.notify_prefs.request_alert).toBe(true)
    expect(contact.notify_prefs.tracker).toBe(true)

    updateClientContact(c.id, contact.id, {
      notify_prefs: { request_alert: false },
    })
    let row = getClient(c.id)!.contacts.find((x) => x.id === contact.id)!
    expect(row.notify_prefs.request_alert).toBe(false)
    expect(row.notify_prefs.tracker).toBe(true)

    updateClientContact(c.id, contact.id, {
      notify_prefs: { tracker: false },
    })
    row = getClient(c.id)!.contacts.find((x) => x.id === contact.id)!
    expect(row.notify_prefs.request_alert).toBe(false)
    expect(row.notify_prefs.tracker).toBe(false)
  })

  it('setting invoice Always keeps Quotes / Always ETA', () => {
    const c = addClient({ name: 'Piedmont' })
    const contact = addClientContact(
      c.id,
      'Adam',
      'adam@piedmont.test',
      'requester',
    )!
    updateClientContact(c.id, contact.id, {
      role: 'ap',
      notify_prefs: { invoice: true, invoice_always: true },
    })
    const row = getClient(c.id)!.contacts.find((x) => x.id === contact.id)!
    expect(row.notify_prefs.invoice).toBe(true)
    expect(row.notify_prefs.request_alert).toBe(true)
    expect(row.notify_prefs.tracker).toBe(true)
    expect(
      listMixedDirectoryContacts(c.id).find((x) => x.id === contact.id)
        ?.notify_prefs.invoice,
    ).toBe(true)
  })
})

describe('contact notes and contacts with no email', () => {
  beforeEach(() => {
    __resetClientsForTests()
  })

  it('keeps a staff note on a contact, with spaces while typing, and clears it when emptied', () => {
    const c = addClient({ name: 'Acme Air' })
    const pat = addClientContact(c.id, 'Pat Sample', 'pat@acme.test')!
    updateClientContact(c.id, pat.id, { notes: 'Calls back ' })
    expect(getClient(c.id)!.contacts[0]!.notes).toBe('Calls back ')
    updateClientContact(c.id, pat.id, { notes: 'Calls back after noon' })
    expect(
      listMixedDirectoryContacts(c.id).find((x) => x.id === pat.id)?.notes,
    ).toBe('Calls back after noon')
    // Another change to the contact leaves the note alone.
    updateClientContact(c.id, pat.id, { cell: '555-0101' })
    expect(getClient(c.id)!.contacts[0]!.notes).toBe('Calls back after noon')
    updateClientContact(c.id, pat.id, { notes: '' })
    expect(getClient(c.id)!.contacts[0]!.notes).toBeUndefined()
  })

  it('lists a phone-only contact so it can be seen and edited', () => {
    const c = addClient({ name: 'Acme Air' })
    addClientContact(c.id, 'Pat Sample', 'pat@acme.test')
    const night = addClientContact(c.id, 'Night Desk', '', 'requester', '555-0102')!
    const mixed = listMixedDirectoryContacts(c.id)
    expect(mixed.map((x) => x.name)).toEqual(['Night Desk', 'Pat Sample'])
    expect(mixed.find((x) => x.id === night.id)).toMatchObject({ email: '', cell: '555-0102', kind: 'person' })
    // Editing it by id works like any other contact.
    updateClientContact(c.id, night.id, { notes: 'Nights only' })
    expect(listMixedDirectoryContacts(c.id).find((x) => x.id === night.id)?.notes).toBe('Nights only')
  })

  it('never folds two phone-only contacts into one', () => {
    const c = addClient({ name: 'Acme Air' })
    const a = addClientContact(c.id, 'Night Desk', '', 'requester', '555-0102')!
    const b = addClientContact(c.id, 'Hangar Line', '', 'requester', '555-0103')!
    expect(a.id).not.toBe(b.id)
    expect(getClient(c.id)!.contacts.map((x) => [x.name, x.cell])).toEqual([
      ['Night Desk', '555-0102'],
      ['Hangar Line', '555-0103'],
    ])
    expect(listMixedDirectoryContacts(c.id)).toHaveLength(2)
    // The same email is still one contact.
    addClientContact(c.id, 'Pat Sample', 'pat@acme.test')
    addClientContact(c.id, 'Pat S.', 'PAT@acme.test')
    expect(getClient(c.id)!.contacts).toHaveLength(3)
  })
})
