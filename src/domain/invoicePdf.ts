/**
 * The invoice as a one-page PDF, written by the app itself while QuickBooks is
 * switched off. Pure: facts in, the file's bytes out. Uses the two fonts every
 * PDF reader has built in, so nothing is embedded or downloaded.
 *
 * One all-in price, the way clients are billed: tax and the operator's name
 * never appear here.
 */

export type InvoicePdfFacts = {
  poNumber: string
  /** "2030-01-05" */
  invoiceDate: string
  dueDate: string | null
  payTerms: string | null
  clientName: string
  billingAddress?: string | null
  invoiceEmail?: string | null
  vendorNumber?: string | null
  route: string
  flightDate?: string | null
  aircraftType?: string | null
  /** "Tail Number: N100AA", or one line per leg on a shared trip. */
  tailLines?: string[]
  /** Anything else a client should see on the bill, such as the cargo size. */
  detailLines?: string[]
  amountUsd: number
  /** How to pay, as the owner typed it in Financials → Settings. */
  payLines: string[]
  phone: string
  email: string
}

const PAGE_W = 612
const PAGE_H = 792
const M = 48

const GOLD = '0.788 0.635 0.153'
const INK = '0.047 0.047 0.055'
const MUTE = '0.42 0.41 0.39'
const CREAM = '0.957 0.945 0.918'
const LINE = '0.86 0.84 0.8'

/** Helvetica letter widths for characters 32 to 126, in thousandths of the size. */
const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556,
  556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
  260, 334, 584,
]

/** Characters the built-in fonts have beyond plain ASCII, by their code there. */
const EXTRA: Record<string, number> = { '·': 0xb7, '–': 0x96, '—': 0x97, '’': 0x92, '‘': 0x91, '“': 0x93, '”': 0x94, '×': 0xd7, '•': 0x95 }

