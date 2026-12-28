import { describe, expect, it } from 'vitest'
import { TEST_TAX_RATES_2026 } from '@/domain/tax'
import { tripMarkId, type TripMark, type TripMarkKind } from './payMarks'
import {
  DEFAULT_SHEET_SORT,
  NO_SHEET_FILTERS,
  SHEET_CSV_COLUMNS,
  buildSheetRows,
  filterSheetRows,
  firstSortDir,
  sheetCsv,
  sheetCsvFileName,
  sheetMonths,
  sheetTotals,
  sheetTotalsLine,
  sortSheetRows,
  toPayList,
  type SheetInput,
} from './sheet'
import { makeBundle, TEST_SETTINGS } from './testKit'
import type { LedgerBundle } from './types'

const TODAY = '2030-07-01'

/** Weights by tail, made up: N100AA is a heavy twin, N200BB a light one. */
const WEIGHTS: Record<string, number> = { N100AA: 10_100, N200BB: 5_500 }

function rows(bundles: LedgerBundle[], marks: TripMark[] = [], over: Partial<SheetInput> = {}) {
  return buildSheetRows({
    bundles,
    marks,
    settings: TEST_SETTINGS,
    as_of: TODAY,
    rates: TEST_TAX_RATES_2026,
    weightOf: (a) => (a.tail ? (WEIGHTS[a.tail] ?? null) : null),
    payloadOf: () => null,
    ...over,
  })
}

function mark(tripId: string, kind: TripMarkKind, amount: number, over: Partial<TripMark> = {}): TripMark {
  return {
    id: tripMarkId(kind, tripId, over.assignment_id),
    ledger_trip_id: tripId,
    assignment_id: null,
    kind,
    amount_cents: amount,
    marked_on: '2030-06-20',
    note: null,
    marked_by: 'Desk',
    marked_at: null,
    ...over,
  }
}

/** Three made-up trips: June heavy twin, June light twin, May with no tail. */
function three() {
  const heavy = makeBundle({
    trip: { po: '2001', client_name: 'Northwind Parts', flight_date: '2030-06-10', route: 'KAAA → KBBB' },
    invoice: 850_000,
    operators: [{ operator_name: 'Acme Air Charter', tail: 'N100AA', aircraft_type: 'Turboprop', final_cost_cents: 600_000 }],
  })
  const light = makeBundle({
    trip: { po: '2002', client_name: 'Cobalt Freight', flight_date: '2030-06-20', route: 'KCCC → KDDD' },
    invoice: 400_000,
    operators: [{ operator_name: 'Blue Ridge Air', tail: 'N200BB', aircraft_type: 'Light twin', quoted_cost_cents: 300_000 }],
  })
  const unknown = makeBundle({
    trip: { po: '2003', client_name: 'Atlas Tooling', flight_date: '2030-05-05', route: 'KEEE → KFFF' },
    invoice: 500_000,
    operators: [{ operator_name: 'Acme Air Charter', tail: null, aircraft_type: null, quoted_cost_cents: 350_000 }],
  })
  return { heavy, light, unknown, all: [heavy, light, unknown] }
}

