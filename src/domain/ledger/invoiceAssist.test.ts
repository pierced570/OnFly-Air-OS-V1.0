/**
 * Which invoice files go to the assistant, and how its reply is checked.
 * Names and numbers are invented.
 */

import { describe, expect, it } from 'vitest'
import { EMPTY_PARSED_INVOICE } from './intake'
import {
  INVOICE_FILE_MAX_BYTES,
  INVOICE_IMAGE_MAX_BYTES,
  invoiceFileMaxBytes,
  invoiceFileType,
  invoiceReadRoute,
  parsedFromAssistant,
} from './invoiceAssist'

describe('which files can be read', () => {
  it('knows a PDF and the four kinds of picture by their type', () => {
    expect(invoiceFileType('application/pdf', 'a.pdf')).toEqual({ kind: 'pdf', content_type: 'application/pdf' })
    expect(invoiceFileType('image/jpeg', 'a.jpg')).toEqual({ kind: 'image', content_type: 'image/jpeg' })
    expect(invoiceFileType('image/png', null)?.kind).toBe('image')
    expect(invoiceFileType('image/webp', null)?.kind).toBe('image')
    expect(invoiceFileType('image/gif', null)?.kind).toBe('image')
  })

  it('tidies the way a type is written', () => {
    expect(invoiceFileType('IMAGE/JPG', 'a')?.content_type).toBe('image/jpeg')
    expect(invoiceFileType('application/pdf; name="inv.pdf"', null)?.content_type).toBe('application/pdf')
    expect(invoiceFileType('application/x-pdf', null)?.kind).toBe('pdf')
  })

  it('goes by the file name only when the type says nothing', () => {
    expect(invoiceFileType('', 'Scan 0042.PDF')?.kind).toBe('pdf')
    expect(invoiceFileType(null, 'photo.jpeg')?.content_type).toBe('image/jpeg')
    expect(invoiceFileType('application/octet-stream', 'photo.png')?.content_type).toBe('image/png')
    // A stated type wins over the name.
    expect(invoiceFileType('text/plain', 'notes.pdf')).toBeNull()
  })

  it('turns down everything else', () => {
    expect(invoiceFileType('image/heic', 'IMG_0001.HEIC')).toBeNull()
    expect(invoiceFileType('image/tiff', 'scan.tif')).toBeNull()
    expect(invoiceFileType('text/plain', 'invoice.txt')).toBeNull()
    expect(invoiceFileType('', 'invoice.docx')).toBeNull()
    expect(invoiceFileType(null, null)).toBeNull()
    expect(invoiceFileType('', 'no-extension')).toBeNull()
  })

  it('caps a PDF at 8 MB and a picture a little lower', () => {
    expect(INVOICE_FILE_MAX_BYTES).toBe(8 * 1024 * 1024)
    expect(invoiceFileMaxBytes('pdf')).toBe(INVOICE_FILE_MAX_BYTES)
    expect(invoiceFileMaxBytes('image')).toBe(INVOICE_IMAGE_MAX_BYTES)
    expect(invoiceFileMaxBytes('image')).toBeLessThanOrEqual(INVOICE_FILE_MAX_BYTES)
    // A picture grows by a third when it is encoded, and must stay within 10 MB.
    expect(Math.ceil(INVOICE_IMAGE_MAX_BYTES / 3) * 4).toBeLessThanOrEqual(10_000_000)
  })
})

