import { describe, expect, it } from 'vitest'
import {
  findPoCollisions,
  matchDocNumber,
  normalizePo,
  operatorDocNumber,
  operatorSuffix,
  poFlagLabel,
  poKey,
  secondOperatorDocNumber,
  QB_DOC_NUMBER_MAX,
} from './poKey'

describe('PO keys — one key for every way a PO is written', () => {
  it('reads the same number through every label and spacing', () => {
    const forms = [
      'PO #00123',
      'PO# 123',
      'PO # 123',
      'po 123',
      'PO-123',
      'P.O. 123',
      'PO No. 123',
      'PO Number: 123',
      'Purchase Order #123',
      '#123',
      '123',
      '  00123  ',
    ]
    for (const form of forms) expect(poKey(form), form).toBe('123')
  })

  it('keeps letter codes, joining runs with a dash', () => {
    expect(poKey('PO-ABC-001')).toBe('ABC-1')
    expect(poKey('PO #XY-1')).toBe('XY-1')
    expect(poKey('po #xy1')).toBe('XY-1')
    expect(poKey('ZZ440781')).toBe('ZZ-440781')
    expect(poKey('zz 440781')).toBe('ZZ-440781')
    expect(poKey('41000-RM042')).toBe('41000-RM-42')
    expect(poKey('41000 rm 042')).toBe('41000-RM-42')
  })

  it('does not mistake a word starting with PO for the label', () => {
    expect(poKey('POLAR-12')).toBe('POLAR-12')
    expect(poKey('PORT 7')).toBe('PORT-7')
  })

  it('reads "P0" (zero) as the label and says so', () => {
    const dashed = normalizePo('P0-ABC-001')
    expect(dashed.key).toBe('ABC-1')
    expect(dashed.flags).toEqual([])

    const glued = normalizePo('P0123')
    expect(glued.key).toBe('123')
    expect(glued.flags).toContain('prefix_assumed')
    expect(poFlagLabel('prefix_assumed')).toMatch(/check/i)
  })

  it('keeps the text as written', () => {
    const n = normalizePo('  PO   #00123 ')
    expect(n.written).toBe('PO #00123')
    expect(n.doc_number).toBe('00123')
    expect(normalizePo('PO-ABC-001').doc_number).toBe('ABC-001')
  })

  it('flags what it cannot read instead of guessing', () => {
    expect(normalizePo('').flags).toEqual(['empty'])
    expect(normalizePo(null).flags).toEqual(['empty'])
    expect(normalizePo('PO #').flags).toEqual(['empty'])
    for (const text of ['N/A', 'na', 'TBD', 'none', '???', '---', '000', 'PO # N/A']) {
      const n = normalizePo(text)
      expect(n.key, text).toBeNull()
      expect(n.flags, text).toEqual(['placeholder'])
    }
    expect(normalizePo('#!!').flags).toEqual(['unreadable'])
  })

  it('flags a PO too long for a QuickBooks document number', () => {
    const long = 'ABCDEFGH-1234567890-XYZ'
    expect(long.length).toBeGreaterThan(QB_DOC_NUMBER_MAX)
    const n = normalizePo(long)
    expect(n.key).toBe('ABCDEFGH-1234567890-XYZ')
    expect(n.doc_number).toBeNull()
    expect(n.flags).toContain('too_long')
  })

  it('builds the second operator document number', () => {
    expect(operatorSuffix(1)).toBe('')
    expect(operatorSuffix(2)).toBe('-B')
    expect(operatorSuffix(3)).toBe('-C')
    expect(operatorDocNumber('PO #00123', 1).doc_number).toBe('00123')
    expect(secondOperatorDocNumber('PO #00123').doc_number).toBe('00123-B')
    expect(secondOperatorDocNumber('PO-ABC-001').doc_number).toBe('ABC-001-B')
    expect(secondOperatorDocNumber('TBD')).toEqual({
      doc_number: null,
      flags: ['placeholder'],
    })
  })

  it('falls back to the shorter key when the typed form plus suffix is too long', () => {
    // 21 characters as typed; "-B" does not fit, the canonical key does.
    const typed = 'AB-0000000000000001-X'
    expect(typed.length).toBe(21)
    const second = secondOperatorDocNumber(typed)
    expect(second.doc_number).toBe('AB-1-X-B')
    expect(second.flags).toEqual([])

    const hopeless = secondOperatorDocNumber('ABCDEFGHIJ-KLMNOPQRS-1')
    expect(hopeless.doc_number).toBeNull()
    expect(hopeless.flags).toContain('too_long')
  })

  it('matches a QuickBooks document number back to a trip and operator', () => {
    const keys = new Set(['123', 'ABC-1'])
    const has = (k: string) => keys.has(k)
    expect(matchDocNumber('00123', has)).toEqual({ kind: 'match', key: '123', slot: 1 })
    expect(matchDocNumber('PO #123-B', has)).toEqual({ kind: 'match', key: '123', slot: 2 })
    expect(matchDocNumber('abc-001-c', has)).toEqual({ kind: 'match', key: 'ABC-1', slot: 3 })
    expect(matchDocNumber('999', has)).toEqual({ kind: 'none', key: '999' })
    expect(matchDocNumber('', has)).toEqual({ kind: 'none', key: null })
  })

  it('returns both readings when a trip PO itself ends in a letter', () => {
    const keys = new Set(['123', '123-B'])
    const m = matchDocNumber('123-B', (k) => keys.has(k))
    expect(m.kind).toBe('ambiguous')
    if (m.kind === 'ambiguous') {
      expect(m.candidates).toEqual([
        { key: '123-B', slot: 1 },
        { key: '123', slot: 2 },
      ])
    }
  })

  it('finds collisions and unusable POs without resolving them', () => {
    const audit = findPoCollisions([
      { id: 'a', po: 'PO #00123' },
      { id: 'b', po: 'po 123' },
      { id: 'c', po: 'PO-ABC-001' },
      { id: 'd', po: 'N/A' },
      { id: 'e', po: '' },
    ])
    expect(audit.collisions).toEqual([
      { key: '123', ids: ['a', 'b'], written: ['PO #00123', 'po 123'] },
    ])
    expect(audit.unusable.map((u) => u.id)).toEqual(['d', 'e'])
    expect(audit.unusable[0]!.flags).toEqual(['placeholder'])
  })
})
