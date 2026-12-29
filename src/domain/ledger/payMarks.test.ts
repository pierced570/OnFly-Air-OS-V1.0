import { describe, expect, it } from 'vitest'
import { tripMoney } from './math'
import {
  clientPay,
  marksByTrip,
  operatorPays,
  tripMarkId,
  tripOperatorState,
  typedTaxCents,
  withMarks,
  type TripMark,
  type TripMarkKind,
} from './payMarks'
import { deriveStatus } from './status'
import { makeBundle, TEST_SETTINGS } from './testKit'

const S = TEST_SETTINGS
const TODAY = '2030-06-25'

function mark(
  tripId: string,
  kind: TripMarkKind,
  amount: number,
  over: Partial<TripMark> = {},
): TripMark {
  return {
    id: tripMarkId(kind, tripId, over.assignment_id),
    ledger_trip_id: tripId,
    assignment_id: null,
    kind,
    amount_cents: amount,
    marked_on: '2030-06-20',
    note: null,
    marked_by: 'Desk',
    marked_at: null,
    ...over,
  }
}

describe('hand marks', () => {
  it('have one id per trip and kind, and per operator for a paid operator', () => {
    expect(tripMarkId('client_paid', 't1')).toBe('mark:client_paid:t1')
    expect(tripMarkId('operator_paid', 't1', 'a1')).toBe('mark:operator_paid:t1:a1')
    expect(tripMarkId('operator_paid', 't1', 'a2')).not.toBe(tripMarkId('operator_paid', 't1', 'a1'))
  })

  it('are grouped by trip, and the typed tax is read off them', () => {
    const marks = [mark('t1', 'client_paid', 100), mark('t2', 'tax_typed', 4_500), mark('t1', 'client_invoiced', 100)]
    const by = marksByTrip(marks)
    expect(by.get('t1')).toHaveLength(2)
    expect(typedTaxCents(by.get('t2') ?? [])).toBe(4_500)
    expect(typedTaxCents(by.get('t1') ?? [])).toBeNull()
  })

  it('a paid mark counts as a payment; the stored trip is left alone', () => {
    const b = makeBundle({ invoice: 700_000, operators: [{ final_cost_cents: 500_000 }] })
    const a = b.assignments[0]!
    const marks = [
      mark(b.trip.id, 'client_paid', 700_000),
      mark(b.trip.id, 'operator_paid', 500_000, { assignment_id: a.id }),
    ]
    const seen = withMarks(b, marks)
    expect(b.events).toHaveLength(0)
    expect(seen.events.map((e) => e.source)).toEqual(['manual', 'manual'])
    const money = tripMoney(seen, S)
    expect(money.receivable_cents).toBe(0)
    expect(money.payable_cents).toBe(0)
  })

  it('never counts a hand mark twice, however many times it is applied', () => {
    const b = makeBundle({ invoice: 700_000, operators: [{ final_cost_cents: 500_000 }] })
    const a = b.assignments[0]!
    const marks = [
      mark(b.trip.id, 'client_paid', 700_000),
      mark(b.trip.id, 'operator_paid', 500_000, { assignment_id: a.id }),
    ]
    const once = withMarks(b, marks)
    const twice = withMarks(once, marks)
    expect(twice.events).toHaveLength(2)
    expect(new Set(twice.events.map((e) => e.id)).size).toBe(2)
    expect(tripMoney(twice, S).client_paid_cents).toBe(700_000)

    // Taking a mark back takes its payment back too.
    const undone = withMarks(twice, marks.slice(0, 1))
    expect(undone.events.map((e) => e.kind)).toEqual(['client_payment'])
    expect(withMarks(twice, []).events).toHaveLength(0)
  })

  it('marks for another trip, and marks that are not payments, add nothing', () => {
    const b = makeBundle()
    expect(withMarks(b, [mark('someone-else', 'client_paid', 700_000)])).toBe(b)
    expect(withMarks(b, [mark(b.trip.id, 'client_invoiced', 700_000), mark(b.trip.id, 'tax_typed', 900)])).toBe(b)
  })

  it('"Where it stands" follows a hand mark and says it was made by hand', () => {
    const b = makeBundle({
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000, operator_invoice_number: 'INV-77' }],
    })
    const a = b.assignments[0]!
    const before = deriveStatus(b, S, TODAY)
    expect(before.steps.find((s) => s.id === 'operator_paid')?.state).toBe('todo')

    const after = deriveStatus(
      withMarks(b, [mark(b.trip.id, 'operator_paid', 500_000, { assignment_id: a.id, marked_on: '2030-06-21' })]),
      S,
      TODAY,
    )
    const step = after.steps.find((s) => s.id === 'operator_paid')!
    expect(step.state).toBe('done')
    expect(step.basis).toBe('hand')
    expect(step.because).toBe('Marked paid by hand on 2030-06-21')
    // A person's mark is not "unconfirmed": only the old sheet's typed box is.
    expect(after.has_unconfirmed).toBe(false)
  })
})

