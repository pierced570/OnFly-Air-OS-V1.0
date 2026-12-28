import { describe, expect, it } from 'vitest'
import { addDays, daysFrom, fundingFor, payTermDays, receivableDueDate } from './payTerms'
import { makeBundle } from './testKit'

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

describe('funding choice', () => {
  it('is the choice made for that operator, else the one made for the whole trip', () => {
    const none = makeBundle({ operators: [{}, {}] })
    expect(fundingFor(none, none.assignments[0]!.id)).toBeNull()

    const whole = makeBundle({ operators: [{}, {}], fundings: [{ source: 'own_cash' }] })
    expect(fundingFor(whole, whole.assignments[1]!.id)?.source).toBe('own_cash')

    const split = makeBundle({ operators: [{}, {}], fundings: [{ source: 'own_cash' }] })
    const second = split.assignments[1]!
    split.fundings.push({ ...split.fundings[0]!, id: 'f-second', assignment_id: second.id, source: 'card' })
    expect(fundingFor(split, second.id)?.source).toBe('card')
    expect(fundingFor(split, split.assignments[0]!.id)?.source).toBe('own_cash')
  })
})
