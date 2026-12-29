/**
 * The live ledger against a stand-in database: a trip changed by hand stays
 * changed, and a deleted one stays deleted, whatever a booking or an import
 * does later. Every name and amount here is made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FinancialRecord } from '@/domain/financials'

type Row = Record<string, unknown>

const fake = vi.hoisted(() => {
  const HAND = ['hand_fields', 'hand_changed_at', 'hand_changed_by']
  const NEW_COLUMNS: Record<string, string[]> = {
    ledger_trips: [...HAND, 'payload_kind', 'match_key', 'deleted_at', 'deleted_by'],
    ledger_operator_assignments: [...HAND, 'removed_at', 'removed_by'],
    ledger_customer_invoices: HAND,
  }
  const tables = new Map<string, Map<string, Record<string, unknown>>>()
  const control = {
    /** False = migration 0064 is not applied: the new columns do not exist. */
    updated: true,
    refuse: null as string | null,
    clock: 0,
  }
  const table = (name: string) => {
    if (!tables.has(name)) tables.set(name, new Map())
    return tables.get(name)!
  }
  /** The database logs every write to a ledger table itself. */
  function log(name: string, before: Record<string, unknown> | null, after: Record<string, unknown> | null) {
    if (!name.startsWith('ledger_') || name === 'ledger_audit_log') return
    control.clock += 1
    const id = String((after ?? before)!.id)
    table('ledger_audit_log').set(`log-${control.clock}`, {
      id: control.clock,
      at: `2030-01-01T00:00:${String(control.clock).padStart(6, '0')}Z`,
      actor: 'desk@example.test',
      action: before ? (after ? 'update' : 'delete') : 'insert',
      table_name: name,
      row_id: id,
      before,
      after,
      note: null,
    })
  }
  function write(name: string, id: string, patch: Record<string, unknown>) {
    const old = table(name).get(id)
    const blank = Object.fromEntries((control.updated ? (NEW_COLUMNS[name] ?? []) : []).map((c) => [c, null]))
    const next = { ...(old ?? blank), ...JSON.parse(JSON.stringify(patch)), id }
    table(name).set(id, next)
    log(name, old ?? null, next)
  }
  const missing = (name: string, columns: string[]) =>
    control.updated ? undefined : columns.find((c) => NEW_COLUMNS[name]?.includes(c))

  function query(name: string) {
    let job: { kind: 'read' | 'update' | 'delete'; patch?: Record<string, unknown> } = { kind: 'read' }
    const tests: Array<(r: Record<string, unknown>) => boolean> = []
    let range: [number, number] | null = null
    let asked = '*'
    const run = () => {
      const bad = missing(name, [...asked.split(/,\s*/), ...Object.keys(job.patch ?? {})])
      if (bad) return { data: null, error: { message: `column ${name}.${bad} does not exist` } }
      if (control.refuse === name && job.kind !== 'read') return { data: null, error: { message: 'Failed to fetch' } }
      const rows = [...table(name).values()].filter((r) => tests.every((t) => t(r)))
      if (job.kind === 'update') for (const r of rows) write(name, String(r.id), job.patch!)
      if (job.kind === 'delete') {
        for (const r of rows) {
          table(name).delete(String(r.id))
          log(name, r, null)
        }
      }
      return { data: structuredClone(range ? rows.slice(range[0], range[1] + 1) : rows), error: null }
    }
    const api = {
      select: (columns = '*') => {
        asked = columns
        return api
      },
      order: () => api,
      limit: () => api,
      range: (from: number, to: number) => {
        range = [from, to]
        return api
      },
      eq: (c: string, v: unknown) => {
        tests.push((r) => r[c] === v)
        return api
      },
      is: (c: string, v: unknown) => {
        tests.push((r) => (r[c] ?? null) === v)
        return api
      },
      in: (c: string, list: unknown[]) => {
        tests.push((r) => list.includes(r[c]))
        return api
      },
      update: (patch: Record<string, unknown>) => {
        job = { kind: 'update', patch }
        return api
      },
      delete: () => {
        job = { kind: 'delete' }
        return api
      },
      insert: async (row: Record<string, unknown>) => {
        control.clock += 1
        const id = control.clock
        table(name).set(`log-${id}`, { at: `2030-01-01T00:00:${String(id).padStart(6, '0')}Z`, before: null, ...row, id })
        return { error: null }
      },
      upsert: async (rows: Record<string, unknown> | Array<Record<string, unknown>>) => {
        const list = Array.isArray(rows) ? rows : [rows]
        const bad = missing(name, list.flatMap((r) => Object.keys(r)))
        if (bad) return { error: { message: `Could not find the '${bad}' column of '${name}' in the schema cache` } }
        if (control.refuse === name) return { error: { message: 'Failed to fetch' } }
        for (const r of list) write(name, String(r.id), r)
        return { error: null }
      },
      then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, no),
    }
    return api
  }
  /** Stored files, by "bucket/path". A path is used once, like the real thing. */
  const files = new Map<string, { type: string; body: unknown }>()
  const storage = {
    from: (bucket: string) => ({
      upload: async (path: string, body: unknown, opts: { contentType: string }) => {
        const key = `${bucket}/${path}`
        if (control.refuse === bucket) return { error: { message: 'new row violates row-level security policy' } }
        if (files.has(key)) return { error: { message: 'The resource already exists' } }
        files.set(key, { type: opts.contentType, body })
        return { error: null }
      },
    }),
  }
  const client = {
    storage,
    from: query,
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      getSession: async () => ({ data: { session: { user: { email: 'desk@example.test' } } } }),
    },
  }
  return { tables, table, control, client, write, files, oldSheet: [] as string[][] }
})

