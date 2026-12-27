import { describe, expect, it } from 'vitest'
import {
  applyAcceptedInvoice,
  decideOperatorInvoice,
  EMPTY_PARSED_INVOICE,
  inboxItemsFromTripDocuments,
  mergeInbox,
  parsedFromOperatorMeta,
  type InboxItem,
  type ParsedOperatorInvoice,
} from './intake'
import { makeBundle, TEST_SETTINGS } from './testKit'

const S = TEST_SETTINGS

function parsed(over: Partial<ParsedOperatorInvoice> = {}): ParsedOperatorInvoice {
  return {
    operator_name: 'Acme Air Charter',
    po_text: 'PO #1001',
    tail: 'N100AA',
    invoice_number: 'INV-77',
    amount_cents: 500_000,
    due_date: '2030-07-01',
    ...over,
  }
}

describe('operator invoice intake', () => {
  it('accepts on its own when PO, operator and amount all line up', () => {
    const b = makeBundle()
    const d = decideOperatorInvoice({ parsed: parsed(), bundles: [b], settings: S })
    expect(d.outcome).toBe('auto_accept')
    if (d.outcome === 'auto_accept') {
      expect(d.target.assignment_id).toBe(b.assignments[0]!.id)
      expect(d.variance_bps).toBe(0)
    }
  })

  it('accepts an amount inside the allowed distance from the quote', () => {
    const b = makeBundle()
    // Quote 5,000.00; limit 5% → 5,250.00 is the edge.
    const edge = decideOperatorInvoice({
      parsed: parsed({ amount_cents: 525_000 }),
      bundles: [b],
      settings: S,
    })
    expect(edge.outcome).toBe('auto_accept')
    const over = decideOperatorInvoice({
      parsed: parsed({ amount_cents: 525_100 }),
      bundles: [b],
      settings: S,
    })
    expect(over.outcome).toBe('exception')
    if (over.outcome === 'exception') {
      expect(over.reason).toBe('amount_variance')
      expect(over.suggestion?.assignment_id).toBe(b.assignments[0]!.id)
      expect(over.message).toContain('$5,251.00')
      expect(over.message).toContain('$5,000.00')
    }
  })

  it('uses the configured threshold', () => {
    const b = makeBundle()
    const d = decideOperatorInvoice({
      parsed: parsed({ amount_cents: 540_000 }),
      bundles: [b],
      settings: { invoice_variance_bps: 1000 },
    })
    expect(d.outcome).toBe('auto_accept')
  })

  it('reads the PO however it was typed', () => {
    const b = makeBundle({ trip: { po: 'PO #01001' } })
    for (const po of ['1001', 'po# 1001', 'PO-01001', 'P.O. 1001']) {
      const d = decideOperatorInvoice({ parsed: parsed({ po_text: po }), bundles: [b], settings: S })
      expect(d.outcome, po).toBe('auto_accept')
    }
  })

  it('no PO match → exception, with a suggestion only when one trip clearly fits', () => {
    const b = makeBundle()
    const d = decideOperatorInvoice({
      parsed: parsed({ po_text: 'PO 9999' }),
      bundles: [b],
      settings: S,
    })
    expect(d.outcome).toBe('exception')
    if (d.outcome === 'exception') {
      expect(d.reason).toBe('no_po_match')
      // Same operator and tail: offered, never applied.
      expect(d.suggestion?.assignment_id).toBe(b.assignments[0]!.id)
    }

    const blank = decideOperatorInvoice({
      parsed: parsed({ po_text: null, operator_name: 'Somebody Else', tail: null }),
      bundles: [b],
      settings: S,
    })
    expect(blank.outcome).toBe('exception')
    if (blank.outcome === 'exception') {
      expect(blank.reason).toBe('no_po_match')
      expect(blank.suggestion).toBeNull()
    }
  })

  it('never suggests when two trips fit equally well', () => {
    const a = makeBundle({ trip: { po: '2001' } })
    const b = makeBundle({ trip: { po: '2002' } })
    const d = decideOperatorInvoice({
      parsed: parsed({ po_text: 'N/A' }),
      bundles: [a, b],
      settings: S,
    })
    expect(d.outcome).toBe('exception')
    if (d.outcome === 'exception') expect(d.suggestion).toBeNull()
  })

  it('duplicate invoice number → exception', () => {
    const b = makeBundle({
      operators: [{ final_cost_cents: 500_000, operator_invoice_number: 'INV-077' }],
    })
    const other = makeBundle({ trip: { po: '1002' } })
    const d = decideOperatorInvoice({
      parsed: parsed({ po_text: '1002', invoice_number: 'inv 77' }),
      bundles: [b, other],
      settings: S,
    })
    expect(d.outcome).toBe('exception')
    if (d.outcome === 'exception') {
      expect(d.reason).toBe('duplicate_invoice_number')
      expect(d.message).toContain('1001')
    }
  })

  it('the same invoice number from a different operator is not a duplicate', () => {
    const b = makeBundle({
      operators: [{ final_cost_cents: 500_000, operator_invoice_number: '77', operator_name: 'Bluebird Aviation' }],
    })
    const other = makeBundle({ trip: { po: '1002' } })
    const d = decideOperatorInvoice({
      parsed: parsed({ po_text: '1002', invoice_number: '77' }),
      bundles: [b, other],
      settings: S,
    })
    expect(d.outcome).toBe('auto_accept')
  })

  it('second invoice on a one-operator trip → exception', () => {
    const b = makeBundle({
      operators: [{ final_cost_cents: 500_000, operator_invoice_number: 'INV-1' }],
    })
    const d = decideOperatorInvoice({
      parsed: parsed({ invoice_number: 'INV-2' }),
      bundles: [b],
      settings: S,
    })
    expect(d.outcome).toBe('exception')
    if (d.outcome === 'exception') {
      expect(d.reason).toBe('second_invoice_one_operator')
      expect(d.message).toContain('INV-1')
    }
  })

  it('on a two-operator trip, each invoice goes to its own operator', () => {
    const b = makeBundle({
      operators: [
        { quoted_cost_cents: 300_000 },
        { quoted_cost_cents: 200_000, operator_name: 'Bluebird Aviation', tail: 'N200BB' },
      ],
    })
    const second = decideOperatorInvoice({
      parsed: parsed({ operator_name: 'Bluebird Aviation LLC', amount_cents: 200_000, tail: 'N200BB' }),
      bundles: [b],
      settings: S,
    })
    expect(second.outcome).toBe('auto_accept')
    if (second.outcome === 'auto_accept') expect(second.target.slot).toBe(2)

    // "PO-B" names the second operator outright.
    const bySuffix = decideOperatorInvoice({
      parsed: parsed({ po_text: '1001-B', operator_name: null, amount_cents: 200_000, tail: null }),
      bundles: [b],
      settings: S,
    })
    expect(bySuffix.outcome).toBe('auto_accept')
    if (bySuffix.outcome === 'auto_accept') expect(bySuffix.target.slot).toBe(2)
  })

  it('a third invoice on a two-operator trip → exception', () => {
    const b = makeBundle({
      operators: [
        { final_cost_cents: 300_000, quoted_cost_cents: 300_000, operator_invoice_number: 'A-1' },
        {
          final_cost_cents: 200_000,
          quoted_cost_cents: 200_000,
          operator_invoice_number: 'B-1',
          operator_name: 'Bluebird Aviation',
        },
      ],
    })
    const d = decideOperatorInvoice({
      parsed: parsed({ invoice_number: 'A-2', amount_cents: 300_000 }),
      bundles: [b],
      settings: S,
    })
    expect(d.outcome).toBe('exception')
    if (d.outcome === 'exception') expect(d.reason).toBe('extra_invoice')
  })

  it('an operator that is not on the trip → exception, never a guess', () => {
    const b = makeBundle()
    const d = decideOperatorInvoice({
      parsed: parsed({ operator_name: 'Cirrus Ridge Aviation', tail: 'N999ZZ' }),
      bundles: [b],
      settings: S,
    })
    expect(d.outcome).toBe('exception')
    if (d.outcome === 'exception') {
      expect(d.reason).toBe('operator_mismatch')
      expect(d.message).toContain('Acme Air Charter')
    }
  })

  it('two trips on one PO → exception', () => {
    const a = makeBundle()
    const b = makeBundle()
    const d = decideOperatorInvoice({ parsed: parsed(), bundles: [a, b], settings: S })
    expect(d.outcome).toBe('exception')
    if (d.outcome === 'exception') expect(d.reason).toBe('po_ambiguous')
  })

  it('no amount, or no quote to compare → exception', () => {
    const b = makeBundle()
    const noAmount = decideOperatorInvoice({
      parsed: parsed({ amount_cents: null }),
      bundles: [b],
      settings: S,
    })
    expect(noAmount.outcome === 'exception' && noAmount.reason).toBe('missing_amount')

    const noQuote = makeBundle({ operators: [{ quoted_cost_cents: 0 }] })
    const d = decideOperatorInvoice({ parsed: parsed(), bundles: [noQuote], settings: S })
    expect(d.outcome === 'exception' && d.reason).toBe('no_quote_to_compare')
  })

  it('an invoice handed in against a trip needs no PO', () => {
    const b = makeBundle({ trip: { trip_id: 'spine-1' } })
    const d = decideOperatorInvoice({
      parsed: parsed({ po_text: null }),
      trip_id: 'spine-1',
      bundles: [b],
      settings: S,
    })
    expect(d.outcome).toBe('auto_accept')
  })

  it('the bill equals the final invoice', () => {
    const b = makeBundle()
    const a = b.assignments[0]!
    const updated = applyAcceptedInvoice(
      a,
      parsed({ amount_cents: 512_345 }),
      { bucket: 'operator-docs', path: 'inbox/x.pdf' },
      '2030-06-20T10:00:00Z',
    )
    expect(updated.final_cost_cents).toBe(512_345)
    expect(updated.quoted_cost_cents).toBe(500_000)
    expect(updated.operator_invoice_number).toBe('INV-77')
    expect(updated.invoice_due_date).toBe('2030-07-01')
    expect(updated.document_path).toBe('inbox/x.pdf')
    expect(updated.document_bucket).toBe('operator-docs')
    expect(() =>
      applyAcceptedInvoice(a, { ...EMPTY_PARSED_INVOICE }, { bucket: null, path: null }, '2030-06-20T10:00:00Z'),
    ).toThrow()
  })
})

