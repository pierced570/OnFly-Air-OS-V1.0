import { describe, expect, it } from 'vitest'
import type { FinancialRecord, FinancialVendorLine } from '@/domain/financials'
import fixture from '@/fixtures/financials.json'
import {
  bundleFromFinancialRecord,
  bundlesFromFinancialRecords,
  bundlesFromSheetRows,
  financialRecordFromSheetRow,
  parseFundedBy,
} from './importLegacy'
import { ledgerTotals, tripMoney } from './math'
import { deriveStatus } from './status'
import { TEST_SETTINGS } from './testKit'

const S = TEST_SETTINGS

function record(over: Partial<FinancialRecord> = {}): FinancialRecord {
  return {
    id: 'rec-1',
    is_legacy: true,
    source: 'legacy',
    date_of_flight: '2030-06-10',
    operator_po: 'PO #01001',
    client_name: 'Northwind Parts',
    route_text: 'KAAA → KBBB',
    aircraft_type: 'Turboprop',
    tail_number: 'N100AA',
    vendor_name: 'Acme Air Charter',
    pay_terms: 'Net 30',
    referral_name: null,
    client_subtotal_pre_tax: null,
    tax_total: 0,
    tax_breakdown: [],
    client_invoiced_amount: 11500,
    vendor_amount: 9675.93,
    margin: 1824.07,
    referral_share_amount: 0,
    funded_by: 'Harbor Capital 1%',
    deposited_to: 'Main Checking',
    check_deposit_number: '4471',
    jonnys_profits: 96.76,
    jonny_invested: 9675.93,
    jonny_money_owed: 9772.69,
    jonny_money_returned: 0,
    ofa_profit_per_trip: 0,
    was_it_paid: true,
    vendor_paid: true,
    investor_paid: false,
    has_ofa_seen_profit: false,
    bill_logged_in_qb: true,
    referral_paid_out: false,
    vendor_bill_url: null,
    vendor_bill_verified: false,
    notes: null,
    vendor_lines: [],
    ...over,
  }
}

function line(over: Partial<FinancialVendorLine>): FinancialVendorLine {
  return {
    id: 'l1',
    kind: 'aircraft',
    vendor_name: 'Acme Air Charter',
    tail_number: 'N100AA',
    aircraft_type: 'Turboprop',
    amount: 3000,
    pay_terms: 'Net 30',
    vendor_paid: false,
    bill_logged_in_qb: false,
    vendor_bill_url: null,
    vendor_bill_verified: false,
    notes: null,
    operator_slot: 1,
    flies_from_leg: null,
    ...over,
  }
}

describe('old "funded by" labels', () => {
  it('reads the label as data, whoever the funder is', () => {
    expect(parseFundedBy('Harbor Capital 1%')).toEqual({
      source: 'funder',
      funder_name: 'Harbor Capital',
      fee_bps: 100,
    })
    expect(parseFundedBy('Harbor Capital')).toEqual({
      source: 'funder',
      funder_name: 'Harbor Capital',
      fee_bps: null,
    })
    expect(parseFundedBy('Lakeside Lending (1.5%)')).toEqual({
      source: 'funder',
      funder_name: 'Lakeside Lending',
      fee_bps: 150,
    })
    expect(parseFundedBy('OFA')).toEqual({ source: 'own_cash' })
    expect(parseFundedBy('ofa')).toEqual({ source: 'own_cash' })
    expect(parseFundedBy('Awaiting $')).toEqual({ source: 'undecided' })
    expect(parseFundedBy('')).toEqual({ source: 'undecided' })
    expect(parseFundedBy(null)).toEqual({ source: 'undecided' })
    expect(parseFundedBy('Credit card')).toEqual({ source: 'card' })
    expect(parseFundedBy('House', ['House'])).toEqual({ source: 'own_cash' })
  })
})

