/**
 * Referrers — people who send OnFly work and earn a share of it.
 * Pure TypeScript. No React, no storage, no network.
 *
 * What a referrer earns on each trip they brought that was booked: either
 * their percentage of the take-home, or a flat dollar fee. Take-home is
 * defined once, in `takeHome.ts`: the client price less federal excise tax,
 * the operators, the investor's fee and card fees. A trip that was only
 * quoted, or was lost, cancelled or deleted, earns nothing.
 *
 * Until the tax and who fronted the money are both known, a percentage is not
 * final: the trip is listed with what is missing and stays out of every total.
 *
 * Money is worked out in whole cents. A percentage rarely lands on a whole
 * cent, so it is rounded to the nearest cent and exactly half a cent rounds up.
 *
 * A trip counts in the month it flies (the booked date when no flight date is
 * known), so a whole calendar month is one tab.
 */

import type { ReferralMoney } from '@/domain/referralMoney'
import { takeHome } from '@/domain/takeHome'

/**
 * How the two kinds of terms are stored. 'percent_margin' is the code the
 * database has always held; it means a percentage of the take-home.
 */
export type ReferralShareMode = 'flat' | 'percent_margin'

export type ReferralPerson = {
  id: string
  name: string
  email: string
  /** Phone number. */
  cell: string
  /** percent_margin = a percentage of each trip's take-home. flat = a dollar fee per trip. */
  share_mode: ReferralShareMode
  /** Percent points when percent_margin (8 = 8%); dollars when flat. */
  share_value: number
  notes: string
  /** Switched off referrers stay on past trips but cannot be picked on a new job. */
  active: boolean
  created_at: string
  /** Last change, for keeping devices in step. */
  updated_at?: string
}

export function emptyReferralPerson(): Omit<ReferralPerson, 'id' | 'created_at'> {
  return {
    name: '',
    email: '',
    cell: '',
    share_mode: 'percent_margin',
    share_value: 10,
    notes: '',
    active: true,
  }
}

/** Dollars to whole cents. */
export function toCents(dollars: number | null | undefined): number {
  const n = Number(dollars)
  return Number.isFinite(n) ? Math.round(n * 100) : 0
}

