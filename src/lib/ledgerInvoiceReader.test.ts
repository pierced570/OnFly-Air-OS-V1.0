/**
 * Reading an uploaded file or a forwarded email into the invoice fields. The
 * assistant is a stand-in, so nothing goes over the network. Names and
 * numbers are invented.
 */

import { describe, expect, it } from 'vitest'
import { MockLlmAdapter } from '@/adapters/llm'
import {
  EMPTY_PARSED_INVOICE,
  INVOICE_FILE_MAX_BYTES,
  INVOICE_IMAGE_MAX_BYTES,
  parsedFieldCount,
  type ParsedOperatorInvoice,
} from '@/domain/ledger'
import {
  readEmailedInvoice,
  readInvoiceFile,
  type EmailedInvoice,
  type InvoiceAssistant,
} from '@/lib/ledgerInvoiceReader'

const email = (over: Partial<EmailedInvoice> = {}): EmailedInvoice => ({
  parsed: { ...EMPTY_PARSED_INVOICE },
  file_name: 'invoice-1001.txt',
  mime_type: 'text/plain',
  email_from: 'Billing <billing@example.com>',
  email_subject: 'Fwd: invoice',
  email_text: 'See attached.',
  ...over,
})

const attachment = [
  'Acme Air Charter',
  'Invoice Number: 1001',
  'PO Number: ZQ-77001',
  'Tail: N123ZQ',
  'Due Date: 2030-07-05',
  'Total Due: $5,000.00',
].join('\n')

describe('readEmailedInvoice', () => {
  it('reads the fields out of the attached file', async () => {
    const read = await readEmailedInvoice(email(), async () => new Blob([attachment], { type: 'text/plain' }))
    expect(read.parsed.po_text).toBe('ZQ-77001')
    expect(read.parsed.amount_cents).toBe(500_000)
    expect(read.parsed.invoice_number).toBe('1001')
    expect(read.parsed.due_date).toBe('2030-07-05')
    expect(read.text).toContain('Acme Air Charter')
  })

  it('falls back to the subject and body when there is no file', async () => {
    const read = await readEmailedInvoice(
      email({
        file_name: null,
        mime_type: null,
        email_subject: 'Invoice 1002 for PO ZQ-77002',
        email_text: 'Amount due: $80,000.00',
      }),
      async () => null,
    )
    expect(read.parsed.po_text).toBe('ZQ-77002')
    expect(read.parsed.amount_cents).toBe(8_000_000)
  })

  it('lets the body fill what the file did not say, and never overrides the file', async () => {
    const read = await readEmailedInvoice(
      email({ email_subject: 'Invoice for PO ZQ-99999', email_text: 'Due Date: 2030-08-01' }),
      async () => new Blob(['PO Number: ZQ-77001\nTotal Due: $5,000.00'], { type: 'text/plain' }),
    )
    expect(read.parsed.po_text).toBe('ZQ-77001')
    expect(read.parsed.amount_cents).toBe(500_000)
    expect(read.parsed.due_date).toBe('2030-08-01')
  })

  it('still reads the email when the file cannot be fetched', async () => {
    const read = await readEmailedInvoice(
      email({ email_subject: 'Invoice 1003 for PO ZQ-77003', email_text: 'Total: $1,250.00' }),
      async () => {
        throw new Error('storage is down')
      },
    )
    expect(read.parsed.po_text).toBe('ZQ-77003')
    expect(read.parsed.amount_cents).toBe(125_000)
  })

  it('gives blank fields for a photo with an empty email, so a person types them once', async () => {
    const read = await readEmailedInvoice(
      email({ file_name: 'photo.jpg', mime_type: 'image/jpeg', email_subject: null, email_text: null, email_from: null }),
      async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }),
    )
    expect(parsedFieldCount(read.parsed)).toBe(0)
  })
})

describe('readInvoiceFile', () => {
  it('never throws on a file it cannot read', async () => {
    const read = await readInvoiceFile(new File([new Uint8Array([0, 1, 2])], 'scan.pdf', { type: 'application/pdf' }))
    expect(read.how).toBe('none')
    expect(parsedFieldCount(read.parsed)).toBe(0)
  })
})

/** What the assistant would read off the invoice. */
const ON_THE_PAGE: ParsedOperatorInvoice = {
  operator_name: 'Acme Air Charter LLC',
  po_text: 'ZQ-77001',
  tail: 'N123ZQ',
  invoice_number: 'INV-0077',
  amount_cents: 500_000,
  due_date: '2030-07-01',
}