describe('old financial record → ledger', () => {
  it('maps one row to a trip, an assignment, an invoice, funding and events', () => {
    const b = bundleFromFinancialRecord(record())
    expect(b.trip).toMatchObject({
      id: 'trip:rec-1',
      trip_id: null,
      po_key: '1001',
      po_written: 'PO #01001',
      client_name: 'Northwind Parts',
      flight_date: '2030-06-10',
      due_date: '2030-07-10',
      source: 'sheet_import',
      legacy_record_id: 'rec-1',
    })
    expect(b.assignments).toHaveLength(1)
    expect(b.assignments[0]).toMatchObject({
      slot: 1,
      operator_name: 'Acme Air Charter',
      tail: 'N100AA',
      quoted_cost_cents: 967_593,
      final_cost_cents: 967_593,
    })
    expect(b.invoice).toMatchObject({ amount_cents: 1_150_000, due_date: '2030-07-10' })
    expect(b.fundings).toHaveLength(1)
    expect(b.fundings[0]).toMatchObject({
      source: 'funder',
      funder_name: 'Harbor Capital',
      amount_cents: 967_593,
      fee_bps: 100,
      fee_cents: 9_676,
    })
    expect(b.events.map((e) => [e.kind, e.amount_cents, e.source])).toEqual([
      ['client_payment', 1_150_000, 'sheet_import'],
      ['operator_payment', 967_593, 'sheet_import'],
    ])
    expect(b.events.every((e) => e.qb_txn_ref === null)).toBe(true)

    const m = tripMoney(b, S)
    expect(m.margin_cents).toBe(182_407)
    expect(m.funder_fee_cents).toBe(9_676)
    expect(m.funder_owed_cents).toBe(977_269)
  })

  it('never carries a typed status: paid boxes become unconfirmed events', () => {
    const b = bundleFromFinancialRecord(record({ investor_paid: true }))
    expect(b.events.map((e) => e.kind)).toContain('funder_repayment')
    expect(b.events.find((e) => e.kind === 'funder_repayment')!.amount_cents).toBe(977_269)
    const st = deriveStatus(b, S, '2030-08-01')
    expect(st.closed).toBe(true)
    expect(st.has_unconfirmed).toBe(true)

    const unpaid = bundleFromFinancialRecord(
      record({ was_it_paid: false, vendor_paid: false, bill_logged_in_qb: false }),
    )
    expect(unpaid.events).toEqual([])
    expect(unpaid.assignments[0]!.final_cost_cents).toBeNull()
    expect(deriveStatus(unpaid, S, '2030-08-01').next).toBe('operator_invoiced')
  })

  it('two operators on one row become two assignments', () => {
    const b = bundleFromFinancialRecord(
      record({
        vendor_amount: 5000,
        client_invoiced_amount: 7000,
        funded_by: 'OFA',
        jonny_invested: 0,
        jonnys_profits: 0,
        vendor_lines: [
          line({ id: 'l2', vendor_name: 'Bluebird Aviation', tail_number: 'N200BB', amount: 2000, operator_slot: 2 }),
          line({ id: 'l1', amount: 3000, operator_slot: 1, vendor_paid: true }),
          line({ id: 'l3', kind: 'ground', vendor_name: 'Metro Couriers', tail_number: null, amount: 150, operator_slot: null }),
        ],
      }),
    )
    expect(b.assignments.map((a) => [a.slot, a.kind, a.operator_name, a.quoted_cost_cents])).toEqual([
      [1, 'aircraft', 'Acme Air Charter', 300_000],
      [2, 'aircraft', 'Bluebird Aviation', 200_000],
      [3, 'ground', 'Metro Couriers', 15_000],
    ])
    // Only the paid operator has a payment event, tied to that operator.
    const paid = b.events.filter((e) => e.kind === 'operator_payment')
    expect(paid).toHaveLength(1)
    expect(paid[0]!.assignment_id).toBe(b.assignments[0]!.id)
    expect(b.fundings[0]).toMatchObject({ source: 'own_cash', funder_name: null, amount_cents: 515_000 })
    expect(tripMoney(b, S).funder_fee_cents).toBe(0)
  })

  it('a booked trip links to the Trip spine and has no funding choice yet', () => {
    const b = bundleFromFinancialRecord(
      record({
        id: 'trip-abc-123',
        is_legacy: false,
        source: 'quick_dispatch',
        // The old page fills this in by default; nobody chose it.
        funded_by: 'Harbor Capital 1%',
        was_it_paid: false,
        vendor_paid: false,
        bill_logged_in_qb: false,
        jonny_invested: 0,
        jonnys_profits: 0,
        qb_invoice_id: '88',
        qb_invoice_number: '01001',
      }),
    )
    expect(b.trip.trip_id).toBe('abc-123')
    expect(b.trip.source).toBe('booking')
    expect(b.fundings).toEqual([])
    expect(b.invoice).toMatchObject({ qb_invoice_id: '88', doc_number: '01001' })
    expect(b.assignments[0]!.final_cost_cents).toBeNull()
  })

  it('keeps a referral and its payout', () => {
    const b = bundleFromFinancialRecord(
      record({ referral_name: 'Referral Partner', referral_share_amount: 200, referral_paid_out: true }),
    )
    expect(b.referral).toMatchObject({ name: 'Referral Partner', amount_cents: 20_000 })
    expect(b.events.find((e) => e.kind === 'referral_payout')!.amount_cents).toBe(20_000)
  })

  it('flags POs it cannot trust instead of merging or dropping rows', () => {
    const bundles = bundlesFromFinancialRecords([
      record({ id: 'a', operator_po: 'PO #01001' }),
      record({ id: 'b', operator_po: 'po 1001' }),
      record({ id: 'c', operator_po: 'N/A' }),
      record({ id: 'd', operator_po: 'PO #01002' }),
    ])
    expect(bundles).toHaveLength(4)
    expect(bundles.map((b) => b.trip.po_collision)).toEqual([true, true, false, false])
    expect(bundles[0]!.trip.po_flags).toContain('collision')
    expect(bundles[2]!.trip.po_key).toBeNull()
    expect(bundles[2]!.trip.po_flags).toEqual(['placeholder'])
  })

  it('builds ids through the function it is given', () => {
    const b = bundleFromFinancialRecord(record(), { idFor: (kind, seed) => `${kind.toUpperCase()}/${seed}` })
    expect(b.trip.id).toBe('TRIP/rec-1')
    expect(b.assignments[0]!.id).toBe('ASSIGNMENT/rec-1:rec-1-primary')
    expect(b.assignments[0]!.ledger_trip_id).toBe('TRIP/rec-1')
    expect(b.invoice!.id).toBe('INVOICE/rec-1')
  })
})