vi.mock('@/lib/supabase', () => ({ isSupabaseConfigured: true, supabase: fake.client }))
vi.mock('@/lib/db/persistFinancial', () => ({
  persistFinancialRecord: async () => ({ ok: true }),
  deleteFinancialRecordFromDb: async () => ({ ok: true }),
  insertSheetFinancials: async (rows: Array<{ operator_po: string | null }>) => {
    fake.oldSheet.push(rows.map((r) => r.operator_po ?? ''))
  },
}))

import { CLOSED_PERIODS, addDays, tripEditOf, type TripEdit } from '@/domain/ledger'
import { upsertFinancial } from '@/lib/financialsStore'
import {
  __resetLedgerStoreForTests,
  acceptInboxItem,
  chooseFunding,
  deleteTrips,
  getLedgerState,
  planSheetImport,
  loadTripChanges,
  markOperatorPaid,
  refreshLedger,
  restoreTrip,
  runSheetImport,
  saveTripEdit,
  subscribeLedger,
  todayUtc,
  unlockTrip,
} from '@/lib/ledgerStore'

/** A chosen sheet file, with the bills its zip holds. */
const sheetFile = (text: string, bills: Record<string, string> = {}) => ({
  text,
  files: new Set(Object.keys(bills)),
  open: async (name: string) => (name in bills ? new Blob([bills[name]!]) : null),
})

const OPEN_DAY = addDays(CLOSED_PERIODS.reconciled_through, 5)
let uuid = ''
let count = 0

