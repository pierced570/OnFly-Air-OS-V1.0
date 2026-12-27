import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>

/** A stand-in database: it logs what it is asked, and can lack the contact note column. */
const fake = vi.hoisted(() => ({
  hasNotesColumn: true,
  calls: [] as Array<{ table: string; op: string; rows?: Array<Record<string, unknown>> }>,
  contacts: [] as Array<Record<string, unknown>>,
}))

vi.mock('@/lib/db/client', () => {
  function from(table: string) {
    let op = 'select'
    let rows: Row[] = []
    const run = () => {
      fake.calls.push({ table, op, ...(op === 'insert' ? { rows } : {}) })
      if (table === 'clients' && op === 'select') return { data: { id: 'db-client-1' }, error: null }
      if (table === 'client_contacts' && op === 'delete') {
        fake.contacts = []
        return { data: null, error: null }
      }
      if (table === 'client_contacts' && op === 'insert') {
        if (!fake.hasNotesColumn && rows.some((r) => 'notes' in r)) {
          return { data: null, error: { message: "Could not find the 'notes' column of 'client_contacts'" } }
        }
        fake.contacts = rows
        return { data: null, error: null }
      }
      return { data: null, error: null }
    }
    const q = {
      select: () => q,
      eq: () => q,
      maybeSingle: () => Promise.resolve(run()),
      update: () => {
        op = 'update'
        return q
      },
      delete: () => {
        op = 'delete'
        return q
      },
      insert: (r: Row | Row[]) => {
        op = 'insert'
        rows = Array.isArray(r) ? r : [r]
        return q
      },
      then<T>(done: (r: ReturnType<typeof run>) => T) {
        return Promise.resolve(run()).then(done)
      },
    }
    return q
  }
  return {
    canPersist: () => true,
    db: () => ({ from }),
    safeQuery: async (_label: string, fn: () => PromiseLike<{ data: unknown; error: unknown }>) => {
      const { data, error } = await fn()
      return error ? null : data
    },
  }
})

import type { ClientProfile } from '@/lib/clientStore'
import { clientContactRows, persistClient } from '@/lib/db/persist'

const prefs = { request_alert: true, invoice: false, tracker: false }

function client(contacts: ClientProfile['contacts']): ClientProfile {
  return {
    id: 'import-acme-air',
    name: 'Acme Air',
    email: '',
    invoice_email: '',
    contacts,
    last_po: null,
    po_prefix: null,
    pay_terms: 'Net 30',
    qb_customer_id: null,
    notes: '',
    profile: {},
    rules: {
      dual_pilot_required: false,
      freight_only: false,
      multi_engine_only: false,
      single_engine_turboprop_only: false,
      no_single_engine_night: false,
      hazmat_allowed: false,
      hazmat_notes: '',
      declared_value_norm: '',
      other_rules: [],
      exceptions_with_permission: false,
    },
  } as unknown as ClientProfile
}

const pat = { id: 'a', name: 'Pat Sample', email: 'pat@acme.test', cell: '555-0101', role: 'requester', kind: 'person', notify_prefs: prefs }
const night = { id: 'b', name: 'No Email', email: '', cell: '555-0102', role: 'requester', kind: 'person', notify_prefs: prefs }

const contactInserts = () => fake.calls.filter((c) => c.table === 'client_contacts' && c.op === 'insert')

describe('saving a client\'s contacts with their staff notes', () => {
  beforeEach(() => {
    fake.hasNotesColumn = true
    fake.calls.length = 0
    fake.contacts = []
  })

  it('builds the same rows as before, and adds the note only when asked', () => {
    const contacts = [{ ...pat, notes: ' Calls back after noon ' }, night] as ClientProfile['contacts']
    const plain = clientContactRows('db-client-1', contacts)
    expect(plain.every((r) => !('notes' in r))).toBe(true)
    expect(plain[1]).toMatchObject({ client_id: 'db-client-1', name: 'No Email', email: null, cell: '555-0102' })
    const noted = clientContactRows('db-client-1', contacts, true)
    expect(noted.map((r) => r.notes)).toEqual(['Calls back after noon', null])
  })

  it('does not name the note column when no contact has a note', async () => {
    await persistClient(client([pat, night] as ClientProfile['contacts']))
    expect(contactInserts()).toHaveLength(1)
    expect(contactInserts()[0]!.rows!.every((r) => !('notes' in r))).toBe(true)
    expect(fake.contacts).toHaveLength(2)
  })

  it('saves the notes when the database has the column', async () => {
    await persistClient(client([{ ...pat, notes: 'Calls back after noon' }, night] as ClientProfile['contacts']))
    expect(contactInserts()).toHaveLength(1)
    expect(fake.contacts.map((r) => r.notes)).toEqual(['Calls back after noon', null])
  })

  it('still saves the contacts when the database has no note column yet', async () => {
    fake.hasNotesColumn = false
    await persistClient(client([{ ...pat, notes: 'Calls back after noon' }, night] as ClientProfile['contacts']))
    // Refused with the note, then put back without it: nobody is lost.
    expect(contactInserts()).toHaveLength(2)
    expect(fake.contacts.map((r) => r.name)).toEqual(['Pat Sample', 'No Email'])
    expect(fake.contacts.every((r) => !('notes' in r))).toBe(true)
  })
})
