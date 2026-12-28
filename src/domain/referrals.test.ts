import { describe, expect, it } from 'vitest'
import {
  REFERRAL_CSV_HEADERS,
  buildReferralMonth,
  buildReferrerStatements,
  centsToUsd,
  computeReferralShareAmount,
  percentText,
  referralCounts,
  referralEarnedCents,
  referralFlightMonthKey,
  referralMonthCsv,
  referralMonthLabel,
  referrerKey,
  referrerTerms,
  toCents,
  type ReferralPaidMark,
  type ReferralPerson,
  type ReferralTripRow,
} from './referrals'
import type { ReferralMoney } from './referralMoney'
import { takeHome } from './takeHome'

// All names and amounts here are made up.

function person(patch: Partial<ReferralPerson> & { id: string; name: string }): ReferralPerson {
  return {
    email: '',
    cell: '',
    share_mode: 'percent_margin',
    share_value: 8,
    notes: '',
    active: true,
    created_at: '2026-01-01T00:00:00.000Z',
    ...patch,
  }
}

function trip(patch: Partial<ReferralTripRow> & { trip_id: string }): ReferralTripRow {
  return {
    trip: patch.trip_id.toUpperCase(),
    trip_date: '2026-03-10',
    client: 'Acme MRO',
    from: 'KCAK',
    to: 'KMDW',
    outcome: 'booked',
    client_price: 11000,
    operator_cost: 8000,
    referral: 'Jordan Example',
    referral_id: 'ref-1',
    referral_percent: null,
    referral_flat: null,
    ...patch,
  }
}

/** Final money that leaves this take-home, in cents, on a $11,000 price. */
function leaves(cents: number, patch: Partial<Parameters<typeof takeHome>[0]> = {}): ReferralMoney {
  const parts = {
    client_price_cents: 1_100_000,
    operator_cost_cents: 1_100_000 - cents,
    tax_cents: 0,
    investor_fee_cents: 0,
    ...patch,
  }
  const home = takeHome(parts)
  return {
    ledger_trip_id: 'led',
    price_cents: parts.client_price_cents,
    tax_cents: parts.tax_cents,
    operator_cost_cents: parts.operator_cost_cents,
    investor_fee_cents: parts.investor_fee_cents,
    card_fee_cents: 0,
    take_home: home,
    missing: home.missing.map((m) => (m === 'investor' ? 'who fronted the money' : m)),
  }
}

const money = (byTrip: Record<string, ReferralMoney>) => new Map(Object.entries(byTrip))

function paidMark(patch: Partial<ReferralPaidMark>): ReferralPaidMark {
  return {
    referrer_key: 'ref-1',
    referrer_name: 'Jordan Example',
    month: '2026-03',
    amount_cents: 34004,
    paid_at: '2026-04-02T15:00:00.000Z',
    paid_by: 'Dispatch',
    updated_at: '2026-04-02T15:00:00.000Z',
    ...patch,
  }
}

describe('computeReferralShareAmount', () => {
  it('flat $ share', () => {
    expect(
      computeReferralShareAmount({
        share_mode: 'flat',
        share_value: 250,
        take_home: 1000,
      }),
    ).toBe(250)
  })

  it('percent of take-home', () => {
    expect(
      computeReferralShareAmount({
        share_mode: 'percent_margin',
        share_value: 10,
        take_home: 1387,
      }),
    ).toBe(138.7)
  })

  it('override wins over defaults', () => {
    expect(
      computeReferralShareAmount({
        share_mode: 'percent_margin',
        share_value: 50,
        take_home: 1000,
        override_amount: 75,
      }),
    ).toBe(75)
  })

  it('clamps negative to zero', () => {
    expect(
      computeReferralShareAmount({
        share_mode: 'flat',
        share_value: -10,
        take_home: 100,
      }),
    ).toBe(0)
  })
})

