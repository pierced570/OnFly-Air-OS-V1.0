import { describe, expect, it } from 'vitest'
import {
  effectiveEvents,
  fundingFeeCents,
  fundingOwedCents,
  kindConfirmed,
  ledgerTotals,
  operatorPaidByAssignment,
  totalOfKind,
  tripMoney,
} from './math'
import { makeBundle, makeFunding, TEST_SETTINGS } from './testKit'

const S = TEST_SETTINGS

describe('trip money — one definition', () => {
  it('reproduces the worked example to the cent', () => {
    // invoiced 11,500.00 · operator 9,675.93 · margin 1,824.07
    // fee 96.76 · owed 9,772.69
    const b = makeBundle({
      invoice: 1_150_000,
      operators: [{ quoted_cost_cents: 967_593, final_cost_cents: 967_593 }],
      fundings: [{ amount_cents: 967_593 }],
    })
    const m = tripMoney(b, S)
    expect(m.invoiced_cents).toBe(1_150_000)
    expect(m.operator_cost_cents).toBe(967_593)
    expect(m.margin_cents).toBe(182_407)
    expect(m.funder_fee_cents).toBe(9_676)
    expect(m.funder_owed_cents).toBe(977_269)
    expect(m.net_profit_cents).toBe(182_407 - 9_676)
  })

  it('adds up two operators', () => {
    const b = makeBundle({
      invoice: 2_000_000,
      operators: [
        { final_cost_cents: 800_000, quoted_cost_cents: 790_000 },
        { final_cost_cents: 600_000, quoted_cost_cents: 600_000, operator_name: 'Bluebird Aviation' },
      ],
    })
    const m = tripMoney(b, S)
    expect(m.operator_cost_cents).toBe(1_400_000)
    expect(m.margin_cents).toBe(600_000)
    expect(m.margin_bps).toBe(3000)
    expect(m.operator_cost_is_final).toBe(true)
  })

  it('uses the quote until the final invoice arrives, and says so', () => {
    const b = makeBundle({
      invoice: 700_000,
      operators: [{ quoted_cost_cents: 500_000, final_cost_cents: null }],
    })
    const m = tripMoney(b, S)
    expect(m.operator_cost_cents).toBe(500_000)
    expect(m.operator_cost_is_final).toBe(false)
  })

  it('treats an operator refund as lower cost, never as income', () => {
    const b = makeBundle({
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000 }],
      events: [{ kind: 'operator_refund', amount: 50_000 }],
    })
    const m = tripMoney(b, S)
    expect(m.invoiced_cents).toBe(700_000)
    expect(m.operator_cost_cents).toBe(450_000)
    expect(m.margin_cents).toBe(250_000)
  })

  it('takes fees and the referral off net profit', () => {
    const b = makeBundle({
      invoice: 1_000_000,
      operators: [{ final_cost_cents: 800_000 }],
      fundings: [{ amount_cents: 800_000 }],
      events: [{ kind: 'processing_fee', amount: 2_900 }],
      referral: { amount_cents: 10_000 },
    })
    const m = tripMoney(b, S)
    expect(m.margin_cents).toBe(200_000)
    expect(m.funder_fee_cents).toBe(8_000)
    expect(m.net_profit_cents).toBe(200_000 - 8_000 - 2_900 - 10_000)
  })

  it('charges a fee only on money a funder advanced', () => {
    expect(fundingFeeCents(makeFunding('t', { source: 'own_cash', amount_cents: 500_000 }), 100)).toBe(0)
    expect(fundingFeeCents(makeFunding('t', { source: 'card', amount_cents: 500_000 }), 100)).toBe(0)
    expect(fundingFeeCents(makeFunding('t', { amount_cents: 500_000 }), 100)).toBe(5_000)
    // A rate on the advance wins over the default; a recorded fee wins over both.
    expect(fundingFeeCents(makeFunding('t', { amount_cents: 500_000, fee_bps: 150 }), 100)).toBe(7_500)
    expect(
      fundingFeeCents(makeFunding('t', { amount_cents: 500_000, fee_bps: 150, fee_cents: 4_200 }), 100),
    ).toBe(4_200)
    expect(fundingOwedCents(makeFunding('t', { amount_cents: 500_000 }), 100)).toBe(505_000)
  })

  it('tracks what the funder is still owed', () => {
    const b = makeBundle({
      operators: [{ final_cost_cents: 500_000 }],
      fundings: [{ amount_cents: 500_000 }],
      events: [{ kind: 'funder_repayment', amount: 300_000 }],
    })
    const m = tripMoney(b, S)
    expect(m.funder_owed_cents).toBe(505_000)
    expect(m.funder_repaid_cents).toBe(300_000)
    expect(m.funder_principal_open_cents).toBe(200_000)
    expect(m.funder_balance_cents).toBe(205_000)
  })

  it('works out receivables and payables from payments', () => {
    const b = makeBundle({
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000 }],
      events: [
        { kind: 'client_payment', amount: 300_000 },
        { kind: 'operator_payment', amount: 500_000, operator: 0 },
      ],
    })
    const m = tripMoney(b, S)
    expect(m.receivable_cents).toBe(400_000)
    expect(m.payable_cents).toBe(0)
  })

  it('drops the old sheet "paid" once QuickBooks shows the payment', () => {
    const b = makeBundle({
      invoice: 700_000,
      events: [
        { kind: 'client_payment', amount: 700_000, source: 'sheet_import' },
        { kind: 'client_payment', amount: 400_000, source: 'quickbooks' },
        { kind: 'operator_payment', amount: 500_000, source: 'sheet_import' },
      ],
    })
    // Client payments: QuickBooks wins, so 400,000 — not 1,100,000.
    expect(totalOfKind(b.events, 'client_payment')).toBe(400_000)
    // Operator payments: nothing from QuickBooks yet, so the sheet still shows.
    expect(totalOfKind(b.events, 'operator_payment')).toBe(500_000)
    expect(effectiveEvents(b.events)).toHaveLength(2)
    expect(kindConfirmed(b.events, 'client_payment')).toBe(true)
    expect(kindConfirmed(b.events, 'operator_payment')).toBe(false)
    expect(kindConfirmed(b.events, 'funder_repayment')).toBe(false)
  })

  it('spreads trip-level payments across operators, first operator first', () => {
    const b = makeBundle({
      operators: [
        { final_cost_cents: 300_000 },
        { final_cost_cents: 200_000, operator_name: 'Bluebird Aviation' },
      ],
      events: [
        { kind: 'operator_payment', amount: 200_000, operator: 1 },
        { kind: 'operator_payment', amount: 250_000 },
      ],
    })
    const paid = operatorPaidByAssignment(b.assignments, b.events)
    expect(paid.get(b.assignments[0]!.id)).toBe(250_000)
    expect(paid.get(b.assignments[1]!.id)).toBe(200_000)
  })

  it('totals use the same numbers as the rows', () => {
    const a = makeBundle({
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000 }],
      fundings: [{ amount_cents: 500_000 }],
    })
    const b = makeBundle({
      trip: { po: '1002' },
      invoice: 900_000,
      operators: [{ final_cost_cents: 650_000 }],
      events: [{ kind: 'client_payment', amount: 900_000 }],
    })
    const t = ledgerTotals([a, b], S)
    expect(t.trips).toBe(2)
    expect(t.invoiced_cents).toBe(1_600_000)
    expect(t.operator_cost_cents).toBe(1_150_000)
    expect(t.margin_cents).toBe(tripMoney(a, S).margin_cents + tripMoney(b, S).margin_cents)
    expect(t.receivable_cents).toBe(700_000)
    expect(t.open_invoices).toBe(1)
    expect(t.funder_principal_open_cents).toBe(500_000)
    expect(t.funder_fee_cents).toBe(5_000)
  })
})
