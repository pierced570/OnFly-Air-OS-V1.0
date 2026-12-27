import { describe, expect, it } from 'vitest'
import {
  OPERATORS_HUB_MODES,
  isFlightListProVaultLabel,
  parseOperatorsHubMode,
} from './operatorsHub'

describe('operatorsHub', () => {
  it('exposes worked-with, find-new and records modes', () => {
    expect(OPERATORS_HUB_MODES.map((m) => m.id)).toEqual([
      'worked_with',
      'find_new',
      'records',
    ])
  })

  it('parses mode query aliases', () => {
    expect(parseOperatorsHubMode(null)).toBe('worked_with')
    expect(parseOperatorsHubMode('find')).toBe('find_new')
    expect(parseOperatorsHubMode('flightlist')).toBe('find_new')
    expect(parseOperatorsHubMode('priority')).toBe('worked_with')
    expect(parseOperatorsHubMode('records')).toBe('records')
    expect(parseOperatorsHubMode('Records ')).toBe('records')
    expect(parseOperatorsHubMode('something else')).toBe('worked_with')
  })

  it('recognizes FlightList PRO vault labels', () => {
    expect(isFlightListProVaultLabel('FlightList PRO')).toBe(true)
    expect(isFlightListProVaultLabel('FLP')).toBe(true)
    expect(isFlightListProVaultLabel('RingCentral')).toBe(false)
  })
})