describe('referralEarnedCents', () => {
  const pct = (share_value: number, take_home_cents: number) =>
    referralEarnedCents({ share_mode: 'percent_margin', share_value, take_home_cents })

  it('works a percentage of the take-home out in whole cents', () => {
    expect(pct(8, 300000)).toBe(24000) // 8% of $3,000.00 = $240.00
    expect(pct(10, 138700)).toBe(13870)
    expect(pct(7.25, 100000)).toBe(7250) // 7.25% of $1,000.00 = $72.50
  })

  it('rounds to the nearest cent, and exactly half a cent rounds up', () => {
    expect(pct(2, 125)).toBe(3) // 2.5 cents
    expect(pct(2, 124)).toBe(2) // 2.48 cents
    expect(pct(2, 126)).toBe(3) // 2.52 cents
    expect(pct(8, 333333)).toBe(26667) // $266.6664 → $266.67
    expect(pct(33.33, 100)).toBe(33) // 33.33 cents
  })

  it('never goes negative: a trip that lost money earns nothing', () => {
    expect(pct(8, -50000)).toBe(0)
    expect(pct(8, 0)).toBe(0)
    expect(pct(0, 300000)).toBe(0)
  })

  it('stays exact on a large take-home', () => {
    expect(pct(12.5, 987654321)).toBe(123456790) // $9,876,543.21 → $1,234,567.90
  })

  it('pays a flat fee whatever the take-home', () => {
    expect(referralEarnedCents({ share_mode: 'flat', share_value: 250, take_home_cents: 0 })).toBe(25000)
  })

  it('still takes the amount under its older name', () => {
    expect(referralEarnedCents({ share_mode: 'percent_margin', share_value: 8, margin_cents: 300000 })).toBe(24000)
  })

  it('turns dollars into cents and back into words', () => {
    expect(toCents(138.7)).toBe(13870)
    expect(toCents(0.1 + 0.2)).toBe(30)
    expect(toCents(null)).toBe(0)
    expect(centsToUsd(123456)).toBe('$1,234.56')
    expect(centsToUsd(0)).toBe('$0.00')
  })
})

describe('words', () => {
  it('states the terms in plain words', () => {
    expect(referrerTerms({ share_mode: 'percent_margin', share_value: 8 })).toBe('8% of take-home')
    expect(referrerTerms({ share_mode: 'percent_margin', share_value: 7.5 })).toBe('7.5% of take-home')
    expect(referrerTerms({ share_mode: 'flat', share_value: 250 })).toBe('$250.00 per trip')
    expect(percentText(8)).toBe('8%')
  })

  it('keys months from flight date', () => {
    expect(referralFlightMonthKey('2026-08-31')).toBe('2026-08')
    expect(referralMonthLabel('2026-08')).toBe('August 2026')
  })

  it('only a booked trip earns a referral', () => {
    expect(['booked', 'flown', 'delivered'].every(referralCounts)).toBe(true)
    expect(['quoted', 'no_quote', 'lost', 'cancelled', 'deleted'].some(referralCounts)).toBe(false)
  })

  it('keys a referrer by id, or by name when they are not in the list', () => {
    expect(referrerKey('ref-1', 'Jordan Example')).toBe('ref-1')
    expect(referrerKey('', ' Jordan Example ')).toBe('jordan example')
  })
})

