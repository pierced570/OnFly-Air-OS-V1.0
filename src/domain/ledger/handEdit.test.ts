/** Changing a trip by hand. Every name, PO and amount is made up. */
import { describe, expect, it } from 'vitest'
import { planFreshSheet } from '@/domain/lovableImport/freshSheet'
import {
  applyTripEdit,
  frontedBy,
  newTripBundle,
  rebaseEdit,
  stampDeleted,
  tidyRoute,
  tripEditOf,
  tripEditProblem,
  type HandContext,
  type TripEdit,
} from './handEdit'
import { tripMarkId, type TripMark } from './payMarks'
import { tripMoney } from './math'
import { TEST_SETTINGS, makeBundle } from './testKit'
import type { LedgerBundle } from './types'

const ctx: HandContext = { by: 'Desk', at: '2030-06-20T12:00:00.000Z', settings: TEST_SETTINGS }

const edited = (b: LedgerBundle, patch: Partial<TripEdit>, c: HandContext = ctx) =>
  applyTripEdit(b, { ...tripEditOf(b), ...patch }, c)

const paidMark = (b: LedgerBundle, index: number): TripMark => ({
  id: tripMarkId('operator_paid', b.trip.id, b.assignments[index]!.id),
  ledger_trip_id: b.trip.id,
  assignment_id: b.assignments[index]!.id,
  kind: 'operator_paid',
  amount_cents: 500_000,
  marked_on: '2030-06-18',
  note: null,
  marked_by: 'Desk',
  marked_at: null,
})

