/**
 * OFA Financials CSV + missing-bills rows for ZIP export.
 * Pure TypeScript — one row per trip; bill slots per vendor line.
 */

import {
  aircraftOperatorLines,
  ensureVendorLines,
  type ComputedFinancial,
  type FinancialVendorLine,
} from '@/domain/financials'

function csvEscape(v: string): string {
  if (/[",\n\r]/.test(v)) return `"${v.replace(/"/g, '""')}"`
  return v
}

function money(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return ''
  return (Math.round(n * 100) / 100).toFixed(2)
}

function yesNo(v: boolean): string {
  return v ? 'Yes' : 'No'
}

export type FinancialBillSlot = {
  record_id: string
  operator_label: string
  vendor_name: string
  amount: number
  tail: string
  aircraft_type: string
  route: string
  po: string
  client: string
  flight_date: string
  bill_url: string | null
  bill_logged_in_qb: boolean
  /** Filename stem inside vendor_bills/ */
  file_stem: string
  missing: boolean
}

function slotStem(r: ComputedFinancial, line: FinancialVendorLine, idx: number): string {
  const po = (r.operator_po || r.po_number || r.id).replace(/[^\w.-]+/g, '_')
  const date = (r.date_of_flight || 'nodate').replace(/[^\d-]+/g, '')
  const slot =
    line.operator_slot === 2 || idx === 1 ? 'operator2' : `operator${idx + 1}`
  return `${date}_${po}_${slot}`
}

export function buildFinancialBillSlots(
  rows: ComputedFinancial[],
): FinancialBillSlot[] {
  const out: FinancialBillSlot[] = []
  for (const r of rows) {
    const lines = ensureVendorLines(r)
    const aircraft = aircraftOperatorLines(lines)
    const focus = aircraft.length ? aircraft : lines
    focus.forEach((line, idx) => {
      const url = line.vendor_bill_url?.trim() || null
      out.push({
        record_id: r.id,
        operator_label:
          line.operator_slot === 2
            ? 'Operator 2'
            : aircraft.length > 1
              ? 'Operator 1'
              : 'Operator',
        vendor_name: line.vendor_name || r.vendor_name || '',
        amount: line.amount || 0,
        tail: line.tail_number || '',
        aircraft_type: line.aircraft_type || '',
        route: r.route_text || '',
        po: r.operator_po || r.po_number || '',
        client: r.client_name || '',
        flight_date: r.date_of_flight || '',
        bill_url: url,
        bill_logged_in_qb: line.bill_logged_in_qb,
        file_stem: slotStem(r, line, idx),
        missing: !url,
      })
    })
  }
  return out
}

export function buildFinancialsLedgerCsv(rows: ComputedFinancial[]): string {
  const headers = [
    'Flight Date',
    'PO',
    'Client',
    'Route',
    'Operator 1',
    'Aircraft 1',
    'Tail 1',
    'Operator 1 Cost',
    'Operator 1 Paid',
    'Operator 1 Logged in QB',
    'Vendor Bill File / Status',
    'Operator 2',
    'Aircraft 2',
    'Tail 2',
    'Operator 2 Cost',
    'Operator 2 Paid',
    'Operator 2 Logged in QB',
    'Operator 2 Bill File / Status',
    'Client Charged',
    'Combined Operator Cost',
    'Margin',
    'Funded By',
    'Investor Owed',
    'Client Paid',
  ]

  const lines = [headers.join(',')]
  for (const r of rows) {
    const aircraft = aircraftOperatorLines(ensureVendorLines(r))
    const op1 = aircraft[0]
    const op2 = aircraft[1]
    const bill1 = op1?.vendor_bill_url
      ? `vendor_bills/${slotStem(r, op1, 0)}`
      : op1
        ? 'MISSING BILL'
        : ''
    const bill2 = op2?.vendor_bill_url
      ? `vendor_bills/${slotStem(r, op2, 1)}`
      : op2
        ? 'MISSING BILL'
        : ''
    lines.push(
      [
        r.date_of_flight ?? '',
        r.operator_po ?? r.po_number ?? '',
        r.client_name ?? '',
        r.route_text ?? '',
        op1?.vendor_name ?? r.vendor_name ?? '',
        op1?.aircraft_type ?? r.aircraft_type ?? '',
        op1?.tail_number ?? r.tail_number ?? '',
        money(op1?.amount ?? (op2 ? null : r.vendor_amount)),
        yesNo(op1?.vendor_paid ?? r.vendor_paid),
        yesNo(op1?.bill_logged_in_qb ?? r.bill_logged_in_qb),
        bill1,
        op2?.vendor_name ?? '',
        op2?.aircraft_type ?? '',
        op2?.tail_number ?? '',
        money(op2?.amount),
        op2 ? yesNo(op2.vendor_paid) : '',
        op2 ? yesNo(op2.bill_logged_in_qb) : '',
        bill2,
        money(r.client_invoiced_amount),
        money(r.vendor_amount),
        money(r.margin),
        r.funded_by ?? '',
        money(r.jonny_money_owed),
        yesNo(r.was_it_paid),
      ]
        .map((c) => csvEscape(String(c)))
        .join(','),
    )
  }
  return lines.join('\n')
}

/** Missing-bills CSV — one row per missing operator bill, sorted by flight date. */
export function buildMissingBillsCsv(slots: FinancialBillSlot[]): string {
  const missing = slots
    .filter((s) => s.missing)
    .slice()
    .sort((a, b) => (a.flight_date || '').localeCompare(b.flight_date || ''))
  const headers = [
    'Flight Date',
    'PO',
    'Client',
    'Operator',
    'Route',
    'Aircraft',
    'Tail',
    'Operator Paid',
    'Bill in QB?',
    'Issue',
  ]
  const lines = [headers.join(',')]
  for (const s of missing) {
    lines.push(
      [
        s.flight_date,
        s.po,
        s.client,
        s.vendor_name || s.operator_label,
        s.route,
        s.aircraft_type,
        s.tail,
        // Guide caveat: this column historically holds the cost amount.
        money(s.amount),
        yesNo(s.bill_logged_in_qb),
        'MISSING BILL',
      ]
        .map((c) => csvEscape(String(c)))
        .join(','),
    )
  }
  return lines.join('\n')
}

export function guessBillExtension(url: string, contentType?: string | null): string {
  const path = url.split('?')[0] ?? url
  const m = path.match(/\.([a-z0-9]{3,4})$/i)
  if (m) return m[1]!.toLowerCase()
  const ct = (contentType || '').toLowerCase()
  if (ct.includes('pdf')) return 'pdf'
  if (ct.includes('png')) return 'png'
  if (ct.includes('webp')) return 'webp'
  if (ct.includes('jpeg') || ct.includes('jpg')) return 'jpg'
  return 'bin'
}