/** What dispatch writes for a booked trip. Money in dollars, as that record keeps it. */
function book(over: Partial<FinancialRecord> = {}, ops?: Array<[name: string, cost: number, tail?: string]>): void {
  const id = `trip-${uuid}`
  const lines = (ops ?? [['Acme Air Charter', 5000, 'N100AA']]).map(([name, amount, tail], i) => ({
    id: `${id}-aircraft${i ? `-${i + 1}` : ''}`,
    kind: 'aircraft' as const,
    vendor_name: name,
    tail_number: tail ?? null,
    aircraft_type: 'Turboprop',
    amount,
    pay_terms: 'Net 30',
    vendor_paid: false,
    bill_logged_in_qb: false,
    vendor_bill_url: null,
    vendor_bill_verified: false,
    notes: null,
    operator_slot: (i + 1) as 1 | 2,
    flies_from_leg: null,
  }))
  upsertFinancial({
    id,
    is_legacy: false,
    source: 'quick_dispatch',
    date_of_flight: OPEN_DAY,
    operator_po: `PO ZH-${count}`,
    client_name: 'Northwind Parts',
    route_text: 'KAAA → KBBB',
    aircraft_type: 'Turboprop',
    tail_number: 'N100AA',
    vendor_name: lines[0]!.vendor_name,
    pay_terms: 'Net 30',
    referral_name: null,
    client_subtotal_pre_tax: null,
    tax_total: 0,
    tax_breakdown: [],
    client_invoiced_amount: 7000,
    vendor_amount: lines.reduce((s, l) => s + l.amount, 0),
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
    vendor_lines: lines,
    ...over,
  })
}

/** Long enough for a booking to reach the ledger. */
const settle = () => vi.advanceTimersByTimeAsync(330)
const tripId = () => `trip:trip-${uuid}`
const onSheet = () => getLedgerState().bundles.find((b) => b.trip.id === tripId())
const trip = () => {
  const b = onSheet()
  if (!b) throw new Error('the trip is not on the sheet')
  return b
}
const row = (table: string, id: string): Row => fake.table(table).get(id)!
const edit = (patch: Partial<TripEdit>, reason?: string) =>
  saveTripEdit({ ledger_trip_id: tripId(), edit: { ...tripEditOf(trip()), ...patch }, reason })

beforeEach(async () => {
  vi.useFakeTimers()
  count += 1
  uuid = `11111111-2222-4333-8444-${String(count).padStart(12, '0')}`
  fake.tables.clear()
  Object.assign(fake.control, { updated: true, refuse: null, clock: 0 })
  __resetLedgerStoreForTests()
  subscribeLedger(() => {})
  book()
  await settle()
  expect(getLedgerState().mode).toBe('live')
})

afterEach(() => {
  vi.useRealTimers()
  fake.tables.clear()
})

