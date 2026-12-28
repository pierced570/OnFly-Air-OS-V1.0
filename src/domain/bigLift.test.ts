import { describe, expect, it } from 'vitest'
import {
  applyBigLiftOverlay,
  BIG_LIFT_CARRIERS,
  bigLiftEmailDraft,
  bigLiftFit,
  bigLiftFitRows,
  bigLiftMailto,
  emailGaps,
  filterBigLift,
  greetingName,
  heavyCargoNotInBigLift,
  inchesLine,
  loadLine,
  orderByFit,
  piecesFromDraft,
  readyInputToUtc,
  readyLine,
  readyUtcToInput,
  searchBigLift,
  summarizeLoad,
  type BigLiftCarrier,
  type BigLiftFit,
  type BigLiftPiece,
  type BigLiftPieceDraft,
} from '@/domain/bigLift'
import { isHeavyCargoGroup, type BasePriorityEntry, type BasePriorityList } from '@/domain/basePriority'
import callLists from '@/fixtures/basePriority.json'

const carrier = (key: string) => {
  const c = BIG_LIFT_CARRIERS.find((x) => x.key === key)
  if (!c) throw new Error(`no carrier ${key}`)
  return c
}

const piece = (l: number, w: number, h: number, lb: number | null = null, canTip = false, n = 1): BigLiftPiece => ({
  n,
  lengthIn: l,
  widthIn: w,
  heightIn: h,
  weightLb: lb,
  canTip,
})

const draft = (length: string, width: string, height: string, weight = '', canTip = false): BigLiftPieceDraft => ({
  length,
  width,
  height,
  weight,
  canTip,
})

describe('searchBigLift', () => {
  it('typing "C-130" shows Lynden with Nick Niziolek and his number', () => {
    const hits = searchBigLift('C-130')
    expect(hits[0]).toEqual({
      title: 'Lynden Air Cargo',
      subtitle: 'C-130 type (L-382 Hercules) · Nick Niziolek, Commercial Operations Manager',
      phone: '907-249-4114',
      href: '/network?tab=biglift&q=Lynden%20Air%20Cargo',
    })
    expect(hits.map((h) => h.title)).toContain('International Air Response')
  })

  it('finds by aircraft without the dash, by operator and by person', () => {
    expect(searchBigLift('c130')[0]?.title).toBe('Lynden Air Cargo')
    expect(searchBigLift('hercules')[0]?.title).toBe('Lynden Air Cargo')
    expect(searchBigLift('lynden').map((h) => h.title)).toEqual(['Lynden Air Cargo'])
    expect(searchBigLift('niziolek').map((h) => h.phone)).toEqual(['907-249-4114'])
    expect(searchBigLift('antonov')[0]).toMatchObject({ title: 'Antonov Airlines', phone: '' })
    expect(searchBigLift('dc-9').map((h) => h.title)).toEqual(['Ameristar'])
  })

  it('needs every word to match, and returns nothing for an empty box', () => {
    expect(searchBigLift('shorts milwaukee').map((h) => h.title)).toEqual(['Air Cargo Carriers'])
    expect(searchBigLift('shorts zzz')).toEqual([])
    expect(searchBigLift('   ')).toEqual([])
  })

  it('the link it gives opens the tab on that carrier', () => {
    const q = new URLSearchParams(searchBigLift('c-130')[0]!.href.split('?')[1]).get('q') ?? ''
    expect(filterBigLift(q, BIG_LIFT_CARRIERS).map((c) => c.key)).toEqual(['lynden-air-cargo'])
  })

  it('finds a carrier by the digits of a phone number', () => {
    expect(filterBigLift('2494114', BIG_LIFT_CARRIERS).map((c) => c.key)).toEqual(['lynden-air-cargo'])
  })
})

describe('the load', () => {
  it('adds up the weight and finds the longest piece', () => {
    const load = { pieces: [draft('120', '48', '60', '4,000'), draft('312', '40', '30', '2500', true), draft('', '', '', '')] }
    const s = summarizeLoad(load)
    expect(s).toMatchObject({
      pieceCount: 3,
      sizedCount: 2,
      totalWeightLb: 6500,
      weightMissing: 1,
      longestIn: 312,
      longestPiece: 2,
      heaviestLb: 4000,
    })
    expect(loadLine(s)).toBe('3 pieces, 6,500 lb so far, longest 312 in')
    expect(piecesFromDraft(load).map((p) => p.n)).toEqual([1, 2])
  })

  it('writes long sizes in feet as well', () => {
    expect(inchesLine(40)).toBe('40 in')
    expect(inchesLine(312)).toBe('312 in (26 ft)')
    expect(inchesLine(100)).toBe('100 in (8 ft 4 in)')
  })
})