describe('client pay state', () => {
  it('a booked trip with a price and nothing else is not invoiced', () => {
    const b = makeBundle({ invoice: 700_000 })
    const c = clientPay(b, [])
    expect(c.state).toBe('not_invoiced')
    expect(c.basis).toBeNull()
    expect(c.open_cents).toBe(700_000)
  })

  it('is invoiced once a person marks it', () => {
    const b = makeBundle({ invoice: 700_000 })
    const c = clientPay(b, [mark(b.trip.id, 'client_invoiced', 700_000, { marked_on: '2030-06-12' })])
    expect(c.state).toBe('invoiced')
    expect(c.basis).toBe('hand')
    expect(c.invoiced_on).toBe('2030-06-12')
    expect(c.invoiced_mark?.kind).toBe('client_invoiced')
  })

  it('is invoiced when the invoice has a number, with nobody marking it', () => {
    const b = makeBundle({ invoice: { amount_cents: 700_000, doc_number: '1001' } })
    const c = clientPay(b, [])
    expect(c.state).toBe('invoiced')
    expect(c.basis).toBe('sent')
    const inQuickBooks = makeBundle({ invoice: { amount_cents: 700_000, doc_number: '1001', qb_invoice_id: 'qb-1' } })
    expect(clientPay(inQuickBooks, []).basis).toBe('books')
  })

  it('a trip from the old sheet with an invoiced amount is invoiced, per the old sheet', () => {
    const b = makeBundle({ trip: { source: 'sheet_import' }, invoice: 700_000 })
    const c = clientPay(b, [])
    expect(c.state).toBe('invoiced')
    expect(c.basis).toBe('sheet')
  })

  it('is paid once a person marks it paid, and says when', () => {
    const b = makeBundle({ invoice: 700_000 })
    const c = clientPay(b, [mark(b.trip.id, 'client_paid', 700_000, { marked_on: '2030-06-22', note: 'wire' })])
    expect(c.state).toBe('paid')
    expect(c.basis).toBe('hand')
    expect(c.paid_on).toBe('2030-06-22')
    expect(c.open_cents).toBe(0)
    expect(c.paid_mark?.note).toBe('wire')
  })

  it('is paid when the old sheet says so, or when QuickBooks shows the payment', () => {
    const sheet = makeBundle({
      invoice: 700_000,
      events: [{ kind: 'client_payment', amount: 700_000, source: 'sheet_import' }],
    })
    expect(clientPay(sheet, [])).toMatchObject({ state: 'paid', basis: 'sheet' })
    const books = makeBundle({ invoice: 700_000, events: [{ kind: 'client_payment', amount: 700_000 }] })
    expect(clientPay(books, [])).toMatchObject({ state: 'paid', basis: 'books' })
  })

  it('goes back to invoiced when the price rises after it was marked paid', () => {
    const b = makeBundle({ invoice: 800_000 })
    const marks = [mark(b.trip.id, 'client_invoiced', 700_000), mark(b.trip.id, 'client_paid', 700_000)]
    const c = clientPay(b, marks)
    expect(c.state).toBe('invoiced')
    expect(c.open_cents).toBe(100_000)
  })

  it('a trip with no price is not invoiced, whatever is marked', () => {
    const b = makeBundle({ invoice: null })
    expect(clientPay(b, [mark(b.trip.id, 'client_paid', 0)]).state).toBe('not_invoiced')
  })
})