describe('a trip changed by hand', () => {
  it('stays changed when the booking changes later, and the rest still follows', async () => {
    expect(await edit({ client_name: 'Hand Client', price_cents: 777_700 })).toMatchObject({ ok: true })
    const one = tripEditOf(trip()).operators[0]!
    expect(await edit({ operators: [{ ...one, tail: 'N999ZZ' }] })).toMatchObject({ ok: true })

    book({ client_name: 'Northwind Parts Ltd', client_invoiced_amount: 9000, route_text: 'KAAA → KCCC' }, [
      ['Acme Air Charter', 5500, 'N100AB'],
    ])
    await settle()
    expect(trip().trip).toMatchObject({ client_name: 'Hand Client', route: 'KAAA → KCCC' })
    expect(trip().invoice?.amount_cents).toBe(777_700)
    expect(trip().assignments[0]).toMatchObject({ tail: 'N999ZZ', quoted_cost_cents: 550_000 })
    // The database holds the same thing.
    expect(row('ledger_trips', tripId())).toMatchObject({ client_name: 'Hand Client', route: 'KAAA → KCCC' })
    expect(row('ledger_operator_assignments', one.id)).toMatchObject({ tail: 'N999ZZ', quoted_cost_cents: 550_000 })

    // And after the page is loaded again from the database.
    await refreshLedger()
    await settle()
    expect(trip().trip.client_name).toBe('Hand Client')
    expect(trip().invoice?.amount_cents).toBe(777_700)
  })

  it('is not written again and again by a booking that no longer differs', async () => {
    await edit({ client_name: 'Hand Client' })
    const writes = fake.control.clock
    await refreshLedger()
    await settle()
    expect(fake.control.clock).toBe(writes)
  })

  it('is safe when another desk changed it after this page loaded', async () => {
    // Another desk, straight into the database: this page has not heard.
    fake.write('ledger_trips', tripId(), {
      client_name: 'Other Desk Client',
      hand_fields: ['client_name'],
      hand_changed_at: '2030-01-01T09:00:00Z',
      hand_changed_by: 'Other Desk',
    })
    fake.write('ledger_operator_assignments', trip().assignments[0]!.id, { final_cost_cents: 512_300 })
    expect(trip().trip.client_name).toBe('Northwind Parts')

    book({ client_name: 'Northwind Parts Ltd', route_text: 'KAAA → KDDD' })
    await settle()
    expect(row('ledger_trips', tripId())).toMatchObject({ client_name: 'Other Desk Client', route: 'KAAA → KDDD' })
    expect(row('ledger_operator_assignments', trip().assignments[0]!.id).final_cost_cents).toBe(512_300)
    expect(trip().trip.client_name).toBe('Other Desk Client')
  })

  it('only sends the columns that changed', async () => {
    fake.write('ledger_trips', tripId(), { notes: 'typed at another desk' })
    await edit({ client_name: 'Hand Client' })
    expect(row('ledger_trips', tripId())).toMatchObject({ client_name: 'Hand Client', notes: 'typed at another desk' })
  })

  it('an operator taken off stays off, and one added by hand is not mistaken for the booking’s second', async () => {
    book({}, [['Acme Air Charter', 5000], ['Bluebird Aviation', 2000]])
    await settle()
    const [first, second] = tripEditOf(trip()).operators
    const added = { id: 'assignment:by-hand', operator_name: 'Cardinal Cargo', cost_cents: 90_000, aircraft_type: null, tail: null }
    expect(await edit({ operators: [first!, added] })).toMatchObject({ ok: true })
    expect(row('ledger_operator_assignments', second!.id)).toMatchObject({ removed_at: expect.any(String) })

    book({ route_text: 'KAAA → KEEE' }, [['Acme Air Charter', 5100], ['Bluebird Aviation', 2100]])
    await settle()
    const names = () => trip().assignments.map((a) => [a.operator_name, a.quoted_cost_cents])
    expect(names()).toEqual([['Acme Air Charter', 510_000], ['Cardinal Cargo', 90_000]])
    await refreshLedger()
    await settle()
    expect(names()).toEqual([['Acme Air Charter', 510_000], ['Cardinal Cargo', 90_000]])
  })

  it('an operator the booking adds later does not land on one added by hand', async () => {
    const added = { id: 'assignment:by-hand', operator_name: 'Cardinal Cargo', cost_cents: 90_000, aircraft_type: null, tail: null }
    await edit({ operators: [...tripEditOf(trip()).operators, added] })
    book({}, [['Acme Air Charter', 5000], ['Bluebird Aviation', 2000]])
    await settle()
    const seen = () => trip().assignments.map((a) => [a.slot, a.operator_name])
    expect(seen()).toEqual([[1, 'Acme Air Charter'], [2, 'Cardinal Cargo'], [3, 'Bluebird Aviation']])
    book({ route_text: 'KAAA → KFFF' }, [['Acme Air Charter', 5000], ['Bluebird Aviation', 2000]])
    await settle()
    expect(seen()).toHaveLength(3)
  })

  it('a cost typed by hand is never replaced by an invoice that files itself', async () => {
    const one = tripEditOf(trip()).operators[0]!
    await edit({ operators: [{ ...one, cost_cents: 510_000 }] })
    fake.write('ledger_invoice_inbox', 'in-1', {
      source: 'upload',
      status: 'new',
      received_at: '2030-01-01T00:00:00Z',
      file_name: 'invoice.pdf',
      parsed: { operator_name: 'Acme Air Charter', po_text: `ZH-${count}`, invoice_number: 'INV-1', amount_cents: 512_000 },
      dedupe_key: 'x',
    })
    await refreshLedger()
    await settle()
    expect(getLedgerState().inbox.find((i) => i.id === 'in-1')?.status).toBe('new')
    expect(trip().assignments[0]!.final_cost_cents).toBeNull()

    // A person can still take it.
    const target = { ledger_trip_id: tripId(), assignment_id: one.id }
    expect(await acceptInboxItem('in-1', target)).toMatchObject({ ok: true })
    expect(row('ledger_operator_assignments', one.id)).toMatchObject({ final_cost_cents: 512_000, operator_invoice_number: 'INV-1' })
  })
})