describe('buildReferralMonth', () => {
  const people = [
    person({ id: 'ref-1', name: 'Jordan Example', share_value: 8 }),
    person({ id: 'ref-2', name: 'Riley Sample', share_value: 5 }),
    person({ id: 'ref-3', name: 'Casey Placeholder', share_value: 10, active: false }),
  ]

  const rows: ReferralTripRow[] = [
    trip({ trip_id: 'a', trip_date: '2026-03-10' }),
    trip({ trip_id: 'b', trip_date: '2026-03-02', outcome: 'delivered' }),
    // January: counts toward the year to date, not March.
    trip({ trip_id: 'c', trip_date: '2026-01-15' }),
    // April: after the month being looked at.
    trip({ trip_id: 'd', trip_date: '2026-04-01' }),
    // Last year.
    trip({ trip_id: 'e', trip_date: '2025-03-10' }),
    // Quoted only: earns nothing.
    trip({ trip_id: 'f', trip_date: '2026-03-11', outcome: 'quoted' }),
    // Another referrer, found by name (no id saved on the trip).
    trip({ trip_id: 'g', trip_date: '2026-03-20', referral: 'riley sample', referral_id: '' }),
    // No referrer.
    trip({ trip_id: 'h', trip_date: '2026-03-21', referral: '', referral_id: '' }),
  ]
  const byTrip = money({
    a: leaves(300_000),
    b: leaves(125_050),
    c: leaves(200_000),
    d: leaves(900_000),
    e: leaves(900_000),
    f: leaves(900_000),
    g: leaves(100_000),
    h: leaves(500_000),
  })
  const input = { people, rows, money: byTrip, month: '2026-03' }

  const view = buildReferralMonth({ ...input, paid: [] })
  const of = (name: string) => view.referrers.find((r) => r.name === name)!

  it('lists each referrer with the trips they brought and what each earned', () => {
    const jordan = of('Jordan Example')
    expect(jordan.lines.map((l) => l.trip_id)).toEqual(['b', 'a'])
    expect(jordan.lines.map((l) => l.earned_cents)).toEqual([10004, 24000])
    expect(jordan.lines[0]!.take_home_cents).toBe(125050)
    expect(jordan.lines[0]!.terms).toBe('8%')
    expect(jordan.month_cents).toBe(34004)
    expect(jordan.terms).toBe('8% of take-home')
  })

  it('adds the year to date from January through the month shown', () => {
    // March $340.04 plus January 8% of $2,000 = $160.00.
    expect(of('Jordan Example').year_to_date_cents).toBe(50004)
  })

  it('matches a trip to a referrer by name when no id was saved', () => {
    const riley = of('Riley Sample')
    expect(riley.lines.map((l) => l.trip_id)).toEqual(['g'])
    expect(riley.month_cents).toBe(5000)
  })

  it('shows every referrer in the list, active first, even with a quiet month', () => {
    expect(view.referrers.map((r) => r.name)).toEqual(['Jordan Example', 'Riley Sample', 'Casey Placeholder'])
    const casey = of('Casey Placeholder')
    expect(casey.active).toBe(false)
    expect(casey.lines).toEqual([])
    expect(casey.month_cents).toBe(0)
  })

  it('totals the month and the year for all referrers', () => {
    expect(view.label).toBe('March 2026')
    expect(view.month_cents).toBe(39004)
    expect(view.year_to_date_cents).toBe(55004)
  })

  it('carries the paid mark for the month, and notices when the month changed after it', () => {
    const jordanWith = (paid: ReferralPaidMark[]) =>
      buildReferralMonth({ ...input, paid }).referrers.find((r) => r.name === 'Jordan Example')!

    expect(jordanWith([paidMark({})])).toMatchObject({
      paid: true,
      paid_at: '2026-04-02T15:00:00.000Z',
      paid_amount_changed: false,
      owed_cents: 0,
    })
    expect(jordanWith([paidMark({ amount_cents: 24000 })])).toMatchObject({
      paid: true,
      paid_amount_changed: true,
      owed_cents: 10004,
    })
    // A mark that was undone, or one for another month, does not count.
    expect(jordanWith([paidMark({ paid_at: null })]).paid).toBe(false)
    expect(jordanWith([paidMark({ month: '2026-02' })]).paid).toBe(false)
  })
})

describe('terms on a trip', () => {
  const one = (p: ReferralPerson, row: Partial<ReferralTripRow>, m: ReferralMoney) =>
    buildReferrerStatements({
      people: [p],
      rows: [trip({ trip_id: 'a', ...row })],
      money: money({ a: m }),
      paid: [],
    })[0]!.months[0]!.lines[0]!

  it('uses what was agreed at booking over what the list says today', () => {
    const now12 = person({ id: 'ref-1', name: 'Jordan Example', share_value: 12 })
    expect(one(now12, { referral_percent: 8 }, leaves(300_000))).toMatchObject({ earned_cents: 24000, terms: '8%' })
    // Was on a flat fee when this one was booked, is on a percentage now.
    expect(one(now12, { referral_flat: 150 }, leaves(300_000))).toMatchObject({
      earned_cents: 15000,
      terms: '$150.00 flat',
    })
  })

  it('pays a flat fee without waiting for the tax or the investor', () => {
    const flat = person({ id: 'ref-1', name: 'Jordan Example', share_mode: 'flat', share_value: 250 })
    const line = one(flat, {}, leaves(300_000, { tax_cents: null, investor_fee_cents: null }))
    expect(line).toMatchObject({ final: true, earned_cents: 25000, take_home_cents: null, note: '' })
  })
})