/** "$1,234.50" from whole cents. */
export function centsToUsd(cents: number): string {
  return (cents / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

/**
 * What one trip earns a referrer, in whole cents.
 *
 * Percentage: take-home x percent, rounded to the nearest cent, half a cent
 * rounds up. A trip that lost money earns nothing (never a negative amount).
 * The percentage itself is read to two decimal places (7.25%).
 * Flat: the fixed fee, whatever the take-home.
 *
 * `margin_cents` is the older name for the same number and still works.
 */
export function referralEarnedCents(
  opts: {
    share_mode: ReferralShareMode
    share_value: number
  } & ({ take_home_cents: number } | { margin_cents: number }),
): number {
  const value = Math.max(0, Number(opts.share_value) || 0)
  if (opts.share_mode === 'flat') return Math.round(value * 100)
  const given = 'take_home_cents' in opts ? opts.take_home_cents : opts.margin_cents
  const base = Math.max(0, Math.round(Number(given) || 0))
  if (!base || !value) return 0
  // Hundredths of a percent, so the sum stays in whole numbers.
  const hundredths = Math.round(value * 100)
  return Math.floor((base * hundredths + 5000) / 10000)
}

/** Dollar share for a trip from the referrer's terms and the trip's take-home. */
export function computeReferralShareAmount(opts: {
  share_mode: ReferralShareMode
  share_value: number
  /** Dollars. */
  take_home: number
  /** A one-off amount saved on an older trip. */
  override_amount?: number | null
}): number {
  if (opts.override_amount != null && Number.isFinite(opts.override_amount)) {
    return Math.max(0, toCents(opts.override_amount)) / 100
  }
  return (
    referralEarnedCents({
      share_mode: opts.share_mode,
      share_value: opts.share_value,
      take_home_cents: toCents(opts.take_home),
    }) / 100
  )
}

/** Flight-date → YYYY-MM (UTC calendar month). Blank dates → "unknown". */
export function referralFlightMonthKey(
  dateOfFlight: string | null | undefined,
): string {
  const raw = (dateOfFlight ?? '').trim()
  if (!raw) return 'unknown'
  // Prefer YYYY-MM-DD prefix without timezone shift.
  const m = /^(\d{4})-(\d{2})/.exec(raw)
  if (m) return `${m[1]}-${m[2]}`
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return 'unknown'
  const y = d.getUTCFullYear()
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0')
  return `${y}-${mo}`
}

export function referralMonthLabel(monthKey: string): string {
  if (monthKey === 'unknown') return 'Unknown flight date'
  const m = /^(\d{4})-(\d{2})$/.exec(monthKey)
  if (!m) return monthKey
  const months = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ]
  const idx = Number(m[2]) - 1
  const name = months[idx] ?? m[2]
  return `${name} ${m[1]}`
}

/* ------------------------------------------------------------------ */
/* Terms in words                                                      */
/* ------------------------------------------------------------------ */

/** "8% of take-home" / "$250.00 per trip". */
export function referrerTerms(person: Pick<ReferralPerson, 'share_mode' | 'share_value'>): string {
  if (person.share_mode === 'flat') return `${centsToUsd(toCents(person.share_value))} per trip`
  return `${percentText(person.share_value)} of take-home`
}

/** "8%" / "7.5%" — no trailing zeros. */
export function percentText(value: number): string {
  const n = Math.round((Number(value) || 0) * 100) / 100
  return `${n}%`
}

/* ------------------------------------------------------------------ */
/* What each referrer is owed                                          */
/* ------------------------------------------------------------------ */

/** The parts of an All Time Info row this reads. */
export type ReferralTripRow = {
  trip_id: string
  trip: string
  /** yyyy-mm-dd the trip flies (or was booked). */
  trip_date: string
  client: string
  from: string
  to: string
  outcome: string
  client_price: number | null
  operator_cost: number | null
  referral: string
  referral_id: string
  /** The percentage agreed when the trip was booked, when it was saved. */
  referral_percent: number | null
  /** The flat fee in dollars agreed when the trip was booked, when it was saved. */
  referral_flat: number | null
}

/** "Paid" for one referrer for one month. A record in the app only — it moves no money. */
export type ReferralPaidMark = {
  /** The referrer's id, or their name in lower case when they are not in the list. */
  referrer_key: string
  referrer_name: string
  /** YYYY-MM */
  month: string
  /** What the month came to when it was marked. */
  amount_cents: number
  /** Null = not paid (a mark that was undone). */
  paid_at: string | null
  paid_by: string
  updated_at: string
}

export type ReferrerTripLine = {
  trip_id: string
  /** The trip on the Financials sheet. '' when it is not there, or cannot be read. */
  ledger_trip_id: string
  trip: string
  trip_date: string
  /** YYYY-MM, or 'unknown'. */
  month: string
  client: string
  from: string
  to: string
  client_price_cents: number | null
  tax_cents: number | null
  operator_cost_cents: number | null
  investor_fee_cents: number | null
  card_fee_cents: number | null
  /** Null until every part of it is known. */
  take_home_cents: number | null
  /** The terms used for this trip, e.g. "8%". */
  terms: string
  /** Their cut counts. False = still waiting on something, and in no total. */
  final: boolean
  /** Their cut. 0 while it is not final. */
  earned_cents: number
  /**
   * Not final: the most it can still come to, since tax and the investor's
   * fee only take money off. Null when the price or cost is missing.
   */
  up_to_cents: number | null
  /** What is missing, or why a line earned nothing when you might expect it to. */
  note: string
}

export type ReferrerMonthSummary = {
  /** YYYY-MM */
  month: string
  label: string
  lines: ReferrerTripLine[]
  /** Final cuts added up. */
  month_cents: number
  /** The most the month can come to once every trip is final. */
  most_cents: number
  /** Trips that are not final yet. */
  not_final: number
  paid: boolean
  paid_at: string | null
  /** What was recorded as paid. 0 when not paid. */
  paid_cents: number
  /** Still to pay for the month. */
  owed_cents: number
  /** The most that can still be owed once every trip is final. */
  most_owed_cents: number
  /** Paid, and nothing more can come of it. */
  settled: boolean
  /** The month came to something different when it was marked paid. */
  paid_amount_changed: boolean
}

export type ReferrerStatement = {
  referrer_key: string
  /** '' when the name on the trip is not in the referrer list. */
  referrer_id: string
  name: string
  terms: string
  active: boolean
  in_list: boolean
  /** Newest first. */
  months: ReferrerMonthSummary[]
  /** Still to pay, across every month. Final cuts only. */
  owed_cents: number
  /** The most that can still be owed once every trip is final. */
  most_owed_cents: number
  /** Trips waiting on something, newest first. Leaves out a month already settled. */
  not_final: ReferrerTripLine[]
}

/** Only a trip that was booked earns a referral: booked, flown or delivered. */
export function referralCounts(outcome: string): boolean {
  return outcome === 'booked' || outcome === 'flown' || outcome === 'delivered'
}

export function referrerKey(id: string | null | undefined, name: string): string {
  const key = (id ?? '').trim()
  return key || name.trim().toLowerCase()
}

const known = (n: number | null): n is number => n != null && Number.isFinite(n)

/** The terms agreed when the trip was booked win over what the list says today. */
function termsFor(
  row: ReferralTripRow,
  person: ReferralPerson | null,
): { mode: ReferralShareMode; value: number } | null {
  if (known(row.referral_percent)) return { mode: 'percent_margin', value: row.referral_percent }
  if (known(row.referral_flat)) return { mode: 'flat', value: row.referral_flat }
  return person ? { mode: person.share_mode, value: person.share_value } : null
}

function lineFor(
  row: ReferralTripRow,
  person: ReferralPerson | null,
  money: ReferralMoney | null,
): ReferrerTripLine {
  const terms = termsFor(row, person)
  const month = referralFlightMonthKey(row.trip_date)
  const price = money ? money.price_cents : row.client_price != null ? toCents(row.client_price) : 0
  const cost = money
    ? money.operator_cost_cents
    : row.operator_cost != null
      ? toCents(row.operator_cost)
      : 0
  // Not on the Financials sheet: the price and cost are known from the trip,
  // the tax and the investor are not.
  const home =
    money?.take_home ??
    takeHome({
      client_price_cents: price,
      operator_cost_cents: cost,
      tax_cents: null,
      investor_fee_cents: null,
    })
  const dated = month !== 'unknown'
  const final = Boolean(terms) && dated && (terms?.mode === 'flat' || home.final)
  const cut = terms
    ? referralEarnedCents({
        share_mode: terms.mode,
        share_value: terms.value,
        take_home_cents: home.cents,
      })
    : 0
  const bounded = !home.missing.includes('client_price') && !home.missing.includes('operator_cost')

  let note = ''
  if (!terms) note = 'No terms on file'
  else if (!dated) note = 'Not final: no flight date'
  else if (!final) note = `Not final: ${money ? money.missing.join(', ') : 'waiting on Financials'}`
  else if (terms.mode === 'percent_margin' && home.cents <= 0) note = 'No take-home on this trip'

  return {
    trip_id: row.trip_id,
    ledger_trip_id: money?.ledger_trip_id ?? '',
    trip: row.trip,
    trip_date: row.trip_date,
    month,
    client: row.client,
    from: row.from,
    to: row.to,
    client_price_cents: price > 0 ? price : null,
    tax_cents: money?.tax_cents ?? null,
    operator_cost_cents: cost > 0 ? cost : null,
    investor_fee_cents: money?.investor_fee_cents ?? null,
    card_fee_cents: money?.card_fee_cents ?? null,
    take_home_cents: home.final ? home.cents : null,
    terms: !terms ? '' : terms.mode === 'flat' ? `${centsToUsd(toCents(terms.value))} flat` : percentText(terms.value),
    final,
    earned_cents: final ? cut : 0,
    up_to_cents: !final && terms && (terms.mode === 'flat' || bounded) ? cut : null,
    note,
  }
}

export type ReferralInput = {
  people: readonly ReferralPerson[]
  rows: readonly ReferralTripRow[]
  /** Take-home by trip id, from the Financials sheet. A trip not in it is not final. */
  money: ReadonlyMap<string, ReferralMoney>
  paid: readonly ReferralPaidMark[]
}

const newestFirst = (a: ReferrerTripLine, b: ReferrerTripLine) =>
  b.trip_date.localeCompare(a.trip_date) || a.trip.localeCompare(b.trip)

/**
 * Every referrer with every trip they brought, month by month, and what is
 * still owed. Everyone in the list appears, and so does a name written on a
 * trip that is not in the list. Active people first, then by name.
 */
export function buildReferrerStatements(opts: ReferralInput): ReferrerStatement[] {
  const byId = new Map(opts.people.map((p) => [p.id, p]))
  const byName = new Map(opts.people.map((p) => [p.name.trim().toLowerCase(), p]))
  const lines = new Map<string, ReferrerTripLine[]>()
  const who = new Map<string, { person: ReferralPerson | null; name: string }>()
  for (const p of opts.people) who.set(referrerKey(p.id, p.name), { person: p, name: p.name })

  for (const row of opts.rows) {
    const name = row.referral.trim()
    if (!name && !row.referral_id) continue
    if (!referralCounts(row.outcome)) continue
    const person =
      (row.referral_id ? byId.get(row.referral_id) : undefined) ?? byName.get(name.toLowerCase()) ?? null
    const key = person ? referrerKey(person.id, person.name) : referrerKey('', name || row.referral_id)
    if (!who.has(key)) who.set(key, { person, name: name || row.referral_id })
    const line = lineFor(row, person, opts.money.get(row.trip_id) ?? null)
    const list = lines.get(key)
    if (list) list.push(line)
    else lines.set(key, [line])
  }

  const out: ReferrerStatement[] = []
  for (const [key, { person, name }] of who) {
    const mine = (lines.get(key) ?? []).sort(newestFirst)
    // Marks made under the bare name, before the person was put on the list,
    // still stand until one is made (or undone) under their own id.
    const nameKey = name.trim().toLowerCase()
    const marks = new Map<string, ReferralPaidMark>()
    for (const m of opts.paid) {
      if (m.referrer_key === key) marks.set(m.month, m)
      else if (m.referrer_key === nameKey && !marks.has(m.month)) marks.set(m.month, m)
    }
    for (const [month, m] of marks) if (!m.paid_at) marks.delete(month)

    const keys = new Set([...mine.map((l) => l.month).filter((m) => m !== 'unknown'), ...marks.keys()])
    const months = [...keys]
      .sort((a, b) => b.localeCompare(a))
      .map((month): ReferrerMonthSummary => {
        const own = mine.filter((l) => l.month === month)
        const total = own.reduce((s, l) => s + l.earned_cents, 0)
        const mark = marks.get(month)
        const paidCents = mark?.amount_cents ?? 0
        const most = total + own.reduce((s, l) => s + (l.up_to_cents ?? 0), 0)
        const mostOwed = Math.max(0, most - paidCents)
        const bounded = own.every((l) => l.final || l.up_to_cents != null)
        return {
          month,
          label: referralMonthLabel(month),
          lines: own,
          month_cents: total,
          most_cents: most,
          not_final: own.filter((l) => !l.final).length,
          paid: Boolean(mark),
          paid_at: mark?.paid_at ?? null,
          paid_cents: paidCents,
          owed_cents: Math.max(0, total - paidCents),
          most_owed_cents: mostOwed,
          settled: Boolean(mark) && mostOwed === 0 && bounded,
          paid_amount_changed: Boolean(mark) && paidCents !== total,
        }
      })

    const settled = new Set(months.filter((m) => m.settled).map((m) => m.month))
    out.push({
      referrer_key: key,
      referrer_id: person?.id ?? '',
      name: person?.name ?? name,
      terms: person ? referrerTerms(person) : 'Not in the referrer list',
      active: person?.active ?? false,
      in_list: Boolean(person),
      months,
      owed_cents: months.reduce((s, m) => s + m.owed_cents, 0),
      most_owed_cents: months.reduce((s, m) => s + m.most_owed_cents, 0),
      not_final: mine.filter((l) => !l.final && !settled.has(l.month)),
    })
  }
  return out.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1
    return a.name.localeCompare(b.name)
  })
}

