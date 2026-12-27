import { describe, expect, it } from 'vitest'
import {
  applyBooksFacts,
  factsFromBooks,
  matchBooksToLedger,
  type BooksBill,
  type BooksInvoice,
  type BooksPayment,
  type BooksSnapshot,
} from './books'
import { tripMoney } from './math'
import { deriveStatus } from './status'
import { groupFindings, runSyncCheck, type SyncFindingKind } from './syncCheck'
import { makeBundle, TEST_SETTINGS } from './testKit'
import type { LedgerBundle } from './types'

const S = TEST_SETTINGS

function inv(over: Partial<BooksInvoice> = {}): BooksInvoice {
  return {
    id: 'I1',
    doc_number: '1001',
    customer: 'Northwind Parts',
    total_cents: 700_000,
    balance_cents: 700_000,
    txn_date: '2030-06-10',
    due_date: '2030-07-10',
    ...over,
  }
}

function bill(over: Partial<BooksBill> = {}): BooksBill {
  return {
    id: 'B1',
    doc_number: '1001',
    vendor: 'Acme Air Charter',
    total_cents: 500_000,
    balance_cents: 500_000,
    txn_date: '2030-06-10',
    due_date: '2030-06-25',
    has_attachment: true,
    ...over,
  }
}

function pay(over: Partial<BooksPayment> = {}): BooksPayment {
  return {
    id: 'P1',
    type: 'Payment',
    txn_date: '2030-06-20',
    total_cents: 700_000,
    party: 'Northwind Parts',
    account_name: 'Main Checking',
    line_accounts: [],
    memo: null,
    links: [{ type: 'Invoice', id: 'I1', amount_cents: 700_000 }],
    cleared: 'cleared',
    ...over,
  }
}

function snapshot(over: Partial<BooksSnapshot> = {}): BooksSnapshot {
  return {
    as_of: '2030-07-15',
    from: '2030-01-01',
    to: '2030-12-31',
    source: 'quickbooks',
    invoices: [],
    bills: [],
    payments: [],
    funder_liability_cents: 0,
    receivables_cents: 0,
    receivables_count: 0,
    gross_profit_cents: 0,
    cash_balance_cents: null,
    owner_draws: [],
    warnings: [],
    ...over,
  }
}

/** A trip whose ledger and books agree on everything. */
function cleanTrip(): { bundle: LedgerBundle; snap: BooksSnapshot } {
  const bundle = makeBundle({
    invoice: 700_000,
    operators: [
      {
        final_cost_cents: 500_000,
        operator_invoice_number: 'A-1',
        document_path: 'inbox/a.pdf',
        document_bucket: 'operator-docs',
      },
    ],
    fundings: [{ source: 'own_cash', funder_name: null }],
  })
  return {
    bundle,
    snap: snapshot({
      invoices: [inv()],
      bills: [bill()],
      receivables_cents: 700_000,
      receivables_count: 1,
      gross_profit_cents: 200_000,
    }),
  }
}

function kinds(findings: Array<{ kind: SyncFindingKind }>): SyncFindingKind[] {
  return findings.map((f) => f.kind)
}