describe('invoice inbox sources', () => {
  it('reads what the operator typed in the operator app', () => {
    expect(
      parsedFromOperatorMeta({
        operator_name: ' Acme Air Charter ',
        invoice_number: 'INV-77',
        amount: '5,123.45',
        due_date: '2030-07-01T00:00:00Z',
      }),
    ).toEqual({
      operator_name: 'Acme Air Charter',
      po_text: null,
      tail: null,
      invoice_number: 'INV-77',
      amount_cents: 512_345,
      due_date: '2030-07-01',
    })
    expect(parsedFromOperatorMeta({ amount: 5123.45 }).amount_cents).toBe(512_345)
    expect(parsedFromOperatorMeta(null)).toEqual(EMPTY_PARSED_INVOICE)
  })

  it('picks up operator invoices handed in as trip documents', () => {
    const items = inboxItemsFromTripDocuments([
      {
        id: 'spine-1',
        po: 'PO #1001',
        documents: [
          { id: 'd1', kind: 'pod', title: 'POD', at: '2030-06-11T00:00:00Z', url: 'spine-1/pod/1.jpg' },
          {
            id: 'd2',
            kind: 'operator_invoice',
            title: 'invoice.pdf',
            at: '2030-06-12T09:00:00Z',
            url: 'spine-1/operator_invoice/1_invoice.pdf',
            meta: { operator_name: 'Acme Air Charter', invoice_number: 'INV-77', amount: 5000, due_date: '2030-07-01' },
          },
          {
            id: 'd3',
            kind: 'operator_invoice',
            title: 'photo',
            at: '2030-06-12T10:00:00Z',
            url: 'data:image/jpeg;base64,AAAA',
            parsed: { operator_name: 'Bluebird Aviation', amount: '2,000.00' },
          },
        ],
      },
      { id: 'spine-2', documents: null },
    ])
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      id: 'doc:d2',
      source: 'operator_app',
      status: 'new',
      trip_id: 'spine-1',
      storage_bucket: 'trip-docs',
      storage_path: 'spine-1/operator_invoice/1_invoice.pdf',
      dedupe_key: 'doc:d2',
    })
    expect(items[0]!.parsed).toMatchObject({ po_text: 'PO #1001', amount_cents: 500_000 })
    // An inline photo is not a stored file.
    expect(items[1]!.storage_path).toBeNull()
    expect(items[1]!.parsed.amount_cents).toBe(200_000)
  })

  it('a decision already made is never shown as new again', () => {
    const [derived] = inboxItemsFromTripDocuments([
      { id: 't', documents: [{ id: 'd2', kind: 'operator_invoice', at: '2030-06-12T09:00:00Z' }] },
    ])
    const stored: InboxItem = { ...derived!, id: 'row-1', status: 'accepted' }
    const merged = mergeInbox([stored], [derived!])
    expect(merged).toHaveLength(1)
    expect(merged[0]!.status).toBe('accepted')
  })
})