describe('a deleted trip', () => {
  it('is a stamp: the row stays, and a booking, a reload or a sheet never brings it back', async () => {
    expect(await deleteTrips([tripId()])).toEqual({ ok: true, message: '1 trip deleted.' })
    expect(onSheet()).toBeUndefined()
    expect(getLedgerState().deleted.map((b) => b.trip.id)).toEqual([tripId()])
    expect(row('ledger_trips', tripId())).toMatchObject({ deleted_at: expect.any(String), deleted_by: expect.any(String) })

    book({ client_invoiced_amount: 9999 })
    await settle()
    expect(onSheet()).toBeUndefined()
    expect(row('ledger_customer_invoices', `invoice:trip-${uuid}`).amount_cents).toBe(700_000)

    await refreshLedger()
    await settle()
    expect(onSheet()).toBeUndefined()

    const sheet = [
      'Date,PO,Client,Route,Operator,Tail,Aircraft,Client Invoiced,Operator Paid',
      `${OPEN_DAY},PO ZH-${count},Northwind Parts,KAAA → KBBB,Acme Air Charter,N100AA,Turboprop,7000,5000`,
    ].join('\n')
    expect(await runSheetImport(planSheetImport(sheetFile(sheet))!)).toMatchObject({ ok: true, added: 0, already: 1 })
    expect(onSheet()).toBeUndefined()

    expect(await restoreTrip(tripId())).toMatchObject({ ok: true })
    expect(trip().invoice?.amount_cents).toBe(700_000)
    expect(getLedgerState().deleted).toEqual([])
    expect(row('ledger_trips', tripId())).toMatchObject({ deleted_at: null, po_collision: false })
  })

  it('frees its PO for another trip', async () => {
    await deleteTrips([tripId()])
    const out = await saveTripEdit({
      ledger_trip_id: null,
      edit: { ...tripEditOf(getLedgerState().deleted[0]!), operators: [] },
    })
    expect(out).toMatchObject({ ok: true, message: 'Trip added.' })
    const added = getLedgerState().bundles.find((b) => b.trip.id === out.ledger_trip_id)!
    expect(added.trip).toMatchObject({ source: 'manual', po_collision: false })
    // The unique PO rule skips rows marked as colliding: the deleted one steps aside.
    expect(row('ledger_trips', tripId()).po_collision).toBe(true)
    // Brought back, the clash is flagged for a person.
    await restoreTrip(tripId())
    expect(trip().trip.po_collision).toBe(true)
  })
})