describe('check against QuickBooks — report only', () => {
  it('finds nothing when the ledger and QuickBooks agree', () => {
    const { bundle, snap } = cleanTrip()
    const r = runSyncCheck({ bundles: [bundle], snapshot: snap, settings: S })
    expect(r.findings).toEqual([])
    expect(r.skipped).toEqual([])
    expect(r.trips_checked).toBe(1)
  })

  it('changes nothing', () => {
    const { bundle, snap } = cleanTrip()
    const before = JSON.stringify([bundle, snap])
    runSyncCheck({ bundles: [bundle], snapshot: { ...snap, bills: [] }, settings: S })
    expect(JSON.stringify([bundle, snap])).toBe(before)
  })

  it('invoice with no operator bill', () => {
    const { bundle, snap } = cleanTrip()
    const r = runSyncCheck({
      bundles: [bundle],
      snapshot: { ...snap, bills: [], gross_profit_cents: 200_000 },
      settings: S,
    })
    const f = r.findings.find((x) => x.kind === 'invoice_without_operator_bill')!
    expect(f).toBeTruthy()
    expect(f.ledger_cents).toBe(500_000)
    expect(f.books_cents).toBe(0)
    expect(f.detail).toContain('$5,000.00')
  })

  it('one of two operator bills missing', () => {
    const bundle = makeBundle({
      invoice: 1_000_000,
      operators: [
        { final_cost_cents: 500_000, document_path: 'a.pdf' },
        { final_cost_cents: 300_000, document_path: 'b.pdf', operator_name: 'Bluebird Aviation' },
      ],
    })
    const r = runSyncCheck({
      bundles: [bundle],
      snapshot: snapshot({
        invoices: [inv({ total_cents: 1_000_000 })],
        bills: [bill()],
        receivables_cents: 1_000_000,
        gross_profit_cents: 200_000,
      }),
      settings: S,
    })
    const f = r.findings.find((x) => x.kind === 'invoice_without_operator_bill')!
    expect(f.title).toContain('1 of 2')
    expect(f.detail).toContain('Bluebird Aviation')
    expect(f.ledger_cents).toBe(800_000)
    expect(f.books_cents).toBe(500_000)
  })

  it('bill with no PDF', () => {
    const { bundle, snap } = cleanTrip()
    const r = runSyncCheck({
      bundles: [bundle],
      snapshot: { ...snap, bills: [bill({ has_attachment: false })] },
      settings: S,
    })
    expect(kinds(r.findings)).toEqual(['bill_without_pdf'])
    // When QuickBooks could not say, it is not reported as missing.
    const unknown = runSyncCheck({
      bundles: [bundle],
      snapshot: { ...snap, bills: [bill({ has_attachment: null })] },
      settings: S,
    })
    expect(unknown.findings).toEqual([])
  })

  it('bill amount different from the final invoice', () => {
    const { bundle, snap } = cleanTrip()
    const r = runSyncCheck({
      bundles: [bundle],
      snapshot: { ...snap, bills: [bill({ total_cents: 480_000 })], gross_profit_cents: 200_000 },
      settings: S,
    })
    const f = r.findings.find((x) => x.kind === 'bill_amount_differs')!
    expect(f.ledger_label).toBe('Final invoice')
    expect(f.ledger_cents).toBe(500_000)
    expect(f.books_cents).toBe(480_000)
    expect(f.title).toContain('$200.00')
  })

  it('second operator bill is matched by its PO-B number', () => {
    const bundle = makeBundle({
      invoice: 1_000_000,
      operators: [
        { final_cost_cents: 500_000, document_path: 'a.pdf' },
        { final_cost_cents: 300_000, document_path: 'b.pdf', operator_name: 'Bluebird Aviation' },
      ],
    })
    const snap = snapshot({
      invoices: [inv({ total_cents: 1_000_000 })],
      bills: [
        bill(),
        bill({ id: 'B2', doc_number: '1001-B', vendor: 'Bluebird Aviation LLC', total_cents: 300_000 }),
      ],
      receivables_cents: 1_000_000,
      gross_profit_cents: 200_000,
    })
    const m = matchBooksToLedger([bundle], snap)
    expect(m.billToAssignment.get('B2')!.assignment.slot).toBe(2)
    expect(runSyncCheck({ bundles: [bundle], snapshot: snap, settings: S }).findings).toEqual([])
  })

  it('payment in QuickBooks with no bank match', () => {
    const { bundle, snap } = cleanTrip()
    const r = runSyncCheck({
      bundles: [bundle],
      snapshot: {
        ...snap,
        payments: [
          pay({ id: 'P1', cleared: 'uncleared', txn_date: '2030-06-20' }),
          pay({ id: 'P2', cleared: 'reconciled' }),
          // Entered yesterday: not expected to be matched yet.
          pay({ id: 'P3', cleared: 'uncleared', txn_date: '2030-07-14' }),
        ],
      },
      settings: S,
    })
    const hits = r.findings.filter((x) => x.kind === 'payment_without_feed_match')
    expect(hits).toHaveLength(1)
    expect(hits[0]!.key).toBe('payment_without_feed_match:Payment:P1')
    expect(hits[0]!.books_cents).toBe(700_000)
  })

  it('says so when QuickBooks cannot tell whether payments were matched', () => {
    const { bundle, snap } = cleanTrip()
    const r = runSyncCheck({
      bundles: [bundle],
      snapshot: { ...snap, payments: [pay({ cleared: 'unknown' })] },
      settings: S,
    })
    expect(kinds(r.findings)).not.toContain('payment_without_feed_match')
    expect(r.skipped.join(' ')).toMatch(/1 payment was matched/)
  })

  it('payment applied to nothing', () => {
    const { bundle, snap } = cleanTrip()
    const r = runSyncCheck({
      bundles: [bundle],
      snapshot: { ...snap, payments: [pay({ links: [] })] },
      settings: S,
    })
    expect(kinds(r.findings)).toContain('payment_not_applied')
  })

  it('funder balance vs the liability account', () => {
    const bundle = makeBundle({
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000, document_path: 'a.pdf' }],
      fundings: [{ amount_cents: 500_000 }],
    })
    const base = {
      invoices: [inv()],
      bills: [bill()],
      receivables_cents: 700_000,
      gross_profit_cents: 200_000,
    }
    const off = runSyncCheck({
      bundles: [bundle],
      snapshot: snapshot({ ...base, funder_liability_cents: 450_000 }),
      settings: S,
    })
    const f = off.findings.find((x) => x.kind === 'funder_balance_differs')!
    expect(f.ledger_cents).toBe(500_000)
    expect(f.books_cents).toBe(450_000)
    expect(f.title).toBe('Off by $500.00')

    const same = runSyncCheck({
      bundles: [bundle],
      snapshot: snapshot({ ...base, funder_liability_cents: 500_000 }),
      settings: S,
    })
    expect(same.findings).toEqual([])
  })

  it('receivables vs QuickBooks', () => {
    const { bundle, snap } = cleanTrip()
    const r = runSyncCheck({
      bundles: [bundle],
      snapshot: { ...snap, receivables_cents: 650_000, receivables_count: 3 },
      settings: S,
    })
    const f = r.findings.find((x) => x.kind === 'receivables_differ')!
    expect(f.ledger_cents).toBe(700_000)
    expect(f.books_cents).toBe(650_000)
    expect(f.detail).toContain('1 unpaid invoices')
    expect(f.detail).toContain('QuickBooks has 3')
  })

  it('trip margin vs gross profit for the same dates', () => {
    const { bundle, snap } = cleanTrip()
    const outside = makeBundle({
      trip: { po: '0900', flight_date: '2029-12-30' },
      invoice: 300_000,
      operators: [{ final_cost_cents: 100_000 }],
      events: [{ kind: 'client_payment', amount: 300_000 }],
    })
    const r = runSyncCheck({
      bundles: [bundle, outside],
      snapshot: { ...snap, gross_profit_cents: 150_000 },
      settings: S,
    })
    const f = r.findings.find((x) => x.kind === 'margin_differs')!
    // Only the trip inside the date range counts.
    expect(f.ledger_cents).toBe(200_000)
    expect(f.books_cents).toBe(150_000)
    expect(r.trips_checked).toBe(1)
  })

  it('reports a check it could not run rather than passing it', () => {
    const { bundle, snap } = cleanTrip()
    const r = runSyncCheck({
      bundles: [bundle],
      snapshot: {
        ...snap,
        funder_liability_cents: null,
        receivables_cents: null,
        gross_profit_cents: null,
        warnings: ['Attachments could not be read.'],
      },
      settings: S,
    })
    expect(r.findings).toEqual([])
    expect(r.skipped).toHaveLength(4)
    expect(r.skipped[0]).toBe('Attachments could not be read.')
  })

  it('client invoice: amount differs, missing, duplicated, or unknown', () => {
    const { bundle, snap } = cleanTrip()
    const differs = runSyncCheck({
      bundles: [bundle],
      snapshot: { ...snap, invoices: [inv({ total_cents: 720_000 })] },
      settings: S,
    })
    expect(kinds(differs.findings)).toContain('invoice_amount_differs')

    const missing = runSyncCheck({ bundles: [bundle], snapshot: { ...snap, invoices: [] }, settings: S })
    expect(kinds(missing.findings)).toContain('invoice_missing_in_quickbooks')

    const twice = runSyncCheck({
      bundles: [bundle],
      snapshot: { ...snap, invoices: [inv(), inv({ id: 'I2', doc_number: 'PO #01001' })] },
      settings: S,
    })
    const dup = twice.findings.find((x) => x.kind === 'duplicate_document_number')!
    expect(dup.books_cents).toBe(1_400_000)

    const stray = runSyncCheck({
      bundles: [bundle],
      snapshot: { ...snap, invoices: [inv(), inv({ id: 'I9', doc_number: '7777' })] },
      settings: S,
    })
    expect(kinds(stray.findings)).toContain('invoice_not_on_ledger')
  })

  it('old sheet says paid, QuickBooks still shows a balance', () => {
    const bundle = makeBundle({
      trip: { source: 'sheet_import' },
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000, document_path: 'a.pdf' }],
      events: [{ kind: 'client_payment', amount: 700_000, source: 'sheet_import' }],
    })
    const r = runSyncCheck({
      bundles: [bundle],
      snapshot: snapshot({
        invoices: [inv({ balance_cents: 700_000 })],
        bills: [bill()],
        receivables_cents: 700_000,
        gross_profit_cents: 200_000,
      }),
      settings: S,
    })
    const f = r.findings.find((x) => x.kind === 'paid_on_sheet_open_in_quickbooks')!
    expect(f.books_cents).toBe(700_000)
    // …and the receivables total disagrees for the same reason.
    expect(kinds(r.findings)).toContain('receivables_differ')
  })

  it('two bills for one operator', () => {
    const { bundle, snap } = cleanTrip()
    const r = runSyncCheck({
      bundles: [bundle],
      snapshot: { ...snap, bills: [bill(), bill({ id: 'B2', doc_number: 'PO 1001' })] },
      settings: S,
    })
    const dup = r.findings.find((x) => x.kind === 'duplicate_document_number')!
    expect(dup.books_cents).toBe(1_000_000)
  })

  it('trips that share a PO are flagged, not matched', () => {
    const a = makeBundle({ trip: { po_collision: true } })
    const b = makeBundle({ trip: { po_collision: true } })
    const r = runSyncCheck({
      bundles: [a, b],
      snapshot: snapshot({ invoices: [inv()], gross_profit_cents: 400_000, receivables_cents: 1_400_000 }),
      settings: S,
    })
    expect(r.findings.filter((x) => x.kind === 'po_needs_attention')).toHaveLength(3)
    expect(kinds(r.findings)).not.toContain('invoice_amount_differs')
  })

  it('bills that are not PO-numbered (rent, fuel cards) are ignored', () => {
    const { bundle, snap } = cleanTrip()
    const r = runSyncCheck({
      bundles: [bundle],
      snapshot: { ...snap, bills: [bill(), bill({ id: 'B7', doc_number: null, vendor: 'Landlord' })] },
      settings: S,
    })
    expect(r.findings).toEqual([])
  })

  it('groups findings by kind in a fixed order', () => {
    const { bundle, snap } = cleanTrip()
    const r = runSyncCheck({
      bundles: [bundle],
      snapshot: {
        ...snap,
        bills: [bill({ total_cents: 480_000, has_attachment: false })],
        receivables_cents: 1,
      },
      settings: S,
    })
    const groups = groupFindings(r.findings)
    expect(groups.map((g) => g.kind)).toEqual([
      'bill_without_pdf',
      'bill_amount_differs',
      'receivables_differ',
    ])
    expect(groups[0]!.title).toBe('Bills with no PDF')
  })
})

