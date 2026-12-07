import { describe, expect, it } from 'vitest'
import {
  formatClientTailLines,
  normalizeFliesFromLeg,
  sharedTripMargin,
  sumOperatorCosts,
} from './sharedTripOperators'

describe('sharedTripOperators', () => {
  it('sums both operator costs for margin', () => {
    expect(sumOperatorCosts(4000, 3000)).toBe(7000)
    expect(sharedTripMargin(10000, 4000, 3000)).toBe(3000)
  })

  it('formats two-leg tails as Leg 1 / Leg 2', () => {
    expect(
      formatClientTailLines({
        op1Tail: 'n123ab',
        op2Tail: 'n456cd',
        legCount: 2,
      }),
    ).toEqual([
      'Tail Number Leg 1: N123AB',
      'Tail Number Leg 2: N456CD',
    ])
  })

  it('formats longer trips with flies-from ranges', () => {
    expect(
      formatClientTailLines({
        op1Tail: 'N111AA',
        op2Tail: 'N222BB',
        legCount: 4,
        fliesFromLeg: 3,
      }),
    ).toEqual([
      'Tail Number Legs 1-2: N111AA',
      'Tail Number Legs 3-4: N222BB',
    ])
  })

  it('normalizes flies-from leg bounds', () => {
    expect(normalizeFliesFromLeg(1, 2)).toBeNull()
    expect(normalizeFliesFromLeg(2, 2)).toBe(2)
    expect(normalizeFliesFromLeg(5, 3)).toBeNull()
  })
})
