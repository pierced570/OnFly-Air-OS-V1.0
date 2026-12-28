/**
 * "Changes" on a trip: who changed what, when, from what, to what.
 *
 * Read from the ledger's audit log, which the database writes itself on every
 * change to a ledger table (`ledger_audit()`, migration 0046). Only columns a
 * person would recognise are listed; a write that changed none of them says
 * nothing.
 */

import { formatCents, type Cents } from './money'
import type { FundingSource, IsoInstant, LedgerBundle } from './types'

type Row = Record<string, unknown>

/** One row of `ledger_audit_log`. */
export type AuditRow = {
  id: number | string
  at: IsoInstant
  actor: string | null
  action: string
  table_name: string | null
  row_id: string | null
  before: Row | null
  after: Row | null
  note: string | null
}

/**
 * `hand` = a person, on this page. `booking` = the trip page sent it.
 * `import` = brought in with a sheet. `invoice` = an operator's invoice filed itself.
 */
export type ChangeSource = 'hand' | 'booking' | 'import' | 'invoice'

export type TripChange = {
  key: string
  at: IsoInstant
  who: string
  source: ChangeSource
  what: string
  from: string | null
  to: string | null
  note: string | null
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const text = (v: unknown): string | null => (v == null || String(v).trim() === '' ? null : String(v))
const money = (v: unknown): string | null => (v == null || v === '' ? null : formatCents(Number(v) as Cents))
const day = (v: unknown): string | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? ''))
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : null
}

const LOADS: Record<string, string> = { cargo: 'Cargo', pax: 'Passengers', both: 'Cargo and passengers' }
const load = (v: unknown): string | null => LOADS[String(v ?? '')] ?? null

const FRONTED: Record<FundingSource, string> = {
  own_cash: 'OnFly',
  funder: 'Investor',
  card: 'Card',
  undecided: 'Not decided',
}

type Field = [column: string, label: string, show: (v: unknown) => string | null]

const TRIP_FIELDS: Field[] = [
  ['flight_date', 'Flight date', day],
  ['po_written', 'PO', text],
  ['client_name', 'Client', text],
  ['route', 'Route', text],
  ['payload_kind', 'Load', load],
  ['pay_terms', 'Pay terms', text],
  ['due_date', 'Client due date', day],
  ['notes', 'Notes', text],
]
const OPERATOR_FIELDS: Field[] = [
  ['operator_name', 'Operator', text],
  ['quoted_cost_cents', 'Operator cost', money],
  ['final_cost_cents', 'Operator cost', money],
  ['aircraft_type', 'Aircraft', text],
  ['tail', 'Tail', text],
  ['operator_invoice_number', 'Operator invoice number', text],
]
const INVOICE_FIELDS: Field[] = [['amount_cents', 'Client price', money]]

type Entry = Pick<TripChange, 'what' | 'from' | 'to'>

function fieldChanges(fields: Field[], before: Row | null, after: Row | null, suffix = ''): Entry[] {
  return fields.flatMap(([column, label, show]) => {
    const from = show(before?.[column])
    const to = show(after?.[column])
    return from === to ? [] : [{ what: `${label}${suffix}`, from, to }]
  })
}

function tripEntries(before: Row | null, after: Row | null): Entry[] {
  const out = fieldChanges(TRIP_FIELDS, before, after)
  if (!before) return [{ what: 'Trip added', from: null, to: null }, ...out]
  if (!before.deleted_at && after?.deleted_at) out.unshift({ what: 'Trip deleted', from: null, to: null })
  if (before.deleted_at && !after?.deleted_at) out.unshift({ what: 'Trip brought back', from: null, to: null })
  return out
}

function operatorEntries(before: Row | null, after: Row | null): Entry[] {
  const cost = (r: Row | null) => money(r?.final_cost_cents ?? r?.quoted_cost_cents)
  const line = (r: Row | null) => [text(r?.operator_name) ?? 'Unnamed operator', cost(r)].filter(Boolean).join(', ')
  if (!before) return [{ what: 'Operator added', from: null, to: line(after) }]
  if (!after || (!before.removed_at && after.removed_at)) {
    return [{ what: 'Operator removed', from: line(before), to: null }]
  }
  // The first invoice amount replaces the quote it was measured against.
  const seen = before.final_cost_cents == null && after.final_cost_cents != null
  const was = seen ? { ...before, final_cost_cents: before.quoted_cost_cents } : before
  const name = text(after.operator_name)
  return fieldChanges(OPERATOR_FIELDS, was, after).map((e) =>
    e.what === 'Operator' || !name ? e : { ...e, what: `${e.what}, ${name}` },
  )
}

function frontedEntries(before: Row | null, after: Row | null): Entry[] {
  const who = (r: Row | null) =>
    r ? ((r.source === 'funder' ? text(r.funder_name) : null) ?? FRONTED[r.source as FundingSource] ?? null) : null
  const from = who(before) ?? FRONTED.undecided
  const to = who(after) ?? FRONTED.undecided
  const out: Entry[] = from === to ? [] : [{ what: 'Who fronted the money', from, to }]
  if (before?.source === 'funder' && after?.source === 'funder') {
    out.push(...fieldChanges([['amount_cents', 'Amount fronted', money]], before, after))
  }
  return out
}

const MARKS: Record<string, string> = {
  client_invoiced: 'Client invoiced',
  client_paid: 'Client paid',
  operator_paid: 'Operator paid',
  tax_typed: 'Tax typed',
}

