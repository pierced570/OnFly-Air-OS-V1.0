import { describe, expect, it } from 'vitest'
import { pdfText } from '@/lib/ledgerPdfText'
import { buildInvoicePdf, invoiceMoney, type InvoicePdfFacts } from './invoicePdf'

const FACTS: InvoicePdfFacts = {
  poNumber: 'PO #00042',
  invoiceDate: '2030-01-05',
  dueDate: '2030-02-04',
  payTerms: 'Net 30',
  clientName: 'Northwind (Parts) Café',
  billingAddress: '1 Test Way\nAkron, OH 44312',
  invoiceEmail: 'ap@northwind.test',
  vendorNumber: 'V-77',
  route: 'KAAA → KBBB → KAAA',
  flightDate: '2030-01-05',
  aircraftType: 'King Air 200',
  tailLines: ['Tail Number: N100AA'],
  amountUsd: 1234567.5,
  payLines: ['ACH: made up bank, routing 000000000', 'Questions: info@example.test'],
  phone: '(555) 555-0100',
  email: 'info@example.test',
}

const raw = (b: Uint8Array) => String.fromCharCode(...b)

describe('buildInvoicePdf', () => {
  it('is a well-formed PDF: every object sits where the table says', () => {
    const file = raw(buildInvoicePdf(FACTS))
    expect(file.startsWith('%PDF-1.4\n')).toBe(true)
    const at = Number(/startxref\n(\d+)/.exec(file)![1])
    expect(file.slice(at, at + 4)).toBe('xref')
    const offsets = [...file.slice(at).matchAll(/^(\d{10}) 00000 n/gm)].map((m) => Number(m[1]))
    expect(offsets).toHaveLength(7)
    offsets.forEach((o, i) => expect(file.slice(o, o + 8)).toBe(`${i + 1} 0 obj\n`.slice(0, 8)))
    const stream = /\/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/.exec(file)!
    expect(stream[2]!.length).toBe(Number(stream[1]))
  })

  it('says who, what, how much, by when and how to pay', async () => {
    const text = await pdfText(buildInvoicePdf(FACTS).buffer as ArrayBuffer)
    for (const want of [
      'INVOICE',
      'Northwind (Parts) Cafe',
      '1 Test Way',
      '00042',
      'Jan 5, 2030',
      'Feb 4, 2030',
      'Net 30',
      'V-77',
      'Charter flight KAAA to KBBB to KAAA',
      'N100AA',
      '$1,234,567.50',
      'routing 000000000',
    ]) {
      expect(text, want).toContain(want)
    }
    expect(text).not.toMatch(/tax|quickbooks|mock/i)
  })

  it('writes money to the cent', () => {
    expect(invoiceMoney(6400)).toBe('$6,400.00')
    expect(invoiceMoney(0.1 + 0.2)).toBe('$0.30')
  })
})
