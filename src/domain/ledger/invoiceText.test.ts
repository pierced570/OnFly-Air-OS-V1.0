import { describe, expect, it } from 'vitest'
import { EMPTY_PARSED_INVOICE } from './intake'
import {
  fillParsedBlanks,
  findKnownParty,
  parsedFieldCount,
  parseLooseDate,
  readInvoiceText,
} from './invoiceText'

describe('reading an invoice from text', () => {
  it('reads dates in the forms invoices use', () => {
    expect(parseLooseDate('2030-07-01')).toBe('2030-07-01')
    expect(parseLooseDate('7/1/2030')).toBe('2030-07-01')
    expect(parseLooseDate('07-01-30')).toBe('2030-07-01')
    expect(parseLooseDate('Jul 1, 2030')).toBe('2030-07-01')
    expect(parseLooseDate('1 July 2030')).toBe('2030-07-01')
    expect(parseLooseDate('July 1st, 2030')).toBe('2030-07-01')
    expect(parseLooseDate('13/45/2030')).toBeNull()
    expect(parseLooseDate('2/30/2030')).toBeNull()
    expect(parseLooseDate('soon')).toBeNull()
  })

  it('pulls every field out of a plain invoice', () => {
    const body = [
      'Acme Air Charter LLC',
      'INVOICE',
      'Invoice #: INV-0077',
      'Customer PO: 01001',
      'Aircraft: N100AA',
      'Flight charges      4,800.00',
      'Fuel surcharge        200.00',
      'Subtotal            5,000.00',
      'Total Due:        $5,000.00',
      'Due Date: 07/01/2030',
    ].join('\n')
    expect(
      readInvoiceText(body, { email_from: 'Acme Air Charter <billing@example.com>' }),
    ).toEqual({
      operator_name: 'Acme Air Charter',
      po_text: '01001',
      tail: 'N100AA',
      invoice_number: 'INV-0077',
      amount_cents: 500_000,
      due_date: '2030-07-01',
    })
  })

  it('prefers the balance due over a subtotal, and the last total on the page', () => {
    const body = 'Total 4,800.00\nTax 0.00\nTotal 5,000.00\nBalance Due $5,150.25'
    expect(readInvoiceText(body).amount_cents).toBe(515_025)
    expect(readInvoiceText('Total 4,800.00\nTotal 5,000.00').amount_cents).toBe(500_000)
  })

  it('finds the PO and invoice number in a subject line or file name', () => {
    const fromSubject = readInvoiceText('See attached.', {
      email_subject: 'Invoice 4471 for PO# 1001',
    })
    expect(fromSubject.po_text).toBe('1001')
    expect(fromSubject.invoice_number).toBe('4471')

    const fromFile = readInvoiceText('', { file_name: 'PO_1001_invoice_4471.pdf' })
    expect(fromFile.po_text).toBe('1001')
  })

  it('does not take an address or a date for a number', () => {
    const body = 'Remit to: PO Box 123, Springfield\nInvoice Date: 6/12/2030\nInvoice No. 88'
    const p = readInvoiceText(body)
    expect(p.po_text).toBeNull()
    expect(p.invoice_number).toBe('88')
  })

  it('leaves what it cannot read blank', () => {
    expect(readInvoiceText('Thanks for the business!')).toEqual(EMPTY_PARSED_INVOICE)
    expect(readInvoiceText(null)).toEqual(EMPTY_PARSED_INVOICE)
    // A bare address is not an operator name.
    expect(readInvoiceText('', { email_from: 'billing@example.com' }).operator_name).toBeNull()
  })

  it('fills blanks without overwriting what is known', () => {
    const typed = { ...EMPTY_PARSED_INVOICE, operator_name: 'Acme Air Charter', amount_cents: 500_000 }
    const read = { ...EMPTY_PARSED_INVOICE, operator_name: 'ACME', amount_cents: 1, po_text: '1001' }
    const merged = fillParsedBlanks(typed, read)
    expect(merged.operator_name).toBe('Acme Air Charter')
    expect(merged.amount_cents).toBe(500_000)
    expect(merged.po_text).toBe('1001')
    expect(parsedFieldCount(merged)).toBe(3)
  })
})

describe('recognising a known operator', () => {
  const known = ['Acme Air Charter, LLC', 'Acme Air', 'Bluebird Aviation Inc.', 'Jet']

  it('finds an operator we already have, whatever the company suffix', () => {
    expect(findKnownParty('Remit to: ACME AIR CHARTER LLC\nInvoice 77', known)).toBe(
      'Acme Air Charter, LLC',
    )
    expect(findKnownParty('From Bluebird Aviation <billing@example.com>', known)).toBe(
      'Bluebird Aviation Inc.',
    )
  })

  it('prefers the longest name and ignores names too short to trust', () => {
    expect(findKnownParty('acme air services', known)).toBe('Acme Air')
    expect(findKnownParty('jet fuel surcharge', known)).toBeNull()
  })

  it('never invents a sender', () => {
    expect(findKnownParty('Skyline Cargo invoice', known)).toBeNull()
    expect(findKnownParty('', known)).toBeNull()
    expect(findKnownParty('Bluebirds are nice', known)).toBeNull()
  })
})

describe('reading the invoice number', () => {
  const number = (body: string, file_name?: string) =>
    readInvoiceText(body, { file_name }).invoice_number

  it('never takes part of the word "invoice" as the number', () => {
    // The file name is read first; the labelled number in the body is the same one.
    expect(number('Invoice Number: 1001', 'invoice-1001.txt')).toBe('1001')
    expect(number('Invoice Number: 1001', 'invoices-march.pdf')).toBe('1001')
    expect(number('', 'invoice-final.pdf')).toBeNull()
  })

  it('reads the usual ways an invoice number is written', () => {
    expect(number('Invoice 1001')).toBe('1001')
    expect(number('Invoice #A-1001')).toBe('A-1001')
    expect(number('Invoice No: INV-0077')).toBe('INV-0077')
    expect(number('Inv. No. 55')).toBe('55')
    expect(number('inv#55')).toBe('55')
    expect(number('', 'Invoice_2204.pdf')).toBe('2204')
    expect(number('', 'invoice-2204.pdf')).toBe('2204')
  })

  it('does not read a hyphenated file name as a number', () => {
    expect(number('', 'Invoice-for-PO-ZQ-77001.pdf')).toBeNull()
    expect(number('', 'Invoice-Acme-1001.pdf')).toBeNull()
  })

  it('does not read a date as a number', () => {
    expect(number('Invoice 6/12/2030')).toBeNull()
  })
})
