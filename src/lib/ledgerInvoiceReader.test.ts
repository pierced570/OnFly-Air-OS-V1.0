/**
 * Reading a forwarded email into the invoice fields. Names and numbers are
 * invented.
 */

import { describe, expect, it } from 'vitest'
import { EMPTY_PARSED_INVOICE, parsedFieldCount } from '@/domain/ledger'
import { readEmailedInvoice, readInvoiceFile, type EmailedInvoice } from '@/lib/ledgerInvoiceReader'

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
