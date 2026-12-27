import { describe, expect, it } from 'vitest'
import { deriveStatus, statusHeadline, STATUS_STEPS } from './status'
import { makeBundle, TEST_SETTINGS } from './testKit'

const S = TEST_SETTINGS
const TODAY = '2030-06-15'

function states(b: ReturnType<typeof makeBundle>, asOf = TODAY) {
  const st = deriveStatus(b, S, asOf)
  return Object.fromEntries(st.steps.map((s) => [s.id, s.state]))
}

describe('derived status — never typed', () => {
  it('has the eight steps in order', () => {
    expect([...STATUS_STEPS]).toEqual([
      'quoted',
      'booked',
      'flown',
      'operator_invoiced',
      'operator_paid',
      'client_paid',
      'funder_repaid',
      'closed',
    ])
  })

  it('a quote with nothing else is only quoted', () => {
    const b = makeBundle({ operators: [], invoice: null, trip: { flight_date: '2030-07-01' } })
    const st = deriveStatus(b, S, TODAY)
    expect(st.stage).toBe('quoted')
    expect(st.next).toBe('booked')
    expect(st.closed).toBe(false)
  })

  it('moves to booked when an operator is assigned or an invoice exists', () => {
    const future = { flight_date: '2030-07-01' }
    expect(states(makeBundle({ invoice: null, trip: future })).booked).toBe('done')
    expect(states(makeBundle({ operators: [], trip: future })).booked).toBe('done')
    const st = deriveStatus(makeBundle({ trip: future }), S, TODAY)
    expect(st.stage).toBe('booked')
    expect(st.next).toBe('flown')
  })

  it('moves to flown when the flight date has passed', () => {
    const b = makeBundle({ trip: { flight_date: '2030-06-10' } })
    expect(states(b, '2030-06-10').flown).toBe('todo')
    expect(states(b, '2030-06-11').flown).toBe('done')
    // …or when the trip record says delivered, whatever the date.
    const delivered = makeBundle({
      trip: { flight_date: '2030-07-01', flown_at: '2030-06-14T12:00:00Z' },
    })
    expect(states(delivered).flown).toBe('done')
  })

  it('needs every operator invoice before "operator invoiced"', () => {
    const b = makeBundle({
      operators: [
        { final_cost_cents: 300_000, operator_invoice_number: 'A-1' },
        { final_cost_cents: null, operator_name: 'Bluebird Aviation' },
      ],
    })
    const st = deriveStatus(b, S, TODAY)
    const step = st.steps.find((s) => s.id === 'operator_invoiced')!
    expect(step.state).toBe('todo')
    expect(step.because).toContain('Bluebird Aviation')
    expect(st.stage).toBe('flown')
  })

  it('needs payments covering every operator before "operator paid"', () => {
    const b = makeBundle({
      operators: [
        { final_cost_cents: 300_000, operator_invoice_number: 'A-1' },
        { final_cost_cents: 200_000, operator_invoice_number: 'B-9', operator_name: 'Bluebird Aviation' },
      ],
      events: [{ kind: 'operator_payment', amount: 300_000, operator: 0 }],
    })
    expect(states(b).operator_invoiced).toBe('done')
    expect(states(b).operator_paid).toBe('todo')
    b.events.push({
      ...b.events[0]!,
      id: 'second',
      qb_txn_ref: 'ref:second',
      amount_cents: 200_000,
      assignment_id: b.assignments[1]!.id,
    })
    expect(states(b).operator_paid).toBe('done')
  })

  it('follows a one-operator, funder-backed trip to closed', () => {
    const b = makeBundle({
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000, operator_invoice_number: 'A-1', document_path: 'x/a.pdf' }],
      fundings: [{ amount_cents: 500_000 }],
    })
    expect(deriveStatus(b, S, TODAY).next).toBe('operator_paid')

    b.events.push({ ...ev('operator_payment', 500_000), ledger_trip_id: b.trip.id })
    expect(deriveStatus(b, S, TODAY).next).toBe('client_paid')

    b.events.push({ ...ev('client_payment', 700_000), ledger_trip_id: b.trip.id })
    expect(deriveStatus(b, S, TODAY).next).toBe('funder_repaid')

    // Repaying the advance alone is not enough: the fee is owed too.
    b.events.push({ ...ev('funder_repayment', 500_000), ledger_trip_id: b.trip.id })
    expect(deriveStatus(b, S, TODAY).closed).toBe(false)

    b.events.push({ ...ev('funder_repayment', 5_000), ledger_trip_id: b.trip.id })
    const done = deriveStatus(b, S, TODAY)
    expect(done.closed).toBe(true)
    expect(done.stage).toBe('closed')
    expect(done.next).toBeNull()
    expect(done.has_unconfirmed).toBe(false)
    expect(statusHeadline(done)).toBe('Closed')
  })

  it('skips the funder step when no funder put money up', () => {
    const b = makeBundle({
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000, operator_invoice_number: 'A-1' }],
      fundings: [{ source: 'own_cash', funder_name: null, amount_cents: 500_000 }],
      events: [
        { kind: 'operator_payment', amount: 500_000 },
        { kind: 'client_payment', amount: 700_000 },
      ],
    })
    const st = deriveStatus(b, S, TODAY)
    expect(st.steps.find((s) => s.id === 'funder_repaid')!.state).toBe('not_needed')
    expect(st.closed).toBe(true)
  })

  it('stays open while a referral is not paid out', () => {
    const b = makeBundle({
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000, operator_invoice_number: 'A-1' }],
      events: [
        { kind: 'operator_payment', amount: 500_000 },
        { kind: 'client_payment', amount: 700_000 },
      ],
      referral: { amount_cents: 20_000 },
    })
    const open = deriveStatus(b, S, TODAY)
    expect(open.closed).toBe(false)
    expect(open.steps.at(-1)!.because).toMatch(/referral/i)
    b.events.push({ ...ev('referral_payout', 20_000), ledger_trip_id: b.trip.id })
    expect(deriveStatus(b, S, TODAY).closed).toBe(true)
  })

  it('marks steps that rest only on the old sheet as not confirmed', () => {
    const b = makeBundle({
      trip: { source: 'sheet_import' },
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000 }],
      events: [
        { kind: 'operator_payment', amount: 500_000, source: 'sheet_import' },
        { kind: 'client_payment', amount: 700_000, source: 'sheet_import' },
      ],
    })
    const st = deriveStatus(b, S, TODAY)
    expect(st.closed).toBe(true)
    expect(st.has_unconfirmed).toBe(true)
    expect(st.steps.find((s) => s.id === 'client_paid')!.basis).toBe('sheet')
    expect(st.steps.find((s) => s.id === 'closed')!.basis).toBe('sheet')
    // The same payment read from QuickBooks is confirmed.
    b.events[1] = { ...b.events[1]!, source: 'quickbooks', qb_txn_ref: 'Payment:9:Invoice:3' }
    expect(deriveStatus(b, S, TODAY).steps.find((s) => s.id === 'client_paid')!.basis).toBe('books')
  })

  it('a part payment does not count as paid', () => {
    const b = makeBundle({
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000, operator_invoice_number: 'A-1' }],
      events: [
        { kind: 'operator_payment', amount: 500_000 },
        { kind: 'client_payment', amount: 699_999 },
      ],
    })
    const st = deriveStatus(b, S, TODAY)
    const step = st.steps.find((s) => s.id === 'client_paid')!
    expect(step.state).toBe('todo')
    expect(step.because).toMatch(/part/i)
    expect(statusHeadline(st)).toBe('Next: client paid')
  })
})

let n = 0
function ev(kind: 'operator_payment' | 'client_payment' | 'funder_repayment' | 'referral_payout', amount: number) {
  n += 1
  return {
    id: `x-${n}`,
    ledger_trip_id: null as string | null,
    assignment_id: null,
    kind,
    amount_cents: amount,
    occurred_on: '2030-06-20',
    qb_txn_type: null,
    qb_txn_id: null,
    qb_txn_ref: `ref:x-${n}`,
    account_name: null,
    party: null,
    memo: null,
    source: 'quickbooks' as const,
  }
}
