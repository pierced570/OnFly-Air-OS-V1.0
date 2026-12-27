import { describe, expect, it } from 'vitest'
import {
  checkWriteGuardrails,
  idempotencyKey,
  planTripPostings,
  type PlannedPosting,
  type PostingAction,
} from './postingPlan'
import { makeBundle, TEST_SETTINGS } from './testKit'

const S = TEST_SETTINGS // books locked through 2029-12-31; reconciled through 2030-05-31

function byAction(plan: PlannedPosting[], action: PostingAction): PlannedPosting[] {
  return plan.filter((p) => p.action === action)
}

describe('QuickBooks posting plan — dry run', () => {
  it('lists what each ledger fact would post, in order', () => {
    const b = makeBundle({
      invoice: 700_000,
      operators: [{ quoted_cost_cents: 500_000 }],
      fundings: [{ amount_cents: 500_000 }],
    })
    const plan = planTripPostings(b, S)
    expect(plan.map((p) => [p.action, p.mode])).toEqual([
      ['create_invoice', 'would_post'],
      ['create_bill', 'would_post'],
      ['match_bill_payment', 'wait_for_bank_feed'],
      ['match_funder_deposit', 'wait_for_bank_feed'],
      ['match_funder_repayment', 'wait_for_bank_feed'],
      ['match_client_payment', 'wait_for_bank_feed'],
    ])
    const [invoice, bill] = plan
    expect(invoice).toMatchObject({
      entity: 'Invoice',
      doc_number: '1001',
      party: 'Northwind Parts',
      amount_cents: 700_000,
      lines: [{ account: 'Services', amount_cents: 700_000 }],
    })
    expect(bill).toMatchObject({
      entity: 'Bill',
      doc_number: '1001',
      party: 'Acme Air Charter',
      amount_cents: 500_000,
      lines: [{ account: 'Cost of goods sold', amount_cents: 500_000 }],
    })
  })

  it('numbers the second operator bill PO-B', () => {
    const b = makeBundle({
      trip: { po: 'PO #01001' },
      operators: [{}, { operator_name: 'Bluebird Aviation', quoted_cost_cents: 200_000 }],
    })
    const bills = byAction(planTripPostings(b, S), 'create_bill')
    expect(bills.map((p) => p.doc_number)).toEqual(['01001', '01001-B'])
    expect(bills[1]!.party).toBe('Bluebird Aviation')
  })

  it('when the invoice arrives: bill is set to the final amount and the PDF attached', () => {
    const b = makeBundle({
      operators: [
        {
          quoted_cost_cents: 500_000,
          final_cost_cents: 512_345,
          operator_invoice_number: 'INV-77',
          document_path: 'inbox/a.pdf',
          qb_bill_id: 'B1',
          qb_bill_doc_number: '1001',
          qb_bill_amount_cents: 500_000,
        },
      ],
    })
    const plan = planTripPostings(b, S)
    expect(byAction(plan, 'create_bill')[0]!.mode).toBe('in_quickbooks')
    const update = byAction(plan, 'update_bill')[0]!
    expect(update.mode).toBe('would_post')
    expect(update.operation).toBe('update')
    expect(update.amount_cents).toBe(512_345)
    expect(byAction(plan, 'attach_bill_pdf')[0]!.mode).toBe('would_post')

    // Once QuickBooks matches, there is nothing left to post.
    b.assignments[0]!.qb_bill_amount_cents = 512_345
    const settled = planTripPostings(b, S, { bill_has_attachment: () => true })
    expect(byAction(settled, 'update_bill')[0]!.mode).toBe('in_quickbooks')
    expect(byAction(settled, 'attach_bill_pdf')[0]!.mode).toBe('in_quickbooks')
  })

  it('never plans a payment: money moves are matched in the bank feed', () => {
    const b = makeBundle({ fundings: [{ amount_cents: 500_000 }] })
    const plan = planTripPostings(b, S)
    const moves = plan.filter((p) =>
      ['Payment', 'BillPayment', 'Deposit', 'Purchase'].includes(p.entity),
    )
    expect(moves.length).toBe(4)
    expect(moves.every((p) => p.mode === 'wait_for_bank_feed')).toBe(true)
    expect(plan.some((p) => p.operation === 'delete' || p.operation === 'void')).toBe(false)
  })

  it('splits the funder repayment into the advance and the fee', () => {
    const b = makeBundle({
      operators: [{ final_cost_cents: 967_593, quoted_cost_cents: 967_593 }],
      fundings: [{ amount_cents: 967_593 }],
    })
    const repay = byAction(planTripPostings(b, S), 'match_funder_repayment')[0]!
    expect(repay.amount_cents).toBe(977_269)
    expect(repay.lines).toEqual([
      { account: 'Lines of credit', amount_cents: 967_593, description: 'Advance repaid' },
      { account: 'Commissions & fees', amount_cents: 9_676, description: 'Fee' },
    ])
    const deposit = byAction(planTripPostings(b, S), 'match_funder_deposit')[0]!
    expect(deposit.memo).toBe('1001')
    expect(deposit.summary).toContain('Funder Clearing')
  })

  it('builds the same key every time for the same PO, operator and invoice number', () => {
    const key = idempotencyKey({
      po_key: '1001',
      operator: 'Acme Air Charter, LLC',
      invoice_number: 'inv-77',
      action: 'update_bill',
    })
    expect(key).toBe('1001|acme-air-charter|INV77|update_bill')
    expect(
      idempotencyKey({ po_key: '1001', operator: 'ACME AIR CHARTER', invoice_number: 'INV 77', action: 'update_bill' }),
    ).toBe(key)
    expect(idempotencyKey({ po_key: '1001', action: 'create_invoice' })).toBe('1001|-|-|create_invoice')

    const b = makeBundle({ operators: [{}, { operator_name: 'Bluebird Aviation' }] })
    const keys = planTripPostings(b, S).map((p) => p.idempotency_key)
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe('guardrails', () => {
  const ok = { operation: 'create' as const, entity: 'Bill' as const, txn_date: '2030-06-10', accounts: ['Cost of goods sold'] }

  it('allows an ordinary entry dated after the lock', () => {
    expect(checkWriteGuardrails(ok, S)).toEqual([])
  })

  it('refuses everything while the locked date is not set', () => {
    const codes = checkWriteGuardrails(ok, { ...S, books_locked_through: null }).map((g) => g.code)
    expect(codes).toEqual(['lock_date_not_set'])
    const b = makeBundle()
    const plan = planTripPostings(b, { ...S, books_locked_through: null })
    expect(plan.filter((p) => p.mode === 'would_post')).toEqual([])
    expect(byAction(plan, 'create_invoice')[0]!.mode).toBe('blocked')
  })

  it('refuses anything dated on or before the locked date', () => {
    expect(checkWriteGuardrails({ ...ok, txn_date: '2029-12-31' }, S).map((g) => g.code)).toContain('books_locked')
    expect(checkWriteGuardrails({ ...ok, txn_date: '2030-01-01' }, S).map((g) => g.code)).not.toContain(
      'books_locked',
    )
    const old = makeBundle({ trip: { flight_date: '2029-11-02' }, invoice: { issued_on: '2029-11-02' } })
    const plan = planTripPostings(old, S)
    const invoice = byAction(plan, 'create_invoice')[0]!
    expect(invoice.mode).toBe('blocked')
    expect(invoice.blocked_by.map((g) => g.code)).toContain('books_locked')
  })

  it('refuses entries inside the reconciled period on the reconciled accounts', () => {
    const inPeriod = { ...ok, txn_date: '2030-05-20' }
    // A bill does not touch the bank account, so it is allowed…
    expect(checkWriteGuardrails(inPeriod, S)).toEqual([])
    // …an entry on the reconciled account is not.
    expect(
      checkWriteGuardrails({ ...inPeriod, accounts: ['main checking'] }, S).map((g) => g.code),
    ).toEqual(['reconciled_period'])
    // With no accounts listed, the whole period is closed.
    expect(
      checkWriteGuardrails(inPeriod, { ...S, reconciled_accounts: [] }).map((g) => g.code),
    ).toEqual(['reconciled_period'])
    expect(checkWriteGuardrails({ ...ok, txn_date: '2030-06-01', accounts: ['Main Checking'] }, S)).toEqual([])
  })

  it('never deletes or voids', () => {
    for (const operation of ['delete', 'void'] as const) {
      expect(checkWriteGuardrails({ ...ok, operation }, S).map((g) => g.code)).toEqual(['no_delete_or_void'])
    }
  })

  it('never creates a payment by hand', () => {
    for (const entity of ['Payment', 'BillPayment'] as const) {
      expect(checkWriteGuardrails({ ...ok, entity }, S).map((g) => g.code)).toEqual(['no_hand_made_payment'])
    }
  })

  it('refuses an entry with no date', () => {
    expect(checkWriteGuardrails({ ...ok, txn_date: null }, S).map((g) => g.code)).toEqual(['no_date'])
  })

  it('blocks postings for a trip whose PO cannot be trusted', () => {
    const noPo = makeBundle({ trip: { po: 'TBD' } })
    const plan = planTripPostings(noPo, S)
    expect(byAction(plan, 'create_invoice')[0]!.blocked_by.map((g) => g.code)).toContain('po_unusable')
    expect(byAction(plan, 'create_bill')[0]!.mode).toBe('blocked')

    const clash = makeBundle({ trip: { po_collision: true } })
    expect(byAction(planTripPostings(clash, S), 'create_bill')[0]!.blocked_by[0]!.message).toMatch(/same PO/)

    const long = makeBundle({ trip: { po: 'ABCDEFGHIJ-KLMNOPQRS-1' } })
    expect(byAction(planTripPostings(long, S), 'create_invoice')[0]!.blocked_by.map((g) => g.code)).toContain(
      'doc_number_too_long',
    )
  })
})
