import { describe, expect, it } from 'vitest'
import {
  REFERRAL_CSV_HEADERS,
  buildReferralMonth,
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
  shareTermsLabel,
  toCents,
  type ReferralPaidMark,
  type ReferralPerson,
  type ReferralTripRow,
} from './referrals'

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
    margin: 3000,
    referral: 'Jordan Example',
    referral_id: 'ref-1',
    referral_percent: null,
    ...patch,
  }
}

describe('computeReferralShareAmount', () => {
  it('flat $ share', () => {
    expect(
      computeReferralShareAmount({
        share_mode: 'flat',
        share_value: 250,
        margin: 1000,
      }),
    ).toBe(250)
  })

  it('percent of margin', () => {
    expect(
      computeReferralShareAmount({
        share_mode: 'percent_margin',
        share_value: 10,
        margin: 1387,
      }),
    ).toBe(138.7)
  })

  it('override wins over defaults', () => {
    expect(
      computeReferralShareAmount({
        share_mode: 'percent_margin',
        share_value: 50,
        margin: 1000,
        override_amount: 75,
      }),
    ).toBe(75)
  })

  it('clamps negative to zero', () => {
    expect(
      computeReferralShareAmount({
        share_mode: 'flat',
        share_value: -10,
        margin: 100,
      }),
    ).toBe(0)
  })
})