describe('how a file gets read', () => {
  const jpeg = invoiceFileType('image/jpeg', 'photo.jpg')
  const pdf = invoiceFileType('application/pdf', 'invoice.pdf')
  const longText = 'Invoice Number: 1001\nPO Number: ZQ-77001\nTotal Due: $5,000.00'

  it('sends a picture as the file', () => {
    expect(invoiceReadRoute({ type: jpeg, size_bytes: 2_000_000, text: '' })).toBe('file')
  })

  it('sends a PDF with no text, or next to none, as the file', () => {
    expect(invoiceReadRoute({ type: pdf, size_bytes: 300_000, text: '' })).toBe('file')
    expect(invoiceReadRoute({ type: pdf, size_bytes: 300_000, text: '  Page 1 of 1\n ' })).toBe('file')
    expect(invoiceReadRoute({ type: pdf, size_bytes: 300_000, text: 'x'.repeat(39) })).toBe('file')
  })

  it('sends a PDF that has text as text', () => {
    expect(invoiceReadRoute({ type: pdf, size_bytes: 300_000, text: 'x'.repeat(40) })).toBe('text')
    expect(invoiceReadRoute({ type: pdf, size_bytes: 300_000, text: longText })).toBe('text')
  })

  it('sends a plain text file as text', () => {
    expect(invoiceReadRoute({ type: null, size_bytes: 80, text: 'PO 77001' })).toBe('text')
  })

  it('does not send a file that is too big or empty', () => {
    expect(invoiceReadRoute({ type: jpeg, size_bytes: INVOICE_IMAGE_MAX_BYTES, text: '' })).toBe('file')
    expect(invoiceReadRoute({ type: jpeg, size_bytes: INVOICE_IMAGE_MAX_BYTES + 1, text: '' })).toBe('local')
    expect(invoiceReadRoute({ type: pdf, size_bytes: INVOICE_FILE_MAX_BYTES, text: '' })).toBe('file')
    expect(invoiceReadRoute({ type: pdf, size_bytes: INVOICE_FILE_MAX_BYTES + 1, text: '' })).toBe('local')
    expect(invoiceReadRoute({ type: pdf, size_bytes: 0, text: '' })).toBe('local')
    // What little text a big scan has is still worth sending.
    expect(invoiceReadRoute({ type: pdf, size_bytes: INVOICE_FILE_MAX_BYTES + 1, text: 'PO 77001' })).toBe('text')
  })

  it('has nothing to send for a file it cannot read', () => {
    expect(invoiceReadRoute({ type: null, size_bytes: 500, text: '' })).toBe('local')
    expect(invoiceReadRoute({ type: null, size_bytes: 500, text: null })).toBe('local')
  })
})