describe('old sheet row → ledger', () => {
  const row = {
    Source: 'Legacy',
    Date: '2030-06-10',
    PO: 'PO #01001',
    Client: 'Northwind Parts',
    Route: 'KAAA-KBBB',
    Aircraft: 'Turboprop',
    Tail: 'N100AA',
    Operator: 'Acme Air Charter',
    'Pay Terms': 'Net 30',
    'Client Invoiced': '11500',
    'Operator Paid': '9675.93',
    Margin: '1824.07',
    'Funded By': 'Harbor Capital 1%',
    'Deposited To': 'Main Checking',
    'Check/Deposit #': '',
    'Harbor Profits': '96.76',
    'Harbor Invested': '9675.93',
    'Harbor Owed': '9772.69',
    'Harbor Returned': '0',
    'Client Paid?': 'Yes',
    'OnFly Paid?': 'No',
    'Investor Paid?': 'No',
    'Operator Paid?': 'Yes',
    'Bill in QB?': 'Yes',
    Referral: '',
    'Referral Paid?': 'No',
  }

  it('reads a row whatever the funder columns are called', () => {
    const { record: r, flags } = financialRecordFromSheetRow(row, 'sheet-1')
    expect(flags).toEqual([])
    expect(r).toMatchObject({
      operator_po: 'PO #01001',
      client_invoiced_amount: 11500,
      vendor_amount: 9675.93,
      jonnys_profits: 96.76,
      jonny_invested: 9675.93,
      was_it_paid: true,
      vendor_paid: true,
      investor_paid: false,
      bill_logged_in_qb: true,
    })
    const { bundles } = bundlesFromSheetRows([row])
    const m = tripMoney(bundles[0]!, S)
    expect([m.invoiced_cents, m.operator_cost_cents, m.margin_cents, m.funder_fee_cents, m.funder_owed_cents]).toEqual(
      [1_150_000, 967_593, 182_407, 9_676, 977_269],
    )
  })

  it('a row naming two operators becomes two assignments', () => {
    const { bundles, flags } = bundlesFromSheetRows([
      {
        ...row,
        Operator: 'Acme Air Charter + Bluebird Aviation',
        Tail: 'N100AA & N200BB',
        'Operator Paid': '3000 + 2000',
      },
    ])
    expect(flags).toEqual([])
    expect(bundles[0]!.assignments.map((a) => [a.slot, a.operator_name, a.tail, a.quoted_cost_cents])).toEqual([
      [1, 'Acme Air Charter', 'N100AA', 300_000],
      [2, 'Bluebird Aviation', 'N200BB', 200_000],
    ])
  })

  it('says so when two operators share one cost, rather than splitting it by guess', () => {
    const { bundles, flags } = bundlesFromSheetRows([
      { ...row, Operator: 'Acme Air Charter + Bluebird Aviation', 'Operator Paid': '5000' },
    ])
    expect(flags).toHaveLength(1)
    expect(flags[0]!.row).toBe(1)
    expect(flags[0]!.message).toMatch(/split/i)
    expect(bundles[0]!.assignments.map((a) => a.quoted_cost_cents)).toEqual([500_000, 0])
  })

  it('keeps a company name with "&" whole', () => {
    const { record: r } = financialRecordFromSheetRow({ ...row, Operator: 'Smith & Jones Aviation' }, 'x')
    expect(r.vendor_name).toBe('Smith & Jones Aviation')
    expect(r.vendor_lines).toEqual([])
  })

  it('flags rows with no date or PO', () => {
    const { flags } = financialRecordFromSheetRow({ ...row, Date: '', PO: 'N/A' }, 'x')
    expect(flags).toEqual(['Row has no flight date.', 'Row has no usable PO.'])
  })
})

