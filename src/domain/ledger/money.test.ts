import { describe, expect, it } from 'vitest'
import {
  bpsOf,
  formatBps,
  formatCents,
  formatCentsShort,
  fromCents,
  parseCents,
  pctToBps,
  sumCents,
  toCents,
  varianceBps,
} from './money'

describe('money — integer cents', () => {
  it('reads dollars as written', () => {
    expect(toCents(11500)).toBe(1_150_000)
    expect(toCents(9675.93)).toBe(967_593)
    expect(toCents('$1,234.50')).toBe(123_450)
    expect(toCents('1234.5')).toBe(123_450)
    expect(toCents(' 12 ')).toBe(1_200)
  })

  it('rounds the third decimal half up from the digits, not from a float', () => {
    expect(toCents(1.005)).toBe(101)
    expect(toCents('1.005')).toBe(101)
    expect(toCents('1.004')).toBe(100)
    expect(toCents(0.1 + 0.2)).toBe(30)
  })

  it('reads accounting negatives', () => {
    expect(toCents('(123.45)')).toBe(-12_345)
    expect(toCents('-123.45')).toBe(-12_345)
    expect(toCents(-5)).toBe(-500)
  })

  it('tells blank from zero', () => {
    expect(parseCents('')).toBeNull()
    expect(parseCents(null)).toBeNull()
    expect(parseCents('n/a')).toBeNull()
    expect(parseCents(Number.NaN)).toBeNull()
    expect(parseCents('0')).toBe(0)
    expect(toCents('n/a')).toBe(0)
  })

  it('formats for people', () => {
    expect(formatCents(123_450)).toBe('$1,234.50')
    expect(formatCents(-1_200)).toBe('-$12.00')
    expect(formatCents(5)).toBe('$0.05')
    expect(formatCents(null)).toBe('—')
    expect(formatCentsShort(123_450)).toBe('$1,235')
    expect(formatCentsShort(-99_950)).toBe('-$1,000')
    expect(fromCents(123_450)).toBe(1234.5)
  })

  it('sums, skipping blanks', () => {
    expect(sumCents([100, null, 250, undefined])).toBe(350)
    expect(sumCents([])).toBe(0)
  })

  it('takes a share in basis points with whole-cent rounding', () => {
    expect(bpsOf(967_593, 100)).toBe(9_676)
    expect(bpsOf(150, 100)).toBe(2) // 1.5 cents rounds up
    expect(bpsOf(149, 100)).toBe(1)
    expect(bpsOf(-967_593, 100)).toBe(-9_676)
    expect(bpsOf(1_000_000, 0)).toBe(0)
    expect(bpsOf(1_000_000, 2500)).toBe(250_000)
  })

  it('converts and prints percentages', () => {
    expect(pctToBps(1)).toBe(100)
    expect(pctToBps(2.5)).toBe(250)
    expect(formatBps(100)).toBe('1%')
    expect(formatBps(250)).toBe('2.5%')
    expect(formatBps(125)).toBe('1.25%')
  })

  it('measures how far an amount is from what was expected', () => {
    expect(varianceBps(105_000, 100_000)).toBe(500)
    expect(varianceBps(95_000, 100_000)).toBe(500)
    expect(varianceBps(100_000, 100_000)).toBe(0)
    expect(varianceBps(100_000, 0)).toBeNull()
  })
})