describe('checking an assistant reply', () => {
  it('keeps a well formed reply as it is', () => {
    expect(
      parsedFromAssistant({
        operator_name: 'Acme Air Charter LLC',
        po_text: 'ZQ-77001',
        tail: 'N123ZQ',
        invoice_number: 'INV-0077',
        amount_cents: 500_000,
        due_date: '2030-07-01',
      }),
    ).toEqual({
      operator_name: 'Acme Air Charter LLC',
      po_text: 'ZQ-77001',
      tail: 'N123ZQ',
      invoice_number: 'INV-0077',
      amount_cents: 500_000,
      due_date: '2030-07-01',
    })
  })

  it('reads a reply twice to the same answer', () => {
    const once = parsedFromAssistant({ po_text: ' 01001 ', tail: 'n-123zq', amount_cents: '125000', due_date: 'Jul 1, 2030' })
    expect(once).toEqual({ ...EMPTY_PARSED_INVOICE, po_text: '01001', tail: 'N123ZQ', amount_cents: 125_000, due_date: '2030-07-01' })
    expect(parsedFromAssistant(once)).toEqual(once)
  })

  it('gives all blanks for anything that is not a set of fields', () => {
    for (const reply of [null, undefined, '', 'PO 77001', 42, [], [{ po_text: '77001' }]]) {
      expect(parsedFromAssistant(reply)).toEqual(EMPTY_PARSED_INVOICE)
    }
    expect(parsedFromAssistant({})).toEqual(EMPTY_PARSED_INVOICE)
  })

  it('leaves a field blank when the reply says nothing was printed', () => {
    const read = parsedFromAssistant({
      operator_name: 'Unknown',
      po_text: 'N/A',
      tail: 'none',
      invoice_number: 'not printed',
      amount_cents: null,
      due_date: 'null',
    })
    expect(read).toEqual(EMPTY_PARSED_INVOICE)
  })

  it('does not take a PO that is not a PO', () => {
    expect(parsedFromAssistant({ po_text: 'TBD' }).po_text).toBeNull()
    expect(parsedFromAssistant({ po_text: 'see below' }).po_text).toBeNull()
    expect(parsedFromAssistant({ po_text: { number: '77001' } }).po_text).toBeNull()
    expect(parsedFromAssistant({ po_text: 'x'.repeat(41) + '1' }).po_text).toBeNull()
    // A number is fine, and so is the label left on.
    expect(parsedFromAssistant({ po_text: 77001 }).po_text).toBe('77001')
    expect(parsedFromAssistant({ po_text: 'PO # 01001' }).po_text).toBe('PO # 01001')
  })

  it('only takes a US registration as the tail', () => {
    expect(parsedFromAssistant({ tail: 'N123ZQ' }).tail).toBe('N123ZQ')
    expect(parsedFromAssistant({ tail: 'n 12345' }).tail).toBe('N12345')
    expect(parsedFromAssistant({ tail: 'N1234Z' }).tail).toBe('N1234Z')
    expect(parsedFromAssistant({ tail: 'C-GZQX' }).tail).toBeNull()
    expect(parsedFromAssistant({ tail: 'N0123' }).tail).toBeNull()
    expect(parsedFromAssistant({ tail: 'N123ZQX' }).tail).toBeNull()
    expect(parsedFromAssistant({ tail: 'N12IO' }).tail).toBeNull()
    expect(parsedFromAssistant({ tail: 'King Air' }).tail).toBeNull()
  })

  it('only takes whole cents above zero as the amount', () => {
    expect(parsedFromAssistant({ amount_cents: 123_456 }).amount_cents).toBe(123_456)
    expect(parsedFromAssistant({ amount_cents: '123456' }).amount_cents).toBe(123_456)
    // Dollars sent by mistake are not rounded into cents.
    expect(parsedFromAssistant({ amount_cents: 1234.56 }).amount_cents).toBeNull()
    expect(parsedFromAssistant({ amount_cents: '1,234.56' }).amount_cents).toBeNull()
    expect(parsedFromAssistant({ amount_cents: '$1234' }).amount_cents).toBeNull()
    expect(parsedFromAssistant({ amount_cents: 0 }).amount_cents).toBeNull()
    expect(parsedFromAssistant({ amount_cents: -500 }).amount_cents).toBeNull()
    expect(parsedFromAssistant({ amount_cents: Number.NaN }).amount_cents).toBeNull()
    expect(parsedFromAssistant({ amount_cents: Number.POSITIVE_INFINITY }).amount_cents).toBeNull()
    expect(parsedFromAssistant({ amount_cents: true }).amount_cents).toBeNull()
  })

  it('only takes a real date as the due date', () => {
    expect(parsedFromAssistant({ due_date: '2030-07-01' }).due_date).toBe('2030-07-01')
    expect(parsedFromAssistant({ due_date: '07/01/2030' }).due_date).toBe('2030-07-01')
    expect(parsedFromAssistant({ due_date: '2030-02-30' }).due_date).toBeNull()
    expect(parsedFromAssistant({ due_date: 'Net 30' }).due_date).toBeNull()
    expect(parsedFromAssistant({ due_date: 'on receipt' }).due_date).toBeNull()
  })

  it('tidies names and drops ones too long to be a name', () => {
    expect(parsedFromAssistant({ operator_name: '  Acme   Air\nCharter ' }).operator_name).toBe('Acme Air Charter')
    expect(parsedFromAssistant({ operator_name: 'A'.repeat(121) }).operator_name).toBeNull()
    expect(parsedFromAssistant({ invoice_number: 1001 }).invoice_number).toBe('1001')
    expect(parsedFromAssistant({ invoice_number: ['1001'] }).invoice_number).toBeNull()
  })
})
