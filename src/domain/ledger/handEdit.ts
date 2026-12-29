/**
 * Changing a trip by hand.
 *
 * A person's edit goes onto the trip's own rows. Every column they change is
 * named in that row's `hand_fields`, and from then on it belongs to them:
 * `mergeBookedTrip`, a sheet import and the database guard (migration 0064)
 * all leave it alone. Deleting a trip or taking an operator off it is a
 * stamp; no row is ever removed.
 *
 * Pure: the trip and what was typed go in, the changed trip comes out.
 */

import { ledgerMatchKey } from '@/domain/lovableImport/statements'
import { assignmentCostCents, operatorPaidByAssignment } from './math'
import { withMarks, type TripMark } from './payMarks'
import type { Cents } from './money'
import { addDays, fundingFor, payTermDays } from './payTerms'
import { normalizePo } from './poKey'
import type { TripTaxPayload } from './tripTax'
import {
  funderLabel,
  type CustomerInvoice,
  type Funding,
  type FundingSource,
  type HandStamp,
  type IsoDate,
  type IsoInstant,
  type LedgerBundle,
  type LedgerSettings,
  type LedgerTrip,
  type OperatorAssignment,
} from './types'

export type OperatorEdit = {
  /** The operator's row on the trip, or a fresh id for one being added. */
  id: string
  operator_name: string
  cost_cents: Cents
  aircraft_type: string | null
  tail: string | null
}

/** Who fronted the money. `mixed` = not the same for every operator: left as it is. */
export type FrontedBy = FundingSource | 'mixed'

export type TripEdit = {
  flight_date: IsoDate | null
  po_written: string
  client_name: string
  route: string | null
  price_cents: Cents
  /** Null = nobody has said. */
  payload_kind: TripTaxPayload | null
  fronted_by: FrontedBy
  pay_terms: string | null
  notes: string | null
  operators: OperatorEdit[]
}

export type HandContext = {
  by: string
  at: IsoInstant
  settings: Pick<LedgerSettings, 'default_funder_name' | 'funder_names'>
  /** What the trip record says was carried, for a booked trip. */
  payload?: TripTaxPayload | null
}

export function isHeld(row: HandStamp | null | undefined, field: string): boolean {
  return row?.hand_fields?.includes(field) ?? false
}

/** True for an operator a person added here. A booking never had it, so its slot means nothing to a sync. */
export function isAddedByHand(a: OperatorAssignment): boolean {
  return isHeld(a, 'slot')
}

function stamp<T extends HandStamp>(row: T, fields: string[], ctx: Pick<HandContext, 'by' | 'at'>): T {
  return {
    ...row,
    hand_fields: [...new Set([...(row.hand_fields ?? []), ...fields])].sort(),
    hand_changed_at: ctx.at,
    hand_changed_by: ctx.by,
  }
}

/** Put `patch` on the row and hold what it really changes. The same row back when nothing does. */
function change<T extends HandStamp>(row: T, patch: Partial<T>, ctx: Pick<HandContext, 'by' | 'at'>): T {
  const fields = Object.keys(patch).filter(
    (k) => (row[k as keyof T] ?? null) !== (patch[k as keyof T] ?? null),
  )
  return fields.length ? stamp({ ...row, ...patch }, fields, ctx) : row
}

/** A row a person changed some other way (an invoice they accepted): hold what differs. */
export function stampChanges<T extends HandStamp>(before: T, after: T, ctx: Pick<HandContext, 'by' | 'at'>): T {
  return change(before, after, ctx)
}

// ---------------------------------------------------------------------------
// Reading what was typed

/** "kaaa-kbbb" or "KAAA to KBBB" → "KAAA → KBBB". Anything that is not airport codes stays as typed. */
export function tidyRoute(text: string | null | undefined): string | null {
  const typed = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!typed) return null
  const stops = typed.split(/\s*(?:→|->|[-–—>/,])\s*|\s+to\s+|\s+/i).filter(Boolean)
  const codes = stops.length > 1 && stops.every((s) => /^[A-Z0-9]{3,4}$/i.test(s))
  return codes ? stops.map((s) => s.toUpperCase()).join(' → ') : typed
}

const words = (text: string | null | undefined): string | null =>
  String(text ?? '').replace(/\s+/g, ' ').trim() || null

/** A box left as it was keeps the stored text to the letter: tidying is not a change somebody made. */
function typed(
  now: string | null,
  stored: string | null | undefined,
  read: (text: string | null) => string | null = words,
): string | null {
  return (now || null) === (stored || null) ? (stored ?? null) : read(now)
}

