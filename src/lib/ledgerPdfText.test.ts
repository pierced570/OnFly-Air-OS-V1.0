import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { readInvoiceText } from '@/domain/ledger'
import { pdfText } from './ledgerPdfText'

function bytes(s: string): Uint8Array {
  return Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff)
}

function pdf(parts: Array<{ dict: string; body: Uint8Array }>): ArrayBuffer {
  const chunks: Uint8Array[] = [bytes('%PDF-1.4\n')]
  parts.forEach((p, i) => {
    chunks.push(bytes(`${i + 1} 0 obj\n<< ${p.dict} /Length ${p.body.length} >>\nstream\n`))
    chunks.push(p.body)
    chunks.push(bytes('\nendstream\nendobj\n'))
  })
  chunks.push(bytes('%%EOF'))
  const total = chunks.reduce((n, c) => n + c.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.length
  }
  return out.buffer
}

const PAGE = [
  'BT /F1 12 Tf 72 720 Td (Acme Air Charter) Tj ET',
  'BT 72 700 Td (Invoice #: INV-0077) Tj ET',
  'BT 72 680 Td [(P) -20 (O Number:) -250 (01001)] TJ ET',
  'BT 72 660 Td (Tail \\(aircraft\\): N100AA) Tj ET',
  'BT 72 640 Td (Total Due: $5,123.45) Tj ET',
  'BT 72 620 Td (Due Date: 07/10/2030) Tj ET',
].join('\n')

describe('text out of a PDF', () => {
  it('reads a compressed page', async () => {
    const text = await pdfText(pdf([{ dict: '/Filter /FlateDecode', body: deflateSync(bytes(PAGE)) }]))
    expect(text.split('\n')).toEqual([
      'Acme Air Charter',
      'Invoice #: INV-0077',
      'PO Number: 01001',
      'Tail (aircraft): N100AA',
      'Total Due: $5,123.45',
      'Due Date: 07/10/2030',
    ])
    expect(readInvoiceText(text)).toMatchObject({
      po_text: '01001',
      invoice_number: 'INV-0077',
      tail: 'N100AA',
      amount_cents: 512_345,
      due_date: '2030-07-10',
    })
  })

  it('reads an uncompressed page', async () => {
    const text = await pdfText(pdf([{ dict: '', body: bytes(PAGE) }]))
    expect(text).toContain('Total Due: $5,123.45')
  })

  it('maps glyph codes through the file\u2019s own table', async () => {
    const cmap = [
      'begincmap',
      '2 beginbfchar',
      '<0001> <0050>',
      '<0002> <004F>',
      'endbfchar',
      '1 beginbfrange',
      '<0010> <0019> <0030>',
      'endbfrange',
      'endcmap',
    ].join('\n')
    // "PO" then digits 1 0 0 1 as two-byte glyph codes.
    const page = 'BT <00010002> Tj ( ) Tj <0011001000100011> Tj ET'
    const text = await pdfText(
      pdf([
        { dict: '', body: bytes(cmap) },
        { dict: '/Filter /FlateDecode', body: deflateSync(bytes(page)) },
      ]),
    )
    expect(text).toBe('PO 1001')
  })

  it('skips pictures and gives nothing for a scan', async () => {
    const text = await pdfText(
      pdf([{ dict: '/Subtype /Image /Filter /DCTDecode', body: bytes('BT (not text) Tj ET') }]),
    )
    expect(text).toBe('')
  })

  it('gives nothing for a file that is not a PDF', async () => {
    expect(await pdfText(bytes('hello').buffer as ArrayBuffer)).toBe('')
  })
})