describe('referralEarnedCents', () => {
  const pct = (share_value: number, margin_cents: number) =>
    referralEarnedCents({ share_mode: 'percent_margin', share_value, margin_cents })

  it('works a percentage of the margin out in whole cents', () => {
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

  it('stays exact on a large margin', () => {
    expect(pct(12.5, 987654321)).toBe(123456790) // $9,876,543.21 → $1,234,567.90
  })

  it('pays a flat amount whatever the margin (older setting)', () => {
    expect(referralEarnedCents({ share_mode: 'flat', share_value: 250, margin_cents: 0 })).toBe(25000)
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
    expect(referrerTerms({ share_mode: 'percent_margin', share_value: 8 })).toBe(
      '8% of the margin on each trip they brought',
    )
    expect(referrerTerms({ share_mode: 'percent_margin', share_value: 7.5 })).toBe(
      '7.5% of the margin on each trip they brought',
    )
    expect(referrerTerms({ share_mode: 'flat', share_value: 250 })).toBe(
      '$250.00 flat per trip they brought (older setting)',
    )
    expect(percentText(8)).toBe('8%')
    expect(shareTermsLabel('percent_margin', 8)).toBe('8% of the margin')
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
    trip({ trip_id: 'a', trip_date: '2026-03-10', margin: 3000 }),
    trip({ trip_id: 'b', trip_date: '2026-03-02', margin: 1250.5, outcome: 'delivered' }),
    // January: counts toward the year to date, not March.
    trip({ trip_id: 'c', trip_date: '2026-01-15', margin: 2000 }),
    // April: after the month being looked at.
    trip({ trip_id: 'd', trip_date: '2026-04-01', margin: 9000 }),
    // Last year.
    trip({ trip_id: 'e', trip_date: '2025-03-10', margin: 9000 }),
    // Quoted only: earns nothing.
    trip({ trip_id: 'f', trip_date: '2026-03-11', outcome: 'quoted', margin: null }),
    // Another referrer, found by name (no id saved on the trip).
    trip({ trip_id: 'g', trip_date: '2026-03-20', margin: 1000, referral: 'riley sample', referral_id: '' }),
    // No referrer.
    trip({ trip_id: 'h', trip_date: '2026-03-21', margin: 5000, referral: '', referral_id: '' }),
  ]

  const view = buildReferralMonth({ people, rows, month: '2026-03', paid: [] })
  const of = (name: string) => view.referrers.find((r) => r.name === name)!

  it('lists each referrer with the trips they brought and what each earned', () => {
    const jordan = of('Jordan Example')
    expect(jordan.lines.map((l) => l.trip_id)).toEqual(['b', 'a'])
    expect(jordan.lines.map((l) => l.earned_cents)).toEqual([10004, 24000])
    expect(jordan.lines[0]!.margin_cents).toBe(125050)
    expect(jordan.lines[0]!.terms).toBe('8%')
    expect(jordan.month_cents).toBe(34004)
    expect(jordan.terms).toBe('8% of the margin on each trip they brought')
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

  it('uses the percentage saved on the trip over the referrer current terms', () => {
    const v = buildReferralMonth({
      people: [person({ id: 'ref-1', name: 'Jordan Example', share_value: 12 })],
      rows: [trip({ trip_id: 'a', margin: 3000, referral_percent: 8 })],
      month: '2026-03',
      paid: [],
    })
    expect(v.referrers[0]!.lines[0]!.earned_cents).toBe(24000)
    expect(v.referrers[0]!.lines[0]!.terms).toBe('8%')
  })

  it('says why a line earned nothing', () => {
    const v = buildReferralMonth({
      people: [person({ id: 'ref-1', name: 'Jordan Example' })],
      rows: [
        trip({ trip_id: 'a', margin: null, client_price: null, operator_cost: null }),
        trip({ trip_id: 'b', margin: -200 }),
        trip({ trip_id: 'c', margin: 1000, referral: 'Someone Unlisted', referral_id: '' }),
      ],
      month: '2026-03',
      paid: [],
    })
    const jordan = v.referrers.find((r) => r.name === 'Jordan Example')!
    expect(jordan.lines.map((l) => [l.earned_cents, l.note])).toEqual([
      [0, 'Price or cost not recorded yet'],
      [0, 'No margin on this trip'],
    ])
    const unlisted = v.referrers.find((r) => r.name === 'Someone Unlisted')!
    expect(unlisted.in_list).toBe(false)
    expect(unlisted.terms).toBe('Not in the referrer list')
    expect(unlisted.lines[0]!.note).toBe('No percentage on file')
    expect(unlisted.month_cents).toBe(0)
  })

  it('carries the paid mark for the month, and notices when the month changed after it', () => {
    const mark = (patch: Partial<ReferralPaidMark>): ReferralPaidMark => ({
      referrer_key: 'ref-1',
      referrer_name: 'Jordan Example',
      month: '2026-03',
      amount_cents: 34004,
      paid_at: '2026-04-02T15:00:00.000Z',
      paid_by: 'Dispatch',
      updated_at: '2026-04-02T15:00:00.000Z',
      ...patch,
    })

    const paid = buildReferralMonth({ people, rows, month: '2026-03', paid: [mark({})] })
    const jordan = paid.referrers.find((r) => r.name === 'Jordan Example')!
    expect(jordan.paid).toBe(true)
    expect(jordan.paid_at).toBe('2026-04-02T15:00:00.000Z')
    expect(jordan.paid_amount_changed).toBe(false)
    expect(paid.referrers.find((r) => r.name === 'Riley Sample')!.paid).toBe(false)

    const changed = buildReferralMonth({ people, rows, month: '2026-03', paid: [mark({ amount_cents: 24000 })] })
    expect(changed.referrers.find((r) => r.name === 'Jordan Example')!.paid_amount_changed).toBe(true)

    // A mark that was undone, or one for another month, does not count.
    const undone = buildReferralMonth({ people, rows, month: '2026-03', paid: [mark({ paid_at: null })] })
    expect(undone.referrers.find((r) => r.name === 'Jordan Example')!.paid).toBe(false)
    const other = buildReferralMonth({ people, rows, month: '2026-03', paid: [mark({ month: '2026-02' })] })
    expect(other.referrers.find((r) => r.name === 'Jordan Example')!.paid).toBe(false)
  })
})

describe('referralMonthCsv', () => {
  it('writes one line per trip, then each referrer month total and year to date', () => {
    const view = buildReferralMonth({
      people: [person({ id: 'ref-1', name: 'Jordan Example', share_value: 8 })],
      rows: [
        trip({ trip_id: 'a', trip: 'OF041', margin: 3000 }),
        trip({ trip_id: 'c', trip: 'OF012', trip_date: '2026-01-15', margin: 2000 }),
      ],
      month: '2026-03',
      paid: [
        {
          referrer_key: 'ref-1',
          referrer_name: 'Jordan Example',
          month: '2026-03',
          amount_cents: 24000,
          paid_at: '2026-04-02T15:00:00.000Z',
          paid_by: 'Dispatch',
          updated_at: '2026-04-02T15:00:00.000Z',
        },
      ],
    })
    const lines = referralMonthCsv(view).trimEnd().split('\r\n')
    expect(lines[0]).toBe(REFERRAL_CSV_HEADERS.join(','))
    expect(lines[1]).toBe(
      'Jordan Example,8% of the margin on each trip they brought,March 2026,OF041,2026-03-10,Acme MRO,KCAK,KMDW,11000.00,8000.00,3000.00,8%,240.00,,Paid 2026-04-02',
    )
    expect(lines[2]).toBe(
      'Jordan Example,8% of the margin on each trip they brought,March 2026,Month total,,,,,,,,,240.00,,Paid 2026-04-02',
    )
    expect(lines[3]).toBe(
      'Jordan Example,8% of the margin on each trip they brought,March 2026,Year to date,,,,,,,,,400.00,,',
    )
    expect(lines[4]).toBe('All referrers,,March 2026,Month total,,,,,,,,,240.00,,')
    expect(lines[5]).toBe('All referrers,,March 2026,Year to date,,,,,,,,,400.00,,')
    for (const line of lines) expect(line.split(',')).toHaveLength(REFERRAL_CSV_HEADERS.length)
  })

  it('leaves out a switched-off referrer with nothing this year, keeps one who earned', () => {
    const view = buildReferralMonth({
      people: [
        person({ id: 'ref-1', name: 'Jordan Example', share_value: 8 }),
        person({ id: 'ref-2', name: 'Casey Placeholder', share_value: 10, active: false }),
        person({ id: 'ref-3', name: 'Riley Sample', share_value: 5, active: false }),
      ],
      rows: [trip({ trip_id: 'a', trip: 'OF041', margin: 1000, referral: 'Riley Sample', referral_id: 'ref-3' })],
      month: '2026-03',
      paid: [],
    })
    const csv = referralMonthCsv(view)
    expect(csv).not.toContain('Casey Placeholder')
    // Switched off, but brought a trip this month: still listed and still paid.
    expect(csv).toContain('Riley Sample')
    // An active referrer with no trips is listed with a zero month.
    expect(csv).toContain('Jordan Example,8% of the margin on each trip they brought,March 2026,Month total,,,,,,,,,0.00,,Not paid')
  })
})