describe('a trip in a closed period', () => {
  const closed = CLOSED_PERIODS.reconciled_through

  beforeEach(async () => {
    fake.write('ledger_trips', tripId(), { flight_date: closed })
    await refreshLedger()
    await settle()
  })

  it('is not changed by a booking', async () => {
    book({ client_name: 'Somebody Else', client_invoiced_amount: 1 })
    await settle()
    expect(row('ledger_trips', tripId())).toMatchObject({ client_name: 'Northwind Parts', flight_date: closed })
    expect(row('ledger_customer_invoices', `invoice:trip-${uuid}`).amount_cents).toBe(700_000)
  })

  it('refuses a change, a delete and a funding choice until a person unlocks it with a reason', async () => {
    const operator = trip().assignments[0]!.id
    const fund = () => chooseFunding({ ledger_trip_id: tripId(), assignment_id: operator, source: 'own_cash' })
    expect(await edit({ client_name: 'X' })).toMatchObject({ ok: false, message: expect.stringMatching(/locked.*reconciled/i) })
    expect(await deleteTrips([tripId()])).toMatchObject({ ok: false })
    expect(await fund()).toMatchObject({ ok: false })
    expect(await unlockTrip(tripId(), '  ')).toEqual({ ok: false, message: 'Say why, in a few words.' })

    expect(await unlockTrip(tripId(), 'Client was billed twice')).toEqual({ ok: true })
    expect(await edit({ client_name: 'X' })).toMatchObject({ ok: true })
    expect(await fund()).toMatchObject({ ok: true })
    const log = await loadTripChanges(tripId())
    expect(log.ok && log.changes.map((c) => [c.what, c.note])).toContainEqual(['Unlocked', 'Client was billed twice'])
  })

  it('takes a payment made after the period, not one dated inside it', async () => {
    const pay = (on: string) =>
      markOperatorPaid({ ledger_trip_id: tripId(), assignment_id: trip().assignments[0]!.id, on })
    expect(await pay(closed)).toMatchObject({ ok: false, message: expect.stringMatching(/closed period/) })
    expect(await pay(todayUtc())).toMatchObject({ ok: true })
  })

  it('asks why before a trip is moved or added into the period', async () => {
    const blank = { ...tripEditOf(trip()), po_written: 'PO ZH-NEW', operators: [] }
    expect(await saveTripEdit({ ledger_trip_id: null, edit: blank })).toMatchObject({ ok: false, message: expect.stringMatching(/Say why/) })
    const out = await saveTripEdit({ ledger_trip_id: null, edit: blank, reason: 'Missed on the old sheet' })
    expect(out.ok).toBe(true)
    const log = await loadTripChanges(out.ledger_trip_id!)
    expect(log.ok && log.changes.some((c) => c.note === 'Missed on the old sheet')).toBe(true)
  })
})

describe('Changes', () => {
  it('keeps who, when, the old value and the new one for every hand change', async () => {
    await edit({ price_cents: 750_000, notes: 'Agreed by phone' })
    await deleteTrips([tripId()])
    await restoreTrip(tripId())
    const log = await loadTripChanges(tripId())
    if (!log.ok) throw new Error(log.message)
    const mine = log.changes.filter((c) => c.source === 'hand')
    expect(mine.map((c) => [c.what, c.from, c.to])).toEqual([
      ['Trip brought back', null, null],
      ['Trip deleted', null, null],
      ['Client price', '$7,000.00', '$7,500.00'],
      ['Notes', null, 'Agreed by phone'],
    ])
    expect(mine.every((c) => c.who && c.at)).toBe(true)
  })
})

describe('when things are not right', () => {
  it('says a failed save failed and leaves the trip as it was', async () => {
    fake.control.refuse = 'ledger_trips'
    expect(await edit({ client_name: 'X' })).toMatchObject({ ok: false, message: expect.stringMatching(/Could not save the trip/) })
    expect(trip().trip.client_name).toBe('Northwind Parts')
    expect(await deleteTrips([tripId()])).toMatchObject({ ok: false })
    expect(onSheet()).toBeDefined()
  })

  it('works without the database update, with editing plainly off', async () => {
    fake.tables.clear()
    fake.control.updated = false
    __resetLedgerStoreForTests()
    subscribeLedger(() => {})
    book({ client_invoiced_amount: 7100 })
    await settle()
    // The booking came in, and nothing sent a column that is not there.
    expect(getLedgerState()).toMatchObject({ mode: 'live', edits_ready: false, error: null })
    expect(trip().invoice?.amount_cents).toBe(710_000)
    await refreshLedger()
    await settle()
    expect(getLedgerState()).toMatchObject({ mode: 'live', edits_ready: false, error: null })
    const off = { ok: false, message: expect.stringMatching(/not switched on yet.*0064/) }
    expect(await edit({ client_name: 'X' })).toMatchObject(off)
    expect(await deleteTrips([tripId()])).toMatchObject(off)
    book({ client_invoiced_amount: 7200 })
    await settle()
    expect(trip().invoice?.amount_cents).toBe(720_000)
    expect(getLedgerState().error).toBeNull()
  })
})

