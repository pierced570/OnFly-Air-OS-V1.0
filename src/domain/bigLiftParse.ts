/**
 * Big lift — the shape of the carrier pack and the readers for the free text
 * in the source file (phones with labels, lists of emails, "door 84 x 134 in").
 * Pure TypeScript, no imports, so the import script and the screens share it.
 *
 * Nothing here fills a gap: a number is only read when the file states it.
 */

export type BigLiftPhone = {
  /** As written in the file, e.g. "907-229-2231 (mobile)". */
  text: string
  /** The number without its label, e.g. "907-229-2231" or "800-368-5387 ext 11". */
  number: string
  /** The label in brackets, e.g. "mobile", "Orlando office". Empty when none. */
  label: string
  /** `tel:` link, or '' when the text does not hold a diallable number. */
  href: string
}

export type BigLiftLimits = {
  /** The aircraft the numbers are written against, when the file names one ("DC-9"). */
  appliesTo: string
  maxLoadLb: number | null
  /**
   * Door opening in inches. The file writes two numbers without saying which
   * is the width, so the larger is read as the width and `asWritten` is kept.
   */
  door: { widthIn: number; heightIn: number; asWritten: string } | null
  maxHeightIn: number | null
  /** A longest piece the carrier mentioned, in inches ("about 30 m long"). */
  maxLengthIn: number | null
  /** True when the file says "about". */
  lengthIsApprox: boolean
}

export type BigLiftCarrier = {
  /** Stable id made from the operator name, e.g. "lynden-air-cargo". */
  key: string
  /** As written in the file. */
  operator: string
  aircraft: string
  whoToCall: string
  /** Main phone first, second phone after. Empty when the file has none. */
  phones: BigLiftPhone[]
  emails: string[]
  /** Free text from the file: how many were seen flying in the last 30 days. */
  seenFlying30d: string
  /** `max_load_or_door` as written. */
  limitText: string
  /** The numbers found in `limitText`. Null when it holds none. */
  limits: BigLiftLimits | null
  lastResult: string
  /** As written, e.g. "Dec 2026". */
  lastContact: string
  contactSource: string
  /** True only when the file says the phone was confirmed. */
  phoneConfirmed: boolean
}

export type BigLiftPack = {
  version: 1
  /** File the pack was built from. */
  source: string
  carriers: BigLiftCarrier[]
}

const clean = (s: string | undefined | null) => String(s ?? '').replace(/\s+/g, ' ').trim()

/** "Kalitta Air (sister company of Kalitta Charters)" → "Kalitta Air". */
export function bigLiftShortName(operator: string): string {
  return clean(operator.replace(/\([^)]*\)/g, ' '))
}

/** "Lynden Air Cargo" → "lynden-air-cargo". */
export function bigLiftKey(operator: string): string {
  return bigLiftShortName(operator)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * Read one phone cell. Keeps a label in brackets and an extension; a number
 * that starts with "+" is dialled as written, a ten-digit number as US.
 */
export function parseBigLiftPhone(raw: string): BigLiftPhone | null {
  const text = clean(raw)
  if (!text) return null
  // A bracket with words in it is a label ("mobile"); "(907)" is part of the number.
  const label = clean(text.match(/\(([^)]*[A-Za-z][^)]*)\)/)?.[1])
  const number = clean(text.replace(/\([^)]*[A-Za-z][^)]*\)/g, ' '))
  const m = number.match(/^(.*?)(?:\s*(?:ext\.?|x)\s*(\d+))?$/i)
  const main = m?.[1] ?? number
  const ext = m?.[2] ?? ''
  const digits = main.replace(/\D/g, '')
  let e164 = ''
  if (main.trim().startsWith('+') && digits.length >= 8) e164 = `+${digits}`
  else if (digits.length === 10) e164 = `+1${digits}`
  else if (digits.length === 11 && digits.startsWith('1')) e164 = `+${digits}`
  return { text, number, label, href: e164 ? `tel:${e164}${ext ? `,${ext}` : ''}` : '' }
}

/** "a@x.com; b@y.com" → ["a@x.com", "b@y.com"]. Anything that is not an address is dropped. */
export function parseBigLiftEmails(raw: string): string[] {
  const out: string[] = []
  for (const part of String(raw ?? '').split(/[;,\s]+/)) {
    const e = part.trim()
    if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && !out.includes(e)) out.push(e)
  }
  return out
}

const INCHES_PER_METRE = 39.3701

/** Read the numbers out of a `max_load_or_door` cell. Null when it holds none. */
export function parseBigLiftLimits(raw: string): BigLiftLimits | null {
  const text = clean(raw)
  if (!text) return null
  const num = (s: string) => Number(s.replace(/,/g, ''))

  const load = text.match(/(\d[\d,]*)\s*lb\b/i)
  const door = text.match(/door\s+(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*in\b/i)
  const height = text.match(/max(?:imum)?\s+height\s+(\d+(?:\.\d+)?)\s*in\b/i)
  const long = text.match(/(about\s+)?(\d+(?:\.\d+)?)\s*m\s+long\b/i)
  if (!load && !door && !height && !long) return null

  const applies = text.match(/^([A-Za-z0-9][A-Za-z0-9-]*)\s*:/)
  const a = door ? Number(door[1]) : 0
  const b = door ? Number(door[2]) : 0
  return {
    appliesTo: applies?.[1] ?? '',
    maxLoadLb: load ? num(load[1]!) : null,
    door: door
      ? { widthIn: Math.max(a, b), heightIn: Math.min(a, b), asWritten: `${door[1]} x ${door[2]} in` }
      : null,
    maxHeightIn: height ? Number(height[1]) : null,
    maxLengthIn: long ? Math.round(Number(long[2]) * INCHES_PER_METRE) : null,
    lengthIsApprox: !!long?.[1],
  }
}

/** "Yes" / "Y" / "true" → true. Everything else, blank included, is not confirmed. */
export function parseBigLiftConfirmed(raw: string): boolean {
  return /^(yes|y|true|confirmed)$/i.test(clean(raw))
}

export const bigLiftClean = clean
