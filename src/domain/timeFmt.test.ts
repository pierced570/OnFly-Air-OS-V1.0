import { describe, expect, it } from 'vitest'
import { formatLocalStamp, formatMinutesPlain, parseDurationInput } from './timeFmt'

describe('formatMinutesPlain', () => {
  it('says minutes under an hour', () => {
    expect(formatMinutesPlain(12)).toBe('12 min')
    expect(formatMinutesPlain(30)).toBe('30 min')
    expect(formatMinutesPlain(0)).toBe('0 min')
  })

  it('says whole hours without minutes', () => {
    expect(formatMinutesPlain(60)).toBe('1 hr')
    expect(formatMinutesPlain(120)).toBe('2 hr')
  })

  it('says hours and minutes together', () => {
    expect(formatMinutesPlain(90)).toBe('1 hr 30 min')
    expect(formatMinutesPlain(135)).toBe('2 hr 15 min')
  })

  it('never shows a negative or broken value', () => {
    expect(formatMinutesPlain(-5)).toBe('0 min')
    expect(formatMinutesPlain(Number.NaN)).toBe('0 min')
    expect(formatMinutesPlain(29.6)).toBe('30 min')
  })

  it('reads back to the same number of minutes', () => {
    for (const m of [0, 12, 15, 30, 40, 60, 90, 120, 135]) {
      expect(parseDurationInput(formatMinutesPlain(m))).toBe(m)
    }
  })
})

describe('formatLocalStamp', () => {
  const now = '2026-12-29T05:00:00Z'

  it('shows the moment in the reader’s own zone', () => {
    expect(
      formatLocalStamp('2026-12-29T02:41:00Z', { zone: 'America/New_York', now }),
    ).toBe('Dec 28, 9:41 PM')
    expect(
      formatLocalStamp('2026-12-29T02:41:00Z', { zone: 'America/Los_Angeles', now }),
    ).toBe('Dec 28, 6:41 PM')
  })

  it('adds the year only when it is not this year', () => {
    expect(
      formatLocalStamp('2025-03-04T15:05:00Z', { zone: 'America/New_York', now }),
    ).toBe('Mar 4, 2025, 10:05 AM')
  })

  it('is empty for a missing or broken stamp', () => {
    expect(formatLocalStamp(null)).toBe('')
    expect(formatLocalStamp('')).toBe('')
    expect(formatLocalStamp('not a date')).toBe('')
  })
})