describe('the sheet', () => {
  it('has one row per trip with the money, the tax and the two pay states', () => {
    const { heavy, all } = three()
    const sheet = rows(all)
    expect(sheet).toHaveLength(3)
    const row = sheet.find((r) => r.id === heavy.trip.id)!
    expect(row.month).toBe('2030-06')
    expect(row.price_cents).toBe(850_000)
    expect(row.operator_cost_cents).toBe(600_000)
    expect(row.margin_cents).toBe(250_000)
    expect(row.tax).toMatchObject({ kind: 'taxed', cents: 50_000 })
    expect(row.aircraft).toEqual(['Turboprop · N100AA'])
    expect(row.client.state).toBe('not_invoiced')
    expect(row.operator_state).toBe('needs_paying')
  })

  it('shows each tax case: over the weight, under it, and weight not known', () => {
    const { heavy, light, unknown, all } = three()
    const sheet = rows(all)
    const tax = (id: string) => sheet.find((r) => r.id === id)!.tax
    expect(tax(heavy.trip.id).label).toBe('$500.00')
    expect(tax(light.trip.id).label).toBe('No tax (under 6,000 lb)')
    expect(tax(unknown.trip.id)).toMatchObject({ label: 'Tax: aircraft weight not known', flagged: true })
  })

  it('a typed tax wins on the row it was typed for', () => {
    const { unknown, all } = three()
    const sheet = rows(all, [mark(unknown.trip.id, 'tax_typed', 31_000)])
    const row = sheet.find((r) => r.id === unknown.trip.id)!
    expect(row.tax).toMatchObject({ kind: 'typed', cents: 31_000, typed: true, flagged: false })
  })

  it('only aircraft count for the weight; a ground vendor on the trip does not', () => {
    const b = makeBundle({
      invoice: 850_000,
      operators: [{ tail: 'N100AA' }, { kind: 'ground', operator_name: 'Ramp Runners', tail: null, quoted_cost_cents: 20_000 }],
    })
    const [row] = rows([b])
    expect(row!.tax.kind).toBe('taxed')
    expect(row!.operators).toHaveLength(2)
    expect(row!.aircraft).toHaveLength(1)
  })

  it('shows both operators on a shared trip, each with their own state', () => {
    const b = makeBundle({
      operators: [
        { operator_name: 'Acme Air Charter', tail: 'N100AA' },
        { operator_name: 'Blue Ridge Air', tail: 'N200BB', quoted_cost_cents: 200_000 },
      ],
    })
    const second = b.assignments[1]!
    const [row] = rows([b], [mark(b.trip.id, 'operator_paid', 200_000, { assignment_id: second.id })])
    expect(row!.operators.map((o) => [o.operator_name, o.state])).toEqual([
      ['Acme Air Charter', 'needs_paying'],
      ['Blue Ridge Air', 'paid'],
    ])
    expect(row!.operator_state).toBe('needs_paying')
    // One aircraft over the weight and one under: a person decides.
    expect(row!.tax.kind).toBe('mixed_weights')
  })
})

describe('search and filters', () => {
  it('searches by PO, client, operator or tail', () => {
    const { heavy, light, all } = three()
    const sheet = rows(all)
    const ids = (q: string) => filterSheetRows(sheet, { ...NO_SHEET_FILTERS, query: q }).map((r) => r.id)
    expect(ids('2002')).toEqual([light.trip.id])
    expect(ids('northwind')).toEqual([heavy.trip.id])
    expect(ids('n100aa')).toEqual([heavy.trip.id])
    expect(ids('blue ridge')).toEqual([light.trip.id])
    expect(ids('nothing like this')).toEqual([])
  })

  it('filters by month, and lists the months that have trips', () => {
    const { unknown, all } = three()
    const sheet = rows(all)
    expect(sheetMonths(sheet)).toEqual([
      { month: '2030-06', trips: 2 },
      { month: '2030-05', trips: 1 },
    ])
    expect(filterSheetRows(sheet, { ...NO_SHEET_FILTERS, month: '2030-05' }).map((r) => r.id)).toEqual([unknown.trip.id])
  })

  it('"operator needs paying" and "client has not paid" narrow the list, alone or together', () => {
    const { heavy, light, unknown, all } = three()
    const marks = [
      mark(heavy.trip.id, 'operator_paid', 600_000, { assignment_id: heavy.assignments[0]!.id }),
      mark(light.trip.id, 'client_paid', 400_000),
    ]
    const sheet = rows(all, marks)
    const ids = (f: Partial<typeof NO_SHEET_FILTERS>) =>
      filterSheetRows(sheet, { ...NO_SHEET_FILTERS, ...f })
        .map((r) => r.id)
        .sort()
    expect(ids({ operator_needs_paying: true })).toEqual([light.trip.id, unknown.trip.id].sort())
    expect(ids({ client_not_paid: true })).toEqual([heavy.trip.id, unknown.trip.id].sort())
    expect(ids({ operator_needs_paying: true, client_not_paid: true })).toEqual([unknown.trip.id])
  })

  it('a trip with no price is not counted as a client who has not paid', () => {
    const b = makeBundle({ invoice: null })
    expect(filterSheetRows(rows([b]), { ...NO_SHEET_FILTERS, client_not_paid: true })).toEqual([])
  })
})