/** Text in the characters a built-in font can draw. */
function plain(text: string): string {
  return text
    .replace(/\s*(?:→|->|➔)\s*/g, ' to ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e·–—’‘“”×•]/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
}

function widthOf(text: string, size: number, bold = false): number {
  let w = 0
  for (const ch of text) w += WIDTHS[ch.charCodeAt(0) - 32] ?? 556
  return (w * size * (bold ? 1.06 : 1)) / 1000
}

function wrap(text: string, size: number, max: number, bold = false): string[] {
  const out: string[] = []
  let line = ''
  for (const word of plain(text).split(' ')) {
    const next = line ? `${line} ${word}` : word
    if (line && widthOf(next, size, bold) > max) {
      out.push(line)
      line = word
    } else line = next
  }
  if (line) out.push(line)
  return out
}

function pdfString(text: string): string {
  let out = ''
  for (const ch of plain(text)) {
    const code = EXTRA[ch] ?? ch.charCodeAt(0)
    if (ch === '(' || ch === ')' || ch === '\\') out += `\\${ch}`
    else out += code > 126 ? `\\${code.toString(8).padStart(3, '0')}` : ch
  }
  return `(${out})`
}

export function invoiceMoney(amount: number): string {
  return `$${(Math.round(amount * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function longDate(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '')
  return m ? `${MONTHS[Number(m[2]) - 1] ?? ''} ${Number(m[3])}, ${m[1]}` : (iso ?? '').trim()
}

export function buildInvoicePdf(f: InvoicePdfFacts): Uint8Array {
  const ops: string[] = []
  const box = (x: number, top: number, w: number, h: number, color: string) =>
    ops.push(`${color} rg ${x} ${PAGE_H - top - h} ${w} ${h} re f`)
  const text = (x: number, top: number, value: string, size: number, opts: { bold?: boolean; color?: string } = {}) =>
    ops.push(
      `BT ${opts.color ?? INK} rg /${opts.bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(2)} ${(PAGE_H - top).toFixed(2)} Td ${pdfString(value)} Tj ET`,
    )
  const right = (edge: number, top: number, value: string, size: number, opts: { bold?: boolean; color?: string } = {}) =>
    text(edge - widthOf(plain(value), size, opts.bold), top, value, size, opts)

  const R = PAGE_W - M
  box(0, 0, PAGE_W, 96, INK)
  text(M, 46, 'ONFLY AIR', 24, { bold: true, color: GOLD })
  text(M, 66, `${f.phone}  ·  ${f.email}`, 10, { color: CREAM })
  right(R, 50, 'INVOICE', 20, { bold: true, color: CREAM })

  // Bill to, and the numbers a client's accounts team files it under.
  let left = 134
  text(M, left, 'BILL TO', 8.5, { bold: true, color: MUTE })
  left += 18
  text(M, left, f.clientName || 'Client', 13, { bold: true })
  for (const line of (f.billingAddress ?? '').split(/\r?\n|;/).map((l) => l.trim()).filter(Boolean)) {
    for (const part of wrap(line, 10, 250)) text(M, (left += 14), part, 10)
  }
  if (f.invoiceEmail?.trim()) text(M, (left += 14), f.invoiceEmail.trim(), 10, { color: MUTE })

  let side = 134
  const fact = (label: string, value: string | null | undefined) => {
    const v = (value ?? '').trim()
    if (!v) return
    text(330, side, label, 10, { color: MUTE })
    right(R, side, v, 10.5, { bold: true })
    side += 18
  }
  fact('PO number', f.poNumber.replace(/^PO\s*#?\s*/i, ''))
  fact('Invoice date', longDate(f.invoiceDate))
  fact('Due date', longDate(f.dueDate))
  fact('Terms', f.payTerms)
  fact('Vendor number', f.vendorNumber)

  // The one line: the trip, all in.
  let y = Math.max(left, side) + 34
  box(M, y, R - M, 24, INK)
  text(M + 12, y + 16, 'DESCRIPTION', 8.5, { bold: true, color: CREAM })
  right(R - 12, y + 16, 'AMOUNT', 8.5, { bold: true, color: CREAM })
  y += 46
  right(R - 12, y, invoiceMoney(f.amountUsd), 12, { bold: true })
  for (const line of wrap(`Charter flight ${f.route}`, 12, 370, true)) {
    text(M + 12, y, line, 12, { bold: true })
    y += 17
  }
  const details = [
    f.flightDate ? `Date: ${longDate(f.flightDate)}` : '',
    f.aircraftType ? `Aircraft: ${f.aircraftType}` : '',
    ...(f.tailLines ?? []),
    ...(f.detailLines ?? []),
  ].filter((l) => l.trim())
  for (const d of details) {
    for (const line of wrap(d, 10, 370)) {
      text(M + 12, y, line, 10, { color: MUTE })
      y += 14
    }
  }
  y += 8
  box(M, y, R - M, 0.8, LINE)
  y += 30
  text(330, y, 'Total due', 12, { bold: true })
  right(R - 12, y, invoiceMoney(f.amountUsd), 18, { bold: true })

  y += 34
  const pay = f.payLines.flatMap((l) => (l.trim() ? wrap(l, 10.5, R - M - 32) : []))
  box(M, y, R - M, 38 + pay.length * 15, CREAM)
  box(M, y, 3, 38 + pay.length * 15, GOLD)
  text(M + 16, y + 20, 'HOW TO PAY', 8.5, { bold: true, color: MUTE })
  pay.forEach((line, i) => text(M + 16, y + 38 + i * 15, line, 10.5))

  text(M, PAGE_H - 36, `Please put PO ${f.poNumber.replace(/^PO\s*#?\s*/i, '')} on your payment. Thank you for flying with OnFly Air.`, 9, {
    color: MUTE,
  })

  const stream = ops.join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    `<< /Title ${pdfString(`OnFly Air invoice ${f.poNumber}`)} /Producer (OnFly Air) >>`,
  ]
  let file = '%PDF-1.4\n'
  const offsets = objects.map((body, i) => {
    const at = file.length
    file += `${i + 1} 0 obj\n${body}\nendobj\n`
    return at
  })
  const xref = file.length
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  file += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  // Every character above is plain ASCII, so one character is one byte.
  return Uint8Array.from(file, (c) => c.charCodeAt(0))
}

export function bytesToBase64(bytes: Uint8Array): string {
  let raw = ''
  for (const b of bytes) raw += String.fromCharCode(b)
  return btoa(raw)
}
