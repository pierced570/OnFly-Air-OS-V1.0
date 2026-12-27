import { describe, expect, it } from 'vitest'
import { tripMoveNeedsSecondTap, tripMoveWords, tripStateWords } from '@/domain/tripStateWords'

describe('trip state words', () => {
  it('names every state in plain words', () => {
    expect(tripStateWords('in_progress')).toBe('In progress')
    expect(tripStateWords('quoted_hard')).toBe('Firm quote sent')
    expect(tripStateWords('offers_out')).toBe('Waiting on operators')
    expect(tripStateWords('booked')).toBe('Booked')
  })

  it('never shows an internal name with underscores', () => {
    for (const s of [
      'draft', 'routed', 'quoted_estimated', 'offers_out', 'quoted_hard', 'booked',
      'in_progress', 'delivered', 'invoiced', 'closed', 'lost', 'cancelled', 'some_new_state',
    ]) {
      expect(tripStateWords(s)).not.toMatch(/_/)
      expect(tripMoveWords(s)).not.toMatch(/_/)
    }
    expect(tripStateWords('')).toBe('Unknown')
  })

  it('labels the buttons as actions', () => {
    expect(tripMoveWords('in_progress')).toBe('Start trip')
    expect(tripMoveWords('delivered')).toBe('Mark delivered')
    expect(tripMoveWords('cancelled')).toBe('Cancel trip')
    expect(tripMoveWords('routed')).toBe('Move to routed')
  })

  it('asks for a second tap only before ending a trip early', () => {
    expect(tripMoveNeedsSecondTap('cancelled')).toBe(true)
    expect(tripMoveNeedsSecondTap('lost')).toBe(true)
    expect(tripMoveNeedsSecondTap('in_progress')).toBe(false)
    expect(tripMoveNeedsSecondTap('delivered')).toBe(false)
  })
})
