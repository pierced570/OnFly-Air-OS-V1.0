/**
 * What QuickBooks says — as plain data.
 *
 * The ledger never talks to QuickBooks from domain code. An adapter reads
 * QuickBooks and hands over a `BooksSnapshot`; everything here works on that
 * snapshot alone, so it can be tested without a connection.
 *
 * `factsFromBooks` turns the snapshot into ledger facts: which QuickBooks
 * bill belongs to which operator, and which payments exist. A payment only
 * counts when it is a Payment or BillPayment in QuickBooks that is applied
 * to the trip's invoice or bill — the ledger never creates one.
 */

import type { Cents } from './money'
import { matchDocNumber, normalizePo } from './poKey'
import {
  samePartyName,
  type IsoDate,
  type LedgerBundle,
  type LedgerSettings,
  type MoneyEvent,
  type OperatorAssignment,
} from './types'

export type BooksInvoice = {
  id: string
  doc_number: string | null
  customer: string | null
  total_cents: Cents
  /** Still unpaid. */
  balance_cents: Cents
  txn_date: IsoDate | null
  due_date: IsoDate | null
}

export type BooksBill = {
  id: string
  doc_number: string | null
  vendor: string | null
  total_cents: Cents
  balance_cents: Cents
  txn_date: IsoDate | null
  due_date: IsoDate | null
  /** True when a file is attached; null when QuickBooks could not say. */
  has_attachment: boolean | null
}

/**
 * Whether the bank side of a transaction has been matched.
 * `cleared` / `reconciled` — matched to a bank or card line.
 * `uncleared` — entered in QuickBooks but never matched to the bank.
 */
export type BooksClearedState = 'cleared' | 'reconciled' | 'uncleared' | 'unknown'

export type BooksPaymentType = 'Payment' | 'BillPayment' | 'Deposit' | 'Purchase'

export type BooksPayment = {
  id: string
  type: BooksPaymentType
  txn_date: IsoDate | null
  total_cents: Cents
  /** Customer or vendor. */
  party: string | null
  /** Bank or card account the money moved through. */
  account_name: string | null
  /** Category accounts on the lines (for deposits and purchases). */
  line_accounts: string[]
  memo: string | null
  /** The invoices or bills this payment is applied to. */
  links: Array<{ type: 'Invoice' | 'Bill'; id: string; amount_cents: Cents | null }>
  cleared: BooksClearedState
}

export type BooksOwnerDraw = {
  ref: string
  partner: string
  account_name: string
  txn_date: IsoDate | null
  amount_cents: Cents
}

export type BooksSnapshot = {
  as_of: IsoDate
  /** The dates the invoice, bill and payment lists cover. */
  from: IsoDate | null
  to: IsoDate | null
  /** `sample` is made-up demo data; never show it as the real books. */
  source: 'quickbooks' | 'sample'
  invoices: BooksInvoice[]
  bills: BooksBill[]
  payments: BooksPayment[]
  /** Balance of the liability account that carries what the funder is owed. */
  funder_liability_cents: Cents | null
  /** All unpaid client invoices. */
  receivables_cents: Cents | null
  receivables_count: number | null
  /** Gross profit for `from`..`to`. */
  gross_profit_cents: Cents | null
  /** Balance of the main operating bank account. */
  cash_balance_cents: Cents | null
  owner_draws: BooksOwnerDraw[]
  /** Anything QuickBooks could not answer (a report failed, an account is missing). */
  warnings: string[]
}

export type BooksMatch = {
  /** Trips by canonical PO key — only keys held by exactly one trip. */
  bundleByKey: Map<string, LedgerBundle>
  /** Keys shared by more than one trip. */
  collidingKeys: Set<string>
  invoiceToBundle: Map<string, LedgerBundle>
  /** QuickBooks invoices per trip id. */
  invoicesByTrip: Map<string, BooksInvoice[]>
  billToAssignment: Map<string, { bundle: LedgerBundle; assignment: OperatorAssignment }>
  /** QuickBooks bills per assignment id. */
  billsByAssignment: Map<string, BooksBill[]>
  /** Invoices whose document number matches no trip. */
  unmatchedInvoices: BooksInvoice[]
  /** Bills that carry a PO-like document number but match no operator. */
  unmatchedBills: BooksBill[]
  /** Document numbers that could mean more than one trip. */
  ambiguousDocs: Array<{ type: 'Invoice' | 'Bill'; id: string; doc_number: string }>
}

