import { describe, expect, it } from 'vitest'
import {
  CONNECTION_NAMES,
  connectionLine,
  connectionStateNote,
  connectionStateWords,
  connectionSummary,
} from './connectionWords'

describe('connection words', () => {
  it('reads as plain words, not vendor badges', () => {
    expect(connectionLine('email', 'Email (Resend)', 'live')).toBe('Email: working')
    expect(connectionLine('comms', 'SMS + desk ring (RingCentral)', 'blocked')).toBe(
      'Texting and desk phone: not set up',
    )
    expect(connectionLine('qb', 'QuickBooks', 'mock')).toBe('QuickBooks: practice mode')
  })

  it('never shows a vendor name or shouting capitals in a name', () => {
    for (const name of Object.values(CONNECTION_NAMES)) {
      expect(name).not.toMatch(/Resend|Mapbox|Supabase|RingCentral|Claude|adsb/i)
      expect(name).not.toBe(name.toUpperCase())
    }
  })

  it('falls back to the given label for a connection it does not know', () => {
    expect(connectionLine('new-thing', 'New thing', 'live')).toBe('New thing: working')
  })

  it('says what practice mode means for sending', () => {
    expect(connectionStateNote('email', 'mock')).toMatch(/Nothing is sent/)
    expect(connectionStateNote('comms', 'blocked')).toMatch(/No texts or calls/)
    expect(connectionStateNote('email', 'live')).toBe('')
  })

  it('has three states only', () => {
    expect(connectionStateWords('live')).toBe('working')
    expect(connectionStateWords('mock')).toBe('practice mode')
    expect(connectionStateWords('blocked')).toBe('not set up')
  })

  it('sums the list for the folded heading', () => {
    expect(connectionSummary(['live', 'mock', 'blocked'])).toBe('1 working · 2 not set up')
    expect(connectionSummary(['live', 'live'])).toBe('2 working')
    expect(connectionSummary(['mock'])).toBe('1 not set up')
    expect(connectionSummary([])).toBe('')
  })
})
