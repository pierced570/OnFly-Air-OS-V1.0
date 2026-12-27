import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildBigLiftPack, serializeBigLiftPack } from '@/domain/bigLiftImport'
import {
  bigLiftKey,
  parseBigLiftConfirmed,
  parseBigLiftEmails,
  parseBigLiftLimits,
  parseBigLiftPhone,
} from '@/domain/bigLiftParse'

const HEADER =
  'aircraft,operator,who_to_call,phone,second_phone,email,planes_seen_flying_30d,max_load_or_door,last_result,last_contact,contact_source,phone_confirmed'

describe('big lift readers', () => {
  it('keeps a label, an extension and an international prefix on a phone', () => {
    expect(parseBigLiftPhone('907-229-2231 (mobile)')).toEqual({
      text: '907-229-2231 (mobile)',
      number: '907-229-2231',
      label: 'mobile',
      href: 'tel:+19072292231',
    })
    expect(parseBigLiftPhone('800-368-5387 ext 11')?.href).toBe('tel:+18003685387,11')
    expect(parseBigLiftPhone('+86 182 2193 5639')?.href).toBe('tel:+8618221935639')
    expect(parseBigLiftPhone('(907) 249-4114')).toMatchObject({ number: '(907) 249-4114', label: '', href: 'tel:+19072494114' })
    expect(parseBigLiftPhone('  ')).toBeNull()
    // Not a number anyone can dial: shown as written, no link.
    expect(parseBigLiftPhone('ask Nick')?.href).toBe('')
  })

  it('splits a list of emails and drops anything that is not an address', () => {
    expect(parseBigLiftEmails('nickn@lynden.com; charters@lynden.com')).toEqual(['nickn@lynden.com', 'charters@lynden.com'])
    expect(parseBigLiftEmails('none yet')).toEqual([])
    expect(parseBigLiftEmails('a@b.com; a@b.com')).toEqual(['a@b.com'])
  })

  it('reads a max load and a door size, larger number as the width', () => {
    expect(parseBigLiftLimits('DC-9: 22,000 lb, door 84 x 134 in')).toEqual({
      appliesTo: 'DC-9',
      maxLoadLb: 22000,
      door: { widthIn: 134, heightIn: 84, asWritten: '84 x 134 in' },
      maxHeightIn: null,
      maxLengthIn: null,
      lengthIsApprox: false,
    })
  })

  it('reads a height-only and a length-only limit', () => {
    expect(parseBigLiftLimits('Max height 80 in. You arrange loading for heavy pallets.')).toMatchObject({
      maxHeightIn: 80,
      door: null,
      maxLoadLb: null,
    })
    expect(parseBigLiftLimits('Nose door. Told you up to about 30 m long.')).toMatchObject({
      maxLengthIn: 1181,
      lengthIsApprox: true,
    })
  })

  it('never makes numbers out of words', () => {
    expect(parseBigLiftLimits('Drive-on rear ramp')).toBeNull()
    expect(parseBigLiftLimits('Boxy cabin, wide cargo door')).toBeNull()
    expect(parseBigLiftLimits('')).toBeNull()
  })

  it('treats anything but a yes as not confirmed', () => {
    expect(parseBigLiftConfirmed('No')).toBe(false)
    expect(parseBigLiftConfirmed('')).toBe(false)
    expect(parseBigLiftConfirmed('Yes')).toBe(true)
  })

  it('makes a stable key from the operator name, without the bracketed note', () => {
    expect(bigLiftKey('Kalitta Air (sister company of Kalitta Charters)')).toBe('kalitta-air')
    expect(bigLiftKey('ABX Air and ATI')).toBe('abx-air-and-ati')
  })
})

describe('buildBigLiftPack', () => {
  const csv = [
    HEADER,
    'C-130 type (L-382 Hercules),Lynden Air Cargo,"Nick Niziolek, Commercial Operations Manager",907-249-4114,907-229-2231 (mobile),nickn@lynden.com; charters@lynden.com,8,Drive-on rear ramp,"Quoted $299,500",Dec 2026,Sent folder,No',
    '747,,Someone,,,,,,,,,',
    '"Shorts 360",Lynden Air Cargo (Alaska),Desk,,,,,,,,,',
  ].join('\n')

  it('builds one carrier per named row and skips rows without an operator', () => {
    const { pack, report } = buildBigLiftPack(csv)
    expect(report.rows).toBe(3)
    expect(report.carriers).toBe(2)
    expect(report.skipped).toEqual(['row 2: no operator name'])
    expect(report.missingColumns).toEqual([])
    const lynden = pack.carriers[0]!
    expect(lynden).toMatchObject({
      key: 'lynden-air-cargo',
      whoToCall: 'Nick Niziolek, Commercial Operations Manager',
      emails: ['nickn@lynden.com', 'charters@lynden.com'],
      limits: null,
      limitText: 'Drive-on rear ramp',
      phoneConfirmed: false,
    })
    expect(lynden.phones.map((p) => p.number)).toEqual(['907-249-4114', '907-229-2231'])
    // Two rows with the same short name still get different keys.
    expect(pack.carriers[1]!.key).toBe('lynden-air-cargo-2')
  })

  it('is idempotent: the same file gives the same bytes', () => {
    const a = serializeBigLiftPack(buildBigLiftPack(csv).pack)
    const b = serializeBigLiftPack(buildBigLiftPack(csv).pack)
    expect(a).toBe(b)
    expect(serializeBigLiftPack(JSON.parse(a))).toBe(a)
  })

  it('reports a column the file is missing instead of guessing', () => {
    const { report } = buildBigLiftPack('aircraft,operator\n747,Atlas Air')
    expect(report.missingColumns).toContain('phone')
    expect(report.carriers).toBe(1)
  })
})

describe('committed fixture', () => {
  const root = path.resolve(__dirname, '..', '..')
  const read = (...p: string[]) => readFileSync(path.join(root, ...p), 'utf8')

  it('re-importing the source file changes nothing', () => {
    const packText = read('src', 'fixtures', 'big_lift.json')
    const { pack, report } = buildBigLiftPack(read('data', 'big-lift', 'onfly_big_lift.csv'))
    expect(serializeBigLiftPack(pack)).toBe(packText)
    expect(report.carriers).toBe(22)
    expect(report.skipped).toEqual([])
    expect(report.missingColumns).toEqual([])
    // The sheet marks no phone as confirmed; only a person on the screen can.
    expect(report.phoneConfirmed).toBe(0)
    expect(new Set(pack.carriers.map((c) => c.key)).size).toBe(22)
  })
})