/** Line up QuickBooks invoices and bills with trips, by document number. */
export function matchBooksToLedger(
  bundles: LedgerBundle[],
  snapshot: Pick<BooksSnapshot, 'invoices' | 'bills'>,
): BooksMatch {
  const counts = new Map<string, LedgerBundle[]>()
  for (const b of bundles) {
    if (!b.trip.po_key) continue
    const list = counts.get(b.trip.po_key) ?? []
    list.push(b)
    counts.set(b.trip.po_key, list)
  }
  const bundleByKey = new Map<string, LedgerBundle>()
  const collidingKeys = new Set<string>()
  for (const [key, list] of counts) {
    if (list.length === 1 && !list[0]!.trip.po_collision) {
      bundleByKey.set(key, list[0]!)
    } else {
      collidingKeys.add(key)
    }
  }
  const known = (key: string) => bundleByKey.has(key) || collidingKeys.has(key)

  const match: BooksMatch = {
    bundleByKey,
    collidingKeys,
    invoiceToBundle: new Map(),
    invoicesByTrip: new Map(),
    billToAssignment: new Map(),
    billsByAssignment: new Map(),
    unmatchedInvoices: [],
    unmatchedBills: [],
    ambiguousDocs: [],
  }

  for (const inv of snapshot.invoices) {
    const m = matchDocNumber(inv.doc_number, known)
    if (m.kind === 'ambiguous' || (m.kind === 'match' && collidingKeys.has(m.key))) {
      match.ambiguousDocs.push({ type: 'Invoice', id: inv.id, doc_number: inv.doc_number ?? '' })
      continue
    }
    // An invoice is for the trip itself, never for a second operator.
    const bundle = m.kind === 'match' && m.slot === 1 ? bundleByKey.get(m.key) : undefined
    if (!bundle) {
      match.unmatchedInvoices.push(inv)
      continue
    }
    match.invoiceToBundle.set(inv.id, bundle)
    const list = match.invoicesByTrip.get(bundle.trip.id) ?? []
    list.push(inv)
    match.invoicesByTrip.set(bundle.trip.id, list)
  }

  // Bills: group per trip first so two bills on one PO can be told apart.
  const perTrip = new Map<string, Array<{ bill: BooksBill; slot: number }>>()
  for (const bill of snapshot.bills) {
    if (!normalizePo(bill.doc_number).key) continue // rent, fuel cards, etc.
    const m = matchDocNumber(bill.doc_number, known)
    if (m.kind === 'ambiguous' || (m.kind === 'match' && collidingKeys.has(m.key))) {
      match.ambiguousDocs.push({ type: 'Bill', id: bill.id, doc_number: bill.doc_number ?? '' })
      continue
    }
    if (m.kind !== 'match') {
      match.unmatchedBills.push(bill)
      continue
    }
    const bundle = bundleByKey.get(m.key)!
    const list = perTrip.get(bundle.trip.id) ?? []
    list.push({ bill, slot: m.slot })
    perTrip.set(bundle.trip.id, list)
  }
  for (const bundle of bundles) {
    const entries = perTrip.get(bundle.trip.id)
    if (!entries) continue
    const assignments = [...bundle.assignments].sort((a, b) => a.slot - b.slot)
    const assign = (bill: BooksBill, a: OperatorAssignment) => {
      match.billToAssignment.set(bill.id, { bundle, assignment: a })
      const list = match.billsByAssignment.get(a.id) ?? []
      list.push(bill)
      match.billsByAssignment.set(a.id, list)
    }
    for (const { bill, slot } of entries) {
      // "PO-B" names the operator outright.
      const bySlot = slot > 1 ? assignments.find((a) => a.slot === slot) : undefined
      // Otherwise the vendor name says which operator it is…
      const byName = assignments.filter((a) => samePartyName(a.operator_name, bill.vendor))
      // …and failing that, the rule: a bill numbered with the bare PO is
      // the first operator's. A second bill landing there shows up as a
      // duplicate for a person to sort out.
      const target =
        bySlot ??
        (slot === 1 && byName.length === 1 ? byName[0] : undefined) ??
        (slot === 1 && byName.length === 0
          ? (assignments.find((a) => a.slot === 1) ?? assignments[0])
          : undefined)
      if (target) assign(bill, target)
      else match.unmatchedBills.push(bill)
    }
  }
  return match
}