describe('editing a trip', () => {
  it('changes nothing, and holds nothing, when nothing was typed', () => {
    const b = makeBundle({ fundings: [{ source: 'own_cash' }] })
    expect(edited(b, {})).toBe(b)
    expect(applyTripEdit(b, tripEditOf(b, 'cargo'), { ...ctx, payload: 'cargo' })).toBe(b)
  })

  it('does not count tidying old text as somebody’s change', () => {
    const b = makeBundle({
      trip: { client_name: 'Northwind  Parts ', route: 'KAAA-KBBB', notes: ' as typed\nlong ago ' },
      operators: [{ operator_name: ' Acme Air', tail: 'n100aa', aircraft_type: '' }],
    })
    expect(edited(b, {})).toBe(b)
    expect(edited(b, { pay_terms: 'Net 30 ' })).toBe(b)
    expect(edited(b, { price_cents: 1 }).trip).toBe(b.trip)
  })

  it('holds exactly the columns that changed, with who and when', () => {
    const b = makeBundle({ trip: { po: '1001' } })
    const next = edited(b, { client_name: ' Northwind  Parts Ltd ', price_cents: 750_000, payload_kind: 'pax' })
    expect(next.trip).toMatchObject({
      client_name: 'Northwind Parts Ltd',
      payload_kind: 'pax',
      hand_fields: ['client_name', 'payload_kind'],
      hand_changed_by: 'Desk',
      hand_changed_at: ctx.at,
    })
    expect(next.invoice).toMatchObject({ amount_cents: 750_000, hand_fields: ['amount_cents'] })
    // Rows nobody touched are the very same rows.
    expect(next.assignments[0]).toBe(b.assignments[0])
    // A second edit adds to what is held.
    expect(edited(next, { notes: 'Call first' }).trip.hand_fields).toEqual(['client_name', 'notes', 'payload_kind'])
  })

  it('reads the PO again, and remembers how a sheet knew the trip', () => {
    const b = makeBundle({ trip: { po: 'PO #1001', source: 'sheet_import' } })
    const next = edited(b, { po_written: 'PO 1002' })
    expect(next.trip).toMatchObject({ po_written: 'PO 1002', po_key: '1002', match_key: 'po:PO #1001|2030-06-10' })
    // Only the first name counts: that is the one on the sheet.
    expect(edited(next, { flight_date: '2030-06-12' }).trip.match_key).toBe('po:PO #1001|2030-06-10')
  })

  it('moves the due date with the flight date and the terms', () => {
    const b = makeBundle()
    const moved = edited(b, { flight_date: '2030-06-12' })
    expect(moved.trip.due_date).toBe('2030-07-12')
    expect(moved.invoice).toMatchObject({ issued_on: '2030-06-12', due_date: '2030-07-12' })
    expect(edited(b, { pay_terms: 'Net 15' }).invoice?.due_date).toBe('2030-06-25')
    expect(edited(b, { pay_terms: 'When they can' }).trip.due_date).toBeNull()
  })

  it('a cost goes on the invoice when it is in, else on the quote', () => {
    const quoted = makeBundle()
    const one = tripEditOf(quoted).operators[0]!
    expect(edited(quoted, { operators: [{ ...one, cost_cents: 510_000 }] }).assignments[0]).toMatchObject({
      quoted_cost_cents: 510_000,
      final_cost_cents: null,
      hand_fields: ['quoted_cost_cents'],
    })
    const billed = makeBundle({ operators: [{ final_cost_cents: 520_000 }] })
    const two = tripEditOf(billed).operators[0]!
    expect(two.cost_cents).toBe(520_000)
    expect(edited(billed, { operators: [{ ...two, cost_cents: 530_000 }] }).assignments[0]).toMatchObject({
      quoted_cost_cents: 500_000,
      final_cost_cents: 530_000,
      hand_fields: ['final_cost_cents'],
    })
  })

  it('adds an operator and takes one off, without losing a row or reusing a slot', () => {
    const b = makeBundle({ operators: [{}, { operator_name: 'Bluebird Aviation', quoted_cost_cents: 200_000 }] })
    const [first] = tripEditOf(b).operators
    const added = { id: 'assignment:new', operator_name: 'Cardinal Cargo', cost_cents: 90_000, aircraft_type: null, tail: 'n300cc' }
    const blank = { id: 'assignment:blank', operator_name: ' ', cost_cents: 0, aircraft_type: '', tail: null }
    const next = edited(b, { operators: [first!, added, blank] })
    expect(next.assignments.map((a) => [a.operator_name, a.slot, a.tail])).toEqual([
      ['Acme Air Charter', 1, 'N100AA'],
      ['Cardinal Cargo', 3, 'N300CC'],
    ])
    expect(next.removed).toMatchObject([{ operator_name: 'Bluebird Aviation', removed_by: 'Desk', removed_at: ctx.at }])
    expect(tripMoney(next, TEST_SETTINGS).operator_cost_cents).toBe(590_000)
  })

  it('writes down who fronted the money for every operator, and the amount follows the cost', () => {
    const b = makeBundle({ operators: [{}, { operator_name: 'Bluebird Aviation', quoted_cost_cents: 200_000 }] })
    expect(frontedBy(b)).toBe('undecided')
    const fronted = edited(b, { fronted_by: 'funder' })
    expect(fronted.fundings.map((f) => [f.source, f.funder_name, f.amount_cents])).toEqual([
      ['funder', 'Harbor Capital', 500_000],
      ['funder', 'Harbor Capital', 200_000],
    ])
    expect(tripMoney(fronted, TEST_SETTINGS).funder_fee_cents).toBe(7_000)
    const ops = tripEditOf(fronted).operators
    const dearer = edited(fronted, { operators: [{ ...ops[0]!, cost_cents: 600_000 }, ops[1]!] })
    expect(tripMoney(dearer, TEST_SETTINGS).funder_fee_cents).toBe(8_000)
    // An operator taken off takes their advance along.
    expect(edited(fronted, { operators: [ops[0]!] }).fundings).toHaveLength(1)
    expect(edited(fronted, { fronted_by: 'undecided' }).fundings.every((f) => f.source === 'undecided')).toBe(true)
  })

  it('one advance for the whole trip follows the total; an amount somebody wrote down stays', () => {
    const whole = makeBundle({ fundings: [{ amount_cents: 500_000, fee_cents: 4_321 }] })
    const o = tripEditOf(whole).operators[0]!
    expect(edited(whole, { operators: [{ ...o, cost_cents: 600_000 }] }).fundings[0]).toMatchObject({
      amount_cents: 600_000,
      fee_cents: null,
    })
    const part = makeBundle({ fundings: [{ amount_cents: 123_400, fee_cents: 1_234 }] })
    const p = tripEditOf(part).operators[0]!
    expect(edited(part, { operators: [{ ...p, cost_cents: 600_000 }] }).fundings[0]).toBe(part.fundings[0])
  })

  it('leaves mixed funding alone', () => {
    const b = makeBundle({ operators: [{}, { operator_name: 'Bluebird Aviation' }] })
    const base = makeBundle({ fundings: [{ source: 'own_cash' }] }).fundings[0]!
    const mixed = {
      ...b,
      fundings: [
        { ...base, id: 'f1', assignment_id: b.assignments[0]!.id },
        { ...base, id: 'f2', assignment_id: b.assignments[1]!.id, source: 'funder' as const },
      ],
    }
    expect(tripEditOf(mixed).fronted_by).toBe('mixed')
    expect(edited(mixed, { notes: 'x' }).fundings).toEqual(mixed.fundings)
  })
})

