/**
 * Read an uploaded operator invoice into the six fields the inbox needs.
 *
 * 1. If the LLM adapter offers `extractOperatorInvoice`, use it.
 * 2. Otherwise read the text out of the file and look for labelled fields.
 * 3. Whatever cannot be read stays blank and is typed once in the inbox.
 */

import { createLlmAdapter } from '@/adapters/llm'
import {
  EMPTY_PARSED_INVOICE,
  fillParsedBlanks,
  parseCents,
  parsedFieldCount,
  parseLooseDate,
  readInvoiceText,
  type InvoiceTextHints,
  type ParsedOperatorInvoice,
} from '@/domain/ledger'
import { pdfText } from '@/lib/ledgerPdfText'

export type InvoiceRead = {
  parsed: ParsedOperatorInvoice
  /** How the fields were read. */
  how: 'assistant' | 'text' | 'none'
  text: string
}

type InvoiceExtractor = {
  extractOperatorInvoice: (text: string) => Promise<unknown>
}

function hasExtractor(adapter: unknown): adapter is InvoiceExtractor {
  return (
    typeof adapter === 'object' &&
    adapter !== null &&
    typeof (adapter as { extractOperatorInvoice?: unknown }).extractOperatorInvoice === 'function'
  )
}

function fromAssistant(raw: unknown): ParsedOperatorInvoice {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const text = (v: unknown) => {
    const s = v == null ? '' : String(v).trim()
    return s || null
  }
  return {
    operator_name: text(r.operator_name),
    po_text: text(r.po_text ?? r.po ?? r.po_number),
    tail: text(r.tail ?? r.tail_number),
    invoice_number: text(r.invoice_number),
    amount_cents:
      r.amount_cents != null && Number.isFinite(Number(r.amount_cents))
        ? Math.round(Number(r.amount_cents))
        : parseCents(r.amount as string | number | null | undefined),
    due_date: parseLooseDate(text(r.due_date)),
  }
}

/** The readable text of a file: PDFs and plain text. Pictures have none. */
export async function fileText(file: File): Promise<string> {
  const name = file.name.toLowerCase()
  const type = file.type.toLowerCase()
  if (type.startsWith('image/')) return ''
  if (type.startsWith('text/') || /\.(txt|csv|eml|html?)$/.test(name)) {
    return (await file.text()).slice(0, 200_000)
  }
  if (type === 'application/pdf' || name.endsWith('.pdf')) {
    return (await pdfText(await file.arrayBuffer())).slice(0, 200_000)
  }
  return ''
}

export async function readInvoiceFields(
  text: string,
  hints: InvoiceTextHints,
): Promise<{ parsed: ParsedOperatorInvoice; how: InvoiceRead['how'] }> {
  const local = readInvoiceText(text, hints)
  if (text.trim()) {
    try {
      const adapter: unknown = createLlmAdapter()
      if (hasExtractor(adapter)) {
        const viaAssistant = fromAssistant(await adapter.extractOperatorInvoice(text.slice(0, 20_000)))
        if (parsedFieldCount(viaAssistant) > 0) {
          return { parsed: fillParsedBlanks(viaAssistant, local), how: 'assistant' }
        }
      }
    } catch (e) {
      console.warn('[ledger] invoice extraction failed — using the text reader', e)
    }
  }
  return { parsed: local, how: parsedFieldCount(local) > 0 ? 'text' : 'none' }
}

/** Read an uploaded file. Never throws: an unreadable file gives blank fields. */
export async function readInvoiceFile(file: File): Promise<InvoiceRead> {
  let text = ''
  try {
    text = await fileText(file)
  } catch (e) {
    console.warn('[ledger] could not read the file', e)
  }
  try {
    const { parsed, how } = await readInvoiceFields(text, { file_name: file.name })
    return { parsed, how, text }
  } catch {
    return { parsed: { ...EMPTY_PARSED_INVOICE }, how: 'none', text }
  }
}
