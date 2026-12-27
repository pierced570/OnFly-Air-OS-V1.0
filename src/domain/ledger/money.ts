/**
 * Money for the trip ledger — integer cents only.
 *
 * Every amount in the ledger is a whole number of cents so that totals,
 * fees and comparisons with QuickBooks never drift by a float rounding.
 */

/** A whole number of cents. Never a fraction, never dollars. */
export type Cents = number

/** Basis points: 100 bps = 1%. */
export type Bps = number

/**
 * Dollars (number or text such as "$1,234.50") → integer cents.
 * Anything unreadable is 0 — callers that must tell "blank" from "zero"
 * use `parseCents`.
 */
export function toCents(amount: number | string | null | undefined): Cents {
  return parseCents(amount) ?? 0
}

/** Like `toCents`, but null when nothing readable was given. */
export function parseCents(
  amount: number | string | null | undefined,
): Cents | null {
  if (amount == null) return null
  if (typeof amount === 'number') {
    if (!Number.isFinite(amount)) return null
    // Read the decimal digits as written (1.005 is 1.01, not 1.00).
    const asText = String(amount)
    if (/e/i.test(asText)) return Math.round(amount * 100)
    return parseCents(asText)
  }
  const raw = amount.trim()
  if (!raw) return null
  // Accounting negatives: (123.45) or -123.45 or 123.45-
  const negative =
    /^\(.*\)$/.test(raw) || raw.startsWith('-') || raw.endsWith('-')
  const cleaned = raw.replace(/[^0-9.]/g, '')
  if (!cleaned || !/[0-9]/.test(cleaned)) return null
  const firstDot = cleaned.indexOf('.')
  const whole = firstDot === -1 ? cleaned : cleaned.slice(0, firstDot)
  const frac =
    firstDot === -1 ? '' : cleaned.slice(firstDot + 1).replace(/\./g, '')
  const wholeCents = Number(whole || '0') * 100
  // Round half up on the third decimal, using digits rather than floats.
  const two = Number((frac + '00').slice(0, 2))
  const third = Number((frac + '000').slice(2, 3))
  const cents = wholeCents + two + (third >= 5 ? 1 : 0)
  if (!Number.isFinite(cents)) return null
  return negative ? -cents : cents
}

/** Integer cents → dollars, for handing to code that still speaks dollars. */
export function fromCents(cents: Cents): number {
  return Math.round(cents) / 100
}

/** "$1,234.50", "-$12.00". */
export function formatCents(cents: Cents | null | undefined): string {
  if (cents == null || !Number.isFinite(cents)) return '—'
  const whole = Math.round(cents)
  const abs = Math.abs(whole)
  const dollars = Math.floor(abs / 100)
  const rest = String(abs % 100).padStart(2, '0')
  const grouped = String(dollars).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${whole < 0 ? '-' : ''}$${grouped}.${rest}`
}

/** "$1,235" — whole dollars, for tight table cells. */
export function formatCentsShort(cents: Cents | null | undefined): string {
  if (cents == null || !Number.isFinite(cents)) return '—'
  const whole = Math.round(cents)
  // Half a dollar rounds away from zero, the same for money in and out.
  const dollars = Math.round(Math.abs(whole) / 100)
  const grouped = String(dollars).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${whole < 0 && dollars > 0 ? '-' : ''}$${grouped}`
}

export function sumCents(values: Array<Cents | null | undefined>): Cents {
  let total = 0
  for (const v of values) {
    if (v != null && Number.isFinite(v)) total += Math.round(v)
  }
  return total
}

/**
 * A share of an amount, in basis points, rounded half away from zero.
 * Integer arithmetic throughout: 967,593 cents at 100 bps is 9,676 cents.
 */
export function bpsOf(amount: Cents, bps: Bps): Cents {
  const a = Math.round(amount)
  const b = Math.round(bps)
  const product = Math.abs(a) * Math.abs(b)
  const rounded = Math.floor((product + 5_000) / 10_000)
  return (a < 0) !== (b < 0) ? -rounded : rounded
}

/** 1 → 100 bps, 2.5 → 250 bps. */
export function pctToBps(pct: number): Bps {
  return Math.round(pct * 100)
}

/** 100 bps → "1%", 250 → "2.5%". */
export function formatBps(bps: Bps): string {
  const pct = Math.round(bps) / 100
  return `${Number.isInteger(pct) ? pct : pct.toFixed(2).replace(/0+$/, '')}%`
}

/**
 * How far `actual` is from `expected`, in basis points of `expected`.
 * Null when there is nothing to compare against (expected is zero).
 */
export function varianceBps(actual: Cents, expected: Cents): Bps | null {
  if (!expected) return null
  const diff = Math.abs(Math.round(actual) - Math.round(expected))
  return Math.floor((diff * 10_000) / Math.abs(Math.round(expected)))
}