function markEntries(before: Row | null, after: Row | null): Entry[] {
  const row = after ?? before
  const kind = String(row?.kind ?? '')
  const show = (r: Row | null) =>
    !r ? null : kind === 'tax_typed' ? money(r.amount_cents) : `${money(r.amount_cents)} on ${day(r.marked_on)}`
  const from = show(before)
  const to = show(after)
  return from === to ? [] : [{ what: MARKS[kind] ?? 'Mark', from, to: to ?? 'Taken back' }]
}

function entriesOf(row: AuditRow): Entry[] {
  const { before, after } = row
  switch (row.table_name) {
    case 'ledger_trips':
      return tripEntries(before, after)
    case 'ledger_operator_assignments':
      return operatorEntries(before, after)
    case 'ledger_customer_invoices':
      return fieldChanges(INVOICE_FIELDS, before, after)
    case 'ledger_funding':
      return frontedEntries(before, after)
    case 'ledger_trip_marks':
      return markEntries(before, after)
    default:
      return []
  }
}

/** Who a write came from: the name on it when a person made it, else the sign-in. */
function originOf(row: AuditRow, born: ChangeSource): { who: string | null; source: ChangeSource } {
  const r = row.after ?? row.before ?? {}
  if (row.table_name === 'ledger_trip_marks') {
    return { who: row.after ? text(r.marked_by) : row.actor, source: 'hand' }
  }
  if (row.table_name === 'ledger_funding') {
    const by = text(r.decided_by)
    return by && by !== 'old sheet' ? { who: by, source: 'hand' } : { who: row.actor, source: 'import' }
  }
  if (r.hand_changed_at && r.hand_changed_at !== row.before?.hand_changed_at) {
    return { who: text(r.hand_changed_by), source: 'hand' }
  }
  if (row.before && row.after && row.before.final_cost_cents !== row.after.final_cost_cents) {
    return { who: row.actor, source: 'invoice' }
  }
  return { who: row.actor, source: row.before ? 'booking' : born }
}

/** The audit log of one trip as plain changes, newest first. */
export function tripChanges(rows: AuditRow[]): TripChange[] {
  const first = rows.find((r) => r.table_name === 'ledger_trips' && !r.before && r.after)
  const born: ChangeSource = first?.after?.source === 'booking' ? 'booking' : 'import'
  return [...rows]
    .sort((a, b) => b.at.localeCompare(a.at) || Number(b.id) - Number(a.id))
    .flatMap((row): TripChange[] => {
      if (row.action === 'unlock') {
        return [
          {
            key: String(row.id),
            at: row.at,
            who: row.actor ?? 'Staff',
            source: 'hand',
            what: 'Unlocked',
            from: null,
            to: null,
            note: row.note,
          },
        ]
      }
      const { who, source } = originOf(row, born)
      return entriesOf(row).map((e, i) => ({
        key: `${row.id}:${i}`,
        at: row.at,
        who: who ?? row.actor ?? 'Staff',
        source,
        ...e,
        note: null,
      }))
    })
}

/** Changes one person made in one go, under one heading. */
export type ChangeGroup = { key: string; at: IsoInstant; who: string; source: ChangeSource; changes: TripChange[] }

export function groupChanges(changes: TripChange[]): ChangeGroup[] {
  const out: ChangeGroup[] = []
  for (const c of changes) {
    const last = out[out.length - 1]
    if (last && last.who === c.who && last.source === c.source && last.at.slice(0, 16) === c.at.slice(0, 16)) {
      // Two operators fronted by the same money say the same thing: once is enough.
      if (!last.changes.some((x) => x.what === c.what && x.from === c.from && x.to === c.to)) last.changes.push(c)
    } else {
      out.push({ key: c.key, at: c.at, who: c.who, source: c.source, changes: [c] })
    }
  }
  // Groups run newest first; inside one save, the trip reads top down.
  const order = (c: TripChange) => Number(c.key.split(':')[0])
  for (const g of out) g.changes.sort((a, b) => order(a) - order(b))
  return out
}

const BOOKED_FIELDS = new Set(['flight_date', 'po_written', 'client_name', 'route'])

/**
 * Where the trip page says something else, for a trip changed by hand or
 * locked here: "Client price $7,000.00". Empty when they agree.
 */
export function bookingDifferences(bundle: LedgerBundle, booking: LedgerBundle): string[] {
  const out = fieldChanges(
    TRIP_FIELDS.filter(([column]) => BOOKED_FIELDS.has(column)),
    bundle.trip,
    booking.trip,
  )
  out.push(...fieldChanges(INVOICE_FIELDS, bundle.invoice, booking.invoice))
  const mine = [...bundle.assignments, ...(bundle.removed ?? [])]
  const booked = mine.filter((a) => !a.hand_fields?.includes('slot')).sort((a, b) => a.slot - b.slot)
  for (const [i, theirs] of booking.assignments.entries()) {
    const own = mine.find((a) => a.id === theirs.id) ?? booked[i]
    if (!own || own.removed_at) {
      out.push({ what: 'Operator', from: null, to: theirs.operator_name || null })
      continue
    }
    out.push(
      ...fieldChanges(
        OPERATOR_FIELDS.filter(([column]) => column !== 'final_cost_cents' && column !== 'operator_invoice_number'),
        own,
        theirs,
      ),
    )
  }
  return out.filter((e) => e.to != null && e.to !== formatCents(0)).map((e) => `${e.what} ${e.to}`)
}