/** A stand-in assistant that answers with `reply` and keeps what it was sent. */
function standIn(reply: Partial<ParsedOperatorInvoice> | Error = ON_THE_PAGE) {
  const sent = {
    files: [] as { name: string; type: string; size: number }[],
    texts: [] as string[],
  }
  const answer = async (): Promise<ParsedOperatorInvoice> => {
    if (reply instanceof Error) throw reply
    return { ...EMPTY_PARSED_INVOICE, ...reply }
  }
  const assistant: InvoiceAssistant = {
    extractOperatorInvoice: async (text) => {
      sent.texts.push(text)
      return answer()
    },
    extractOperatorInvoiceFile: async (file, fileName) => {
      sent.files.push({ name: fileName, type: file.type, size: file.size })
      return answer()
    },
  }
  return { assistant, sent }
}

const photo = (name = 'photo.jpg', bytes = 2_048) =>
  new File([new Uint8Array(bytes)], name, { type: 'image/jpeg' })

const textFile = (body: string, name = 'invoice.txt') => new File([body], name, { type: 'text/plain' })

/** A one-page PDF. With no lines it has no text in it, like a scan. */
function pdfFile(lines: string[], name = 'invoice.pdf'): File {
  const page = lines.map((line, i) => `BT 72 ${720 - i * 20} Td (${line}) Tj ET`).join('\n')
  const body = `%PDF-1.4\n1 0 obj\n<< /Length ${page.length} >>\nstream\n${page}\nendstream\nendobj\n%%EOF`
  return new File([body], name, { type: 'application/pdf' })
}

const PRINTED = ['Acme Air Charter', 'Invoice Number: 1001', 'PO Number: ZQ-77001', 'Total Due: $5,000.00']