/* ------------------------------------------------------------------ */
/* One month, everyone                                                 */
/* ------------------------------------------------------------------ */

export type ReferrerMonth = ReferrerMonthSummary & {
  referrer_key: string
  referrer_id: string
  name: string
  terms: string
  active: boolean
  in_list: boolean
  year_to_date_cents: number
  most_year_to_date_cents: number
  /** Still to pay across every month, not only this one. */
  owed_all_cents: number
  most_owed_all_cents: number
}

export type ReferralMonthView = {
  /** YYYY-MM */
  month: string
  label: string
  referrers: ReferrerMonth[]
  month_cents: number
  most_cents: number
  year_to_date_cents: number
  most_year_to_date_cents: number
}

/**
 * One month for every referrer: the month's total and the year to date
 * (January through this month). Everyone in the list appears, so a quiet month
 * shows as $0.00; a name off the list appears only with trips this year.
 */
export function referralMonthView(
  statements: readonly ReferrerStatement[],
  month: string,
): ReferralMonthView {
  const year = month.slice(0, 4)
  const referrers: ReferrerMonth[] = []
  for (const s of statements) {
    const soFar = s.months.filter((m) => m.month.slice(0, 4) === year && m.month <= month)
    if (!s.in_list && !soFar.length && !s.owed_cents) continue
    const own = s.months.find((m) => m.month === month)
    referrers.push({
      ...(own ?? {
        month,
        label: referralMonthLabel(month),
        lines: [],
        month_cents: 0,
        most_cents: 0,
        not_final: 0,
        paid: false,
        paid_at: null,
        paid_cents: 0,
        owed_cents: 0,
        most_owed_cents: 0,
        settled: false,
        paid_amount_changed: false,
      }),
      // Oldest first inside a month, the way a statement reads.
      lines: own ? [...own.lines].reverse() : [],
      referrer_key: s.referrer_key,
      referrer_id: s.referrer_id,
      name: s.name,
      terms: s.terms,
      active: s.active,
      in_list: s.in_list,
      year_to_date_cents: soFar.reduce((sum, m) => sum + m.month_cents, 0),
      most_year_to_date_cents: soFar.reduce((sum, m) => sum + m.most_cents, 0),
      owed_all_cents: s.owed_cents,
      most_owed_all_cents: s.most_owed_cents,
    })
  }
  return {
    month,
    label: referralMonthLabel(month),
    referrers,
    month_cents: referrers.reduce((s, r) => s + r.month_cents, 0),
    most_cents: referrers.reduce((s, r) => s + r.most_cents, 0),
    year_to_date_cents: referrers.reduce((s, r) => s + r.year_to_date_cents, 0),
    most_year_to_date_cents: referrers.reduce((s, r) => s + r.most_year_to_date_cents, 0),
  }
}

