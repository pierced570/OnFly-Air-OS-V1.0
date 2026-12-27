/**
 * The assistant read of an operator invoice: which files can be sent to be
 * read, when to send the file itself instead of its text, and how a reply is
 * checked before any of it reaches the inbox.
 *
 * Pure. A reply is treated like any other outside input: each field is
 * checked on its own, and a value that does not look right is left blank for
 * a person to type. Nothing here fills a gap with a guess.
 */

import { EMPTY_PARSED_INVOICE, type ParsedOperatorInvoice } from './intake'
import { parseLooseDate } from './invoiceText'
import type { Cents } from './money'
import { normalizePo } from './poKey'

export type InvoiceFileKind = 'image' | 'pdf'

export type InvoiceFileType = {
  kind: InvoiceFileKind
  /** The type sent along with the file, such as "image/jpeg". */
  content_type: string
}

/** The largest file that is sent to be read. */
export const INVOICE_FILE_MAX_BYTES = 8 * 1024 * 1024

/**
 * Pictures have a tighter limit. The reading service takes a picture of at
 * most 10 MB once it is encoded for sending, and encoding adds a third, so
 * the file itself has to stay under 7.5 MB. 7 MB leaves a margin.
 */
export const INVOICE_IMAGE_MAX_BYTES = 7 * 1024 * 1024

/** A PDF with less text than this is a scan: send the pages, not the text. */
export const INVOICE_SCAN_TEXT_CHARS = 40

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])

const TYPE_ALIASES: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'application/x-pdf': 'application/pdf',
}

const TYPE_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
}

/** Types that say nothing about the file, so its name decides. */
const UNSPECIFIC_TYPES = new Set(['', 'application/octet-stream', 'binary/octet-stream'])

/**
 * What kind of file this is, when it is a kind that can be read: a PDF, or a
 * JPEG, PNG, WebP or GIF picture. Anything else (a HEIC photo, a Word file)
 * gives null. The stated type wins; the file name is only used when the type
 * is missing or says nothing.
 */
export function invoiceFileType(
  mimeType: string | null | undefined,
  fileName: string | null | undefined,
): InvoiceFileType | null {
  const stated = String(mimeType ?? '').split(';')[0]!.trim().toLowerCase()
  let type = TYPE_ALIASES[stated] ?? stated
  if (UNSPECIFIC_TYPES.has(type)) {
    const extension = /\.([A-Za-z0-9]+)$/.exec(String(fileName ?? '').trim())?.[1]
    type = TYPE_BY_EXTENSION[extension?.toLowerCase() ?? ''] ?? ''
  }
  if (type === 'application/pdf') return { kind: 'pdf', content_type: type }
  if (IMAGE_TYPES.has(type)) return { kind: 'image', content_type: type }
  return null
}

/** The largest file of this kind that is sent to be read. */
export function invoiceFileMaxBytes(kind: InvoiceFileKind): number {
  return kind === 'image'
    ? Math.min(INVOICE_IMAGE_MAX_BYTES, INVOICE_FILE_MAX_BYTES)
    : INVOICE_FILE_MAX_BYTES
}

/**
 * How an invoice file gets read:
 *   file   send the file itself: a picture, or a PDF with next to no text
 *   text   send the text pulled out of the file
 *   local  nothing to send; only the file name is left to read
 */
export type InvoiceReadRoute = 'file' | 'text' | 'local'

export function invoiceReadRoute(input: {
  type: InvoiceFileType | null
  size_bytes: number
  /** Text already pulled out of the file, if any. */
  text: string | null | undefined
}): InvoiceReadRoute {
  const text = String(input.text ?? '').trim()
  const { type, size_bytes } = input
  if (type && (type.kind === 'image' || text.length < INVOICE_SCAN_TEXT_CHARS)) {
    if (size_bytes > 0 && size_bytes <= invoiceFileMaxBytes(type.kind)) return 'file'
  }
  return text ? 'text' : 'local'
}

/** Words that stand in for "nothing printed". */
const NOTHING =
  /^(?:null|none|nil|n\/?a|unknown|not (?:printed|shown|stated|provided|found|available|legible)|-+|\?+)$/i

function printed(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const s = String(value).replace(/\s+/g, ' ').trim()
  if (!s || s.length > maxLength || NOTHING.test(s)) return null
  return s
}

/** A PO has a digit in it and reads as a real PO, not a stand-in like "TBD". */
function printedPo(value: unknown): string | null {
  const po = printed(value, 40)
  if (!po || !/\d/.test(po)) return null
  return normalizePo(po).key ? po : null
}

/** US registrations: N, then up to five characters ending in at most two letters. */
const US_TAIL = /^N[1-9](?:[0-9]{0,4}|[0-9]{0,3}[A-HJ-NP-Z]|[0-9]{0,2}[A-HJ-NP-Z]{2})$/

function printedTail(value: unknown): string | null {
  const tail = (printed(value, 16) ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  return US_TAIL.test(tail) ? tail : null
}

/** Whole cents above zero. A fraction means dollars were sent: leave it blank. */
function printedCents(value: unknown): Cents | null {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d{1,13}$/.test(value.trim())
        ? Number(value.trim())
        : Number.NaN
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

/**
 * Check an assistant reply field by field and turn it into the six inbox
 * fields. Anything missing, oddly shaped or not believable comes back null.
 */
export function parsedFromAssistant(reply: unknown): ParsedOperatorInvoice {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) {
    return { ...EMPTY_PARSED_INVOICE }
  }
  const r = reply as Record<string, unknown>
  return {
    operator_name: printed(r.operator_name, 120),
    po_text: printedPo(r.po_text),
    tail: printedTail(r.tail),
    invoice_number: printed(r.invoice_number, 40),
    amount_cents: printedCents(r.amount_cents),
    due_date: parseLooseDate(printed(r.due_date, 40)),
  }
}
