/** "Changes" on a trip, read from the audit log. Everything here is made up. */
import { describe, expect, it } from 'vitest'
import { bookingDifferences, groupChanges, tripChanges, type AuditRow } from './changes'
import { applyTripEdit, tripEditOf } from './handEdit'
import { TEST_SETTINGS, makeBundle } from './testKit'

let n = 0
function row(over: Partial<AuditRow>): AuditRow {
  n += 1
  return {
    id: n,
    at: `2030-06-20T12:${String(n).padStart(2, '0')}:00Z`,
    actor: 'desk@example.test',
    action: 'update',
    table_name: 'ledger_trips',
    row_id: 't1',
    before: null,
    after: null,
    note: null,
    ...over,
  }
}

const hand = (by: string, at = '2030-06-20T12:00:00Z') => ({ hand_changed_by: by, hand_changed_at: at })
const short = (rows: AuditRow[]) => tripChanges(rows).map((c) => [c.source, c.who, c.what, c.from, c.to])

describe('changes on a trip', () => {
  it('says who changed what, from what, to what, newest first', () => {
    const rows = [
      row({ before: { client_name: 'Northwind' }, after: { client_name: 'Northwind Parts', ...hand('Desk One') } }),
      row({
        table_name: 'ledger_customer_invoices',
        before: { amount_cents: 700000, ...hand('Desk One', 'a') },
        after: { amount_cents: 750000, ...hand('Desk Two', 'b') },
      }),
    ]
    expect(short(rows)).toEqual([
      ['hand', 'Desk Two', 'Client price', '$7,000.00', '$7,500.00'],
      ['hand', 'Desk One', 'Client', 'Northwind', 'Northwind Parts'],
    ])
  })

  it('tells a person from a booking, a sheet and an invoice that filed itself', () => {
    const rows = [
      row({ action: 'insert', after: { source: 'booking', po_written: '1001' } }),
      // Written by a sync after a person's change: the old stamp is still on the row.
      row({ before: { route: 'A', ...hand('Desk') }, after: { route: 'B', ...hand('Desk') } }),
      row({
        table_name: 'ledger_operator_assignments',
        before: { operator_name: 'Acme Air', quoted_cost_cents: 500000, final_cost_cents: null },
        after: { operator_name: 'Acme Air', quoted_cost_cents: 500000, final_cost_cents: 510000 },
      }),
    ]
    expect(short(rows)).toEqual([
      ['invoice', 'desk@example.test', 'Operator cost, Acme Air', '$5,000.00', '$5,100.00'],
      ['booking', 'desk@example.test', 'Route', 'A', 'B'],
      ['booking', 'desk@example.test', 'Trip added', null, null],
      ['booking', 'desk@example.test', 'PO', null, '1001'],
    ])
  })

  it('names deleting, bringing back, operators coming and going, and unlocking with its reason', () => {
    const op = { operator_name: 'Acme Air', quoted_cost_cents: 500000 }
    const rows = [
      row({ action: 'unlock', actor: 'Desk', note: 'Client was billed twice' }),
      row({ table_name: 'ledger_operator_assignments', action: 'insert', after: { ...op, ...hand('Desk') } }),
      row({ table_name: 'ledger_operator_assignments', before: op, after: { ...op, removed_at: 'x', ...hand('Desk') } }),
      row({ before: { deleted_at: null }, after: { deleted_at: 'x', ...hand('Desk') } }),
      row({ before: { deleted_at: 'x' }, after: { deleted_at: null, ...hand('Desk') } }),
    ]
    const out = tripChanges(rows)
    expect(out.map((c) => [c.what, c.from, c.to, c.note])).toEqual([
      ['Trip brought back', null, null, null],
      ['Trip deleted', null, null, null],
      ['Operator removed', 'Acme Air, $5,000.00', null, null],
      ['Operator added', null, 'Acme Air, $5,000.00', null],
      ['Unlocked', null, null, 'Client was billed twice'],
    ])
    expect(out.every((c) => c.source === 'hand')).toBe(true)
  })

  it('shows hand marks and who fronted the money', () => {
    const rows = [
      row({ table_name: 'ledger_funding', action: 'insert', after: { source: 'funder', funder_name: 'Harbor Capital', decided_by: 'Desk' } }),
      row({ table_name: 'ledger_trip_marks', action: 'insert', after: { kind: 'client_paid', amount_cents: 700000, marked_on: '2030-06-18', marked_by: 'Desk' } }),
      row({ table_name: 'ledger_trip_marks', action: 'delete', before: { kind: 'tax_typed', amount_cents: 41250, marked_on: '2030-06-18', marked_by: 'Desk' } }),
    ]
    expect(short(rows)).toEqual([
      ['hand', 'desk@example.test', 'Tax typed', '$412.50', 'Taken back'],
      ['hand', 'Desk', 'Client paid', null, '$7,000.00 on Jun 18, 2030'],
      ['hand', 'Desk', 'Who fronted the money', 'Not decided', 'Harbor Capital'],
    ])
  })

  it('a write that changed nothing a person would know says nothing', () => {
    expect(tripChanges([row({ before: { po_collision: false }, after: { po_collision: true, updated_at: 'x' } })])).toEqual([])
  })

  it('puts one save under one heading', () => {
    const at = '2030-06-20T15:00:01Z'
    const rows = [
      row({ at, before: { client_name: 'A' }, after: { client_name: 'B', ...hand('Desk') } }),
      row({ at: '2030-06-20T15:00:02Z', table_name: 'ledger_customer_invoices', before: { amount_cents: 1 }, after: { amount_cents: 2, ...hand('Desk') } }),
      row({ at: '2030-06-20T16:00:00Z', before: { notes: null }, after: { notes: 'x', ...hand('Desk', 'later') } }),
    ]
    expect(groupChanges(tripChanges(rows)).map((g) => g.changes.map((c) => c.what))).toEqual([
      ['Notes'],
      ['Client', 'Client price'],
    ])
  })
})

describe('where the trip page says something else', () => {
  it('lists only what differs', () => {
    const booking = makeBundle({ operators: [{ quoted_cost_cents: 500_000 }] })
    const ctx = { by: 'Desk', at: 'x', settings: TEST_SETTINGS }
    const mine = applyTripEdit(booking, { ...tripEditOf(booking), price_cents: 750_000, notes: 'x' }, ctx)
    expect(bookingDifferences(booking, booking)).toEqual([])
    expect(bookingDifferences(mine, booking)).toEqual(['Client price $7,000.00'])
  })
})