const tailOf = (text: string | null) => words(text)?.toUpperCase() ?? null

const isBlank = (o: OperatorEdit) =>
  !words(o.operator_name) && !o.cost_cents && !words(o.aircraft_type) && !words(o.tail)

/** The boxes, filled in with the trip as it stands. */
export function tripEditOf(bundle: LedgerBundle, payload: TripTaxPayload | null = null): TripEdit {
  const { trip, assignments, invoice } = bundle
  return {
    flight_date: trip.flight_date,
    po_written: trip.po_written,
    client_name: trip.client_name,
    route: trip.route,
    price_cents: invoice?.amount_cents ?? 0,
    payload_kind: trip.payload_kind ?? payload,
    fronted_by: frontedBy(bundle),
    pay_terms: trip.pay_terms,
    notes: trip.notes,
    operators: assignments.map((a) => ({
      id: a.id,
      operator_name: a.operator_name,
      cost_cents: assignmentCostCents(a),
      aircraft_type: a.aircraft_type,
      tail: a.tail,
    })),
  }
}

/**
 * What a person really typed, on the trip as it stands now. A box they left
 * alone follows the trip, so a booking that came in while the boxes were open
 * is not undone by Save.
 */
export function rebaseEdit(opened: TripEdit, typed: TripEdit, now: TripEdit): TripEdit {
  const mine = <T extends object>(a: T, b: T, c: T): T =>
    Object.fromEntries(
      (Object.keys(b) as Array<keyof T>).map((k) => [k, (a[k] || null) === (b[k] || null) ? c[k] : b[k]]),
    ) as T
  const was = new Map(opened.operators.map((o) => [o.id, o]))
  const is = new Map(now.operators.map((o) => [o.id, o]))
  return {
    ...mine(opened, typed, now),
    operators: [
      ...typed.operators.flatMap((o) => {
        const a = was.get(o.id)
        const c = is.get(o.id)
        return a ? (c ? [mine(a, o, c)] : []) : [o]
      }),
      ...now.operators.filter((o) => !was.has(o.id)),
    ],
  }
}

export function frontedBy(bundle: LedgerBundle): FrontedBy {
  const sources = new Set<FundingSource>(
    bundle.assignments.length
      ? bundle.assignments.map((a) => fundingFor(bundle, a.id)?.source ?? 'undecided')
      : bundle.fundings.map((f) => f.source),
  )
  if (sources.size > 1) return 'mixed'
  return [...sources][0] ?? 'undecided'
}

/** An empty trip to fill in by hand. */
export function newTripBundle(id: string): LedgerBundle {
  return {
    trip: {
      id,
      trip_id: null,
      po_key: null,
      po_written: '',
      po_collision: false,
      po_flags: ['empty'],
      client_name: '',
      route: null,
      flight_date: null,
      pay_terms: null,
      due_date: null,
      quoted_at: null,
      booked_at: null,
      flown_at: null,
      source: 'manual',
      legacy_record_id: null,
      notes: null,
    },
    assignments: [],
    invoice: null,
    fundings: [],
    events: [],
    referral: null,
  }
}

function realDay(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const ms = Date.parse(`${date}T00:00:00Z`)
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date
}

/** Operators with money on record: taking one off would hand their payment to somebody else. */
export function operatorsWithPayments(bundle: LedgerBundle, marks: TripMark[]): Set<string> {
  const paid = operatorPaidByAssignment(bundle.assignments, withMarks(bundle, marks).events)
  const marked = marks.flatMap((m) => (m.kind === 'operator_paid' && m.assignment_id ? [m.assignment_id] : []))
  return new Set([...marked, ...[...paid].filter(([, cents]) => cents > 0).map(([id]) => id)])
}

/** Why this cannot be saved, in one plain sentence. Null when it can. */
export function tripEditProblem(bundle: LedgerBundle, edit: TripEdit, marks: TripMark[]): string | null {
  if (!words(edit.po_written) && !words(edit.client_name)) return 'Type a PO or a client.'
  if (edit.flight_date ? !realDay(edit.flight_date) : bundle.trip.flight_date || bundle.trip.source === 'manual') {
    return 'Pick the flight date.'
  }
  if (!Number.isFinite(edit.price_cents) || edit.price_cents < 0) {
    return 'Type the client price as an amount, like 7000.00.'
  }
  for (const o of edit.operators) {
    if (!Number.isFinite(o.cost_cents) || o.cost_cents < 0) {
      return 'Type the operator cost as an amount, like 5000.00.'
    }
    const before = bundle.assignments.find((a) => a.id === o.id)
    if (!words(o.operator_name) && !isBlank(o) && (!before || before.operator_name)) {
      return 'Name the operator, or remove it.'
    }
  }
  const stays = new Set(edit.operators.map((o) => o.id))
  const paid = operatorsWithPayments(bundle, marks)
  const gone = bundle.assignments.find((a) => !stays.has(a.id) && paid.has(a.id))
  if (gone) return `${gone.operator_name || 'That operator'} has a payment on record, so it stays on the trip.`
  return null
}

