/**
 * Ledger store in demo mode (no Supabase): the view is built from the old
 * financial records, edits last for the session, nothing is saved.
 * All names and amounts here are made up.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import type { FinancialRecord } from '@/domain/financials'
import { tripMoney, type LedgerBundle } from '@/domain/ledger'
import { makeBundle } from '@/domain/ledger/testKit'
import {
  assembleBundles,
  eventFromRow,
  eventToRow,
  inboxFromRow,
  inboxToRow,
  isMissingTableError,
  tripFromRow,
  tripToRow,
  vendorTaxFromRow,
  vendorTaxToRow,
} from '@/lib/db/ledgerDb'
import { listFinancials, upsertFinancial } from '@/lib/financialsStore'
import { booksSnapshotFromJson, defaultCheckRange, sampleBooksSnapshot } from '@/lib/ledgerBooks'
import {
  acceptInboxItem,
  addInboxUpload,
  chooseFunding,
  decideInboxItem,
  dismissInboxItem,
  getLedgerState,
  markW9,
  mergeBookedTrip,
  reopenInboxItem,
  importOldSheetToLive,
  oldSheetTripCount,
  runLedgerCheck,
  subscribeLedger,
  todayUtc,
  updateInboxParsed,
} from '@/lib/ledgerStore'

const TRIP_UUID = '11111111-2222-4333-8444-555555555555'
const RECORD_ID = `trip-${TRIP_UUID}`

function bookedRecord(over: Partial<FinancialRecord> = {}): FinancialRecord {
  return {
    id: RECORD_ID,
    is_legacy: false,
    source: 'quick_dispatch',
    date_of_flight: '2020-03-02',
    operator_po: 'PO #ZQ-77001',
    client_name: 'Northwind Parts',
    route_text: 'KAAA → KBBB',
    aircraft_type: 'Turboprop',
    tail_number: 'N100AA',
    vendor_name: 'Acme Air Charter',
    pay_terms: 'Net 30',
    referral_name: null,
    client_subtotal_pre_tax: null,
    tax_total: 0,
    tax_breakdown: [],
    client_invoiced_amount: 7000,
    vendor_amount: 5000,
    margin: 2000,
    referral_share_amount: 0,
    funded_by: null,
    deposited_to: null,
    check_deposit_number: null,
    jonnys_profits: 0,
    jonny_invested: 0,
    jonny_money_owed: 0,
    jonny_money_returned: 0,
    ofa_profit_per_trip: 0,
    was_it_paid: false,
    vendor_paid: false,
    investor_paid: false,
    has_ofa_seen_profit: false,
    bill_logged_in_qb: false,
    referral_paid_out: false,
    vendor_bill_url: null,
    vendor_bill_verified: false,
    notes: null,
    vendor_lines: [],
    ...over,
  }
}

function wait(ms = 400): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function booked(): LedgerBundle {
  const b = getLedgerState().bundles.find((x) => x.trip.legacy_record_id === RECORD_ID)
  if (!b) throw new Error('booked trip is not in the ledger')
  return b
}

describe('ledger store, demo mode', () => {
  beforeAll(async () => {
    subscribeLedger(() => {})
    upsertFinancial(bookedRecord())
    await wait()
  })

  it('says where the view comes from and builds one trip per record', () => {
    const s = getLedgerState()
    expect(s.mode).toBe('demo')
    expect(s.saves).toBe(false)
    expect(s.can_edit).toBe(true)
    expect(s.notice).toMatch(/Demo mode/)
    expect(s.bundles.length).toBe(listFinancials().length)
  })

  it('a booked trip shows up with its operator, linked to the Trip spine', () => {
    const b = booked()
    expect(b.trip).toMatchObject({ trip_id: TRIP_UUID, source: 'booking', po_key: 'ZQ-77001' })
    expect(b.assignments.map((a) => [a.operator_name, a.quoted_cost_cents, a.final_cost_cents])).toEqual([
      ['Acme Air Charter', 500_000, null],
    ])
    expect(b.fundings).toEqual([])
    expect(tripMoney(b, getLedgerState().settings).margin_cents).toBe(200_000)
  })

  it('an uploaded invoice that passes every rule is accepted on its own', async () => {
    const file = new File(
      [
        'Acme Air Charter\nInvoice #: INV-0077\nPO Number: ZQ-77001\nTail: N100AA\nTotal Due: $5,100.00\nDue Date: 04/01/2020\n',
      ],
      'acme-invoice.txt',
      { type: 'text/plain' },
    )
    const result = await addInboxUpload(file)
    expect(result).toMatchObject({ ok: true })
    expect(result.message).toMatch(/accepted/i)
    const item = getLedgerState().inbox.find((i) => i.file_name === 'acme-invoice.txt')!
    expect(item).toMatchObject({ status: 'accepted', resolved_by: 'auto', source: 'upload' })
    const a = booked().assignments[0]!
    // The bill equals the final invoice.
    expect(a).toMatchObject({
      final_cost_cents: 510_000,
      operator_invoice_number: 'INV-0077',
      invoice_due_date: '2020-04-01',
    })
    expect(tripMoney(booked(), getLedgerState().settings).margin_cents).toBe(190_000)

    const again = await addInboxUpload(file)
    expect(again).toMatchObject({ ok: false })
    expect(again.message).toMatch(/already/)
  })

  it('anything else waits in the queue with a plain reason, until a person decides', async () => {
    const file = new File(
      ['Acme Air Charter\nInvoice #: INV-0078\nPO Number: ZQ-77001\nTotal Due: $900.00\n'],
      'second.txt',
      { type: 'text/plain' },
    )
    await addInboxUpload(file)
    const item = getLedgerState().inbox.find((i) => i.file_name === 'second.txt')!
    expect(item.status).toBe('new')
    const decision = decideInboxItem(item)
    expect(decision.outcome).toBe('exception')
    if (decision.outcome !== 'exception') return
    expect(decision.reason).toBe('second_invoice_one_operator')
    expect(decision.message.length).toBeGreaterThan(10)

    expect(await dismissInboxItem(item.id, 'Sent twice')).toMatchObject({ ok: true })
    expect(getLedgerState().inbox.find((i) => i.id === item.id)).toMatchObject({
      status: 'dismissed',
      resolution_note: 'Sent twice',
    })
    expect(await reopenInboxItem(item.id)).toMatchObject({ ok: true })

    // Fix a field, then accept by hand: the person's decision stands.
    await updateInboxParsed(item.id, { ...item.parsed, amount_cents: 520_000 })
    const a = booked().assignments[0]!
    expect(await acceptInboxItem(item.id, { ledger_trip_id: booked().trip.id, assignment_id: a.id })).toMatchObject({
      ok: true,
    })
    expect(booked().assignments[0]).toMatchObject({
      final_cost_cents: 520_000,
      operator_invoice_number: 'INV-0078',
    })
  })

  it('an invoice with no amount cannot be accepted', async () => {
    await addInboxUpload(new File(['hello'], 'blank.txt', { type: 'text/plain' }))
    const item = getLedgerState().inbox.find((i) => i.file_name === 'blank.txt')!
    const b = booked()
    const r = await acceptInboxItem(item.id, { ledger_trip_id: b.trip.id, assignment_id: b.assignments[0]!.id })
    expect(r).toMatchObject({ ok: false })
    expect(r.message).toMatch(/amount/)
  })

  it('holds the funding choice while the operator has no W-9 on file', async () => {
    const b = booked()
    const a = b.assignments[0]!
    expect(getLedgerState().w9_ready).toBe(true)
    expect(getLedgerState().vendor_tax).toEqual([])
    const held = await chooseFunding({ ledger_trip_id: b.trip.id, assignment_id: a.id, source: 'own_cash' })
    expect(held).toMatchObject({ ok: false })
    expect(held.message).toBe('No W-9 on file for Acme Air Charter. Get one before this bill is paid.')
    expect(booked().fundings).toEqual([])
  })

  it('records a W-9 for the session, which opens the funding choice', async () => {
    const b = booked()
    const a = b.assignments[0]!
    const choose = () => chooseFunding({ ledger_trip_id: b.trip.id, assignment_id: a.id, source: 'card' })

    // Nothing is recorded without a name, or with a date that cannot be right.
    expect(await markW9({ operatorName: '  ', onFile: true })).toMatchObject({ ok: false })
    expect(await markW9({ operatorName: 'Acme Air Charter', onFile: true, receivedOn: '2999-01-01' })).toMatchObject({
      ok: false,
      message: 'The date received cannot be after today.',
    })
    expect(await markW9({ operatorName: 'Acme Air Charter', onFile: true, receivedOn: '2020-02-31' })).toMatchObject({
      ok: false,
    })
    expect(getLedgerState().vendor_tax).toEqual([])

    expect(await markW9({ operatorName: 'Acme Air Charter', onFile: true, receivedOn: '2020-03-01' })).toEqual({
      ok: true,
      message: 'W-9 on file for Acme Air Charter.',
    })
    expect(getLedgerState().vendor_tax).toEqual([
      {
        vendor_key: 'acme air charter',
        display_name: 'Acme Air Charter',
        w9_on_file: true,
        w9_received_on: '2020-03-01',
        exempt: false,
        updated_by: expect.any(String),
        updated_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      },
    ])
    expect(await choose()).toMatchObject({ ok: true })
    expect(booked().fundings[0]).toMatchObject({ source: 'card' })

    // Taking the W-9 off holds the choice again. Exempt on its own opens nothing.
    expect(await markW9({ operatorName: 'acme air charter, llc', onFile: false, exempt: true })).toMatchObject({
      ok: true,
      message: 'W-9 taken off for Acme Air Charter.',
    })
    expect(getLedgerState().vendor_tax).toEqual([
      expect.objectContaining({ display_name: 'Acme Air Charter', w9_on_file: false, w9_received_on: null, exempt: true }),
    ])
    expect(await choose()).toMatchObject({ ok: false })

    // Recorded again with no date: today. Exempt stays as it was until changed.
    expect(await markW9({ operatorName: 'Acme Air Charter', onFile: true })).toMatchObject({ ok: true })
    expect(getLedgerState().vendor_tax[0]).toMatchObject({ w9_on_file: true, w9_received_on: todayUtc(), exempt: true })
    expect(await markW9({ operatorName: 'Acme Air Charter', onFile: true, exempt: false })).toEqual({
      ok: true,
      message: 'Acme Air Charter is no longer marked exempt.',
    })
    expect(getLedgerState().vendor_tax).toHaveLength(1)
    expect(getLedgerState().vendor_tax[0]).toMatchObject({ w9_on_file: true, w9_received_on: todayUtc(), exempt: false })
    expect(await choose()).toMatchObject({ ok: true })
  })

  it('marking an operator exempt says so and is not a W-9', async () => {
    expect(await markW9({ operatorName: 'Example Air LLC', onFile: false, exempt: true })).toEqual({
      ok: true,
      message: 'Example Air LLC is marked exempt from a 1099.',
    })
    const record = () => getLedgerState().vendor_tax.find((r) => r.vendor_key === 'example air')
    expect(record()).toMatchObject({ display_name: 'Example Air LLC', w9_on_file: false, w9_received_on: null, exempt: true })
    expect(await markW9({ operatorName: 'Example Air LLC', onFile: false, exempt: false })).toEqual({
      ok: true,
      message: 'Example Air LLC is no longer marked exempt.',
    })
    expect(record()).toMatchObject({ w9_on_file: false, exempt: false })
    // The other operator's W-9 is untouched.
    expect(getLedgerState().vendor_tax).toHaveLength(2)
  })

  it('records the funding choice and uses the fee rate in settings', async () => {
    const b = booked()
    const a = b.assignments[0]!
    expect(await chooseFunding({ ledger_trip_id: b.trip.id, assignment_id: a.id, source: 'funder', funder_name: 'Harbor Capital' })).toMatchObject({ ok: true })
    let money = tripMoney(booked(), getLedgerState().settings)
    expect(booked().fundings).toHaveLength(1)
    expect(booked().fundings[0]).toMatchObject({ source: 'funder', funder_name: 'Harbor Capital', amount_cents: 520_000, fee_bps: null })
    expect(money.funder_fee_cents).toBe(5_200)

    await chooseFunding({ ledger_trip_id: b.trip.id, assignment_id: a.id, source: 'own_cash' })
    money = tripMoney(booked(), getLedgerState().settings)
    expect(booked().fundings).toHaveLength(1)
    expect(booked().fundings[0]).toMatchObject({ source: 'own_cash', funder_name: null })
    expect(money.funder_fee_cents).toBe(0)
  })

  it('edits survive a rebuild of the in-memory view', async () => {
    upsertFinancial(bookedRecord({ notes: 'touched' }))
    await wait()
    expect(booked().assignments[0]!.final_cost_cents).toBe(520_000)
    expect(booked().fundings[0]!.source).toBe('own_cash')
    expect(
      getLedgerState()
        .vendor_tax.filter((r) => r.w9_on_file)
        .map((r) => r.display_name),
    ).toEqual(['Acme Air Charter'])
  })

  it('the old sheet can only be brought in by a signed-in person', async () => {
    expect(oldSheetTripCount()).toBeGreaterThanOrEqual(1)
    const before = getLedgerState().bundles.length
    const r = await importOldSheetToLive()
    expect(r.ok).toBe(false)
    expect(r.trips).toBe(0)
    expect(r.error).toMatch(/Sign in/)
    expect(getLedgerState().bundles.length).toBe(before)
  })

  it('runs the check against sample books and marks it as a sample', async () => {
    const r = await runLedgerCheck({ from: '2020-01-01', to: '2020-12-31' })
    expect(r.ok).toBe(true)
    const s = getLedgerState()
    expect(s.books?.source).toBe('sample')
    expect(s.books?.warnings.join(' ')).toMatch(/Sample books/)
    expect(s.last_check?.source).toBe('sample')
    expect(s.last_check?.trips_checked).toBeGreaterThanOrEqual(1)
    // A made-up snapshot never becomes ledger facts.
    expect(booked().events).toEqual([])
  })
})

describe('booked trip changes', () => {
  it('update the quote and never undo an accepted invoice or a funding choice', () => {
    const existing = makeBundle({
      trip: { po: '1001', source: 'booking' },
      operators: [{ final_cost_cents: 512_345, operator_invoice_number: 'INV-77', document_path: 'a.pdf' }],
      fundings: [{ source: 'own_cash', funder_name: null }],
      events: [{ kind: 'operator_payment', amount: 512_345 }],
    })
    const fresh = makeBundle({
      trip: { po: '1001', client_name: 'Northwind Parts Ltd' },
      invoice: 800_000,
      operators: [{ quoted_cost_cents: 550_000 }, { operator_name: 'Bluebird Aviation', quoted_cost_cents: 200_000 }],
    })
    const merged = mergeBookedTrip(existing, fresh)
    expect(merged.trip.id).toBe(existing.trip.id)
    expect(merged.trip.client_name).toBe('Northwind Parts Ltd')
    expect(merged.invoice?.amount_cents).toBe(800_000)
    expect(merged.assignments.map((a) => [a.slot, a.quoted_cost_cents, a.final_cost_cents, a.operator_invoice_number])).toEqual([
      [1, 550_000, 512_345, 'INV-77'],
      [2, 200_000, null, null],
    ])
    expect(merged.assignments.every((a) => a.ledger_trip_id === existing.trip.id)).toBe(true)
    expect(merged.fundings).toEqual(existing.fundings)
    expect(merged.events).toEqual(existing.events)

    // An operator dropped from the booking is kept, not deleted.
    const dropped = mergeBookedTrip(merged, makeBundle({ trip: { po: '1001' }, operators: [{}] }))
    expect(dropped.assignments.map((a) => a.slot)).toEqual([1, 2])
  })
})

describe('database rows', () => {
  it('round-trip a trip, an event and an inbox item', () => {
    const b = makeBundle({ events: [{ kind: 'client_payment', amount: 700_000 }] })
    expect(tripFromRow(tripToRow(b.trip))).toEqual(b.trip)
    expect(eventFromRow(eventToRow(b.events[0]!))).toEqual(b.events[0])
    // A trip id that is not a uuid never reaches the uuid column.
    expect(tripToRow({ ...b.trip, trip_id: 'mock-1' }).trip_id).toBeNull()
    expect(tripToRow({ ...b.trip, trip_id: TRIP_UUID }).trip_id).toBe(TRIP_UUID)
    const item = inboxFromRow({
      id: 'x1',
      source: 'email',
      status: 'new',
      received_at: '2030-06-01T00:00:00Z',
      parsed: { amount_cents: '512345', po_text: '1001', junk: true },
      dedupe_key: 'email:1',
    })
    expect(item.parsed).toEqual({
      operator_name: null,
      po_text: '1001',
      tail: null,
      invoice_number: null,
      amount_cents: 512_345,
      due_date: null,
    })
    expect(inboxFromRow(inboxToRow(item))).toEqual(item)
  })

  it('round-trips a vendor tax record, filed under the vendor key', () => {
    const record = {
      vendor_key: 'example air',
      display_name: 'Example Air LLC',
      w9_on_file: true,
      w9_received_on: '2030-01-15',
      exempt: true,
      updated_by: 'Test Person',
      updated_at: '2030-01-15T12:00:00.000Z',
    }
    expect(vendorTaxToRow(record).id).toBe('example air')
    expect(vendorTaxFromRow(vendorTaxToRow(record))).toEqual(record)
    // No W-9 means no received date, whatever the row holds.
    expect(vendorTaxFromRow({ id: 'sample jet', w9_on_file: false, w9_received_on: '2030-01-15' })).toMatchObject({
      vendor_key: 'sample jet',
      w9_on_file: false,
      w9_received_on: null,
      exempt: false,
    })
    expect(vendorTaxFromRow({ id: 'sample jet', w9_on_file: 'yes' }).w9_on_file).toBe(false)
  })

  it('tells a missing table from any other failure', () => {
    expect(
      isMissingTableError(
        new Error("ledger_vendor_tax: Could not find the table 'public.ledger_vendor_tax' in the schema cache"),
      ),
    ).toBe(true)
    expect(isMissingTableError(new Error('ledger_vendor_tax: relation "public.ledger_vendor_tax" does not exist'))).toBe(true)
    expect(isMissingTableError(new Error('ledger_vendor_tax: permission denied for table ledger_vendor_tax'))).toBe(false)
  })

  it('puts flat rows back together as one bundle per trip', () => {
    const one = makeBundle({ trip: { po: '1001' }, operators: [{}, { operator_name: 'Bluebird Aviation' }] })
    const two = makeBundle({ trip: { po: '1002' }, events: [{ kind: 'client_payment', amount: 700_000 }] })
    const draw = { ...two.events[0]!, id: 'draw-1', ledger_trip_id: null, kind: 'owner_draw' as const }
    const { bundles, loose_events } = assembleBundles({
      trips: [one.trip, two.trip],
      assignments: [...two.assignments, ...[...one.assignments].reverse()],
      invoices: [one.invoice!, two.invoice!],
      fundings: [],
      events: [...two.events, draw],
      referrals: [],
    })
    expect(bundles).toHaveLength(2)
    expect(bundles[0]!.assignments.map((a) => a.slot)).toEqual([1, 2])
    expect(bundles[1]!.events).toHaveLength(1)
    expect(loose_events.map((e) => e.id)).toEqual(['draw-1'])
  })
})

describe('books adapter', () => {
  it('checks everything after the locked date, or this year when none is set', () => {
    expect(defaultCheckRange({ books_locked_through: '2029-12-31' }, '2030-06-15')).toEqual({
      from: '2030-01-01',
      to: '2030-06-15',
    })
    expect(defaultCheckRange({ books_locked_through: null }, '2030-06-15')).toEqual({
      from: '2030-01-01',
      to: '2030-06-15',
    })
    expect(defaultCheckRange({ books_locked_through: '2031-12-31' }, '2030-06-15').from).toBe('2030-06-15')
  })

  it('reads a snapshot without trusting its shape', () => {
    const snap = booksSnapshotFromJson(
      {
        invoices: [{ id: 3, doc_number: ' 1001 ', total_cents: '700000', balance_cents: 0, txn_date: '2030-06-10T00:00:00Z' }, { doc_number: 'no id' }],
        bills: [{ id: 'b1', has_attachment: 'yes', total_cents: 500000 }],
        payments: [
          { id: 'p1', type: 'Payment', cleared: 'cleared', links: [{ type: 'Invoice', id: 3, amount_cents: 700000 }, { type: 'Other', id: 9 }] },
          { id: 'p2', type: 'JournalEntry' },
        ],
        funder_liability_cents: 'n/a',
        cash_balance_cents: 1234567,
        warnings: ['Gross profit report failed'],
      },
      { from: '2030-01-01', to: '2030-06-30' },
      '2030-06-30',
    )
    expect(snap.source).toBe('quickbooks')
    expect(snap.invoices).toEqual([
      { id: '3', doc_number: '1001', customer: null, total_cents: 700_000, balance_cents: 0, txn_date: '2030-06-10', due_date: null },
    ])
    expect(snap.bills[0]!.has_attachment).toBeNull()
    expect(snap.payments).toHaveLength(1)
    expect(snap.payments[0]!.links).toEqual([{ type: 'Invoice', id: '3', amount_cents: 700_000 }])
    expect(snap.funder_liability_cents).toBeNull()
    expect(snap.cash_balance_cents).toBe(1_234_567)
    expect(snap.from).toBe('2030-01-01')
    expect(snap.warnings).toEqual(['Gross profit report failed'])
  })

  it('sample books are marked as a sample and stay inside the period', () => {
    const settings = getLedgerState().settings
    const bundles = [
      makeBundle({ trip: { po: '1001', flight_date: '2030-06-10' }, operators: [{ final_cost_cents: 500_000 }] }),
      makeBundle({ trip: { po: '1002', flight_date: '2029-06-10' } }),
    ]
    const snap = sampleBooksSnapshot(bundles, settings, { from: '2030-01-01', to: '2030-12-31' }, '2030-12-31')
    expect(snap.source).toBe('sample')
    expect(snap.invoices.map((i) => i.doc_number)).toEqual(['1001'])
    expect(snap.bills.map((b) => b.doc_number)).toEqual(['1001'])
    expect(snap.cash_balance_cents).toBeNull()
  })
})
