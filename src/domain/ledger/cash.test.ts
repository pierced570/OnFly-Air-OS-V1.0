import { describe, expect, it } from 'vitest'
import {
  addDays,
  buildCashView,
  computeReserve,
  daysFrom,
  funderOpenBalance,
  openBills,
  ownerDrawsYtd,
  payTermDays,
  receivableDueDate,
  receivablesAgeing,
  reminderDates,
  vendorPaidTotals,
} from './cash'
import { makeBundle, makeEvent, TEST_SETTINGS } from './testKit'

const S = TEST_SETTINGS
const TODAY = '2030-06-15'

/** An unpaid operator bill with no funding choice yet. */
function openTrip(po: string, cost: number, due: string, over: Parameters<typeof makeBundle>[0] = {}) {
  return makeBundle({
    trip: { po, flight_date: '2030-06-20' },
    invoice: cost + 200_000,
    operators: [{ final_cost_cents: cost, quoted_cost_cents: cost, invoice_due_date: due }],
    ...over,
  })
}

describe('dates', () => {
  it('adds days and counts between dates in UTC', () => {
    expect(addDays('2030-06-15', 30)).toBe('2030-07-15')
    expect(addDays('2030-12-31', 1)).toBe('2031-01-01')
    expect(addDays('2032-02-28', 1)).toBe('2032-02-29')
    expect(daysFrom('2030-06-15', '2030-07-15')).toBe(30)
    expect(daysFrom('2030-07-15', '2030-06-15')).toBe(-30)
  })

  it('reads pay terms', () => {
    expect(payTermDays('Net 30')).toBe(30)
    expect(payTermDays('net15')).toBe(15)
    expect(payTermDays('Due on receipt')).toBe(0)
    expect(payTermDays('whenever')).toBeNull()
    expect(payTermDays(null)).toBeNull()
  })

  it('works out when a client invoice is due', () => {
    expect(receivableDueDate(makeBundle())).toBe('2030-07-10')
    const fromTerms = makeBundle({
      trip: { due_date: null, pay_terms: 'Net 15', flight_date: '2030-06-10' },
      invoice: { due_date: null, issued_on: '2030-06-12' },
    })
    expect(receivableDueDate(fromTerms)).toBe('2030-06-27')
    const unknown = makeBundle({
      trip: { due_date: null, pay_terms: null },
      invoice: { due_date: null },
    })
    expect(receivableDueDate(unknown)).toBeNull()
  })
})

describe('reserve', () => {
  it('is the tax set-aside plus operator bills we must pay ourselves in the window', () => {
    const flown = makeBundle({
      trip: { po: '2001', flight_date: '2030-06-05' },
      invoice: 1_000_000,
      operators: [{ final_cost_cents: 600_000 }],
      events: [{ kind: 'operator_payment', amount: 600_000 }],
      fundings: [{ source: 'own_cash', funder_name: null }],
    })
    const dueSoon = openTrip('2002', 300_000, '2030-06-30')
    const dueLater = openTrip('2003', 250_000, '2030-08-30')
    const funderPays = openTrip('2004', 400_000, '2030-06-25', { fundings: [{ amount_cents: 400_000 }] })

    const r = computeReserve([flown, dueSoon, dueLater, funderPays], S, TODAY)
    // June profit: 400,000 + 200,000 + 200,000 + (200,000 − 4,000 fee) = 996,000 → 25%.
    expect(r.this_month_profit_cents).toBe(996_000)
    expect(r.basis_month).toBe('2030-06')
    expect(r.tax_set_aside_cents).toBe(249_000)
    // Only the bill due inside 30 days that is ours to pay.
    expect(r.payables_cents).toBe(300_000)
    expect(r.payables_count).toBe(1)
    expect(r.total_cents).toBe(549_000)
  })

  it('early in a month, last month still stands', () => {
    const may = makeBundle({
      trip: { po: '2001', flight_date: '2030-05-20' },
      invoice: 1_000_000,
      operators: [{ final_cost_cents: 600_000 }],
      events: [{ kind: 'operator_payment', amount: 600_000 }],
    })
    const r = computeReserve([may], S, '2030-06-02')
    expect(r.this_month_profit_cents).toBe(0)
    expect(r.last_month_profit_cents).toBe(400_000)
    expect(r.basis_month).toBe('2030-05')
    expect(r.tax_set_aside_cents).toBe(100_000)
  })

  it('never sets aside tax on a loss', () => {
    const loss = makeBundle({
      trip: { flight_date: '2030-06-05' },
      invoice: 400_000,
      operators: [{ final_cost_cents: 500_000 }],
      events: [{ kind: 'operator_payment', amount: 500_000 }],
    })
    expect(computeReserve([loss], S, TODAY).tax_set_aside_cents).toBe(0)
  })

  it('uses the configured percentage and window', () => {
    const b = openTrip('2002', 300_000, '2030-06-30')
    const r = computeReserve([b], { ...S, tax_set_aside_bps: 1000, payables_reserve_days: 7 }, TODAY)
    expect(r.tax_set_aside_cents).toBe(20_000)
    expect(r.payables_cents).toBe(0)
    expect(r.payables_days).toBe(7)
  })
})

