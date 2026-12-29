/**
 * Ledger store in demo mode (no Supabase): the view is built from the old
 * financial records, edits last for the session, nothing is saved.
 * All names and amounts here are made up.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import type { FinancialRecord } from '@/domain/financials'
import { CLOSED_PERIODS, addDays, clientPay, operatorPays, tripMarkId, tripMoney, typedTaxCents, type LedgerBundle, type TripMark } from '@/domain/ledger'
import { makeBundle } from '@/domain/ledger/testKit'
import {
  assembleBundles,
  eventFromRow,
  eventToRow,
  inboxFromRow,
  inboxToRow,
  isMissingTableError,
  tripFromRow,
  tripMarkFromRow,
  tripMarkToRow,
  tripToRow,
} from '@/lib/db/ledgerDb'
import { listFinancials, upsertFinancial } from '@/lib/financialsStore'
import {
  __resetLedgerStoreForTests,
  acceptInboxItem,
  addInboxUpload,
  chooseFunding,
  clearTripMark,
  decideInboxItem,
  dismissInboxItem,
  getLedgerState,
  markClientInvoiced,
  markClientPaid,
  markOperatorPaid,
  mergeBookedTrip,
  reopenInboxItem,
  importOldSheetToLive,
  oldSheetTripCount,
  setTypedTax,
  subscribeLedger,
  todayUtc,
  updateInboxParsed,
} from '@/lib/ledgerStore'

/** Days after the last closed period, so the booked trip here is not locked. */
const day = (n: number) => addDays(CLOSED_PERIODS.reconciled_through, 2 + n)
const FLIGHT = day(0)

const TRIP_UUID = '11111111-2222-4333-8444-555555555555'
const RECORD_ID = `trip-${TRIP_UUID}`

