import { describe, expect, it } from 'vitest'
import { CLOSED_PERIODS, lockForDate, lockForTrip } from './periodLock'
import { DEFAULT_LEDGER_SETTINGS } from './types'

const none = DEFAULT_LEDGER_SETTINGS

describe('closed periods', () => {
  it('locks a filed year and a reconciled month, and leaves the rest open', () => {
    expect(lockForDate('2024-05-01', none)?.reason).toBe('The tax return is filed through 2025.')
    expect(lockForDate('2025-12-31', none)?.reason).toBe('The tax return is filed through 2025.')
    expect(lockForDate('2026-01-01', none)?.reason).toBe('Checking is reconciled through Nov 30, 2026.')
    expect(lockForDate('2026-11-30', none)).toEqual({
      through: '2026-11-30',
      reason: 'Checking is reconciled through Nov 30, 2026.',
    })
    expect(lockForDate('2026-12-01', none)).toBeNull()
    expect(lockForTrip({ flight_date: null }, none)).toBeNull()
  })

  it('settings move the dates later, never earlier', () => {
    const later = { books_locked_through: '2026-12-31', reconciled_through: '2027-01-31' }
    expect(lockForDate('2026-12-15', later)?.reason).toBe('The tax return is filed through 2026.')
    expect(lockForDate('2027-01-31', later)?.reason).toBe('Checking is reconciled through Jan 31, 2027.')
    const earlier = { books_locked_through: '2020-12-31', reconciled_through: '2021-01-31' }
    expect(lockForDate(CLOSED_PERIODS.reconciled_through, earlier)).not.toBeNull()
  })
})