describe('readInvoiceFile with the assistant', () => {
  it('reads a photo through the assistant', async () => {
    const { assistant, sent } = standIn()
    const read = await readInvoiceFile(photo(), { assistant })
    expect(read.how).toBe('assistant')
    expect(read.parsed).toEqual(ON_THE_PAGE)
    expect(read.text).toBe('')
    expect(sent.files).toEqual([{ name: 'photo.jpg', type: 'image/jpeg', size: 2_048 }])
    expect(sent.texts).toEqual([])
  })

  it('sends a scanned PDF as the file, and a PDF with text as text', async () => {
    const scan = standIn()
    expect((await readInvoiceFile(pdfFile([], 'scan.pdf'), { assistant: scan.assistant })).how).toBe('assistant')
    expect(scan.sent.files.map((f) => f.name)).toEqual(['scan.pdf'])
    expect(scan.sent.texts).toEqual([])

    const typed = standIn()
    const read = await readInvoiceFile(pdfFile(PRINTED), { assistant: typed.assistant })
    expect(read.how).toBe('assistant')
    expect(typed.sent.files).toEqual([])
    expect(typed.sent.texts).toEqual([PRINTED.join('\n')])
  })

  it('sends a text file as text, cut to a sensible length', async () => {
    const { assistant, sent } = standIn()
    await readInvoiceFile(textFile(`PO Number: ZQ-77001\n${'x'.repeat(50_000)}`), { assistant })
    expect(sent.files).toEqual([])
    expect(sent.texts).toHaveLength(1)
    expect(sent.texts[0]).toHaveLength(20_000)
    expect(sent.texts[0]).toContain('PO Number: ZQ-77001')
  })

  it('fills what the assistant left blank from the local reader, and never overrides it', async () => {
    const { assistant } = standIn({ po_text: 'ZQ-77001', amount_cents: 500_000 })
    const read = await readInvoiceFile(
      textFile('Invoice Number: 1001\nPO Number: ZQ-99999\nTotal Due: $1.00\nDue Date: 2030-07-05'),
      { assistant },
    )
    expect(read.how).toBe('assistant')
    expect(read.parsed).toEqual({
      ...EMPTY_PARSED_INVOICE,
      po_text: 'ZQ-77001',
      amount_cents: 500_000,
      invoice_number: '1001',
      due_date: '2030-07-05',
    })
  })

  it('fills blanks on a photo from its file name', async () => {
    const { assistant } = standIn({ amount_cents: 500_000 })
    const read = await readInvoiceFile(photo('PO ZQ-77001 invoice-1001.jpg'), { assistant })
    expect(read.how).toBe('assistant')
    expect(read.parsed).toMatchObject({ amount_cents: 500_000, po_text: 'ZQ-77001', invoice_number: '1001' })
  })

  it('uses the local reader when the assistant fails', async () => {
    const down = standIn(new Error('the reading service is busy'))
    const text = await readInvoiceFile(textFile(PRINTED.join('\n')), { assistant: down.assistant })
    expect(text.how).toBe('text')
    expect(text.parsed).toMatchObject({ po_text: 'ZQ-77001', invoice_number: '1001', amount_cents: 500_000 })
    expect(down.sent.texts).toHaveLength(1)

    const picture = await readInvoiceFile(photo(), { assistant: down.assistant })
    expect(picture.how).toBe('none')
    expect(picture.parsed).toEqual(EMPTY_PARSED_INVOICE)
    expect(down.sent.files).toHaveLength(1)
  })

  it('uses the local reader when the assistant reads nothing', async () => {
    const blank = standIn({})
    expect((await readInvoiceFile(textFile(PRINTED.join('\n')), { assistant: blank.assistant })).how).toBe('text')
    expect((await readInvoiceFile(photo(), { assistant: blank.assistant })).how).toBe('none')
  })

  it('uses the local reader with the mock adapter, which reads nothing', async () => {
    const mock = new MockLlmAdapter()
    const text = await readInvoiceFile(textFile(PRINTED.join('\n')), { assistant: mock })
    expect(text.how).toBe('text')
    expect(text.parsed.po_text).toBe('ZQ-77001')
    const picture = await readInvoiceFile(photo(), { assistant: mock })
    expect(picture.how).toBe('none')
    expect(picture.parsed).toEqual(EMPTY_PARSED_INVOICE)
    // Left out, the assistant is the configured adapter: the mock, in tests.
    expect((await readInvoiceFile(photo())).how).toBe('none')
    expect((await readInvoiceFile(textFile(PRINTED.join('\n')))).how).toBe('text')
  })

  it('does not send a file that is too big', async () => {
    const { assistant, sent } = standIn()
    const bigPhoto = await readInvoiceFile(photo('big.jpg', INVOICE_IMAGE_MAX_BYTES + 1), { assistant })
    expect(bigPhoto.how).toBe('none')
    expect(bigPhoto.parsed).toEqual(EMPTY_PARSED_INVOICE)
    const bigScan = await readInvoiceFile(
      new File([new Uint8Array(INVOICE_FILE_MAX_BYTES + 1)], 'PO ZQ-77001 scan.pdf', { type: 'application/pdf' }),
      { assistant },
    )
    // The file name is still read.
    expect(bigScan.how).toBe('text')
    expect(bigScan.parsed.po_text).toBe('ZQ-77001')
    expect(sent.files).toEqual([])
    expect(sent.texts).toEqual([])
  })

  it('does not send a kind of file the assistant cannot read', async () => {
    const { assistant, sent } = standIn()
    const read = await readInvoiceFile(new File([new Uint8Array(64)], 'IMG_0001.HEIC', { type: 'image/heic' }), { assistant })
    expect(read.how).toBe('none')
    expect(sent.files).toEqual([])
    expect(sent.texts).toEqual([])
  })

  it('checks what the assistant says before using it', async () => {
    const { assistant } = standIn({ operator_name: 'Acme Air Charter', po_text: 'TBD', tail: 'King Air', amount_cents: 12.5 })
    const read = await readInvoiceFile(photo(), { assistant })
    expect(read.how).toBe('assistant')
    expect(read.parsed).toEqual({ ...EMPTY_PARSED_INVOICE, operator_name: 'Acme Air Charter' })
  })
})

describe('readEmailedInvoice with the assistant', () => {
  it('reads an emailed photo, and lets the email fill the rest', async () => {
    const { assistant, sent } = standIn({ operator_name: 'Acme Air Charter LLC', amount_cents: 500_000 })
    const read = await readEmailedInvoice(
      email({ file_name: 'IMG_0001.jpg', mime_type: 'image/jpeg', email_subject: 'Invoice 1004 for PO ZQ-77004', email_text: null }),
      async () => new Blob([new Uint8Array([1, 2, 3])]),
      { assistant },
    )
    expect(read.parsed).toMatchObject({
      operator_name: 'Acme Air Charter LLC',
      amount_cents: 500_000,
      po_text: 'ZQ-77004',
      invoice_number: '1004',
    })
    expect(sent.files).toEqual([{ name: 'IMG_0001.jpg', type: 'image/jpeg', size: 3 }])
  })

  it('still reads the email when the assistant fails', async () => {
    const { assistant } = standIn(new Error('no key'))
    const read = await readEmailedInvoice(
      email({ file_name: 'scan.pdf', mime_type: 'application/pdf', email_subject: 'Invoice 1005 for PO ZQ-77005', email_text: 'Total: $1,250.00' }),
      async () => new Blob([new Uint8Array([1, 2, 3])]),
      { assistant },
    )
    expect(read.parsed).toMatchObject({ po_text: 'ZQ-77005', invoice_number: '1005', amount_cents: 125_000 })
  })
})
