import { describe, expect, it } from 'vitest'
import {
  OPERATOR_FORM_COLUMNS,
  OPERATOR_ON_FILE_COLUMNS,
  OPERATOR_ON_FILE_FIELDS,
  centsFromDollarsText,
  dayFromText,
  dollarsTextFromCents,
  fleetSizeFromText,
  formatInsuranceCents,
  hasOperatorOnFile,
  onFileProblem,
  onFileText,
  onFileValueFromText,
  operatorOnFileSummary,
  searchOperatorRecords,
  websiteHref,
} from './operatorOnFile'
import { LEFTOVER_COLUMNS } from './lovableImport/snapshot'

const field = (key: string) => OPERATOR_ON_FILE_FIELDS.find((f) => f.key === key)!

describe('operator details on file', () => {
  it('covers exactly the operator columns the data move fills', () => {
    expect([...OPERATOR_ON_FILE_COLUMNS].sort()).toEqual([...LEFTOVER_COLUMNS.operators].sort())
  })

  it('keeps the insurance carrier and expiry apart, as the columns of a later update', () => {
    expect([...OPERATOR_FORM_COLUMNS].sort()).toEqual(['insurance_carrier', 'insurance_expires_on'])
    for (const c of OPERATOR_FORM_COLUMNS) expect(OPERATOR_ON_FILE_COLUMNS).not.toContain(c)
    // Staff still see them with the rest, next to the insured amount.
    expect(OPERATOR_ON_FILE_FIELDS.slice(0, 3).map((f) => f.key)).toEqual([
      'insurance_amount_cents',
      'insurance_expires_on',
      'insurance_carrier',
    ])
  })

  it('reads a day from a date box', () => {
    expect(dayFromText('2027-03-14')).toBe('2027-03-14')
    expect(dayFromText('  2027-03-14 ')).toBe('2027-03-14')
    expect(dayFromText('')).toBeNull()
    for (const bad of ['2027-02-30', '03/14/2027', 'next spring', '2027-3-14']) {
      expect(dayFromText(bad)).toBeUndefined()
    }
    expect(onFileValueFromText(field('insurance_expires_on'), '2027-03-14')).toBe('2027-03-14')
    expect(onFileValueFromText(field('insurance_expires_on'), 'soon')).toBeUndefined()
    expect(onFileProblem(field('insurance_expires_on'))).toContain('calendar')
    // A date that comes back from the database as a full timestamp shows as its day.
    expect(onFileText({ insurance_expires_on: '2027-03-14T00:00:00+00:00' }, field('insurance_expires_on'))).toBe(
      '2027-03-14',
    )
    expect(onFileText({ insurance_carrier: 'Example Mutual' }, field('insurance_carrier'))).toBe('Example Mutual')
  })

  it('reads dollars as whole cents', () => {
    expect(centsFromDollarsText('1,000,000')).toBe(100000000)
    expect(centsFromDollarsText(' $25,000,000.00 ')).toBe(2500000000)
    expect(centsFromDollarsText('2500000.5')).toBe(250000050)
    expect(centsFromDollarsText('$ 750')).toBe(75000)
    // Blank or zero means there is no figure on file.
    expect(centsFromDollarsText('')).toBeNull()
    expect(centsFromDollarsText('0')).toBeNull()
    // Anything else is refused, not guessed.
    for (const bad of ['1m', 'about 5,000', '-500', '1,00', '12.345', '1e6', '99999999999999999999']) {
      expect(centsFromDollarsText(bad)).toBeUndefined()
    }
  })

  it('shows cents back as dollars', () => {
    expect(dollarsTextFromCents(100000000)).toBe('1,000,000')
    expect(dollarsTextFromCents(250000050)).toBe('2,500,000.50')
    expect(dollarsTextFromCents(5)).toBe('0.05')
    expect(dollarsTextFromCents(null)).toBe('')
    expect(dollarsTextFromCents(0)).toBe('')
    expect(formatInsuranceCents(100000000)).toBe('$1,000,000')
    expect(formatInsuranceCents(undefined)).toBe('')
    // What is shown reads back to the same figure.
    for (const cents of [1, 99, 100, 123456, 100000000, 2500000050]) {
      expect(centsFromDollarsText(dollarsTextFromCents(cents))).toBe(cents)
    }
  })

  it('reads a fleet size as a whole number', () => {
    expect(fleetSizeFromText('12')).toBe(12)
    expect(fleetSizeFromText(' 1,200 ')).toBe(1200)
    expect(fleetSizeFromText('')).toBeNull()
    expect(fleetSizeFromText('0')).toBeNull()
    expect(fleetSizeFromText('2.5')).toBeUndefined()
    expect(fleetSizeFromText('a few')).toBeUndefined()
    expect(fleetSizeFromText('-3')).toBeUndefined()
  })

  it('links a website only when it is a plain web address', () => {
    expect(websiteHref('zulu.test')).toBe('https://zulu.test/')
    expect(websiteHref(' https://zulu.test/fleet ')).toBe('https://zulu.test/fleet')
    expect(websiteHref('http://zulu.test')).toBe('http://zulu.test/')
    expect(websiteHref('javascript:alert(1)')).toBeNull()
    expect(websiteHref('mailto:ops@zulu.test')).toBeNull()
    expect(websiteHref('not a site')).toBeNull()
    expect(websiteHref('localhost')).toBeNull()
    expect(websiteHref('')).toBeNull()
    expect(websiteHref(null)).toBeNull()
  })

  it('turns what was typed into what is stored, field by field', () => {
    expect(onFileValueFromText(field('insurance_amount_cents'), '$1,000,000')).toBe(100000000)
    expect(onFileValueFromText(field('insurance_amount_cents'), 'lots')).toBeUndefined()
    expect(onFileValueFromText(field('fleet_size'), '7')).toBe(7)
    expect(onFileValueFromText(field('fleet_size'), 'seven')).toBeUndefined()
    expect(onFileValueFromText(field('billing_email'), '  ap@zulu.test ')).toBe('ap@zulu.test')
    expect(onFileValueFromText(field('best_use'), '   ')).toBeNull()
    expect(onFileProblem(field('insurance_amount_cents'))).toContain('dollar amount')
    expect(onFileProblem(field('fleet_size'))).toContain('whole number')
    for (const f of OPERATOR_ON_FILE_FIELDS) expect(onFileProblem(f)).not.toContain('\u2014')
  })

  it('shows what is stored as text for the form', () => {
    const op = { insurance_amount_cents: 100000000, fleet_size: 4, website: 'zulu.test', best_use: null }
    expect(onFileText(op, field('insurance_amount_cents'))).toBe('1,000,000')
    expect(onFileText(op, field('fleet_size'))).toBe('4')
    expect(onFileText(op, field('website'))).toBe('zulu.test')
    expect(onFileText(op, field('best_use'))).toBe('')
    expect(onFileText(op, field('faa_office'))).toBe('')
  })

  it('sums up what is held in one line', () => {
    expect(hasOperatorOnFile({})).toBe(false)
    expect(operatorOnFileSummary({})).toBe('')
    expect(hasOperatorOnFile({ faa_office: 'TEST-FSDO' })).toBe(true)
    expect(operatorOnFileSummary({ faa_office: 'TEST-FSDO' })).toBe('1 more detail')
    expect(
      operatorOnFileSummary({ insurance_amount_cents: 100000000, fleet_size: 4, website: 'zulu.test', best_use: 'freight' }),
    ).toBe('Insured to $1,000,000 · 4 aircraft · 2 more details')
  })

  it('finds operators by name, base or anything held on them', () => {
    const ops = [
      { name: 'Zulu Charter', base_icao: 'KZZZ', best_use: 'freight', insurance_amount_cents: 100000000 },
      { name: 'Yankee Air', base_icao: 'KYYY' },
      { name: 'X-Ray Aviation', base_icao: null, billing_email: 'ap@xray.test' },
    ]
    expect(searchOperatorRecords(ops, '').map((o) => o.name)).toEqual(['X-Ray Aviation', 'Yankee Air', 'Zulu Charter'])
    expect(searchOperatorRecords(ops, 'zulu').map((o) => o.name)).toEqual(['Zulu Charter'])
    expect(searchOperatorRecords(ops, 'kyyy').map((o) => o.name)).toEqual(['Yankee Air'])
    expect(searchOperatorRecords(ops, 'FREIGHT').map((o) => o.name)).toEqual(['Zulu Charter'])
    expect(searchOperatorRecords(ops, 'xray.test').map((o) => o.name)).toEqual(['X-Ray Aviation'])
    expect(searchOperatorRecords(ops, 'air charter')).toEqual([])
    expect(searchOperatorRecords(ops, '1,000,000').map((o) => o.name)).toEqual(['Zulu Charter'])
  })
})
