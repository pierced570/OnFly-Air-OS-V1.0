import { describe, expect, it } from 'vitest'
import { cleanPayout, maskNumber, routingNumberProblem, w9Path } from './referrerPayout'

// Made-up accounts. 123456780 passes the check digit and is nobody's bank here.
describe('routing number', () => {
  it('passes nine digits whose check digit fits', () => {
    expect(routingNumberProblem('123456780')).toBe('')
    expect(routingNumberProblem(' 1234-5678 0 ')).toBe('')
    expect(routingNumberProblem('')).toBe('')
  })

  it('says what is wrong with one that does not', () => {
    expect(routingNumberProblem('123456789')).toMatch(/typo/)
    expect(routingNumberProblem('213456780')).toMatch(/typo/) // two digits swapped
    expect(routingNumberProblem('000000000')).toMatch(/typo/)
    expect(routingNumberProblem('12345678')).toBe('A routing number has 9 digits.')
    expect(routingNumberProblem('12345678X')).toBe('A routing number has 9 digits.')
  })
})

describe('what is shown and kept', () => {
  it('masks all but the last four, and all of a short one', () => {
    expect(maskNumber('000111222333')).toBe('•••• 2333')
    expect(maskNumber('1234')).toBe('••••')
    expect(maskNumber('')).toBe('')
  })

  it('drops spaces and dashes from numbers and anything it does not know', () => {
    expect(
      cleanPayout({
        payee_name: '  Jordan Example ',
        routing_number: '1234 5678-0',
        account_number: '000-111 222',
        account_type: 'offshore',
        pay_method: 'ach',
        bank_name: 7,
      }),
    ).toEqual({
      payee_name: 'Jordan Example',
      bank_name: '',
      account_type: '',
      routing_number: '123456780',
      account_number: '000111222',
      pay_method: 'ach',
      note: '',
    })
  })

  it('stores a W-9 under its own id and nothing else', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    expect(w9Path(id, 'application/pdf')).toBe(`${id}.pdf`)
    expect(w9Path(id, 'image/heic')).toBe(`${id}.heic`)
    expect(w9Path(id, 'text/html')).toBeNull()
    expect(w9Path('../ref-1', 'application/pdf')).toBeNull()
  })
})