describe('sort', () => {
  it('starts newest first', () => {
    const { heavy, light, unknown, all } = three()
    const sheet = sortSheetRows(rows(all), DEFAULT_SHEET_SORT)
    expect(sheet.map((r) => r.id)).toEqual([light.trip.id, heavy.trip.id, unknown.trip.id])
  })

  it('sorts by any column, both ways', () => {
    const { heavy, light, unknown, all } = three()
    const sheet = rows(all)
    const order = (key: Parameters<typeof firstSortDir>[0], dir: 'asc' | 'desc') =>
      sortSheetRows(sheet, { key, dir }).map((r) => r.id)
    expect(order('client', 'asc')).toEqual([unknown.trip.id, light.trip.id, heavy.trip.id])
    expect(order('price', 'desc')).toEqual([heavy.trip.id, unknown.trip.id, light.trip.id])
    expect(order('price', 'asc')).toEqual([light.trip.id, unknown.trip.id, heavy.trip.id])
    expect(order('margin', 'desc')[0]).toBe(heavy.trip.id)
    expect(order('po', 'asc')).toEqual([heavy.trip.id, light.trip.id, unknown.trip.id])
  })

  it('puts a row with nothing to sort by last, whichever way the column runs', () => {
    const { heavy, light, unknown, all } = three()
    const sheet = rows(all)
    // The trip with no known weight has no tax amount.
    expect(sortSheetRows(sheet, { key: 'tax', dir: 'desc' }).map((r) => r.id)).toEqual([
      heavy.trip.id,
      light.trip.id,
      unknown.trip.id,
    ])
    expect(sortSheetRows(sheet, { key: 'tax', dir: 'asc' }).at(-1)!.id).toBe(unknown.trip.id)
  })

  it('money and dates open largest or newest first; words open A to Z', () => {
    expect(firstSortDir('date')).toBe('desc')
    expect(firstSortDir('margin')).toBe('desc')
    expect(firstSortDir('client')).toBe('asc')
    expect(firstSortDir('operator_state')).toBe('asc')
  })

  it('sorts by pay state so what needs doing comes first', () => {
    const { heavy, light, unknown, all } = three()
    const sheet = rows(all, [mark(light.trip.id, 'client_paid', 400_000), mark(unknown.trip.id, 'client_invoiced', 500_000)])
    expect(sortSheetRows(sheet, { key: 'client_state', dir: 'asc' }).map((r) => r.id)).toEqual([
      heavy.trip.id,
      unknown.trip.id,
      light.trip.id,
    ])
  })
})

describe('totals and the "To pay" list', () => {
  it('adds up the rows shown, and counts the tax a person still has to settle', () => {
    const { all } = three()
    const t = sheetTotals(rows(all))
    expect(t).toMatchObject({
      trips: 3,
      price_cents: 1_750_000,
      tax_cents: 50_000,
      tax_flagged: 1,
      operator_cost_cents: 1_250_000,
      margin_cents: 500_000,
      client_open_cents: 1_750_000,
      operator_open_cents: 1_250_000,
    })
    expect(sheetTotalsLine(t)).toBe(
      '3 trips · client price $17,500.00 · tax $500.00 · operator cost $12,500.00 · margin $5,000.00',
    )
    expect(sheetTotalsLine(sheetTotals([]))).toContain('0 trips')
  })

  it('lists every operator still to pay, oldest flight first, with whether their invoice is in', () => {
    const { heavy, light, unknown, all } = three()
    const list = toPayList(rows(all))
    expect(list.map((i) => i.ledger_trip_id)).toEqual([unknown.trip.id, heavy.trip.id, light.trip.id])
    expect(list.find((i) => i.ledger_trip_id === heavy.trip.id)).toMatchObject({
      operator_name: 'Acme Air Charter',
      amount_cents: 600_000,
      invoice_in: true,
    })
    expect(list.find((i) => i.ledger_trip_id === light.trip.id)).toMatchObject({ amount_cents: 300_000, invoice_in: false })
  })

  it('keeps an operator with no amount yet on the list, after the ones with something to pay', () => {
    const { heavy, all } = three()
    const early = makeBundle({
      trip: { flight_date: '2030-01-05' },
      invoice: 400_000,
      operators: [{ operator_name: 'Early Bird Air', quoted_cost_cents: 0 }],
    })
    const list = toPayList(rows([early, ...all]))
    expect(list).toHaveLength(4)
    expect(list[0]!.amount_cents).toBeGreaterThan(0)
    expect(list.at(-1)).toMatchObject({ operator_name: 'Early Bird Air', amount_cents: 0 })
    // Marked paid by hand, it leaves the list like any other.
    const done = toPayList(
      rows([early, heavy], [mark(early.trip.id, 'operator_paid', 0, { assignment_id: early.assignments[0]!.id })]),
    )
    expect(done.map((i) => i.ledger_trip_id)).toEqual([heavy.trip.id])
  })

  it('an operator marked paid drops off the list; a part-paid one stays with what is left', () => {
    const { heavy, light, all } = three()
    const marks = [
      mark(heavy.trip.id, 'operator_paid', 600_000, { assignment_id: heavy.assignments[0]!.id }),
      mark(light.trip.id, 'operator_paid', 100_000, { assignment_id: light.assignments[0]!.id }),
    ]
    const list = toPayList(rows(all, marks))
    expect(list.some((i) => i.ledger_trip_id === heavy.trip.id)).toBe(false)
    expect(list.find((i) => i.ledger_trip_id === light.trip.id)?.amount_cents).toBe(200_000)
  })
})

