import { describe, expect, it } from 'vitest'
import {
  computeFields,
  payTermsDays,
  summarize,
  type FinancialRecord,
} from './financials'

function base(partial: Partial<FinancialRecord> = {}): FinancialRecord {
  return {
    id: '1',
    is_legacy: false,
    source: 'live',
    date_of_flight: '2026-07-16',
    operator_po: 'PO #00338',
    client_name: 'PSA Airlines',
    route_text: 'KSAV → KHOU',
    aircraft_type: 'Barron',
    tail_number: 'N4380W',
    vendor_name: 'Axio',
    pay_terms: 'Net 30',
    referral_name: null,
    referral_share_amount: 0,
    client_subtotal_pre_tax: null,
    tax_total: 0,
    tax_breakdown: [],
    client_invoiced_amount: 13100,
    vendor_amount: 11713,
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
    vendor_lines: [],
    ...partial,
  }
}

describe('vendor lines under one PO', () => {
  it('rolls two aircraft operator costs into margin + investor basis', () => {
    const c = computeFields(
      base({
        client_invoiced_amount: 10000,
        vendor_lines: [
          {
            id: 'op1',
            kind: 'aircraft',
            operator_slot: 1,
            vendor_name: 'Op One',
            tail_number: 'N111AA',
            aircraft_type: 'Caravan',
            amount: 4000,
            pay_terms: 'Net 30',
            vendor_paid: false,
            bill_logged_in_qb: false,
            vendor_bill_url: null,
            vendor_bill_verified: false,
            notes: null,
          },
          {
            id: 'op2',
            kind: 'aircraft',
            operator_slot: 2,
            flies_from_leg: 2,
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
      }),
    )
    expect(c.vendor_amount).toBe(7000)
    expect(c.margin).toBe(3000)
    expect(c.jonny_invested).toBe(7000)
    expect(c.vendor_name).toContain('Op One')
    expect(c.vendor_name).toContain('Op Two')
  })

  it('rolls multiple vendor amounts into margin math', () => {
    const c = computeFields(
      base({
        vendor_lines: [
          {
            id: 'a',
            kind: 'aircraft',
            vendor_name: 'Axio',
            tail_number: 'N4380W',
            aircraft_type: 'Barron',
            amount: 10000,
            pay_terms: 'Net 30',
            vendor_paid: false,
            bill_logged_in_qb: false,
            vendor_bill_url: null,
            vendor_bill_verified: false,
            notes: null,
          },
          {
            id: 'g',
            kind: 'ground',
            vendor_name: 'Hotshot Co',
            tail_number: null,
            aircraft_type: null,
            amount: 1713,
            pay_terms: 'Net 15',
            vendor_paid: false,
            bill_logged_in_qb: false,
            vendor_bill_url: null,
            vendor_bill_verified: false,
            notes: null,
          },
        ],
      }),
    )
    expect(c.vendor_amount).toBe(11713)
    expect(c.margin).toBe(1387)
    expect(c.vendor_name).toBe('Axio + Hotshot Co')
    expect(c.vendors).toHaveLength(2)
    expect(c.operator_side_complete).toBe(false)
  })

  it('operator side complete only when every vendor bill is done', () => {
    const incomplete = computeFields(
      base({
        vendor_lines: [
          {
            id: 'a',
            kind: 'aircraft',
            vendor_name: 'Axio',
            tail_number: null,
            aircraft_type: null,
            amount: 5000,
            pay_terms: 'Net 30',
            vendor_paid: true,
            bill_logged_in_qb: true,
            vendor_bill_url: 'https://example.com/a.pdf',
            vendor_bill_verified: true,
            notes: null,
          },
          {
            id: 'g',
            kind: 'ground',
            vendor_name: 'Ground',
            tail_number: null,
            aircraft_type: null,
            amount: 800,
            pay_terms: 'Net 30',
            vendor_paid: false,
            bill_logged_in_qb: false,
            vendor_bill_url: null,
            vendor_bill_verified: false,
            notes: null,
          },
        ],
      }),
    )
    expect(incomplete.operator_side_complete).toBe(false)

    const done = computeFields(
      base({
        vendor_lines: incomplete.vendors.map((l) => ({
          ...l,
          vendor_paid: true,
          bill_logged_in_qb: true,
          vendor_bill_url: l.vendor_bill_url ?? 'https://example.com/b.pdf',
        })),
      }),
    )
    expect(done.operator_side_complete).toBe(true)
  })
})

describe('computeFields', () => {
  it('Jonny 1% matches CSV sample PO #00338', () => {
    const c = computeFields(base())
    expect(c.margin).toBe(1387)
    expect(c.jonnys_profits).toBe(117.13)
    expect(c.jonny_invested).toBe(11713)
    expect(c.jonny_money_owed).toBe(11830.13)
  })

  it('investor_paid clears owed and sets returned', () => {
    const c = computeFields(base({ investor_paid: true }))
    expect(c.jonny_money_owed).toBe(0)
    expect(c.jonny_money_returned).toBe(11830.13)
  })

  it('legacy skips recompute', () => {
    const c = computeFields(
      base({
        is_legacy: true,
        margin: 999,
        jonnys_profits: 1,
        jonny_invested: 2,
        jonny_money_owed: 3,
      }),
    )
    expect(c.margin).toBe(999)
    expect(c.jonnys_profits).toBe(1)
  })
})

describe('payTermsDays', () => {
  it('parses Net 30', () => {
    expect(payTermsDays('Net 30')).toBe(30)
  })
})

describe('summarize', () => {
  it('splits collected vs open invoices and flags missing vendor bills', () => {
    const paid = computeFields(
      base({
        id: 'paid',
        was_it_paid: true,
        vendor_bill_url: 'https://files/bill.pdf',
        vendor_lines: [],
      }),
    )
    const open = computeFields(
      base({
        id: 'open',
        was_it_paid: false,
        client_invoiced_amount: 5000,
        vendor_amount: 4000,
        vendor_bill_url: null,
      }),
    )
    const stats = summarize([paid, open])
    expect(stats.revenue).toBe(18100)
    expect(stats.collected).toBe(13100)
    expect(stats.outstanding).toBe(5000)
    expect(stats.billsMissing).toBe(1)
    expect(stats.marginPct).toBeGreaterThan(0)
  })
})
