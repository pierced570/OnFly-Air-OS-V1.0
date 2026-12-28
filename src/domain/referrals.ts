/**
 * Referrers — people who send OnFly work and earn a share of it.
 * Pure TypeScript. No React, no storage, no network.
 *
 * What a referrer earns: their negotiated percentage of the margin (client
 * price minus operator cost) on each trip they brought that was booked. A trip
 * that was only quoted, or was lost, cancelled or deleted, earns nothing.
 *
 * Money is worked out in whole cents. A percentage of a margin rarely lands on
 * a whole cent, so it is rounded to the nearest cent and exactly half a cent
 * rounds up.
 *
 * A trip counts in the month it flies (the booked date when no flight date is
 * known), so a whole calendar month is one tab.
 */

export type ReferralShareMode = 'flat' | 'percent_margin'

export type ReferralPerson = {
  id: string
  name: string
  email: string
  /** Phone number. */
  cell: string
  /**
   * percent_margin = a percentage of each trip's margin (how every referrer is
   * set up now). flat = a fixed dollar amount per trip, kept only so a
   * referrer saved that way before still adds up.
   */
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
 * Percentage: margin x percent, rounded to the nearest cent, half a cent
 * rounds up. A trip that lost money earns nothing (never a negative amount).
 * The percentage itself is read to two decimal places (7.25%).
 * Flat: the fixed amount, whatever the margin.
 */
export function referralEarnedCents(opts: {
  share_mode: ReferralShareMode
  share_value: number
  margin_cents: number
}): number {
  const value = Math.max(0, Number(opts.share_value) || 0)
  if (opts.share_mode === 'flat') return Math.round(value * 100)
  const margin = Math.max(0, Math.round(Number(opts.margin_cents) || 0))
  if (!margin || !value) return 0
  // Hundredths of a percent, so the sum stays in whole numbers.
  const hundredths = Math.round(value * 100)
  return Math.floor((margin * hundredths + 5000) / 10000)
}

/** Dollar share for a trip from the referrer's terms and the trip margin. */
export function computeReferralShareAmount(opts: {
  share_mode: ReferralShareMode
  share_value: number
  margin: number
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
      margin_cents: toCents(opts.margin),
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

export function shareTermsLabel(
  mode: ReferralShareMode,
  value: number,
): string {
  if (mode === 'percent_margin') return `${value}% of the margin`
  return `${usdPlain(value)} flat per trip`
}

function usdPlain(n: number): string {
  return n.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}


/* ------------------------------------------------------------------ */
/* The monthly view                                                    */
/* ------------------------------------------------------------------ */

/** The terms in plain words, as shown on screen. */
export function referrerTerms(person: Pick<ReferralPerson, 'share_mode' | 'share_value'>): string {
  if (person.share_mode === 'flat') {
    return `${usdPlain(person.share_value)} flat per trip they brought (older setting)`
  }
  return `${percentText(person.share_value)} of the margin on each trip they brought`
}

/** "8%" / "7.5%" — no trailing zeros. */
export function percentText(value: number): string {
  const n = Math.round((Number(value) || 0) * 100) / 100
  return `${n}%`
}

/** The parts of an All Time Info row the monthly view reads. */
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
  margin: number | null
  referral: string
  referral_id: string
  /** The percentage agreed when the trip was booked, when it was saved. */
  referral_percent: number | null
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

export type ReferrerMonthLine = {
  trip_id: string
  trip: string
  trip_date: string
  client: string
  from: string
  to: string
  client_price_cents: number | null
  operator_cost_cents: number | null
  margin_cents: number | null
  /** The terms used for this trip, e.g. "8%". */
  terms: string
  earned_cents: number
  /** Why a line earned nothing when you might expect it to. */
  note: string
}

export type ReferrerMonth = {
  referrer_key: string
  /** '' when the name on the trip is not in the referrer list. */
  referrer_id: string
  name: string
  terms: string
  active: boolean
  in_list: boolean
  lines: ReferrerMonthLine[]
  month_cents: number
  year_to_date_cents: number
  paid: boolean
  paid_at: string | null
  /** The month came to something different when it was marked paid. */
  paid_amount_changed: boolean
}

export type ReferralMonthView = {
  /** YYYY-MM */
  month: string
  label: string
  referrers: ReferrerMonth[]
  month_cents: number
  year_to_date_cents: number
}

/** Only a trip that was booked earns a referral: booked, flown or delivered. */
export function referralCounts(outcome: string): boolean {
  return outcome === 'booked' || outcome === 'flown' || outcome === 'delivered'
}

export function referrerKey(id: string | null | undefined, name: string): string {
  const key = (id ?? '').trim()
  return key || name.trim().toLowerCase()
}

function lineFor(row: ReferralTripRow, person: ReferralPerson | null): ReferrerMonthLine {
  const marginKnown = row.margin != null
  const marginCents = marginKnown ? toCents(row.margin) : null
  const saved = row.referral_percent
  let mode: ReferralShareMode = 'percent_margin'
  let value = 0
  let terms = ''
  if (saved != null && Number.isFinite(saved)) {
    value = saved
    terms = percentText(saved)
  } else if (person) {
    mode = person.share_mode
    value = person.share_value
    terms = mode === 'flat' ? `${usdPlain(value)} flat` : percentText(value)
  }
  const earned = terms
    ? referralEarnedCents({ share_mode: mode, share_value: value, margin_cents: marginCents ?? 0 })
    : 0
  let note = ''
  if (!terms) note = 'No percentage on file'
  else if (mode === 'percent_margin' && !marginKnown) note = 'Price or cost not recorded yet'
  else if (mode === 'percent_margin' && (marginCents ?? 0) <= 0) note = 'No margin on this trip'
  return {
    trip_id: row.trip_id,
    trip: row.trip,
    trip_date: row.trip_date,
    client: row.client,
    from: row.from,
    to: row.to,
    client_price_cents: row.client_price != null ? toCents(row.client_price) : null,
    operator_cost_cents: row.operator_cost != null ? toCents(row.operator_cost) : null,
    margin_cents: marginCents,
    terms,
    earned_cents: earned,
    note,
  }
}

/**
 * One month for every referrer: the trips they brought, what each earned
 * them, the month total and the year to date (January through this month).
 * Every referrer in the list appears, so a quiet month shows as $0.00.
 */
export function buildReferralMonth(opts: {
  people: readonly ReferralPerson[]
  rows: readonly ReferralTripRow[]
  /** YYYY-MM */
  month: string
  paid: readonly ReferralPaidMark[]
}): ReferralMonthView {
  const byId = new Map(opts.people.map((p) => [p.id, p]))
  const byName = new Map(opts.people.map((p) => [p.name.trim().toLowerCase(), p]))
  const year = opts.month.slice(0, 4)

  const groups = new Map<string, ReferrerMonth>()
  const ensure = (key: string, person: ReferralPerson | null, name: string): ReferrerMonth => {
    let g = groups.get(key)
    if (!g) {
      g = {
        referrer_key: key,
        referrer_id: person?.id ?? '',
        name: person?.name ?? name,
        terms: person ? referrerTerms(person) : 'Not in the referrer list',
        active: person?.active ?? false,
        in_list: Boolean(person),
        lines: [],
        month_cents: 0,
        year_to_date_cents: 0,
        paid: false,
        paid_at: null,
        paid_amount_changed: false,
      }
      groups.set(key, g)
    }
    return g
  }

  for (const p of opts.people) ensure(referrerKey(p.id, p.name), p, p.name)

  for (const row of opts.rows) {
    const name = row.referral.trim()
    if (!name && !row.referral_id) continue
    if (!referralCounts(row.outcome)) continue
    const rowMonth = referralFlightMonthKey(row.trip_date)
    if (rowMonth.slice(0, 4) !== year || rowMonth > opts.month) continue
    const person =
      (row.referral_id ? byId.get(row.referral_id) : undefined) ??
      byName.get(name.toLowerCase()) ??
      null
    const group = ensure(person ? referrerKey(person.id, person.name) : referrerKey('', name), person, name)
    const line = lineFor(row, person)
    group.year_to_date_cents += line.earned_cents
    if (rowMonth === opts.month) {
      group.lines.push(line)
      group.month_cents += line.earned_cents
    }
  }

  for (const g of groups.values()) {
    g.lines.sort((a, b) => a.trip_date.localeCompare(b.trip_date) || a.trip.localeCompare(b.trip))
    const mark = opts.paid.find(
      (m) => m.month === opts.month && m.referrer_key === g.referrer_key && m.paid_at,
    )
    if (mark) {
      g.paid = true
      g.paid_at = mark.paid_at
      g.paid_amount_changed = mark.amount_cents !== g.month_cents
    }
  }

  const referrers = [...groups.values()].sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1
    return a.name.localeCompare(b.name)
  })

  return {
    month: opts.month,
    label: referralMonthLabel(opts.month),
    referrers,
    month_cents: referrers.reduce((s, r) => s + r.month_cents, 0),
    year_to_date_cents: referrers.reduce((s, r) => s + r.year_to_date_cents, 0),
  }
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
  'Operator cost (USD)',
  'Margin (USD)',
  'Percentage used',
  'Earned (USD)',
  'Note',
  'Marked paid',
]

/** The month as a spreadsheet: one line per trip, then each referrer's month total and year to date. */
export function referralMonthCsv(view: ReferralMonthView): string {
  const lines = [REFERRAL_CSV_HEADERS.map(csvCell).join(',')]
  const push = (cells: string[]) => lines.push(cells.map(csvCell).join(','))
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
        centsPlain(l.operator_cost_cents),
        centsPlain(l.margin_cents),
        l.terms,
        centsPlain(l.earned_cents),
        l.note,
        paid,
      ])
    }
    push([r.name, r.terms, view.label, 'Month total', '', '', '', '', '', '', '', '', centsPlain(r.month_cents), '', paid])
    push([r.name, r.terms, view.label, 'Year to date', '', '', '', '', '', '', '', '', centsPlain(r.year_to_date_cents), '', ''])
  }
  push(['All referrers', '', view.label, 'Month total', '', '', '', '', '', '', '', '', centsPlain(view.month_cents), '', ''])
  push(['All referrers', '', view.label, 'Year to date', '', '', '', '', '', '', '', '', centsPlain(view.year_to_date_cents), '', ''])
  return lines.join('\r\n') + '\r\n'
}