// ---------------------------------------------------------------------------
// Putting it on the trip

/** The client's due date after a change to the date or the terms. */
function movedDates(
  before: LedgerBundle,
  flight_date: IsoDate | null,
  pay_terms: string | null,
): { issued_on: IsoDate | null; due_date: IsoDate | null } {
  const { trip, invoice } = before
  const sameDay = flight_date === trip.flight_date
  // An invoice date that was only ever the flight date moves with it.
  const issued =
    !invoice || (!sameDay && (invoice.issued_on ?? trip.flight_date) === trip.flight_date)
      ? flight_date
      : invoice.issued_on
  if (sameDay && pay_terms === trip.pay_terms) return { issued_on: issued, due_date: trip.due_date }
  const days = payTermDays(pay_terms)
  const start = issued ?? flight_date
  return { issued_on: issued, due_date: start && days != null ? addDays(start, days) : null }
}

function editedInvoice(
  before: LedgerBundle,
  price_cents: Cents,
  dates: { issued_on: IsoDate | null; due_date: IsoDate | null },
  ctx: HandContext,
): CustomerInvoice | null {
  const { invoice, trip } = before
  if (invoice) return change(invoice, { amount_cents: price_cents, ...dates }, ctx)
  if (price_cents <= 0) return null
  return stamp<CustomerInvoice>(
    {
      id: `invoice:${trip.legacy_record_id ?? trip.id}`,
      ledger_trip_id: trip.id,
      qb_invoice_id: null,
      doc_number: null,
      amount_cents: price_cents,
      ...dates,
    },
    ['amount_cents', 'due_date', 'issued_on'],
    ctx,
  )
}

function editedOperators(
  before: LedgerBundle,
  edits: OperatorEdit[],
  ctx: HandContext,
): { assignments: OperatorAssignment[]; removed: OperatorAssignment[] } {
  const wanted = new Map(edits.map((o) => [o.id, o]))
  const everyone = [...before.assignments, ...(before.removed ?? [])]
  const known = new Set(everyone.map((a) => a.id))
  let slot = Math.max(0, ...everyone.map((a) => a.slot))
  const kept = before.assignments
    .filter((a) => wanted.has(a.id))
    .map((a) => {
      const o = wanted.get(a.id)!
      const cost = Math.round(o.cost_cents)
      return change<OperatorAssignment>(
        a,
        {
          operator_name: typed(o.operator_name, a.operator_name) ?? '',
          aircraft_type: typed(o.aircraft_type, a.aircraft_type),
          tail: typed(o.tail, a.tail, tailOf),
          ...(a.final_cost_cents != null ? { final_cost_cents: cost } : { quoted_cost_cents: cost }),
        },
        ctx,
      )
    })
  const added = edits
    .filter((o) => !known.has(o.id) && !isBlank(o))
    .map((o): OperatorAssignment => {
      slot += 1
      return stamp<OperatorAssignment>(
        {
          id: o.id,
          ledger_trip_id: before.trip.id,
          slot,
          kind: 'aircraft',
          operator_name: words(o.operator_name) ?? '',
          operator_id: null,
          aircraft_type: words(o.aircraft_type),
          tail: tailOf(o.tail),
          quoted_cost_cents: Math.round(o.cost_cents),
          final_cost_cents: null,
          operator_invoice_number: null,
          invoice_received_at: null,
          invoice_due_date: null,
          document_bucket: null,
          document_path: null,
          qb_bill_id: null,
          qb_bill_doc_number: null,
          qb_bill_amount_cents: null,
        },
        ['aircraft_type', 'operator_name', 'quoted_cost_cents', 'slot', 'tail'],
        ctx,
      )
    })
  const removed = before.assignments
    .filter((a) => !wanted.has(a.id))
    .map((a) => stamp({ ...a, removed_at: ctx.at, removed_by: ctx.by }, [], ctx))
  return { assignments: [...kept, ...added], removed: [...(before.removed ?? []), ...removed] }
}

/**
 * Funding rows after the edit: who fronted each operator, and the amount
 * fronted following a cost it used to equal. A recorded fee goes back to the
 * percentage once the amount under it changes.
 */