describe('ready time', () => {
  it('is typed in the pickup clock and kept as UTC', () => {
    const utc = readyInputToUtc('2026-12-28T14:00', 'America/Los_Angeles')
    expect(utc).toBe('2026-12-28T22:00:00Z')
    expect(readyUtcToInput(utc, 'America/Los_Angeles')).toBe('2026-12-28T14:00')
    expect(readyLine(utc, 'America/Los_Angeles')).toBe('Mon Dec 28, 2:00 PM PST (2200Z)')
  })

  it('says the UTC day when it differs, and falls back to UTC without a zone', () => {
    const utc = readyInputToUtc('2026-12-28T20:30', 'America/Los_Angeles')
    expect(readyLine(utc, 'America/Los_Angeles')).toBe('Mon Dec 28, 8:30 PM PST (Dec 29 0430Z)')
    expect(readyInputToUtc('2026-12-28T14:00', null)).toBe('2026-12-28T14:00:00Z')
    expect(readyLine('2026-12-28T14:00:00Z', null)).toBe('Mon Dec 28, 1400Z')
    expect(readyInputToUtc('', 'America/Chicago')).toBe('')
    expect(readyLine('', null)).toBe('')
  })
})

describe('bigLiftFit', () => {
  const ameristar = carrier('ameristar')

  it('says nothing until a piece has sizes', () => {
    expect(bigLiftFit(ameristar, [])).toBeNull()
  })

  it('fits when the door and the max load on the sheet both clear', () => {
    const fit = bigLiftFit(ameristar, [piece(120, 48, 60, 4000)])
    expect(fit?.status).toBe('fits')
    expect(fit?.label).toBe('Fits')
    expect(fit?.appliesTo).toBe('DC-9')
    expect(fit?.reason).toBe(
      'On their DC-9: Fits the door with 24 in to spare (134 × 84 in door). 4,000 lb is under their 22,000 lb max load.',
    )
    expect(fit?.door).toMatchObject({ widthIn: 134, heightIn: 84, status: 'fits' })
  })

  it('does not fit when a piece is taller than the door, and says by how much', () => {
    const fit = bigLiftFit(ameristar, [piece(120, 48, 90, 4000)])
    expect(fit?.status).toBe('no')
    expect(fit?.reason).toContain('6 in too tall for the door')
  })

  it('lets a piece that can be tipped go in on its side', () => {
    const fit = bigLiftFit(ameristar, [piece(60, 48, 90, 4000, true)])
    expect(fit?.status).not.toBe('no')
  })

  it('does not fit over the stated max load, tight within 10% of it', () => {
    expect(bigLiftFit(ameristar, [piece(100, 48, 60, 23000)])).toMatchObject({ status: 'no' })
    expect(bigLiftFit(ameristar, [piece(100, 48, 60, 23000)])?.reason).toContain('1,000 lb over their 22,000 lb max load')
    expect(bigLiftFit(ameristar, [piece(100, 48, 60, 21000)])).toMatchObject({ status: 'tight', label: 'Tight' })
    expect(bigLiftFit(ameristar, [piece(100, 48, 60, 19000)])).toMatchObject({ status: 'fits' })
  })

  it('adds the pieces together for the weight and names the piece that fails the door', () => {
    const fit = bigLiftFit(ameristar, [piece(100, 48, 60, 12000, false, 1), piece(100, 48, 95, 12000, false, 2)])
    expect(fit?.status).toBe('no')
    expect(fit?.reason).toContain('Piece 2: 11 in too tall for the door')
    expect(fit?.reason).toContain('24,000 lb is 2,000 lb over their 22,000 lb max load')
  })

  it('will not call it a fit while a weight is missing', () => {
    const fit = bigLiftFit(ameristar, [piece(100, 48, 60, null)])
    expect(fit).toMatchObject({ status: 'ask', label: 'Add weights' })
    expect(fit?.reason).toContain('Type in every weight to check their 22,000 lb max load')
  })

  it('flags a piece longer than the door is wide, because the sheet gives no cabin', () => {
    const fit = bigLiftFit(ameristar, [piece(300, 48, 60, 4000)])
    expect(fit?.status).toBe('tight')
    expect(fit?.reason).toContain('has to turn inside')
  })

  it('says ask — never a guess — for a carrier with no numbers on the sheet', () => {
    const fit = bigLiftFit(carrier('lynden-air-cargo'), [piece(480, 100, 100, 30000)])
    expect(fit).toMatchObject({ status: 'ask', label: 'Ask', checks: [], ask: ['Door size', 'Max load'] })
    expect(fit?.reason).toBe('The sheet only says "Drive-on rear ramp" — no door size or max load to check against.')
    expect(bigLiftFit(carrier('atlas-air'), [piece(10, 10, 10, 10)])?.reason).toBe('No door size or max load on the sheet.')
  })

  it('uses a height-only limit to rule a piece out, and asks about the rest', () => {
    const kalitta = carrier('kalitta-charters-ii')
    expect(bigLiftFit(kalitta, [piece(100, 48, 90, 2000)])).toMatchObject({ status: 'no' })
    const under = bigLiftFit(kalitta, [piece(100, 48, 60, 2000)])
    expect(under).toMatchObject({ status: 'ask', ask: ['Door width', 'Max load'] })
    expect(under?.reason).toBe('Under their 80 in max height. Not on the sheet: door width and max load.')
  })

  it('uses a length the carrier mentioned the same way', () => {
    const cargolux = carrier('cargolux')
    expect(bigLiftFit(cargolux, [piece(1300, 100, 100, 50000)])).toMatchObject({ status: 'no' })
    expect(bigLiftFit(cargolux, [piece(600, 100, 100, 50000)])).toMatchObject({ status: 'ask' })
  })

  it('every carrier without a door size or max load answers ask for any load', () => {
    const big = [piece(200, 90, 90, 15000)]
    for (const c of BIG_LIFT_CARRIERS) {
      const fit = bigLiftFit(c, big)
      const hasBoth = !!c.limits?.door && c.limits.maxLoadLb != null
      if (!hasBoth) expect(['ask', 'no'], c.key).toContain(fit?.status)
    }
  })

  it('breaks the verdict into short lines, one per thing checked, then what to ask', () => {
    const rows = (key: string, pieces: BigLiftPiece[]) => {
      const fit = bigLiftFit(carrier(key), pieces)
      return fit ? bigLiftFitRows(fit) : []
    }
    expect(rows('ameristar', [piece(120, 48, 60, 4000)])).toEqual([
      { status: 'fits', text: 'Fits the door with 24 in to spare (134 × 84 in door)' },
      { status: 'fits', text: '4,000 lb is under their 22,000 lb max load' },
    ])
    expect(rows('ameristar', [piece(100, 48, 60, null)]).at(-1)).toEqual({
      status: 'ask',
      text: 'Type in every weight to check their max load',
    })
    expect(rows('kalitta-charters-ii', [piece(100, 48, 60, 2000)])).toEqual([
      { status: 'fits', text: 'Under their 80 in max height' },
      { status: 'ask', text: 'Not on the sheet — ask: door width, max load' },
    ])
    expect(rows('lynden-air-cargo', [piece(480, 100, 100, 30000)])).toEqual([
      { status: 'ask', text: 'Not on the sheet — ask: door size, max load' },
    ])
    // Never a green line for something the sheet does not give.
    for (const c of BIG_LIFT_CARRIERS) {
      if (c.limits) continue
      expect(rows(c.key, [piece(50, 40, 40, 500)]).map((r) => r.status), c.key).toEqual(['ask'])
    }
  })

  it('puts carriers that look like a fit first and "does not fit" last', () => {
    const fits = new Map<string, BigLiftFit | null>()
    const pieces = [piece(100, 48, 90, 2000)]
    for (const c of BIG_LIFT_CARRIERS) fits.set(c.key, bigLiftFit(c, pieces))
    const order = orderByFit(BIG_LIFT_CARRIERS, fits).map((c) => c.key)
    expect(order.slice(-3).sort()).toEqual(['ameristar', 'ifl-group', 'kalitta-charters-ii'])
    expect(order[0]).toBe('national-airlines')
  })
})