describe('the bundled records', () => {
  // Counts only — the bundled file is real history and is never asserted by value.
  const records = (fixture as unknown as { records: FinancialRecord[] }).records
  const bundles = bundlesFromFinancialRecords(records)

  it('imports every row: nothing dropped, nothing merged', () => {
    expect(bundles.length).toBe(records.length)
    expect(new Set(bundles.map((b) => b.trip.id)).size).toBe(records.length)
    expect(bundles.every((b) => b.trip.source === 'sheet_import')).toBe(true)
  })

  it('every row with a cost has at least one operator assignment', () => {
    const withCost = records.filter((r) => r.vendor_amount > 0).length
    expect(bundles.filter((b) => b.assignments.length > 0).length).toBeGreaterThanOrEqual(withCost)
  })

  it('totals match the old sheet to the cent', () => {
    const cents = (n: number) => Math.round(n * 100)
    const totals = ledgerTotals(bundles, S)
    expect(totals.invoiced_cents).toBe(records.reduce((s, r) => s + cents(r.client_invoiced_amount || 0), 0))
    expect(totals.operator_cost_cents).toBe(records.reduce((s, r) => s + cents(r.vendor_amount || 0), 0))
  })

  it('every PO is either a usable unique key or flagged', () => {
    const usable = bundles.filter((b) => b.trip.po_key && !b.trip.po_collision)
    const flagged = bundles.filter((b) => !b.trip.po_key || b.trip.po_collision)
    expect(usable.length + flagged.length).toBe(bundles.length)
    expect(new Set(usable.map((b) => b.trip.po_key)).size).toBe(usable.length)
    expect(flagged.every((b) => b.trip.po_flags.length > 0)).toBe(true)
  })

  it('derives a status for every trip without throwing', () => {
    for (const b of bundles) {
      const st = deriveStatus(b, S, '2031-01-01')
      expect(st.steps).toHaveLength(8)
    }
  })
})