function bookedRecord(over: Partial<FinancialRecord> = {}): FinancialRecord {
  return {
    id: RECORD_ID,
    is_legacy: false,
    source: 'quick_dispatch',
    date_of_flight: FLIGHT,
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

/** The hand marks on the booked trip. */
function marks(): TripMark[] {
  const id = booked().trip.id
  return getLedgerState().marks.filter((m) => m.ledger_trip_id === id)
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
    expect(s.notice).toMatch(/Sample trips/)
    // Nothing on this screen names QuickBooks as something to connect.
    expect(s.notice).not.toMatch(/QuickBooks/i)
    expect(s.marks_ready).toBe(true)
    expect(s.marks).toEqual([])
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

  it('records the funding choice, with no paperwork in the way, and uses the fee rate in settings', async () => {
    const b = booked()
    const a = b.assignments[0]!
    expect(b.fundings).toEqual([])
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
  })

  it('marks the client invoiced, then paid, by hand', async () => {
    const trip = booked().trip.id
    expect(clientPay(booked(), marks())).toMatchObject({ state: 'not_invoiced', price_cents: 700_000, open_cents: 700_000 })

    // The date has to be a real day that has already come.
    expect(await markClientInvoiced({ ledger_trip_id: trip, on: '2999-01-01' })).toEqual({
      ok: false,
      message: 'The date cannot be after today.',
    })
    expect(await markClientInvoiced({ ledger_trip_id: trip, on: '2020-02-31' })).toMatchObject({ ok: false })
    expect(await markClientInvoiced({ ledger_trip_id: 'no-such-trip' })).toMatchObject({ ok: false })
    expect(marks()).toEqual([])

    expect(await markClientInvoiced({ ledger_trip_id: trip, on: day(1), note: '  INV   2001 ' })).toEqual({
      ok: true,
      message: 'Marked as invoiced.',
    })
    expect(marks()).toEqual([
      {
        id: tripMarkId('client_invoiced', trip),
        ledger_trip_id: trip,
        assignment_id: null,
        kind: 'client_invoiced',
        amount_cents: 700_000,
        marked_on: day(1),
        note: 'INV 2001',
        marked_by: expect.any(String),
        marked_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      },
    ])
    expect(clientPay(booked(), marks())).toMatchObject({ state: 'invoiced', basis: 'hand', invoiced_on: day(1) })

    // No date given means today.
    expect(await markClientPaid({ ledger_trip_id: trip })).toEqual({ ok: true, message: 'Marked as paid by the client.' })
    expect(clientPay(booked(), marks())).toMatchObject({
      state: 'paid',
      basis: 'hand',
      paid_cents: 700_000,
      open_cents: 0,
      paid_on: todayUtc(),
    })
    // Marking it again changes the day and the note; it never counts the money twice.
    expect(await markClientPaid({ ledger_trip_id: trip, on: day(4), note: 'wire' })).toMatchObject({ ok: true })
    expect(marks().filter((m) => m.kind === 'client_paid')).toHaveLength(1)
    expect(clientPay(booked(), marks())).toMatchObject({ state: 'paid', paid_cents: 700_000, paid_on: day(4) })
    // A hand mark is an app-only record: it never becomes a payment in the stored trip.
    expect(booked().events).toEqual([])

    // Taking the paid mark back leaves the trip invoiced.
    expect(await clearTripMark(tripMarkId('client_paid', trip))).toEqual({ ok: true, message: 'Taken back.' })
    expect(clientPay(booked(), marks())).toMatchObject({ state: 'invoiced', open_cents: 700_000 })
    expect(await clearTripMark('mark:nothing')).toEqual({ ok: true })
  })

  it('marks an operator paid with a date and a note, and takes it back', async () => {
    const trip = booked().trip.id
    const a = booked().assignments[0]!
    const pay = () => operatorPays(booked(), marks())[0]!
    expect(pay()).toMatchObject({ state: 'needs_paying', cost_cents: 520_000, open_cents: 520_000, invoice_in: true })

    expect(await markOperatorPaid({ ledger_trip_id: trip, assignment_id: 'no-such-operator' })).toMatchObject({ ok: false })
    expect(await markOperatorPaid({ ledger_trip_id: trip, assignment_id: a.id, on: '2999-01-01' })).toMatchObject({ ok: false })

    expect(await markOperatorPaid({ ledger_trip_id: trip, assignment_id: a.id, on: day(2), note: 'check 4410' })).toEqual({
      ok: true,
      message: 'Acme Air Charter marked as paid.',
    })
    expect(pay()).toMatchObject({ state: 'paid', basis: 'hand', paid_cents: 520_000, open_cents: 0, paid_on: day(2) })
    expect(pay().mark).toMatchObject({
      id: tripMarkId('operator_paid', trip, a.id),
      assignment_id: a.id,
      amount_cents: 520_000,
      note: 'check 4410',
    })

    expect(await clearTripMark(pay().mark!.id)).toMatchObject({ ok: true })
    expect(pay()).toMatchObject({ state: 'needs_paying', open_cents: 520_000, mark: null })
    expect(await markOperatorPaid({ ledger_trip_id: trip, assignment_id: a.id, on: day(3) })).toMatchObject({ ok: true })
  })

  it('keeps a typed tax amount until it is taken off', async () => {
    const trip = booked().trip.id
    expect(typedTaxCents(marks())).toBeNull()
    expect(await setTypedTax(trip, -1)).toMatchObject({ ok: false })
    expect(await setTypedTax(trip, Number.NaN)).toMatchObject({ ok: false })
    expect(await setTypedTax('no-such-trip', 100)).toMatchObject({ ok: false })
    expect(typedTaxCents(marks())).toBeNull()

    expect(await setTypedTax(trip, 41_250)).toEqual({ ok: true, message: 'Tax saved as typed.' })
    expect(typedTaxCents(marks())).toBe(41_250)
    // A typed zero is still typed: "no tax on this one", said by a person.
    expect(await setTypedTax(trip, 0)).toMatchObject({ ok: true })
    expect(typedTaxCents(marks())).toBe(0)
    expect(marks().filter((m) => m.kind === 'tax_typed')).toHaveLength(1)

    expect(await setTypedTax(trip, null)).toMatchObject({ ok: true })
    expect(typedTaxCents(marks())).toBeNull()
    expect(await setTypedTax(trip, 41_250)).toMatchObject({ ok: true })
  })

  it('hand marks survive a rebuild of the in-memory view', async () => {
    upsertFinancial(bookedRecord({ notes: 'touched again' }))
    await wait()
    expect(marks().map((m) => m.kind).sort()).toEqual(['client_invoiced', 'operator_paid', 'tax_typed'])
    expect(operatorPays(booked(), marks())[0]).toMatchObject({ state: 'paid', paid_on: day(3) })
    expect(typedTaxCents(marks())).toBe(41_250)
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

  it('round-trips a hand mark', () => {
    const mark: TripMark = {
      id: tripMarkId('operator_paid', 'trip-1', 'asg-1'),
      ledger_trip_id: 'trip-1',
      assignment_id: 'asg-1',
      kind: 'operator_paid',
      amount_cents: 512_345,
      marked_on: '2030-06-20',
      note: 'check 4410',
      marked_by: 'Test Person',
      marked_at: '2030-06-20T12:00:00.000Z',
    }
    const row = tripMarkToRow(mark)
    // The database stamps the time itself.
    expect(row).not.toHaveProperty('marked_at')
    expect(row).toMatchObject({ id: 'mark:operator_paid:trip-1:asg-1', kind: 'operator_paid', amount_cents: 512_345 })
    expect(tripMarkFromRow({ ...row, updated_at: mark.marked_at })).toEqual(mark)
    // Amounts arrive as text from a bigint column; a mark on the whole trip has no operator.
    expect(
      tripMarkFromRow({
        id: 'mark:tax_typed:trip-1',
        ledger_trip_id: 'trip-1',
        assignment_id: null,
        kind: 'tax_typed',
        amount_cents: '41250',
        marked_on: '2030-06-20T00:00:00Z',
        created_at: '2030-06-20T09:00:00Z',
      }),
    ).toEqual({
      id: 'mark:tax_typed:trip-1',
      ledger_trip_id: 'trip-1',
      assignment_id: null,
      kind: 'tax_typed',
      amount_cents: 41_250,
      marked_on: '2030-06-20',
      note: null,
      marked_by: null,
      marked_at: '2030-06-20T09:00:00Z',
    })
  })

  it('tells a missing table from any other failure', () => {
    expect(
      isMissingTableError(
        new Error("ledger_trip_marks: Could not find the table 'public.ledger_trip_marks' in the schema cache"),
      ),
    ).toBe(true)
    expect(isMissingTableError(new Error('ledger_trip_marks: relation "public.ledger_trip_marks" does not exist'))).toBe(true)
    expect(isMissingTableError(new Error('ledger_trip_marks: permission denied for table ledger_trip_marks'))).toBe(false)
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

describe('before the trips have loaded', () => {
  it('nothing can be marked by hand', async () => {
    __resetLedgerStoreForTests()
    expect(getLedgerState()).toMatchObject({ can_edit: false, marks_ready: false, marks: [] })
    const refused = { ok: false, message: 'This is read-only right now.' }
    expect(await markClientInvoiced({ ledger_trip_id: 'x' })).toEqual(refused)
    expect(await markClientPaid({ ledger_trip_id: 'x' })).toEqual(refused)
    expect(await markOperatorPaid({ ledger_trip_id: 'x', assignment_id: 'y' })).toEqual(refused)
    expect(await setTypedTax('x', 100)).toEqual(refused)
    expect(await clearTripMark('mark:tax_typed:x')).toEqual(refused)
    expect(getLedgerState().marks).toEqual([])
  })
})