export function buildReferralMonth(opts: ReferralInput & { /** YYYY-MM */ month: string }): ReferralMonthView {
  return referralMonthView(buildReferrerStatements(opts), opts.month)
}

function csvCell(value: string): string {
  const safe = /^[=+\-@]/.test(value) && !/^-?\d+(\.\d+)?$/.test(value) ? `'${value}` : value
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

function centsPlain(cents: number | null): string {
  return cents == null ? '' : (cents / 100).toFixed(2)
}

export const REFERRAL_CSV_HEADERS: readonly string[] = [
  'Referrer',
  'Terms',
  'Month',
  'Trip',
  'Trip date',
  'Client',
  'From',
  'To',
  'Client price (USD)',
  'Tax (USD)',
  'Operator cost (USD)',
  'Investor fee (USD)',
  'Card fees (USD)',
  'Take-home (USD)',
  'Terms used',
  'Earned (USD)',
  'Note',
  'Marked paid',
]

/**
 * The month as a spreadsheet: one line per trip, then each referrer's month
 * total and year to date. A trip that is not final has a blank where the
 * amount goes, with the reason beside it. Banking details are never in it.
 */
export function referralMonthCsv(view: ReferralMonthView): string {
  const lines = [REFERRAL_CSV_HEADERS.map(csvCell).join(',')]
  const push = (cells: string[]) => lines.push(cells.map(csvCell).join(','))
  const total = (name: string, terms: string, label: string, cents: number, paid: string) =>
    push([name, terms, view.label, label, ...Array<string>(11).fill(''), centsPlain(cents), '', paid])
  for (const r of view.referrers) {
    // A switched-off referrer with nothing this month or this year is left out.
    if (!r.active && !r.lines.length && !r.year_to_date_cents && !r.paid) continue
    const paid = r.paid ? `Paid ${(r.paid_at ?? '').slice(0, 10)}`.trim() : 'Not paid'
    for (const l of r.lines) {
      push([
        r.name,
        r.terms,
        view.label,
        l.trip,
        l.trip_date,
        l.client,
        l.from,
        l.to,
        centsPlain(l.client_price_cents),
        centsPlain(l.tax_cents),
        centsPlain(l.operator_cost_cents),
        centsPlain(l.investor_fee_cents),
        centsPlain(l.card_fee_cents),
        centsPlain(l.take_home_cents),
        l.terms,
        l.final ? centsPlain(l.earned_cents) : '',
        l.note,
        l.final ? paid : '',
      ])
    }
    total(r.name, r.terms, 'Month total', r.month_cents, paid)
    total(r.name, r.terms, 'Year to date', r.year_to_date_cents, '')
  }
  total('All referrers', '', 'Month total', view.month_cents, '')
  total('All referrers', '', 'Year to date', view.year_to_date_cents, '')
  return lines.join('\r\n') + '\r\n'
}