describe('funding suggestion per bill', () => {
  it('suggests our own cash while it lasts, earliest due first, then the funder', () => {
    const first = openTrip('2001', 300_000, '2030-06-18')
    const second = openTrip('2002', 500_000, '2030-06-25')
    const third = openTrip('2003', 200_000, '2030-06-28')
    // Profit this month 600,000 → tax 150,000. Payables 1,000,000. Reserve 1,150,000.
    const view = buildCashView({
      bundles: [second, third, first],
      settings: S,
      as_of: TODAY,
      cash_balance_cents: 1_700_000,
    })
    expect(view.reserve.total_cents).toBe(1_150_000)
    expect(view.free_cents).toBe(550_000)
    expect(view.suggestions.map((s) => [s.po_written, s.suggestion, s.fee_saved_cents])).toEqual([
      ['2001', 'own_cash', 3_000],
      ['2002', 'funder', 0],
      ['2003', 'own_cash', 2_000],
    ])
    expect(view.fee_saved_cents).toBe(5_000)
    expect(view.fee_cost_cents).toBe(5_000)
    expect(view.suggestions[1]!.reason).toContain('Harbor Capital')
  })

  it('suggests the funder for everything when cash is inside the reserve', () => {
    const bill = openTrip('2001', 300_000, '2030-06-18')
    const view = buildCashView({ bundles: [bill], settings: S, as_of: TODAY, cash_balance_cents: 100_000 })
    expect(view.free_cents).toBeLessThan(0)
    expect(view.suggestions[0]!.suggestion).toBe('funder')
    expect(view.suggestions[0]!.funder_fee_cents).toBe(3_000)
  })

  it('makes no suggestion without a bank balance', () => {
    const bill = openTrip('2001', 300_000, '2030-06-18')
    const view = buildCashView({ bundles: [bill], settings: S, as_of: TODAY, cash_balance_cents: null })
    expect(view.free_cents).toBeNull()
    expect(view.suggestions[0]!.suggestion).toBeNull()
  })

  it('leaves bills alone once the choice is made or the bill is paid', () => {
    const decided = openTrip('2001', 300_000, '2030-06-18', { fundings: [{ amount_cents: 300_000 }] })
    const paid = openTrip('2002', 300_000, '2030-06-18', {
      events: [{ kind: 'operator_payment', amount: 300_000 }],
    })
    const view = buildCashView({ bundles: [decided, paid], settings: S, as_of: TODAY, cash_balance_cents: 5_000_000 })
    expect(view.suggestions).toEqual([])
    expect(view.decided.map((d) => [d.po_written, d.chosen, d.chosen_funder])).toEqual([
      ['2001', 'funder', 'Harbor Capital'],
    ])
    expect(view.funder_fees_ytd_cents).toBe(3_000)
  })

  it('lists only what is still unpaid on a part-paid bill', () => {
    const b = openTrip('2001', 300_000, '2030-06-10', {
      events: [{ kind: 'operator_payment', amount: 100_000 }],
    })
    const [bill] = openBills([b], TODAY)
    expect(bill!.amount_cents).toBe(200_000)
    expect(bill!.days_until_due).toBe(-5)
  })
})