describe('facts read from QuickBooks', () => {
  it('turns linked payments into money events, once', () => {
    const bundle = makeBundle({
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000 }],
      events: [{ kind: 'client_payment', amount: 700_000, source: 'sheet_import' }],
    })
    const snap = snapshot({
      invoices: [inv({ balance_cents: 0 })],
      bills: [bill({ balance_cents: 0 })],
      payments: [
        pay(),
        pay({
          id: 'BP1',
          type: 'BillPayment',
          total_cents: 500_000,
          party: 'Acme Air Charter',
          links: [{ type: 'Bill', id: 'B1', amount_cents: 500_000 }],
        }),
      ],
    })
    const facts = factsFromBooks([bundle], snap, S)
    expect(facts.events.map((e) => [e.kind, e.amount_cents, e.qb_txn_ref])).toEqual([
      ['client_payment', 700_000, 'Payment:P1:Invoice:I1'],
      ['operator_payment', 500_000, 'BillPayment:BP1:Bill:B1'],
    ])
    expect(facts.events[1]!.assignment_id).toBe(bundle.assignments[0]!.id)
    expect(facts.invoice_updates).toEqual([
      { ledger_trip_id: bundle.trip.id, qb_invoice_id: 'I1', doc_number: '1001' },
    ])
    expect(facts.assignment_updates[0]).toMatchObject({ qb_bill_id: 'B1', qb_bill_amount_cents: 500_000 })

    // Applying twice gives the same ledger: the reference is the identity.
    const once = applyBooksFacts([bundle], facts)
    const twice = applyBooksFacts(once, facts)
    expect(twice[0]!.events).toHaveLength(3)
    expect(tripMoney(twice[0]!, S).client_paid_cents).toBe(700_000)
    const st = deriveStatus(twice[0]!, S, '2030-07-15')
    expect(st.steps.find((s) => s.id === 'client_paid')!.basis).toBe('books')
    expect(st.steps.find((s) => s.id === 'operator_paid')!.basis).toBe('books')
  })

  it('one payment split across two invoices becomes two events', () => {
    const a = makeBundle({ invoice: 700_000 })
    const b = makeBundle({ trip: { po: '1002' }, invoice: 300_000 })
    const snap = snapshot({
      invoices: [inv(), inv({ id: 'I2', doc_number: '1002', total_cents: 300_000 })],
      payments: [
        pay({
          total_cents: 1_000_000,
          links: [
            { type: 'Invoice', id: 'I1', amount_cents: 700_000 },
            { type: 'Invoice', id: 'I2', amount_cents: 300_000 },
          ],
        }),
      ],
    })
    const facts = factsFromBooks([a, b], snap, S)
    expect(facts.events.map((e) => [e.ledger_trip_id, e.amount_cents])).toEqual([
      [a.trip.id, 700_000],
      [b.trip.id, 300_000],
    ])
  })

  it('reads funder money from the liability account, by the PO in the memo', () => {
    const bundle = makeBundle({ fundings: [{ amount_cents: 500_000 }] })
    const snap = snapshot({
      payments: [
        pay({
          id: 'D1',
          type: 'Deposit',
          total_cents: 500_000,
          party: null,
          account_name: 'Funder Clearing',
          line_accounts: ['Lines of credit'],
          memo: 'PO #1001',
          links: [],
        }),
        pay({
          id: 'X1',
          type: 'Purchase',
          total_cents: 505_000,
          party: 'Harbor Capital',
          line_accounts: ['Lines of credit', 'Commissions & fees'],
          memo: 'Repay PO 1001',
          links: [],
        }),
        // No PO in the memo: left alone rather than guessed.
        pay({ id: 'D2', type: 'Deposit', line_accounts: ['Lines of credit'], memo: 'advance', links: [] }),
      ],
    })
    const facts = factsFromBooks([bundle], snap, S)
    expect(facts.events.map((e) => [e.kind, e.amount_cents, e.qb_txn_ref])).toEqual([
      ['funder_advance', 500_000, 'Deposit:D1'],
      ['funder_repayment', 505_000, 'Purchase:X1'],
    ])
  })

  it('carries owner draws through as events with no trip', () => {
    const facts = factsFromBooks(
      [],
      snapshot({
        owner_draws: [
          { ref: 'T9', partner: 'Partner One', account_name: 'Partner One draws', txn_date: '2030-03-01', amount_cents: 250_000 },
        ],
      }),
      S,
    )
    expect(facts.events).toHaveLength(1)
    expect(facts.events[0]).toMatchObject({
      kind: 'owner_draw',
      ledger_trip_id: null,
      party: 'Partner One',
      qb_txn_ref: 'draw:T9',
    })
  })
})
