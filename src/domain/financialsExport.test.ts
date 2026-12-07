import { describe, expect, it } from 'vitest'
import { computeFields, type FinancialRecord } from './financials'
import {
  buildFinancialBillSlots,
  buildFinancialsLedgerCsv,
  buildMissingBillsCsv,
} from './financialsExport'

function base(partial: Partial<FinancialRecord> = {}): FinancialRecord {
  return {
    id: 'trip-1',
    is_legacy: false,
    source: 'live',
    date_of_flight: '2026-12-07',
    operator_po: 'PO #100',
    client_name: 'Acme',
    route_text: 'KCAK → KMDW',
    aircraft_type: 'Caravan',
    tail_number: 'N111AA',
    vendor_name: 'Op One',
    pay_terms: 'Net 30',
    referral_name: null,
    referral_share_amount: 0,
    client_subtotal_pre_tax: null,
    tax_total: 0,
    tax_breakdown: [],
    client_invoiced_amount: 10000,
    vendor_amount: 7000,
    margin: 0,
    funded_by: 'Jonny 1%',
    deposited_to: null,
    check_deposit_number: null,
    jonnys_profits: 0,
    jonny_invested: 0,
    jonny_money_owed: 0,
    jonny_money_returned: 0,
    ofa_profit_per_trip: 0,
    was_it_paid: false,
    vendor_paid: false,
    investor_paid: false,
    has_ofa_seen_profit: false,
    bill_logged_in_qb: false,
    referral_paid_out: false,
    vendor_bill_url: null,
    vendor_bill_verified: false,
    notes: null,
    vendor_lines: [
      {
        id: 'a1',
        kind: 'aircraft',
        operator_slot: 1,
        vendor_name: 'Op One',
        tail_number: 'N111AA',
        aircraft_type: 'Caravan',
        amount: 4000,
        pay_terms: 'Net 30',
        vendor_paid: true,
        bill_logged_in_qb: false,
        vendor_bill_url: 'https://example.test/b1.pdf',
        vendor_bill_verified: true,
        notes: null,
      },
      {
        id: 'a2',
        kind: 'aircraft',
        operator_slot: 2,
        vendor_name: 'Op Two',
        tail_number: 'N222BB',
        aircraft_type: 'King Air',
        amount: 3000,
        pay_terms: 'Net 30',
        vendor_paid: false,
        bill_logged_in_qb: false,
        vendor_bill_url: null,
        vendor_bill_verified: false,
        notes: null,
      },
    ],
    ...partial,
  }
}

describe('financialsExport', () => {
  it('builds ledger CSV with both operator bill columns', () => {
    const row = computeFields(base())
    const csv = buildFinancialsLedgerCsv([row])
    expect(csv).toContain('Operator 2 Bill File / Status')
    expect(csv).toContain('Op Two')
    expect(csv).toContain('vendor_bills/')
    expect(csv).toContain('MISSING BILL')
  })

  it('lists missing bills per operator sorted by date', () => {
    const row = computeFields(base())
    const slots = buildFinancialBillSlots([row])
    expect(slots).toHaveLength(2)
    const missing = buildMissingBillsCsv(slots)
    expect(missing).toContain('Op Two')
    expect(missing).toContain('3000.00')
    expect(missing).not.toContain('Op One')
  })
})
