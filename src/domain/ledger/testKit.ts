/**
 * Builders for ledger tests. Every name, PO and amount here is made up.
 */

import { normalizePo } from './poKey'
import type {
  CustomerInvoice,
  Funding,
  LedgerBundle,
  LedgerSettings,
  LedgerTrip,
  MoneyEvent,
  MoneyEventKind,
  OperatorAssignment,
  Referral,
} from './types'
import { DEFAULT_LEDGER_SETTINGS } from './types'

export const TEST_SETTINGS: LedgerSettings = {
  ...DEFAULT_LEDGER_SETTINGS,
  funder_names: ['Harbor Capital'],
  default_funder_name: 'Harbor Capital',
  books_locked_through: '2029-12-31',
  reconciled_through: '2030-05-31',
  reconciled_accounts: ['Main Checking'],
  accounts: {
    ...DEFAULT_LEDGER_SETTINGS.accounts,
    funder_bank: 'Funder Clearing',
    checking: 'Main Checking',
  },
  owner_draw_accounts: [
    { partner: 'Partner One', account_name: 'Partner One draws' },
    { partner: 'Partner Two', account_name: 'Partner Two draws' },
  ],
}

let counter = 0
function next(prefix: string): string {
  counter += 1
  return `${prefix}-${counter}`
}

export function makeTrip(over: Partial<LedgerTrip> & { po?: string } = {}): LedgerTrip {
  const { po, ...rest } = over
  const n = normalizePo(po ?? rest.po_written ?? '1001')
  return {
    id: next('trip'),
    trip_id: null,
    po_key: n.key,
    po_written: n.written,
    po_collision: false,
    po_flags: n.flags,
    client_name: 'Northwind Parts',
    route: 'KAAA → KBBB',
    flight_date: '2030-06-10',
    pay_terms: 'Net 30',
    due_date: '2030-07-10',
    quoted_at: null,
    booked_at: null,
    flown_at: null,
    source: 'booking',
    legacy_record_id: null,
    notes: null,
    ...rest,
  }
}

export function makeAssignment(
  tripId: string,
  over: Partial<OperatorAssignment> = {},
): OperatorAssignment {
  return {
    id: next('asg'),
    ledger_trip_id: tripId,
    slot: 1,
    kind: 'aircraft',
    operator_name: 'Acme Air Charter',
    operator_id: null,
    aircraft_type: 'Turboprop',
    tail: 'N100AA',
    quoted_cost_cents: 500_000,
    final_cost_cents: null,
    operator_invoice_number: null,
    invoice_received_at: null,
    invoice_due_date: null,
    document_bucket: null,
    document_path: null,
    qb_bill_id: null,
    qb_bill_doc_number: null,
    qb_bill_amount_cents: null,
    ...over,
  }
}

export function makeInvoice(
  tripId: string,
  over: Partial<CustomerInvoice> = {},
): CustomerInvoice {
  return {
    id: next('inv'),
    ledger_trip_id: tripId,
    qb_invoice_id: null,
    doc_number: null,
    amount_cents: 700_000,
    issued_on: '2030-06-10',
    due_date: '2030-07-10',
    ...over,
  }
}

export function makeFunding(tripId: string, over: Partial<Funding> = {}): Funding {
  return {
    id: next('fund'),
    ledger_trip_id: tripId,
    assignment_id: null,
    source: 'funder',
    funder_name: 'Harbor Capital',
    advance_ref: null,
    amount_cents: 500_000,
    fee_bps: null,
    fee_cents: null,
    funded_on: '2030-06-09',
    decided_by: null,
    decided_at: null,
    ...over,
  }
}

export function makeEvent(
  tripId: string | null,
  kind: MoneyEventKind,
  amount: number,
  over: Partial<MoneyEvent> = {},
): MoneyEvent {
  const id = next('evt')
  const source = over.source ?? 'quickbooks'
  return {
    id,
    ledger_trip_id: tripId,
    assignment_id: null,
    kind,
    amount_cents: amount,
    occurred_on: '2030-06-20',
    qb_txn_type: null,
    qb_txn_id: null,
    qb_txn_ref: source === 'quickbooks' ? `ref:${id}` : null,
    account_name: null,
    party: null,
    memo: null,
    source,
    ...over,
  }
}

export function makeReferral(tripId: string, over: Partial<Referral> = {}): Referral {
  return {
    id: next('ref'),
    ledger_trip_id: tripId,
    name: 'Referral Partner',
    type: 'flat',
    amount_cents: 20_000,
    ...over,
  }
}

export type BundleSpec = {
  trip?: Partial<LedgerTrip> & { po?: string }
  /** One entry per operator. */
  operators?: Array<Partial<OperatorAssignment>>
  /** Invoice amount in cents, a partial invoice, or null for none. */
  invoice?: number | Partial<CustomerInvoice> | null
  fundings?: Array<Partial<Funding>>
  /** `operator` is the index of the operator the payment belongs to. */
  events?: Array<
    { kind: MoneyEventKind; amount: number; operator?: number } & Partial<MoneyEvent>
  >
  referral?: Partial<Referral> | null
}

/** A whole trip in one call. Defaults: one operator, one invoice, no funding. */
export function makeBundle(spec: BundleSpec = {}): LedgerBundle {
  const trip = makeTrip(spec.trip)
  const assignments = (spec.operators ?? [{}]).map((o, i) =>
    makeAssignment(trip.id, { slot: i + 1, ...o }),
  )
  const invoice =
    spec.invoice === null
      ? null
      : makeInvoice(
          trip.id,
          typeof spec.invoice === 'number'
            ? { amount_cents: spec.invoice }
            : (spec.invoice ?? {}),
        )
  return {
    trip,
    assignments,
    invoice,
    fundings: (spec.fundings ?? []).map((f) => makeFunding(trip.id, f)),
    events: (spec.events ?? []).map(({ kind, amount, operator, ...rest }) =>
      makeEvent(trip.id, kind, amount, {
        ...rest,
        assignment_id:
          rest.assignment_id ??
          (operator != null ? (assignments[operator]?.id ?? null) : null),
      }),
    ),
    referral: spec.referral ? makeReferral(trip.id, spec.referral) : null,
  }
}
