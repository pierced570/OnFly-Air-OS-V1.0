/**
 * Read an operator invoice's fields from plain text — the email body, the
 * subject line, the file name, or text pulled out of a PDF.
 *
 * Best effort only. Anything it finds is shown to a person as a starting
 * point; anything it misses is typed once. It never invents a value.
 */

import { parseCents, type Cents } from './money'
import { normalizePo } from './poKey'
import type { ParsedOperatorInvoice } from './intake'
import { normalizePartyName, type IsoDate } from './types'

export type InvoiceTextHints = {
  file_name?: string | null
  email_subject?: string | null
  email_from?: string | null
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function validDate(y: number, m: number, d: number): IsoDate | null {
  if (y < 100) y += 2000
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null
  const probe = new Date(Date.UTC(y, m - 1, d))
  if (probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return null
  return `${y}-${pad(m)}-${pad(d)}`
}

/** "2027-01-05", "1/5/2027", "01-05-27", "Jan 5, 2027", "5 January 2027". */
export function parseLooseDate(text: string | null | undefined): IsoDate | null {
  const s = String(text ?? '').trim()
  if (!s) return null
  let m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s)
  if (m) return validDate(Number(m[1]), Number(m[2]), Number(m[3]))
  // US order: month / day / year.
  m = /(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})/.exec(s)
  if (m) return validDate(Number(m[3]), Number(m[1]), Number(m[2]))
  m = /([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/.exec(s)
  if (m) {
    const month = MONTHS[m[1]!.slice(0, 3).toLowerCase()]
    if (month) return validDate(Number(m[3]), month, Number(m[2]))
  }
  m = /(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})/.exec(s)
  if (m) {
    const month = MONTHS[m[2]!.slice(0, 3).toLowerCase()]
    if (month) return validDate(Number(m[3]), month, Number(m[1]))
  }
  return null
}

const MONEY = String.raw`\$?\s*(\(?-?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?\)?|\(?-?\d+(?:\.\d{1,2})?\)?)`

function findAmount(text: string): Cents | null {
  // Strongest label first; within a label the last mention wins (totals sit
  // at the bottom of an invoice).
  const labels = [
    String.raw`(?:balance|amount|total)\s+due`,
    String.raw`(?:invoice|grand)\s+total`,
    String.raw`total\s+(?:amount|charges?|cost)`,
    String.raw`\btotal\b`,
    String.raw`\bamount\b`,
  ]
  for (const label of labels) {
    const re = new RegExp(`${label}[^\\n\\d$]{0,24}${MONEY}`, 'gi')
    let last: string | null = null
    for (const m of text.matchAll(re)) last = m[1] ?? null
    const cents = last ? parseCents(last) : null
    if (cents != null && cents > 0) return cents
  }
  return null
}

function findPo(text: string): string | null {
  // The number must sit on the same line as the label and contain a digit.
  const re =
    /\b(?:P\.?[ \t]?O\.?|purchase[ \t]+order)(?:[ \t]*(?:number|num|no)\b)?[ \t:#.]*((?=[A-Za-z0-9-]*\d)[A-Za-z0-9][A-Za-z0-9-]{1,20})/gi
  for (const m of text.matchAll(re)) {
    const candidate = m[1]!
    if (normalizePo(candidate).key) return candidate
  }
  return null
}

function findInvoiceNumber(text: string): string | null {
  // "Invoice 1001", "Invoice Number: A-1001", "Inv. No. 55", "inv#55", and
  // the file-name form "invoice-1001". The word must end where it seems to:
  // "inv" inside "invoice" is not a label.
  const re =
    /\b(?:(?:invoice|inv)(?![A-Za-z])(?:\.?[ \t]*(?:number|num|no)\b)?[ \t:#.]*((?=[A-Za-z0-9-]*\d)[A-Za-z0-9][A-Za-z0-9-]{0,20})|invoice[-_]+(\d[A-Za-z0-9-]{0,20}))/gi
  for (const m of text.matchAll(re)) {
    const candidate = (m[1] ?? m[2])!
    // "Invoice 6/12/2030" — a date, not a number.
    const after = text.slice(m.index + m[0].length)
    if (/^\d{1,2}$/.test(candidate) && /^[/.]\d/.test(after)) continue
    return candidate
  }
  return null
}

function findTail(text: string): string | null {
  const m = /\bN[1-9][0-9]{0,4}[A-HJ-NP-Z]{0,2}\b/.exec(text.toUpperCase())
  if (!m) return null
  // A bare "N1" style match is more likely a list marker than a tail.
  return m[0].length >= 4 ? m[0] : null
}

function findDueDate(text: string): IsoDate | null {
  const re = /\b(?:due\s*(?:date|on|by)?|payment\s+due)\s*[:-]?\s*([^\n]{0,24})/gi
  for (const m of text.matchAll(re)) {
    const date = parseLooseDate(m[1])
    if (date) return date
  }
  return null
}

/** "Acme Air Charter <billing@example.com>" → "Acme Air Charter". */
function senderName(from: string | null | undefined): string | null {
  const s = String(from ?? '').trim()
  if (!s) return null
  const named = /^"?([^"<]+?)"?\s*</.exec(s)
  const name = named?.[1]?.trim()
  if (name && !name.includes('@')) return name
  return null
}

/**
 * Pull whatever invoice fields can be read out of text. Fields that cannot
 * be read come back null.
 */
export function readInvoiceText(
  body: string | null | undefined,
  hints: InvoiceTextHints = {},
): ParsedOperatorInvoice {
  const subject = hints.email_subject ?? ''
  const fileName = (hints.file_name ?? '').replace(/[_]+/g, ' ')
  const main = String(body ?? '')
  // Subject and file name first: people put the PO and invoice number there.
  const all = [subject, fileName, main].filter(Boolean).join('\n')
  return {
    operator_name: senderName(hints.email_from),
    po_text: findPo(all),
    tail: findTail(all),
    invoice_number: findInvoiceNumber(all),
    amount_cents: findAmount(main) ?? findAmount(subject),
    due_date: findDueDate(main),
  }
}

/**
 * Find which known operator a piece of text names. Only names we already
 * have on a trip are considered, so this recognises a sender — it never
 * invents one. The longest name that appears wins.
 */
export function findKnownParty(
  body: string | null | undefined,
  names: Iterable<string>,
): string | null {
  const haystack = ` ${normalizePartyName(body)} `
  if (haystack.trim().length < 4) return null
  let best: string | null = null
  let bestLength = 0
  for (const name of names) {
    const needle = normalizePartyName(name)
    if (needle.length < 4 || needle.length <= bestLength) continue
    if (haystack.includes(` ${needle} `)) {
      best = name
      bestLength = needle.length
    }
  }
  return best
}

/** Keep fields already known; fill only the blanks from `extra`. */
export function fillParsedBlanks(
  known: ParsedOperatorInvoice,
  extra: ParsedOperatorInvoice,
): ParsedOperatorInvoice {
  return {
    operator_name: known.operator_name ?? extra.operator_name,
    po_text: known.po_text ?? extra.po_text,
    tail: known.tail ?? extra.tail,
    invoice_number: known.invoice_number ?? extra.invoice_number,
    amount_cents: known.amount_cents ?? extra.amount_cents,
    due_date: known.due_date ?? extra.due_date,
  }
}

/** How many of the six fields were read. */
export function parsedFieldCount(p: ParsedOperatorInvoice): number {
  return [
    p.operator_name,
    p.po_text,
    p.tail,
    p.invoice_number,
    p.amount_cents,
    p.due_date,
  ].filter((v) => v != null && v !== '').length
}
