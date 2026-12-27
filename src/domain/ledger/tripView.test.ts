import { describe, expect, it } from 'vitest'
import { makeBundle, TEST_SETTINGS } from './testKit'
import {
  buildTripRow,
  buildTripRows,
  filterTripRows,
  searchTripRows,
  tripFilterCounts,
} from './tripView'

const S = TEST_SETTINGS
const TODAY = '2030-06-15'

function codes(b: ReturnType<typeof makeBundle>) {
  return buildTripRow(b, S, TODAY).missing.map((m) => m.code)
}

describe('trips table rows', () => {
  it('says what is missing in plain words', () => {
    const noBill = makeBundle({ fundings: [{ source: 'own_cash', funder_name: null }] })
    const row = buildTripRow(noBill, S, TODAY)
    expect(row.missing).toEqual([{ code: 'no_operator_bill', label: 'No operator bill', severity: 'high' }])
    expect(row.needs_attention).toBe(true)

    const noPdf = makeBundle({
      operators: [{ final_cost_cents: 500_000 }],
      fundings: [{ source: 'own_cash', funder_name: null }],
    })
    expect(buildTripRow(noPdf, S, TODAY).missing[0]).toMatchObject({
      code: 'bill_no_pdf',
      label: 'Bill has no PDF',
    })

    const differs = makeBundle({
      operators: [{ final_cost_cents: 512_345, document_path: 'a.pdf', qb_bill_amount_cents: 500_000 }],
      fundings: [{ source: 'own_cash', funder_name: null }],
    })
    expect(buildTripRow(differs, S, TODAY).missing[0]).toMatchObject({
      code: 'final_differs_from_bill',
      label: 'Final invoice differs from bill',
    })
  })

  it('names the operator when a trip has two', () => {
    const b = makeBundle({
      invoice: 1_000_000,
      operators: [
        { final_cost_cents: 300_000, document_path: 'a.pdf' },
        { operator_name: 'Bluebird Aviation' },
      ],
      fundings: [{ source: 'own_cash', funder_name: null }],
    })
    expect(buildTripRow(b, S, TODAY).missing.map((m) => m.label)).toEqual([
      'No operator bill (Bluebird Aviation)',
    ])
  })

  it('does not ask for an operator bill before the trip has flown', () => {
    const b = makeBundle({
      trip: { flight_date: '2030-07-01' },
      fundings: [{ source: 'own_cash', funder_name: null }],
    })
    expect(codes(b)).toEqual([])
  })

  it('flags a missing funding choice, client invoice, operator and bad PO', () => {
    expect(codes(makeBundle({ operators: [{ final_cost_cents: 500_000, document_path: 'a.pdf' }] }))).toEqual([
      'funding_not_chosen',
    ])
    expect(
      codes(
        makeBundle({
          invoice: null,
          operators: [{ final_cost_cents: 500_000, document_path: 'a.pdf' }],
          fundings: [{ source: 'own_cash', funder_name: null }],
        }),
      ),
    ).toEqual(['no_client_invoice'])
    expect(codes(makeBundle({ operators: [] }))).toEqual(['no_operator'])
    expect(codes(makeBundle({ trip: { po: 'TBD', flight_date: '2030-07-01' }, fundings: [{}] }))).toEqual([
      'po_needs_fixing',
    ])
  })

  it('a clean, closed trip has nothing missing', () => {
    const b = makeBundle({
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000, document_path: 'a.pdf', operator_invoice_number: 'A-1' }],
      fundings: [{ source: 'own_cash', funder_name: null }],
      events: [
        { kind: 'operator_payment', amount: 500_000 },
        { kind: 'client_payment', amount: 700_000 },
      ],
    })
    const row = buildTripRow(b, S, TODAY)
    expect(row.missing).toEqual([])
    expect(row.status.closed).toBe(true)
    expect(row.money.margin_cents).toBe(200_000)
  })

  it('old-sheet payments show as information, not as work', () => {
    const b = makeBundle({
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000, document_path: 'a.pdf' }],
      fundings: [{ source: 'own_cash', funder_name: null }],
      events: [
        { kind: 'operator_payment', amount: 500_000, source: 'sheet_import' },
        { kind: 'client_payment', amount: 700_000, source: 'sheet_import' },
      ],
    })
    const row = buildTripRow(b, S, TODAY)
    expect(row.missing).toEqual([
      { code: 'not_confirmed', label: 'Paid per old sheet, not confirmed', severity: 'low' },
    ])
    expect(row.needs_attention).toBe(false)
  })

  it('a closed trip with no PDF is still flagged but is not daily work', () => {
    const open = makeBundle({
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000 }],
      fundings: [{ source: 'own_cash', funder_name: null }],
    })
    const openRow = buildTripRow(open, S, TODAY)
    expect(openRow.missing.find((m) => m.code === 'bill_no_pdf')?.severity).toBe('medium')
    expect(openRow.needs_attention).toBe(true)

    const closed = makeBundle({
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000 }],
      fundings: [{ source: 'own_cash', funder_name: null }],
      events: [
        { kind: 'operator_payment', amount: 500_000, source: 'sheet_import' },
        { kind: 'client_payment', amount: 700_000, source: 'sheet_import' },
      ],
    })
    const closedRow = buildTripRow(closed, S, TODAY)
    expect(closedRow.status.closed).toBe(true)
    expect(closedRow.missing.find((m) => m.code === 'bill_no_pdf')?.severity).toBe('low')
    expect(closedRow.needs_attention).toBe(false)
  })

  it('searches by PO, client, operator or tail', () => {
    const rows = buildTripRows(
      [
        makeBundle({ trip: { po: 'PO #01001', client_name: 'Northwind Parts' } }),
        makeBundle({
          trip: { po: 'PO-ABC-002', client_name: 'Summit Turbines', flight_date: '2030-06-12' },
          operators: [{ operator_name: 'Bluebird Aviation', tail: 'N200BB' }],
        }),
      ],
      S,
      TODAY,
    )
    // Newest flight first.
    expect(rows.map((r) => r.po_written)).toEqual(['PO-ABC-002', 'PO #01001'])
    const find = (q: string) => searchTripRows(rows, q).map((r) => r.po_written)
    expect(find('1001')).toEqual(['PO #01001'])
    expect(find('#01001')).toEqual(['PO #01001'])
    expect(find('abc 2')).toEqual(['PO-ABC-002'])
    expect(find('northwind')).toEqual(['PO #01001'])
    expect(find('bluebird')).toEqual(['PO-ABC-002'])
    expect(find('n200bb')).toEqual(['PO-ABC-002'])
    expect(find('summit bluebird')).toEqual(['PO-ABC-002'])
    expect(find('summit acme')).toEqual([])
    expect(find('  ')).toHaveLength(2)
  })

  it('filters and counts', () => {
    const closed = makeBundle({
      invoice: 700_000,
      operators: [{ final_cost_cents: 500_000, document_path: 'a.pdf' }],
      fundings: [{ source: 'own_cash', funder_name: null }],
      events: [
        { kind: 'operator_payment', amount: 500_000 },
        { kind: 'client_payment', amount: 700_000 },
      ],
    })
    const open = makeBundle({ trip: { po: '1002' } })
    const rows = buildTripRows([closed, open], S, TODAY)
    expect(tripFilterCounts(rows)).toEqual({ all: 2, open: 1, attention: 1, closed: 1 })
    expect(filterTripRows(rows, 'closed').map((r) => r.po_written)).toEqual(['1001'])
    expect(filterTripRows(rows, 'open').map((r) => r.po_written)).toEqual(['1002'])
    expect(filterTripRows(rows, 'attention').map((r) => r.po_written)).toEqual(['1002'])
    expect(filterTripRows(rows, 'all')).toHaveLength(2)
  })
})