describe('staff fields over the pack', () => {
  it('shows every phone as not confirmed until a person marks it', () => {
    const cards = applyBigLiftOverlay(BIG_LIFT_CARRIERS, {})
    expect(cards.every((c) => !c.phoneConfirmed)).toBe(true)
  })

  it('a confirmation belongs to one number and survives a re-import of the same number', () => {
    const overlay = { 'lynden-air-cargo': { confirmed: { '9072494114': { by: 'Pierce', at: '2026-12-27T10:00:00Z' } } } }
    const card = applyBigLiftOverlay(BIG_LIFT_CARRIERS, overlay).find((c) => c.key === 'lynden-air-cargo')!
    expect(card.phoneConfirmed).toBe(true)
    expect(card.phones.map((p) => p.confirmed)).toEqual([true, false])
    expect(card.phones[0]).toMatchObject({ confirmedBy: 'Pierce', confirmedAt: '2026-12-27T10:00:00Z' })

    // The sheet later lists a different number: the old tick does not carry over.
    const changed: BigLiftCarrier = {
      ...carrier('lynden-air-cargo'),
      phones: [{ text: '907-555-0100', number: '907-555-0100', label: '', href: 'tel:+19075550100' }],
    }
    expect(applyBigLiftOverlay([changed], overlay)[0]!.phoneConfirmed).toBe(false)
  })

  it('puts a phone a person typed in first, without losing the sheet numbers', () => {
    const card = applyBigLiftOverlay(BIG_LIFT_CARRIERS, { cargolux: { phone: '352 4211 3925' } }).find(
      (c) => c.key === 'cargolux',
    )!
    expect(card.phones).toHaveLength(1)
    expect(card.phones[0]).toMatchObject({ number: '352 4211 3925', fromStaff: true, confirmed: false })

    const same = applyBigLiftOverlay(BIG_LIFT_CARRIERS, { 'lynden-air-cargo': { phone: '(907) 249-4114' } }).find(
      (c) => c.key === 'lynden-air-cargo',
    )!
    expect(same.phones.map((p) => p.number)).toEqual(['907-249-4114', '907-229-2231'])
  })
})