describe('csv', () => {
  it('writes the rows shown, one line each, with plain numbers', () => {
    const { heavy, light, unknown, all } = three()
    const sheet = sortSheetRows(rows(all, [mark(unknown.trip.id, 'tax_typed', 31_000)]), DEFAULT_SHEET_SORT)
    const lines = sheetCsv(sheet).trimEnd().split('\r\n')
    expect(lines[0]).toBe(SHEET_CSV_COLUMNS.join(','))
    expect(lines).toHaveLength(4)
    expect(lines[1]).toBe(
      `2030-06-20,${light.trip.po_written},Cobalt Freight,KCCC → KDDD,Blue Ridge Air,Light twin · N200BB,4000.00,0.00,"No tax (under 6,000 lb)",3000.00,1000.00,Not invoiced,Needs paying,,`,
    )
    expect(lines[2]).toBe(
      `2030-06-10,${heavy.trip.po_written},Northwind Parts,KAAA → KBBB,Acme Air Charter,Turboprop · N100AA,8500.00,500.00,,6000.00,2500.00,Not invoiced,Needs paying,,`,
    )
    expect(lines[3]).toContain(',5000.00,310.00,Typed,3500.00,1500.00,')
  })

  it('says so in the tax note when the weight is not known, and leaves the amount empty', () => {
    const { unknown } = three()
    const [, line] = sheetCsv(rows([unknown])).trimEnd().split('\r\n')
    expect(line).toContain(',5000.00,,Tax: aircraft weight not known,3500.00,')
  })

  it('quotes commas and quotes, and keeps a formula-looking cell as text', () => {
    const b = makeBundle({
      trip: { client_name: 'Parts, "Fast" & Co', route: '=HYPERLINK("x")' },
      operators: [{ operator_name: '+Plus Air', tail: 'N100AA' }],
      referral: { name: 'Referral Partner', amount_cents: 20_000 },
    })
    const [, line] = sheetCsv(rows([b])).trimEnd().split('\r\n')
    expect(line).toContain('"Parts, ""Fast"" & Co"')
    expect(line).toContain(`"'=HYPERLINK(""x"")"`)
    expect(line).toContain("'+Plus Air")
    expect(line!.endsWith(',Referral Partner,200.00')).toBe(true)
  })

  it('names two operators and their states on a shared trip', () => {
    const b = makeBundle({
      operators: [
        { operator_name: 'Acme Air Charter', tail: 'N100AA' },
        { operator_name: 'Blue Ridge Air', tail: 'N100AA', quoted_cost_cents: 200_000 },
      ],
    })
    const [, line] = sheetCsv(
      rows([b], [mark(b.trip.id, 'operator_paid', 200_000, { assignment_id: b.assignments[1]!.id })]),
    )
      .trimEnd()
      .split('\r\n')
    expect(line).toContain('Acme Air Charter; Blue Ridge Air')
    expect(line).toContain('Acme Air Charter: Needs paying; Blue Ridge Air: Paid')
  })

  it('names the file after the month chosen, or the day when none is', () => {
    expect(sheetCsvFileName({ month: '2030-06' }, TODAY)).toBe('financials-2030-06.csv')
    expect(sheetCsvFileName({ month: null }, TODAY)).toBe('financials-2030-07-01.csv')
  })
})
