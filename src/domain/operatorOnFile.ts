/**
 * What the office holds on an operator beyond who to call: insurance,
 * addresses, billing, FAA office, best use and fleet size.
 *
 * Staff pages only. Operator names and these fields never reach a client.
 * Pure TypeScript.
 */

export type OperatorOnFile = {
  /** Insurance cover in whole US cents. */
  insurance_amount_cents?: number | null
  insurance_notes?: string | null
  verified_address?: string | null
  billing_address?: string | null
  billing_email?: string | null
  website?: string | null
  faa_office?: string | null
  best_use?: string | null
  /** How many aircraft the operator says it flies. */
  fleet_size?: number | null
}

export type OperatorOnFileKey = keyof OperatorOnFile

/** How a field is typed and shown. */
export type OperatorOnFileKind = 'money' | 'count' | 'line' | 'lines' | 'email' | 'web'

export type OperatorOnFileField = {
  key: OperatorOnFileKey
  label: string
  kind: OperatorOnFileKind
  placeholder: string
}

/** The fields in the order staff read them. Also the columns of database update 0056. */
export const OPERATOR_ON_FILE_FIELDS: readonly OperatorOnFileField[] = [
  { key: 'insurance_amount_cents', label: 'Insured up to', kind: 'money', placeholder: '1,000,000' },
  { key: 'fleet_size', label: 'Fleet size', kind: 'count', placeholder: 'How many aircraft they fly' },
  { key: 'insurance_notes', label: 'Insurance notes', kind: 'lines', placeholder: 'Insurer, limits, expiry, who is named' },
  { key: 'best_use', label: 'Best use', kind: 'lines', placeholder: 'What we call them for' },
  { key: 'verified_address', label: 'Verified address', kind: 'lines', placeholder: 'Street, city, state, ZIP' },
  { key: 'billing_address', label: 'Billing address', kind: 'lines', placeholder: 'Where their bills are addressed' },
  { key: 'billing_email', label: 'Billing email', kind: 'email', placeholder: 'accounts@operator.com' },
  { key: 'website', label: 'Website', kind: 'web', placeholder: 'operator.com' },
  { key: 'faa_office', label: 'FAA office', kind: 'line', placeholder: 'District office that holds their certificate' },
]

/** The column names, for asking the database for them. */
export const OPERATOR_ON_FILE_COLUMNS: readonly OperatorOnFileKey[] = OPERATOR_ON_FILE_FIELDS.map((f) => f.key)

/** A typed value read off the form: a value, null for "cleared", or undefined for "cannot read that". */
export type TypedValue<T> = T | null | undefined

/**
 * Dollars as typed ("$1,000,000", "2500000.50") to whole cents. Blank or
 * zero clears the field. Anything that is not a plain dollar amount is
 * undefined, so the form can say so instead of saving a guess.
 */
export function centsFromDollarsText(raw: string): TypedValue<number> {
  const text = raw.trim()
  if (!text) return null
  const m = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(text)
  if (!m) return undefined
  const dollars = Number(m[1]!.replace(/,/g, ''))
  const cents = Number((m[2] ?? '').padEnd(2, '0') || '0')
  const total = dollars * 100 + cents
  if (!Number.isSafeInteger(total)) return undefined
  return total > 0 ? total : null
}

/** Whole cents as dollars for the form: "1,000,000", with cents only when there are some. */
export function dollarsTextFromCents(cents: number | null | undefined): string {
  if (cents == null || !Number.isFinite(cents) || cents <= 0) return ''
  const whole = Math.floor(cents / 100)
  const rest = Math.round(cents - whole * 100)
  const text = whole.toLocaleString('en-US')
  return rest ? `${text}.${String(rest).padStart(2, '0')}` : text
}

/** Whole cents as a dollar figure to read: "$1,000,000". Empty when there is none. */
export function formatInsuranceCents(cents: number | null | undefined): string {
  const text = dollarsTextFromCents(cents)
  return text ? `$${text}` : ''
}

/** A count of aircraft as typed. Blank or zero clears it; anything but a whole number is undefined. */
export function fleetSizeFromText(raw: string): TypedValue<number> {
  const text = raw.trim().replace(/,/g, '')
  if (!text) return null
  if (!/^\d{1,5}$/.test(text)) return undefined
  const n = Number(text)
  return n > 0 ? n : null
}

/**
 * A safe link for a website as typed. Only http and https are linked, so a
 * pasted "javascript:" never becomes something to click.
 */
export function websiteHref(raw: string | null | undefined): string | null {
  const text = (raw ?? '').trim()
  if (!text || /\s/.test(text)) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (!url.hostname.includes('.')) return null
  return url.toString()
}

/** The stored value of a field as the text the form shows. */
export function onFileText(op: OperatorOnFile, field: OperatorOnFileField): string {
  const value = op[field.key]
  if (value == null) return ''
  if (field.kind === 'money') return dollarsTextFromCents(Number(value))
  return String(value)
}

/**
 * What was typed into a field, ready to store: text is trimmed, blank is
 * null, and money and counts are read as numbers (undefined when unreadable).
 */
export function onFileValueFromText(field: OperatorOnFileField, raw: string): TypedValue<string | number> {
  if (field.kind === 'money') return centsFromDollarsText(raw)
  if (field.kind === 'count') return fleetSizeFromText(raw)
  return raw.trim() || null
}

/** What to tell staff when a field cannot be read. */
export function onFileProblem(field: OperatorOnFileField): string {
  if (field.kind === 'money') return 'Type a dollar amount, like 1,000,000.'
  if (field.kind === 'count') return 'Type a whole number, like 12.'
  return 'That cannot be saved as typed.'
}

/** True when anything at all is held on the operator. */
export function hasOperatorOnFile(op: OperatorOnFile): boolean {
  return OPERATOR_ON_FILE_FIELDS.some((f) => onFileText(op, f) !== '')
}

/** One short line for the closed card: what is held, at a glance. */
export function operatorOnFileSummary(op: OperatorOnFile): string {
  const parts: string[] = []
  const insured = formatInsuranceCents(op.insurance_amount_cents)
  if (insured) parts.push(`Insured to ${insured}`)
  if (op.fleet_size != null && op.fleet_size > 0) parts.push(`${op.fleet_size} aircraft`)
  const rest = OPERATOR_ON_FILE_FIELDS.filter(
    (f) => f.kind !== 'money' && f.kind !== 'count' && onFileText(op, f) !== '',
  ).length
  if (rest) parts.push(`${rest} more ${rest === 1 ? 'detail' : 'details'}`)
  return parts.join(' · ')
}

type Searchable = OperatorOnFile & { name: string; base_icao?: string | null }

/**
 * Operators that match what was typed, by name. Every word typed must be
 * found somewhere in the operator's name, base or anything held on it.
 */
export function searchOperatorRecords<T extends Searchable>(operators: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const sorted = [...operators].sort((a, b) => a.name.localeCompare(b.name))
  if (!words.length) return sorted
  return sorted.filter((op) => {
    const hay = [op.name, op.base_icao ?? '', ...OPERATOR_ON_FILE_FIELDS.map((f) => onFileText(op, f))]
      .join(' ')
      .toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}