describe('what cannot be saved', () => {
  const b = makeBundle({ operators: [{}, { operator_name: 'Bluebird Aviation' }] })
  const problem = (patch: Partial<TripEdit>, marks: TripMark[] = []) =>
    tripEditProblem(b, { ...tripEditOf(b), ...patch }, marks)

  it('says why in one plain sentence', () => {
    expect(problem({})).toBeNull()
    expect(problem({ po_written: ' ', client_name: '' })).toBe('Type a PO or a client.')
    expect(problem({ flight_date: null })).toBe('Pick the flight date.')
    expect(problem({ flight_date: '2030-02-31' })).toBe('Pick the flight date.')
    expect(problem({ price_cents: Number.NaN })).toMatch(/client price as an amount/)
    expect(problem({ price_cents: -1 })).toMatch(/client price as an amount/)
    const ops = tripEditOf(b).operators
    expect(problem({ operators: [{ ...ops[0]!, cost_cents: Number.NaN }, ops[1]!] })).toMatch(/operator cost/)
    expect(problem({ operators: [...ops, { id: 'n', operator_name: '', cost_cents: 5, aircraft_type: null, tail: null }] })).toBe(
      'Name the operator, or remove it.',
    )
  })

  it('keeps an operator who has been paid', () => {
    const ops = tripEditOf(b).operators
    expect(problem({ operators: [ops[1]!] })).toBeNull()
    expect(problem({ operators: [ops[1]!] }, [paidMark(b, 0)])).toBe(
      'Acme Air Charter has a payment on record, so it stays on the trip.',
    )
  })
})

describe('a trip added by hand', () => {
  it('is a whole trip with its price, operator and dates', () => {
    const next = applyTripEdit(
      newTripBundle('manual:1'),
      {
        flight_date: '2030-06-10',
        po_written: 'PO 2001',
        client_name: 'Northwind Parts',
        route: 'kaaa-kbbb',
        price_cents: 700_000,
        payload_kind: 'cargo',
        fronted_by: 'own_cash',
        pay_terms: 'Net 30',
        notes: '',
        operators: [{ id: 'assignment:1', operator_name: 'Acme Air Charter', cost_cents: 500_000, aircraft_type: 'Turboprop', tail: 'n100aa' }],
      },
      ctx,
    )
    expect(next.trip).toMatchObject({ source: 'manual', po_key: '2001', po_flags: [], route: 'KAAA → KBBB', due_date: '2030-07-10' })
    expect(next.trip.match_key).toBeUndefined()
    expect(next.invoice).toMatchObject({ amount_cents: 700_000, issued_on: '2030-06-10', due_date: '2030-07-10' })
    expect(next.assignments).toMatchObject([{ slot: 1, tail: 'N100AA', ledger_trip_id: 'manual:1' }])
    expect(next.fundings).toMatchObject([{ source: 'own_cash', amount_cents: 500_000 }])
  })
})