export type BooksFacts = {
  /** Money events to upsert, keyed by `qb_txn_ref`. */
  events: MoneyEvent[]
  assignment_updates: Array<{
    assignment_id: string
    qb_bill_id: string
    qb_bill_doc_number: string | null
    qb_bill_amount_cents: Cents
  }>
  invoice_updates: Array<{
    ledger_trip_id: string
    qb_invoice_id: string
    doc_number: string | null
  }>
}

/**
 * The trip a memo points at. Tries the text after a "PO" label, then the
 * whole memo, then each word with a digit in it — and only accepts a key
 * that belongs to exactly one trip.
 */
function memoKey(memo: string | null, known: (key: string) => boolean): string | null {
  if (!memo) return null
  const candidates: string[] = []
  for (const m of memo.matchAll(/\bP\.?O\.?[ \t:#.]*([A-Za-z0-9][A-Za-z0-9-]{1,20})/gi)) {
    candidates.push(m[1]!)
  }
  candidates.push(memo)
  for (const word of memo.split(/[\s,;]+/)) {
    if (/\d/.test(word)) candidates.push(word)
  }
  for (const candidate of candidates) {
    const key = normalizePo(candidate).key
    if (key && known(key)) return key
  }
  return null
}

/**
 * Read ledger facts out of a QuickBooks snapshot. Pure — the caller decides
 * whether to store them. Nothing is written to QuickBooks.
 */
export function factsFromBooks(
  bundles: LedgerBundle[],
  snapshot: BooksSnapshot,
  settings: Pick<LedgerSettings, 'accounts' | 'owner_draw_accounts'>,
): BooksFacts {
  const match = matchBooksToLedger(bundles, snapshot)
  const facts: BooksFacts = { events: [], assignment_updates: [], invoice_updates: [] }

  for (const [tripId, invoices] of match.invoicesByTrip) {
    if (invoices.length !== 1) continue // two invoices on one PO: a person decides
    facts.invoice_updates.push({
      ledger_trip_id: tripId,
      qb_invoice_id: invoices[0]!.id,
      doc_number: invoices[0]!.doc_number,
    })
  }
  for (const [assignmentId, bills] of match.billsByAssignment) {
    if (bills.length !== 1) continue
    facts.assignment_updates.push({
      assignment_id: assignmentId,
      qb_bill_id: bills[0]!.id,
      qb_bill_doc_number: bills[0]!.doc_number,
      qb_bill_amount_cents: bills[0]!.total_cents,
    })
  }

  const event = (
    partial: Pick<MoneyEvent, 'kind' | 'amount_cents' | 'ledger_trip_id' | 'assignment_id'>,
    p: BooksPayment,
    ref: string,
  ): MoneyEvent => ({
    id: ref,
    ...partial,
    occurred_on: p.txn_date,
    qb_txn_type: p.type,
    qb_txn_id: p.id,
    qb_txn_ref: ref,
    account_name: p.account_name,
    party: p.party,
    memo: p.memo,
    source: 'quickbooks',
  })

  const liability = settings.accounts.funder_liability.trim().toLowerCase()
  const onLiability = (p: BooksPayment) =>
    p.line_accounts.some((a) => a.trim().toLowerCase() === liability)

  for (const p of snapshot.payments) {
    for (const link of p.links) {
      const ref = `${p.type}:${p.id}:${link.type}:${link.id}`
      const amount = link.amount_cents ?? p.total_cents
      if (p.type === 'Payment' && link.type === 'Invoice') {
        const bundle = match.invoiceToBundle.get(link.id)
        if (!bundle) continue
        facts.events.push(
          event(
            { kind: 'client_payment', amount_cents: amount, ledger_trip_id: bundle.trip.id, assignment_id: null },
            p,
            ref,
          ),
        )
      } else if (p.type === 'BillPayment' && link.type === 'Bill') {
        const hit = match.billToAssignment.get(link.id)
        if (!hit) continue
        facts.events.push(
          event(
            {
              kind: 'operator_payment',
              amount_cents: amount,
              ledger_trip_id: hit.bundle.trip.id,
              assignment_id: hit.assignment.id,
            },
            p,
            ref,
          ),
        )
      }
    }
    // Funder money: a deposit from, or a payment to, the liability account,
    // with the PO in the memo.
    if ((p.type === 'Deposit' || p.type === 'Purchase') && onLiability(p)) {
      const key = memoKey(p.memo, (k) => match.bundleByKey.has(k))
      const bundle = key ? match.bundleByKey.get(key) : undefined
      if (bundle) {
        facts.events.push(
          event(
            {
              kind: p.type === 'Deposit' ? 'funder_advance' : 'funder_repayment',
              amount_cents: p.total_cents,
              ledger_trip_id: bundle.trip.id,
              assignment_id: null,
            },
            p,
            `${p.type}:${p.id}`,
          ),
        )
      }
    }
  }

  for (const d of snapshot.owner_draws) {
    facts.events.push({
      id: `draw:${d.ref}`,
      ledger_trip_id: null,
      assignment_id: null,
      kind: 'owner_draw',
      amount_cents: d.amount_cents,
      occurred_on: d.txn_date,
      qb_txn_type: null,
      qb_txn_id: null,
      qb_txn_ref: `draw:${d.ref}`,
      account_name: d.account_name,
      party: d.partner,
      memo: null,
      source: 'quickbooks',
    })
  }
  return facts
}

/** Fold freshly read QuickBooks facts into the ledger, in memory. */
export function applyBooksFacts(
  bundles: LedgerBundle[],
  facts: BooksFacts,
): LedgerBundle[] {
  const eventsByTrip = new Map<string, MoneyEvent[]>()
  for (const e of facts.events) {
    if (!e.ledger_trip_id) continue
    const list = eventsByTrip.get(e.ledger_trip_id) ?? []
    list.push(e)
    eventsByTrip.set(e.ledger_trip_id, list)
  }
  const billByAssignment = new Map(facts.assignment_updates.map((u) => [u.assignment_id, u]))
  const invoiceByTrip = new Map(facts.invoice_updates.map((u) => [u.ledger_trip_id, u]))

  return bundles.map((b) => {
    const fresh = eventsByTrip.get(b.trip.id) ?? []
    const refs = new Set(fresh.map((e) => e.qb_txn_ref))
    const inv = invoiceByTrip.get(b.trip.id)
    const touched =
      fresh.length > 0 ||
      inv != null ||
      b.assignments.some((a) => billByAssignment.has(a.id))
    if (!touched) return b
    return {
      ...b,
      events: [...b.events.filter((e) => !e.qb_txn_ref || !refs.has(e.qb_txn_ref)), ...fresh],
      assignments: b.assignments.map((a) => {
        const u = billByAssignment.get(a.id)
        return u
          ? {
              ...a,
              qb_bill_id: u.qb_bill_id,
              qb_bill_doc_number: u.qb_bill_doc_number,
              qb_bill_amount_cents: u.qb_bill_amount_cents,
            }
          : a
      }),
      invoice:
        b.invoice && inv
          ? { ...b.invoice, qb_invoice_id: inv.qb_invoice_id, doc_number: inv.doc_number ?? b.invoice.doc_number }
          : b.invoice,
    }
  })
}