describe('what is owed', () => {
  const jordan = person({ id: 'ref-1', name: 'Jordan Example', share_value: 8 })
  const statement = (
    rows: ReferralTripRow[],
    byTrip: Record<string, ReferralMoney>,
    paid: ReferralPaidMark[] = [],
    people = [jordan],
  ) => buildReferrerStatements({ people, rows, money: money(byTrip), paid })[0]!

  it('is every unpaid month added up, whatever year it is in', () => {
    const s = statement(
      [
        trip({ trip_id: 'a', trip_date: '2025-11-10' }),
        trip({ trip_id: 'b', trip_date: '2026-02-10' }),
        trip({ trip_id: 'c', trip_date: '2026-03-10' }),
      ],
      { a: leaves(100_000), b: leaves(200_000), c: leaves(300_000) },
      [paidMark({ month: '2026-02', amount_cents: 16000 })],
    )
    expect(s.months.map((m) => [m.month, m.month_cents, m.owed_cents])).toEqual([
      ['2026-03', 24000, 24000],
      ['2026-02', 16000, 0],
      ['2025-11', 8000, 8000],
    ])
    expect(s.owed_cents).toBe(32000)
  })

  it('keeps a trip out of the total until its tax and investor are known, and says what is missing', () => {
    const s = statement(
      [trip({ trip_id: 'a' }), trip({ trip_id: 'b' }), trip({ trip_id: 'c' })],
      {
        a: leaves(300_000),
        b: leaves(300_000, { investor_fee_cents: null }),
        c: leaves(300_000, { tax_cents: null }),
      },
    )
    expect(s.owed_cents).toBe(24000)
    expect(s.months[0]).toMatchObject({ month_cents: 24000, not_final: 2 })
    expect(s.not_final.map((l) => [l.trip_id, l.earned_cents, l.up_to_cents, l.take_home_cents, l.note])).toEqual([
      ['b', 0, 24000, null, 'Not final: who fronted the money'],
      ['c', 0, 24000, null, 'Not final: tax'],
    ])
  })

  it('a trip that is not on the Financials sheet is not final either', () => {
    const line = statement([trip({ trip_id: 'a' })], {}).not_final[0]!
    // $11,000 price less $8,000 operator is the most there can be to share.
    expect(line).toMatchObject({ final: false, up_to_cents: 24000, note: 'Not final: waiting on Financials', ledger_trip_id: '' })
    const noPrice = statement([trip({ trip_id: 'a', client_price: null })], {}).not_final[0]!
    expect(noPrice.up_to_cents).toBeNull()
  })

  it('a trip with no flight date is listed, never dropped', () => {
    const s = statement([trip({ trip_id: 'a', trip_date: '' })], { a: leaves(300_000) })
    expect(s.owed_cents).toBe(0)
    expect(s.months).toEqual([])
    expect(s.not_final[0]!.note).toBe('Not final: no flight date')
  })

  it('a trip that lost money earns nothing, and does not eat into the others', () => {
    const s = statement(
      [trip({ trip_id: 'a' }), trip({ trip_id: 'b' })],
      { a: leaves(-20_000), b: leaves(300_000) },
    )
    expect(s.owed_cents).toBe(24000)
    expect(s.months[0]!.lines.find((l) => l.trip_id === 'a')).toMatchObject({
      final: true,
      earned_cents: 0,
      take_home_cents: -20_000,
      note: 'No take-home on this trip',
    })
  })

  it('a trip that turns final after the month was paid is owed on its own', () => {
    const rows = [trip({ trip_id: 'a' }), trip({ trip_id: 'b' })]
    const paid = [paidMark({ amount_cents: 24000 })]
    const before = statement(rows, { a: leaves(300_000), b: leaves(100_000, { tax_cents: null }) }, paid)
    expect(before.owed_cents).toBe(0)
    expect(before).toMatchObject({ most_owed_cents: 8000 })
    expect(before.not_final.map((l) => l.trip_id)).toEqual(['b'])
    const after = statement(rows, { a: leaves(300_000), b: leaves(100_000) }, paid)
    expect(after.owed_cents).toBe(8000)
    // Paid more than the month now comes to: nothing is owed, and nothing is taken back.
    const over = statement(rows, { a: leaves(100_000), b: leaves(100_000) }, paid)
    expect(over.owed_cents).toBe(0)
    expect(over.months[0]!.paid_amount_changed).toBe(true)
  })

  it('asks nothing more of a month whose payment covers the most it can come to', () => {
    // Paid $240.00 while the trip could be seen in full; here only the most it can be is known.
    const s = statement([trip({ trip_id: 'a' })], {}, [paidMark({ amount_cents: 24000 })])
    expect(s.months[0]).toMatchObject({ settled: true, not_final: 1, most_cents: 24000, most_owed_cents: 0 })
    expect(s).toMatchObject({ not_final: [], owed_cents: 0, most_owed_cents: 0 })
  })

  it('keeps a paid month on the list after its only trip is cancelled', () => {
    const s = statement([trip({ trip_id: 'a', outcome: 'cancelled' })], { a: leaves(300_000) }, [paidMark({})])
    expect(s.months[0]).toMatchObject({ month: '2026-03', paid: true, month_cents: 0, owed_cents: 0 })
  })

  it('shows a name that is not in the list, with nothing worked out for it', () => {
    const s = statement(
      [trip({ trip_id: 'a', referral: 'Someone Unlisted', referral_id: '' })],
      { a: leaves(300_000) },
      [],
      [],
    )
    expect(s).toMatchObject({ in_list: false, terms: 'Not in the referrer list', owed_cents: 0 })
    expect(s.not_final[0]!.note).toBe('No terms on file')
  })

  it('a mark made under a name carries over once that person is on the list, and can be undone', () => {
    const byName = paidMark({ referrer_key: 'jordan example', amount_cents: 24000 })
    const rows = [trip({ trip_id: 'a', referral_id: '' })]
    const m = { a: leaves(300_000) }
    expect(statement(rows, m, [byName]).owed_cents).toBe(0)
    expect(statement(rows, m, [byName, paidMark({ paid_at: null })]).owed_cents).toBe(24000)
  })
})