describe('the email draft', () => {
  const load = {
    pieces: [piece(120, 48, 60, 4000, true, 1), piece(96, 48, 40, 4200, false, 2)],
    pickupLine: 'Everett, WA (KPAE)',
    dropoffLine: 'Allentown, PA (KABE)',
    pickupCode: 'PAE',
    dropoffCode: 'ABE',
    readyLine: 'Mon Dec 28, 2:00 PM PST (2200Z)',
  }
  const sender = { name: 'Pierce Demetriades', company: 'OnFly Air', phone: '(858) 529-7860' }

  it('is filled from the form and addressed to the carrier', () => {
    const email = bigLiftEmailDraft(carrier('lynden-air-cargo'), load, sender)
    expect(email.to).toEqual(['nickn@lynden.com', 'charters@lynden.com'])
    expect(email.subject).toBe('Charter request: PAE to ABE, 2 pieces, 8,200 lb')
    expect(email.body).toBe(
      [
        'Hi Nick,',
        '',
        'I have a load that needs to move by air and wanted to see if you can take it.',
        '',
        'From: Everett, WA (KPAE)',
        'To: Allentown, PA (KABE)',
        'Ready: Mon Dec 28, 2:00 PM PST (2200Z)',
        '',
        '2 pieces, 8,200 lb total. Sizes are length x width x height.',
        '1. 120 x 48 x 60 in, 4,000 lb, can be tipped',
        '2. 96 x 48 x 40 in, 4,200 lb, has to stay upright',
        '',
        'Can you do it, and what would it cost?',
        'If you need anything else from me, call or text (858) 529-7860.',
        '',
        'Thanks,',
        'Pierce Demetriades',
        'OnFly Air',
        '(858) 529-7860',
      ].join('\n'),
    )
  })

  it('never carries a price or another carrier, whatever the sheet says about this one', () => {
    for (const c of BIG_LIFT_CARRIERS) {
      const { body, subject } = bigLiftEmailDraft(c, load, sender)
      expect(`${subject}\n${body}`, c.key).not.toMatch(/\$|quoted|booked/i)
      for (const other of BIG_LIFT_CARRIERS) {
        if (other.key === c.key) continue
        const name = other.operator.split(/[ (]/)[0]!
        if (name.length > 3) expect(body, `${c.key} names ${name}`).not.toContain(name)
      }
    }
  })

  it('greets a person by first name only when the sheet names one', () => {
    expect(greetingName('Nick Niziolek, Commercial Operations Manager')).toBe('Nick')
    expect(greetingName('Kimi Hu (Shanghai)')).toBe('Kimi')
    expect(greetingName('Sebastian')).toBe('Sebastian')
    expect(greetingName('Charter Sales desk')).toBe('')
    expect(greetingName('Main line')).toBe('')
    expect(greetingName('Dispatch, 24/7. Also Tina Charlton x9721, Nicki Bach x9711')).toBe('')
    expect(greetingName('Willem Wiese or Andre Wiese (both listed as president)')).toBe('')
    expect(bigLiftEmailDraft(carrier('atlas-air'), load, sender).body.startsWith('Hi,\n')).toBe(true)
  })

  it('leaves out a weight it does not have and says when no time is set', () => {
    const email = bigLiftEmailDraft(
      carrier('atlas-air'),
      { ...load, pieces: [piece(120, 48, 60, null)], readyLine: '' },
      sender,
    )
    expect(email.subject).toBe('Charter request: PAE to ABE, 1 piece')
    expect(email.body).toContain('Ready: time still to be confirmed')
    expect(email.body).toContain('1 piece. Sizes are length x width x height.\n120 x 48 x 60 in, has to stay upright')
  })

  it('lists what the form still needs before it is worth sending', () => {
    expect(emailGaps(load)).toEqual([])
    expect(emailGaps({ ...load, pieces: [], pickupLine: '', dropoffLine: '' })).toEqual([
      'a piece with all three sizes',
      'the pickup',
      'the drop-off',
    ])
  })

  it('opens in a mail app with every address, subject and body', () => {
    const href = bigLiftMailto(bigLiftEmailDraft(carrier('lynden-air-cargo'), load, sender))
    expect(href.startsWith('mailto:nickn@lynden.com,charters@lynden.com?subject=Charter%20request')).toBe(true)
    expect(decodeURIComponent(href.split('&body=')[1]!)).toContain('Hi Nick,')
  })
})

describe('the old heavy cargo call list', () => {
  const entry = (company_name: string, more: Partial<BasePriorityEntry> = {}): BasePriorityEntry => ({
    id: company_name,
    rank: 1,
    company_name,
    operator_id: null,
    match_status: 'unmatched',
    general_email: '',
    contact_phone: '',
    company_phone: '',
    phone_24hr: '',
    call_lines: [],
    notes: '',
    caps: { pax: false, cargo: true, hazmat: false, medevac: false, hrs24: false },
    call_out_time: '',
    usefulness: null,
    approval_tier: '',
    operator_base_icao: '',
    fleet_types_csv: '',
    aircraft_locations_csv: '',
    ...more,
  })
  const heavy = (entries: BasePriorityEntry[]) => [{ client_name: 'Heavy Cargo Carriers', entries }]

  it('everyone on the list that ships with the app is in Big lift', () => {
    const lists = (callLists as unknown as { lists: BasePriorityList[] }).lists
    expect(lists.some((l) => isHeavyCargoGroup(l.client_name) && l.entries.length > 0)).toBe(true)
    expect(heavyCargoNotInBigLift(lists, BIG_LIFT_CARRIERS)).toEqual([])
  })

  it('someone added to the list later still shows, with their numbers', () => {
    const lists = [
      { client_name: 'Testline', entries: [entry('Not Heavy Air')] },
      ...heavy([
        entry('IFL Group, Inc.'),
        entry('Made Up Freighters LLC', {
          general_email: 'ops@example.com',
          fleet_types_csv: 'Convair 580 | ATR 72',
          call_lines: [{ label: 'Night', phone: '330-555-0100' }],
          contact_phone: '(330) 555-0100',
          notes: 'Ask for the night desk',
        }),
        entry('Made Up Freighters'),
      ]),
    ]
    const extra = heavyCargoNotInBigLift(lists, BIG_LIFT_CARRIERS)
    expect(extra).toHaveLength(1)
    expect(extra[0]).toMatchObject({
      key: 'made-up-freighters-llc',
      operator: 'Made Up Freighters LLC',
      aircraft: 'Convair 580, ATR 72',
      emails: ['ops@example.com'],
      lastResult: 'Ask for the night desk',
      phoneConfirmed: false,
    })
    expect(extra[0]!.phones).toHaveLength(1)
    expect(extra[0]!.phones[0]).toMatchObject({ label: 'Night', href: 'tel:+13305550100' })
  })
})