describe('receivables ageing', () => {
  it('buckets by days late and lists reminder dates', () => {
    const notDue = makeBundle({ trip: { po: '3001' }, invoice: { amount_cents: 100_000, due_date: '2030-06-20' } })
    const late10 = makeBundle({ trip: { po: '3002' }, invoice: { amount_cents: 200_000, due_date: '2030-06-05' } })
    const late45 = makeBundle({ trip: { po: '3003' }, invoice: { amount_cents: 300_000, due_date: '2030-05-01' } })
    const late100 = makeBundle({ trip: { po: '3004' }, invoice: { amount_cents: 400_000, due_date: '2030-03-07' } })
    const paid = makeBundle({
      trip: { po: '3005' },
      invoice: { amount_cents: 500_000, due_date: '2030-05-01' },
      events: [{ kind: 'client_payment', amount: 500_000 }],
    })
    const partPaid = makeBundle({
      trip: { po: '3006' },
      invoice: { amount_cents: 600_000, due_date: '2030-06-15' },
      events: [{ kind: 'client_payment', amount: 250_000 }],
    })
    const ageing = receivablesAgeing([notDue, late10, late45, late100, paid, partPaid], S, TODAY)
    expect(ageing.count).toBe(5)
    expect(ageing.total_cents).toBe(100_000 + 200_000 + 300_000 + 400_000 + 350_000)
    expect(Object.fromEntries(ageing.buckets.map((b) => [b.id, b.total_cents]))).toEqual({
      not_due: 450_000,
      days_1_30: 200_000,
      days_31_60: 300_000,
      days_61_90: 0,
      over_90: 400_000,
    })
    // Most overdue first.
    expect(ageing.rows.map((r) => r.po_written)).toEqual(['3004', '3003', '3002', '3006', '3001'])
    // Due today: the first reminder goes today.
    expect(ageing.reminders_today.map((r) => r.po_written)).toEqual(['3006'])
    const row = ageing.rows.find((r) => r.po_written === '3002')!
    expect(row.days_overdue).toBe(10)
    expect(row.reminders).toEqual([
      { offset_days: 0, date: '2030-06-05', is_due: true },
      { offset_days: 7, date: '2030-06-12', is_due: true },
      { offset_days: 14, date: '2030-06-19', is_due: false },
    ])
    expect(row.next_reminder_on).toBe('2030-06-19')
  })

  it('reminders fall on the due date, +7 and +14 by default', () => {
    expect(reminderDates('2030-07-10', S.reminder_offsets_days, '2030-06-15').map((r) => r.date)).toEqual([
      '2030-07-10',
      '2030-07-17',
      '2030-07-24',
    ])
    expect(reminderDates(null, [0, 7, 14], TODAY)).toEqual([])
  })
})

describe('owner draws and vendor totals', () => {
  it('adds up draws by partner for the year so far', () => {
    const draws = [
      makeEvent(null, 'owner_draw', 500_000, { party: 'Partner One', occurred_on: '2030-02-01' }),
      makeEvent(null, 'owner_draw', 250_000, { party: 'Partner One', occurred_on: '2030-05-01' }),
      makeEvent(null, 'owner_draw', 400_000, { party: 'Partner Two', occurred_on: '2030-03-15' }),
      makeEvent(null, 'owner_draw', 900_000, { party: 'Partner Two', occurred_on: '2029-12-20' }),
      makeEvent(null, 'owner_draw', 100_000, { party: 'Partner Two', occurred_on: '2030-09-01' }),
      makeEvent(null, 'client_payment', 999_999, { party: 'Partner Two', occurred_on: '2030-03-15' }),
    ]
    expect(ownerDrawsYtd(draws, TODAY, ['Partner One', 'Partner Two', 'Partner Three'])).toEqual([
      { partner: 'Partner One', total_cents: 750_000, count: 2, last_on: '2030-05-01' },
      { partner: 'Partner Two', total_cents: 400_000, count: 1, last_on: '2030-03-15' },
      { partner: 'Partner Three', total_cents: 0, count: 0, last_on: null },
    ])
  })

  it('totals what each operator was paid in a year', () => {
    const a = makeBundle({
      trip: { po: '4001', flight_date: '2030-02-10' },
      operators: [{ final_cost_cents: 500_000 }],
      events: [{ kind: 'operator_payment', amount: 500_000, operator: 0, occurred_on: '2030-02-20' }],
    })
    const b = makeBundle({
      trip: { po: '4002', flight_date: '2030-03-10', source: 'sheet_import' },
      operators: [
        { final_cost_cents: 300_000 },
        { final_cost_cents: 200_000, operator_name: 'Bluebird Aviation' },
      ],
      events: [
        { kind: 'operator_payment', amount: 300_000, operator: 0, source: 'sheet_import', occurred_on: null },
        { kind: 'operator_payment', amount: 200_000, operator: 1, occurred_on: '2030-03-20' },
      ],
    })
    const lastYear = makeBundle({
      trip: { po: '3999', flight_date: '2029-11-10' },
      events: [{ kind: 'operator_payment', amount: 700_000, occurred_on: '2029-11-20' }],
    })
    expect(vendorPaidTotals([a, b, lastYear], '2030')).toEqual([
      { operator_name: 'Acme Air Charter', paid_cents: 800_000, payments: 2, confirmed: false },
      { operator_name: 'Bluebird Aviation', paid_cents: 200_000, payments: 1, confirmed: true },
    ])
  })

  it('adds up the open balance with the funder', () => {
    const a = makeBundle({ fundings: [{ amount_cents: 500_000 }] })
    const b = makeBundle({
      trip: { po: '1002' },
      fundings: [{ amount_cents: 300_000 }],
      events: [{ kind: 'funder_repayment', amount: 303_000 }],
    })
    expect(funderOpenBalance([a, b], S)).toEqual({
      principal_cents: 500_000,
      with_fees_cents: 505_000,
      repaid_cents: 303_000,
    })
  })
})