describe('operator pay state', () => {
  it('needs paying until the bill is covered', () => {
    const b = makeBundle({ operators: [{ quoted_cost_cents: 500_000 }] })
    const [o] = operatorPays(b, [])
    expect(o).toMatchObject({ state: 'needs_paying', open_cents: 500_000, invoice_in: false, basis: null })
    expect(tripOperatorState([o!])).toBe('needs_paying')
  })

  it('is paid once a person marks it, with the date and the note kept', () => {
    const b = makeBundle({ operators: [{ final_cost_cents: 480_000 }] })
    const a = b.assignments[0]!
    const m = mark(b.trip.id, 'operator_paid', 480_000, { assignment_id: a.id, marked_on: '2030-06-23', note: 'ACH' })
    const [o] = operatorPays(b, [m])
    expect(o).toMatchObject({ state: 'paid', basis: 'hand', paid_on: '2030-06-23', open_cents: 0, invoice_in: true })
    expect(o!.mark?.note).toBe('ACH')
  })

  it('two operators each have their own state; the trip is paid only when both are', () => {
    const b = makeBundle({
      operators: [{ operator_name: 'Acme Air Charter' }, { operator_name: 'Blue Ridge Air', quoted_cost_cents: 200_000 }],
    })
    const second = b.assignments[1]!
    const one = operatorPays(b, [mark(b.trip.id, 'operator_paid', 200_000, { assignment_id: second.id })])
    expect(one.map((o) => o.state)).toEqual(['needs_paying', 'paid'])
    expect(tripOperatorState(one)).toBe('needs_paying')

    const first = b.assignments[0]!
    const both = operatorPays(b, [
      mark(b.trip.id, 'operator_paid', 500_000, { assignment_id: first.id }),
      mark(b.trip.id, 'operator_paid', 200_000, { assignment_id: second.id }),
    ])
    expect(tripOperatorState(both)).toBe('paid')
  })

  it('needs paying again when the final invoice comes in higher than what was paid', () => {
    const b = makeBundle({ operators: [{ quoted_cost_cents: 500_000, final_cost_cents: 520_000 }] })
    const a = b.assignments[0]!
    const [o] = operatorPays(b, [mark(b.trip.id, 'operator_paid', 500_000, { assignment_id: a.id })])
    expect(o).toMatchObject({ state: 'needs_paying', open_cents: 20_000 })
  })

  it('an old-sheet tick and a QuickBooks payment both read as paid, each with its basis', () => {
    const sheet = makeBundle({
      operators: [{ final_cost_cents: 500_000 }],
      events: [{ kind: 'operator_payment', amount: 500_000, operator: 0, source: 'sheet_import' }],
    })
    expect(operatorPays(sheet, [])[0]).toMatchObject({ state: 'paid', basis: 'sheet' })
    const books = makeBundle({
      operators: [{ final_cost_cents: 500_000 }],
      events: [{ kind: 'operator_payment', amount: 500_000, operator: 0 }],
    })
    expect(operatorPays(books, [])[0]).toMatchObject({ state: 'paid', basis: 'books' })
  })

  it('an operator with no amount yet needs paying until a person says otherwise', () => {
    const b = makeBundle({ operators: [{ quoted_cost_cents: 0 }] })
    const a = b.assignments[0]!
    expect(operatorPays(b, [])[0]!.state).toBe('needs_paying')
    const marked = operatorPays(b, [mark(b.trip.id, 'operator_paid', 0, { assignment_id: a.id })])
    expect(marked[0]).toMatchObject({ state: 'paid', basis: 'hand' })
  })

  it('owes nothing on an old sheet row that came in settled at $0', () => {
    const settled = makeBundle({ trip: { source: 'sheet_import' }, operators: [{ quoted_cost_cents: 0, final_cost_cents: 0 }] })
    expect(operatorPays(settled, [])[0]).toMatchObject({ state: 'paid', basis: 'sheet', open_cents: 0 })
    // A booked trip with no price yet is still waiting for one.
    const booked = makeBundle({ operators: [{ quoted_cost_cents: 0, final_cost_cents: null }] })
    expect(operatorPays(booked, [])[0]!.state).toBe('needs_paying')
  })

  it('a trip with no operator has no operator state', () => {
    const b = makeBundle({ operators: [] })
    expect(tripOperatorState(operatorPays(b, []))).toBeNull()
  })
})