describe('a sheet chosen in the app', () => {
  const HEAD = 'Date,PO,Client,Route,Operator,Tail,Aircraft,Client Invoiced,Operator Paid,Client Paid?,Operator Paid?,Vendor Bill File / Status'
  const lines = () => [
    `${OPEN_DAY},PO IM-${count}A,Northwind Parts,KAAA → KBBB,Acme Air Charter,N100AA,Turboprop,9000,7000,No,Yes,vendor_bills/a ${count}.pdf`,
    `${OPEN_DAY},PO IM-${count}B,Northwind Parts,KBBB → KCCC,Bluebird Aviation,N200BB,Turboprop,4000,3000,Yes,Yes,vendor_bills/b ${count}.png`,
    `${OPEN_DAY},PO IM-${count}C,Northwind Parts,KCCC → KDDD,Bluebird Aviation,N200BB,Turboprop,2000,1500,Yes,Yes,MISSING BILL`,
  ]
  const sheet = () => [HEAD, ...lines()].join('\n')
  const zip = () => ({ [`a ${count}.pdf`]: 'bill a', [`b ${count}.png`]: 'bill b' })
  const byPo = (letter: string) => getLedgerState().bundles.find((b) => b.trip.po_written === `PO IM-${count}${letter}`)!

  beforeEach(() => {
    fake.files.clear()
    fake.oldSheet.length = 0
  })

  it('shows what it would add and saves nothing until told to', () => {
    const plan = planSheetImport(sheetFile(sheet(), zip()))!
    expect(plan.add).toHaveLength(3)
    expect(plan.bills.map((b) => b.file)).toEqual([`vendor_bills/a ${count}.pdf`, `vendor_bills/b ${count}.png`])
    expect(plan.bills_missing).toBe(0)
    expect(fake.files.size).toBe(0)
    expect(byPo('A')).toBeUndefined()

    // The csv on its own: the trips are there, the bills are counted as missing.
    expect(planSheetImport(sheetFile(sheet()))).toMatchObject({ bills: [], bills_missing: 2 })
  })

  it('adds the trips, puts each bill on its operator and hands the rows to the old sheet', async () => {
    const out = await runSheetImport(planSheetImport(sheetFile(sheet(), zip()))!)
    expect(out).toMatchObject({ ok: true, added: 3, bills: 2 })
    expect(fake.files.size).toBe(2)
    const a = byPo('A').assignments[0]!
    expect(a.document_bucket).toBe('operator-bills')
    expect(a.document_path).toMatch(/^sheet\/[A-Za-z0-9-]+\.pdf$/)
    expect(fake.files.get(`operator-bills/${a.document_path}`)).toMatchObject({ type: 'application/pdf' })
    expect(byPo('B').assignments[0]!.document_path).toMatch(/\.png$/)
    expect(byPo('C').assignments[0]!.document_path).toBeNull()
    expect(fake.oldSheet).toEqual([[`PO IM-${count}A`, `PO IM-${count}B`, `PO IM-${count}C`]])
    expect(getLedgerState().notice).toContain('2 operator bills attached')

    // The same file again has nothing left to add.
    expect(planSheetImport(sheetFile(sheet(), zip()))).toMatchObject({ add: [], bills: [], already: 3, bills_already: 2 })
  })

  it('keeps the trips when bills are refused, says so, and the same file finishes the job', async () => {
    fake.control.refuse = 'operator-bills'
    const out = await runSheetImport(planSheetImport(sheetFile(sheet(), zip()))!)
    expect(out).toMatchObject({ ok: false, added: 3, bills: 0 })
    expect(getLedgerState().notice).toContain('2 did not save')
    expect(byPo('A').assignments[0]!.document_path).toBeNull()

    fake.control.refuse = null
    const rest = planSheetImport(sheetFile(sheet(), zip()))!
    expect(rest).toMatchObject({ add: [], already: 3 })
    expect(await runSheetImport(rest)).toMatchObject({ ok: true, added: 0, bills: 2 })
    expect(byPo('A').assignments[0]!.document_path).toMatch(/\.pdf$/)
  })
})
