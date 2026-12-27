/**
 * Read an uploaded operator invoice into the six fields the inbox needs.
 *
 * 1. A photo, or a PDF with next to no text in it (a scan), goes to the
 *    assistant as the file itself.
 * 2. A file with text in it goes to the assistant as text.
 * 3. The local reader (labelled fields in the text and the file name) fills
 *    whatever the assistant left blank, and does the whole job when the
 *    assistant is off, fails, or the file is too big to send.
 * 4. Whatever is still blank is typed once in the inbox.
 */

import { createLlmAdapter, type LlmAdapter } from '@/adapters/llm'
import {
  EMPTY_PARSED_INVOICE,
  fillParsedBlanks,
  invoiceFileType,
  invoiceReadRoute,
  parsedFieldCount,
  parsedFromAssistant,
  readInvoiceText,
  type InvoiceReadRoute,
  type ParsedOperatorInvoice,
} from '@/domain/ledger'
import { pdfText } from '@/lib/ledgerPdfText'

export type InvoiceRead = {
  parsed: ParsedOperatorInvoice
  /**
   * How the fields were read: `assistant` when the assistant supplied at
   * least one of them, `text` when only the local reader found any, `none`
   * when every field is blank.
   */
  how: 'assistant' | 'text' | 'none'
  text: string
}

/** The part of the LLM adapter the reader uses. */
export type InvoiceAssistant = Pick<
  LlmAdapter,
  'extractOperatorInvoice' | 'extractOperatorInvoiceFile'
>

export type InvoiceReadOptions = {
  /**
   * Who does the assistant read. Left out, it is the configured LLM adapter;
   * tests pass a stand-in so nothing goes over the network.
   */
  assistant?: InvoiceAssistant
}

/** How much text is sent to the assistant. An invoice is far shorter. */
const ASSISTANT_TEXT_MAX_CHARS = 20_000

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

/**
 * Ask the assistant for the fields. Null when there is nothing to send, when
 * it read nothing, or when it failed: the local reader carries on alone.
 */
async function askAssistant(
  route: InvoiceReadRoute,
  file: File,
  text: string,
  options: InvoiceReadOptions,
): Promise<ParsedOperatorInvoice | null> {
  if (route === 'local') return null
  try {
    const assistant = options.assistant ?? createLlmAdapter()
    const reply =
      route === 'file'
        ? await assistant.extractOperatorInvoiceFile(file, file.name)
        : await assistant.extractOperatorInvoice(text.slice(0, ASSISTANT_TEXT_MAX_CHARS))
    // Checked again here, whoever the assistant is.
    const read = parsedFromAssistant(reply)
    return parsedFieldCount(read) > 0 ? read : null
  } catch (e) {
    console.warn('[ledger] the assistant could not read the invoice, using the local reader', e)
    return null
  }
}

/** Read an uploaded file. Never throws: an unreadable file gives blank fields. */
export async function readInvoiceFile(
  file: File,
  options: InvoiceReadOptions = {},
): Promise<InvoiceRead> {
  let text = ''
  try {
    text = await fileText(file)
  } catch (e) {
    console.warn('[ledger] could not read the file', e)
  }
  try {
    const local = readInvoiceText(text, { file_name: file.name })
    const route = invoiceReadRoute({
      type: invoiceFileType(file.type, file.name),
      size_bytes: file.size,
      text,
    })
    const viaAssistant = await askAssistant(route, file, text, options)
    if (viaAssistant) {
      return { parsed: fillParsedBlanks(viaAssistant, local), how: 'assistant', text }
    }
    return { parsed: local, how: parsedFieldCount(local) > 0 ? 'text' : 'none', text }
  } catch {
    return { parsed: { ...EMPTY_PARSED_INVOICE }, how: 'none', text }
  }
}

/** What a forwarded email carries besides its attachment. */
export type EmailedInvoice = {
  parsed: ParsedOperatorInvoice
  file_name: string | null
  mime_type: string | null
  email_from: string | null
  email_subject: string | null
  email_text: string | null
}

/**
 * Read a forwarded email: first its attached file (a PDF, a scan or a
 * photo), then the subject, the body and the file name for anything the
 * file did not say. `loadFile` fetches the attachment, or gives null when
 * there is none. Never throws.
 */
export async function readEmailedInvoice(
  item: EmailedInvoice,
  loadFile: () => Promise<Blob | null>,
  options: InvoiceReadOptions = {},
): Promise<{ parsed: ParsedOperatorInvoice; text: string }> {
  let parsed = { ...item.parsed }
  let fileBody = ''
  try {
    const blob = await loadFile()
    if (blob) {
      const read = await readInvoiceFile(
        new File([blob], item.file_name ?? 'invoice', { type: item.mime_type ?? blob.type }),
        options,
      )
      parsed = fillParsedBlanks(parsed, read.parsed)
      fileBody = read.text
    }
  } catch (e) {
    console.warn('[ledger] could not read the emailed file', e)
  }
  const body = item.email_text ?? ''
  parsed = fillParsedBlanks(
    parsed,
    readInvoiceText(body, {
      file_name: item.file_name,
      email_subject: item.email_subject,
      email_from: item.email_from,
    }),
  )
  return { parsed, text: [item.email_from, item.email_subject, body, fileBody].join('\n') }
}