function editedFundings(
  before: LedgerBundle,
  assignments: OperatorAssignment[],
  fronted_by: FrontedBy,
  ctx: HandContext,
): Funding[] {
  const costs = new Map(assignments.map((a) => [a.id, assignmentCostCents(a)]))
  const oldCosts = new Map(before.assignments.map((a) => [a.id, assignmentCostCents(a)]))
  const total = (m: Map<string, Cents>) => [...m.values()].reduce((s, n) => s + n, 0)
  const decided = { decided_by: ctx.by, decided_at: ctx.at }
  const funder_name = fronted_by === 'funder' ? funderLabel(ctx.settings) : null

  const out = before.fundings
    .filter((f) => f.assignment_id == null || costs.has(f.assignment_id))
    .map((f): Funding => {
      const was = f.assignment_id == null ? total(oldCosts) : oldCosts.get(f.assignment_id)
      const now = f.assignment_id == null ? total(costs) : costs.get(f.assignment_id)!
      if (fronted_by !== 'mixed' && f.source !== fronted_by) {
        return { ...f, source: fronted_by, funder_name, amount_cents: now, fee_bps: null, fee_cents: null, ...decided }
      }
      return f.amount_cents === was && was !== now ? { ...f, amount_cents: now, fee_cents: null, ...decided } : f
    })
  if (fronted_by === 'mixed' || fronted_by === 'undecided') return out
  const covered = new Set(out.map((f) => f.assignment_id))
  if (covered.has(null)) return out
  for (const a of assignments) {
    if (covered.has(a.id)) continue
    out.push({
      id: `funding:${a.id}`,
      ledger_trip_id: before.trip.id,
      assignment_id: a.id,
      source: fronted_by,
      funder_name,
      advance_ref: null,
      amount_cents: costs.get(a.id)!,
      fee_bps: null,
      fee_cents: null,
      funded_on: null,
      ...decided,
    })
  }
  return out
}

/** The trip with a person's edit on it. The very same bundle back when nothing changed. */
export function applyTripEdit(before: LedgerBundle, edit: TripEdit, ctx: HandContext): LedgerBundle {
  const { trip } = before
  const po = normalizePo(edit.po_written)
  const flight_date = edit.flight_date || null
  const pay_terms = typed(edit.pay_terms, trip.pay_terms)
  const dates = movedDates(before, flight_date, pay_terms)

  const patch: Partial<LedgerTrip> = {
    client_name: typed(edit.client_name, trip.client_name) ?? '',
    route: typed(edit.route, trip.route, tidyRoute),
    flight_date,
    pay_terms,
    due_date: dates.due_date,
    notes: typed(edit.notes, trip.notes, (t) => t?.trim() || null),
  }
  if (edit.po_written !== trip.po_written && po.written !== trip.po_written) {
    patch.po_written = po.written
    patch.po_key = po.key
  }
  // Left as the trip record has it, the trip record goes on saying it.
  if (edit.payload_kind !== (trip.payload_kind ?? ctx.payload ?? null)) patch.payload_kind = edit.payload_kind
  let next = change(trip, patch, ctx)
  if (next !== trip) {
    if (patch.po_written !== undefined) next = { ...next, po_flags: po.flags }
    if (trip.source !== 'manual' && !trip.match_key && ledgerMatchKey(next) !== ledgerMatchKey(trip)) {
      next = { ...next, match_key: ledgerMatchKey(trip) }
    }
  }

  const invoice = editedInvoice(before, Math.round(edit.price_cents), dates, ctx)
  const { assignments, removed } = editedOperators(before, edit.operators, ctx)
  const fundings = editedFundings(before, assignments, edit.fronted_by, ctx)

  const same =
    next === trip &&
    invoice === before.invoice &&
    assignments.length === before.assignments.length &&
    assignments.every((a, i) => a === before.assignments[i]) &&
    fundings.length === before.fundings.length &&
    fundings.every((f, i) => f === before.fundings[i])
  if (same) return before
  return { ...before, trip: next, invoice, assignments, fundings, ...(removed.length ? { removed } : {}) }
}

/**
 * Delete a trip, or bring it back. While it is deleted its PO is marked as
 * not to be trusted, so another trip can carry that PO.
 */
export function stampDeleted(
  bundle: LedgerBundle,
  deleted: boolean,
  ctx: Pick<HandContext, 'by' | 'at'>,
): LedgerBundle {
  const trip = stamp(
    {
      ...bundle.trip,
      deleted_at: deleted ? ctx.at : null,
      deleted_by: deleted ? ctx.by : null,
      po_collision: deleted,
    },
    [],
    ctx,
  )
  return { ...bundle, trip }
}