describe('routes as typed', () => {
  it('writes airport codes the way the sheet does, and leaves words alone', () => {
    expect(tidyRoute('kaaa-kbbb')).toBe('KAAA → KBBB')
    expect(tidyRoute('KAAA to KBBB > KCCC')).toBe('KAAA → KBBB → KCCC')
    expect(tidyRoute('KAAA → KBBB')).toBe('KAAA → KBBB')
    expect(tidyRoute('Dayton to Tulsa')).toBe('Dayton to Tulsa')
    expect(tidyRoute('  ')).toBeNull()
  })
})

describe('boxes open while a booking comes in', () => {
  it('keeps what was typed and follows the trip everywhere else', () => {
    const before = makeBundle({ operators: [{}, { operator_name: 'Bluebird Aviation' }] })
    const opened = tripEditOf(before)
    const typed = {
      ...opened,
      notes: 'Call first',
      operators: [{ ...opened.operators[0]!, tail: 'N111AA' }, opened.operators[1]!],
    }
    const now = {
      ...opened,
      price_cents: 900_000,
      operators: [{ ...opened.operators[0]!, cost_cents: 555_000 }, { ...opened.operators[1]!, id: 'late' }],
    }
    const out = rebaseEdit(opened, typed, now)
    expect(out).toMatchObject({ notes: 'Call first', price_cents: 900_000 })
    expect(out.operators.map((o) => [o.id === 'late' ? 'late' : 'first', o.tail, o.cost_cents])).toEqual([
      ['first', 'N111AA', 555_000],
      ['late', 'N100AA', 500_000],
    ])
  })
})

describe('deleting', () => {
  it('is a stamp that comes off again', () => {
    const b = makeBundle()
    const gone = stampDeleted(b, true, ctx)
    expect(gone.trip).toMatchObject({ deleted_at: ctx.at, deleted_by: 'Desk', po_collision: true })
    expect(gone.assignments).toBe(b.assignments)
    expect(stampDeleted(gone, false, ctx).trip).toMatchObject({ deleted_at: null, deleted_by: null, po_collision: false })
  })
})

describe('a sheet chosen again after changes by hand', () => {
  const SHEET = [
    'Date,PO,Client,Route,Operator,Tail,Aircraft,Client Invoiced,Operator Paid',
    '2026-12-05,PO-3001,Northwind Parts,KAAA → KBBB,Acme Air,N100AA,Turboprop,7000,5000',
    '2026-12-06,PO-3002,Northwind Parts,KAAA → KCCC,Acme Air,N100AA,Turboprop,8000,6000',
  ].join('\n')
  /** The same trips, stored under other ids: only the PO and the date can tell they are the same. */
  const held = planFreshSheet(SHEET).add.map((b, i) => ({
    ...b,
    trip: { ...b.trip, id: `trip:x${i}`, legacy_record_id: `x${i}` },
  }))

  it('does not add a second copy of a trip whose PO and date were changed', () => {
    expect(held).toHaveLength(2)
    const [a, b] = held
    const moved = edited(a!, { po_written: 'PO-9999', flight_date: '2026-12-20' })
    expect(planFreshSheet(SHEET, { bundles: [moved, b!] })).toMatchObject({ add: [], already: 2 })
  })

  it('does not bring back a deleted trip', () => {
    const [a, b] = held
    expect(planFreshSheet(SHEET, { bundles: [stampDeleted(a!, true, ctx), b!] })).toMatchObject({ add: [], already: 2 })
  })
})