describe('referralMonthCsv', () => {
  const cells = (csv: string) =>
    csv
      .trimEnd()
      .split('\r\n')
      .map((l) => l.split(','))

  it('writes one line per trip, then each referrer month total and year to date', () => {
    const view = buildReferralMonth({
      people: [person({ id: 'ref-1', name: 'Jordan Example', share_value: 8 })],
      rows: [
        trip({ trip_id: 'a', trip: 'OF041' }),
        trip({ trip_id: 'c', trip: 'OF012', trip_date: '2026-01-15' }),
      ],
      money: money({
        a: leaves(300_000, { tax_cents: 50_000, investor_fee_cents: 7_000 }),
        c: leaves(200_000),
      }),
      month: '2026-03',
      paid: [paidMark({ amount_cents: 19440 })],
    })
    const [head, line, total, year, all, allYear, ...rest] = cells(referralMonthCsv(view))
    expect(head).toEqual(REFERRAL_CSV_HEADERS)
    // $11,000 less $500 tax, $8,000 operator and $70 investor leaves $2,430; 8% is $194.40.
    expect(line!.join(',')).toBe(
      'Jordan Example,8% of take-home,March 2026,OF041,2026-03-10,Acme MRO,KCAK,KMDW,11000.00,500.00,8000.00,70.00,0.00,2430.00,8%,194.40,,Paid 2026-04-02',
    )
    expect(total!.join(',')).toBe('Jordan Example,8% of take-home,March 2026,Month total,,,,,,,,,,,,194.40,,Paid 2026-04-02')
    expect(year!.join(',')).toBe('Jordan Example,8% of take-home,March 2026,Year to date,,,,,,,,,,,,354.40,,')
    expect(all!.join(',')).toBe('All referrers,,March 2026,Month total,,,,,,,,,,,,194.40,,')
    expect(allYear!.join(',')).toBe('All referrers,,March 2026,Year to date,,,,,,,,,,,,354.40,,')
    expect(rest).toEqual([])
    for (const row of cells(referralMonthCsv(view))) expect(row).toHaveLength(REFERRAL_CSV_HEADERS.length)
  })

  it('leaves the amount blank, not zero, while a trip is not final', () => {
    const view = buildReferralMonth({
      people: [person({ id: 'ref-1', name: 'Jordan Example' })],
      rows: [trip({ trip_id: 'a', trip: 'OF041' })],
      money: money({ a: leaves(300_000, { investor_fee_cents: null }) }),
      month: '2026-03',
      paid: [],
    })
    expect(cells(referralMonthCsv(view))[1]!.slice(13)).toEqual([
      '',
      '8%',
      '',
      'Not final: who fronted the money',
      '',
    ])
  })

  it('leaves out a switched-off referrer with nothing this year, keeps one who earned', () => {
    const view = buildReferralMonth({
      people: [
        person({ id: 'ref-1', name: 'Jordan Example', share_value: 8 }),
        person({ id: 'ref-2', name: 'Casey Placeholder', share_value: 10, active: false }),
        person({ id: 'ref-3', name: 'Riley Sample', share_value: 5, active: false }),
      ],
      rows: [trip({ trip_id: 'a', trip: 'OF041', referral: 'Riley Sample', referral_id: 'ref-3' })],
      money: money({ a: leaves(100_000) }),
      month: '2026-03',
      paid: [],
    })
    const csv = referralMonthCsv(view)
    expect(csv).not.toContain('Casey Placeholder')
    // Switched off, but brought a trip this month: still listed and still paid.
    expect(csv).toContain('Riley Sample')
    // An active referrer with no trips is listed with a zero month.
    expect(csv).toContain('Jordan Example,8% of take-home,March 2026,Month total,,,,,,,,,,,,0.00,,Not paid')
  })
})
