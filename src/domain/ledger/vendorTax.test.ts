/**
 * W-9 and 1099 rules. Every name, PO and amount here is made up.
 */
import { describe, expect, it } from 'vitest'
import { makeBundle } from './testKit'
import {
  canChooseFunding,
  fundingHold,
  hasW9,
  reportableThresholdCents,
  thresholdNeedsChecking,
  totals1099,
  vendorKey,
  vendorTaxFor,
  vendorsNeedingW9,
  type VendorTaxRecord,
} from './vendorTax'

function record(name: string, over: Partial<VendorTaxRecord> = {}): VendorTaxRecord {
  return {
    vendor_key: vendorKey(name),
    display_name: name,
    w9_on_file: true,
    w9_received_on: '2030-01-15',
    exempt: false,
    updated_by: 'Test Person',
    updated_at: '2030-01-15T12:00:00.000Z',
    ...over,
  }
}

/** One trip with one operator bill. Nothing paid unless `paid` is given. */
function bill(
  name: string,
  cost: number,
  over: { po?: string; due?: string | null; flight?: string; paid?: number; paidOn?: string | null } = {},
) {
  return makeBundle({
    trip: { po: over.po ?? '2001', flight_date: over.flight ?? '2030-06-10' },
    operators: [
      {
        operator_name: name,
        quoted_cost_cents: cost,
        final_cost_cents: cost,
        invoice_due_date: over.due === undefined ? '2030-07-01' : over.due,
      },
    ],
    events: over.paid
      ? [
          {
            kind: 'operator_payment',
            amount: over.paid,
            operator: 0,
            occurred_on: over.paidOn === undefined ? '2030-06-20' : over.paidOn,
          },
        ]
      : [],
  })
}

describe('vendor key', () => {
  it('files one company under one key however the name is written', () => {
    expect(vendorKey('Example Air LLC')).toBe('example air')
    expect(vendorKey('  example air, L.L.C. ')).toBe('example air')
    expect(vendorKey('Example Air')).toBe(vendorKey('EXAMPLE AIR INC'))
    expect(vendorKey('Example Air Charter')).not.toBe(vendorKey('Example Air'))
  })

  it('is empty only when there is no name', () => {
    expect(vendorKey('')).toBe('')
    expect(vendorKey('   ')).toBe('')
    expect(vendorKey(null)).toBe('')
    // A name that is only a company ending is still a name.
    expect(vendorKey('LLC')).toBe('llc')
  })

  it('finds a record by any spelling of the same name', () => {
    const records = [record('Example Air LLC')]
    expect(vendorTaxFor(records, 'example air')?.display_name).toBe('Example Air LLC')
    expect(vendorTaxFor(records, 'Sample Jet Inc')).toBeNull()
    expect(vendorTaxFor(records, '')).toBeNull()
    expect(hasW9(records, 'Example Air')).toBe(true)
    expect(hasW9([record('Example Air LLC', { w9_on_file: false })], 'Example Air')).toBe(false)
  })
})

describe('who needs a W-9', () => {
  it('lists an operator with an unpaid bill and no W-9', () => {
    const list = vendorsNeedingW9([bill('Example Air LLC', 470_000, { due: '2030-07-04' })], [])
    expect(list).toEqual([
      {
        vendor_key: 'example air',
        operator_name: 'Example Air LLC',
        reason: 'bill_waiting',
        unpaid_bills: 1,
        unpaid_cents: 470_000,
        earliest_due: '2030-07-04',
        paid_bills: 0,
        paid_cents: 0,
        similar_on_file: null,
      },
    ])
  })

  it('adds up bills across trips and takes the earliest due date', () => {
    const list = vendorsNeedingW9(
      [
        bill('Example Air LLC', 470_000, { po: '2001', due: '2030-07-20' }),
        bill('example air', 470_000, { po: '2002', due: '2030-07-04' }),
        bill('Example Air, Inc.', 100_000, { po: '2003', due: null, flight: '2030-08-01' }),
      ],
      [],
    )
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({
      operator_name: 'Example Air LLC',
      reason: 'bill_waiting',
      unpaid_bills: 3,
      unpaid_cents: 1_040_000,
      earliest_due: '2030-07-04',
    })
  })

  it('a bill with no due date is due when the trip flies', () => {
    const [row] = vendorsNeedingW9(
      [bill('Example Air LLC', 100_000, { due: null, flight: '2030-08-01' })],
      [],
    )
    expect(row!.earliest_due).toBe('2030-08-01')
  })

  it('counts only what is still to pay on a part-paid bill', () => {
    const [row] = vendorsNeedingW9([bill('Example Air LLC', 500_000, { paid: 200_000 })], [])
    expect(row).toMatchObject({
      reason: 'bill_waiting',
      unpaid_bills: 1,
      unpaid_cents: 300_000,
      paid_bills: 1,
      paid_cents: 200_000,
    })
  })

  it('lists an operator already paid in full with no W-9, under its own reason', () => {
    const [row] = vendorsNeedingW9([bill('Sample Jet Inc', 250_000, { paid: 250_000 })], [])
    expect(row).toMatchObject({
      operator_name: 'Sample Jet Inc',
      reason: 'paid_without_w9',
      unpaid_bills: 0,
      unpaid_cents: 0,
      earliest_due: null,
      paid_bills: 1,
      paid_cents: 250_000,
    })
  })

  it('a bill waiting outranks an older paid one for the same operator', () => {
    const [row] = vendorsNeedingW9(
      [
        bill('Sample Jet Inc', 250_000, { po: '2001', paid: 250_000 }),
        bill('Sample Jet Inc', 90_000, { po: '2002' }),
      ],
      [],
    )
    expect(row).toMatchObject({
      reason: 'bill_waiting',
      unpaid_bills: 1,
      unpaid_cents: 90_000,
      paid_bills: 1,
      paid_cents: 250_000,
    })
  })

  it('an operator on a trip with no amount yet is still listed', () => {
    const [row] = vendorsNeedingW9([bill('Demo Cargo Co', 0, { due: null })], [])
    expect(row).toMatchObject({ reason: 'bill_waiting', unpaid_bills: 1, unpaid_cents: 0 })
  })

  it('drops an operator once the W-9 is on file, whatever "exempt" says', () => {
    const bundles = [bill('Example Air LLC', 470_000), bill('Sample Jet Inc', 250_000, { po: '2002' })]
    expect(vendorsNeedingW9(bundles, [record('Example Air')]).map((v) => v.operator_name)).toEqual([
      'Sample Jet Inc',
    ])
    // A record that says "no W-9 yet" changes nothing, and neither does exempt.
    expect(
      vendorsNeedingW9(bundles, [
        record('Example Air', { w9_on_file: false, w9_received_on: null, exempt: true }),
      ]).map((v) => v.operator_name),
    ).toEqual(['Example Air LLC', 'Sample Jet Inc'])
  })

  it('leaves out an operator with no name', () => {
    expect(vendorsNeedingW9([bill('', 100_000), bill('   ', 100_000, { po: '2002' })], [])).toEqual([])
  })

  it('puts bills waiting first by due date, then paid operators by amount', () => {
    const list = vendorsNeedingW9(
      [
        bill('Paid Small Co', 10_000, { po: '2001', paid: 10_000 }),
        bill('Later Bill LLC', 900_000, { po: '2002', due: '2030-09-01' }),
        bill('Paid Large Co', 800_000, { po: '2003', paid: 800_000 }),
        bill('Sooner Bill LLC', 50_000, { po: '2004', due: '2030-07-01' }),
      ],
      [],
    )
    expect(list.map((v) => [v.operator_name, v.reason])).toEqual([
      ['Sooner Bill LLC', 'bill_waiting'],
      ['Later Bill LLC', 'bill_waiting'],
      ['Paid Large Co', 'paid_without_w9'],
      ['Paid Small Co', 'paid_without_w9'],
    ])
  })

  it('points out a longer form of the name that has a W-9, without counting it', () => {
    const [row] = vendorsNeedingW9(
      [bill('Example Air', 470_000)],
      [record('Example Air Charter LLC'), record('Sample Jet Inc')],
    )
    expect(row).toMatchObject({
      operator_name: 'Example Air',
      reason: 'bill_waiting',
      similar_on_file: 'Example Air Charter LLC',
    })
  })
})

describe('funding choice', () => {
  it('is held until the operator has a W-9 on file', () => {
    const held = canChooseFunding({ operator_name: 'Example Air LLC' }, [])
    expect(held).toEqual({
      ok: false,
      reason: 'No W-9 on file for Example Air LLC. Get one before this bill is paid.',
      operator_name: 'Example Air LLC',
    })
    expect(canChooseFunding({ operator_name: 'Example Air LLC' }, [record('example air')])).toEqual({
      ok: true,
    })
  })

  it('is held when the record says the W-9 is not in, even for an exempt operator', () => {
    const records = [record('Example Air LLC', { w9_on_file: false, w9_received_on: null, exempt: true })]
    expect(canChooseFunding({ operator_name: 'Example Air LLC' }, records).ok).toBe(false)
  })

  it('is held, with its own reason, when the bill has no operator name', () => {
    const held = canChooseFunding({ operator_name: '  ' }, [record('Example Air LLC')])
    expect(held.ok).toBe(false)
    if (held.ok) return
    expect(held.operator_name).toBeNull()
    expect(held.reason).toMatch(/no operator name/)
  })

  it('checks one bill on its own when it has its own funding choice', () => {
    const b = makeBundle({
      operators: [{ operator_name: 'Example Air LLC' }, { operator_name: 'Sample Jet Inc' }],
    })
    const [first, second] = b.assignments
    const records = [record('Example Air LLC')]
    expect(fundingHold(b, first!.id, records)).toEqual({ ok: true })
    expect(fundingHold(b, second!.id, records)).toMatchObject({ ok: false, operator_name: 'Sample Jet Inc' })
    expect(fundingHold(b, 'not-on-this-trip', records)).toEqual({ ok: true })
  })

  it('needs every operator on the trip when one choice covers the whole trip', () => {
    const b = makeBundle({
      operators: [{ operator_name: 'Example Air LLC' }, { operator_name: 'Sample Jet Inc' }],
      fundings: [{ source: 'own_cash', funder_name: null, assignment_id: null }],
    })
    const [first] = b.assignments
    expect(fundingHold(b, first!.id, [record('Example Air LLC')])).toMatchObject({
      ok: false,
      operator_name: 'Sample Jet Inc',
    })
    expect(fundingHold(b, first!.id, [record('Example Air LLC'), record('Sample Jet Inc')])).toEqual({
      ok: true,
    })
  })
})

describe('1099 totals', () => {
  it('adds up what each operator was paid in the year, largest first', () => {
    const bundles = [
      bill('Example Air LLC', 470_000, { po: '2001', paid: 470_000, paidOn: '2030-03-02' }),
      bill('example air', 130_000, { po: '2002', paid: 130_000, paidOn: '2030-11-30' }),
      bill('Sample Jet Inc', 900_000, { po: '2003', paid: 900_000, paidOn: '2030-05-05' }),
    ]
    expect(totals1099(bundles, [record('Example Air LLC')], 2030)).toEqual([
      {
        vendor_key: 'sample jet',
        operator_name: 'Sample Jet Inc',
        paid_cents: 900_000,
        payments: 1,
        undated_cents: 0,
        w9_on_file: false,
        exempt: false,
        reportable: true,
      },
      {
        vendor_key: 'example air',
        operator_name: 'Example Air LLC',
        paid_cents: 600_000,
        payments: 2,
        undated_cents: 0,
        w9_on_file: true,
        exempt: false,
        reportable: true,
      },
    ])
  })

  it('goes by the payment date, not the flight date', () => {
    const bundles = [
      // Flown in 2030, paid on the last day of 2030 and the first of 2031.
      bill('Example Air LLC', 100_000, { po: '2001', flight: '2030-12-20', paid: 100_000, paidOn: '2030-12-31' }),
      bill('Example Air LLC', 250_000, { po: '2002', flight: '2030-12-28', paid: 250_000, paidOn: '2031-01-01' }),
    ]
    expect(totals1099(bundles, [], 2030).map((r) => [r.paid_cents, r.payments])).toEqual([[100_000, 1]])
    expect(totals1099(bundles, [], 2031).map((r) => [r.paid_cents, r.payments])).toEqual([[250_000, 1]])
    expect(totals1099(bundles, [], 2029)).toEqual([])
  })

  it('counts money that moved, not bills, advances or money sent back', () => {
    const b = makeBundle({
      trip: { po: '2001' },
      operators: [{ operator_name: 'Example Air LLC', final_cost_cents: 500_000 }],
      fundings: [{ source: 'funder', amount_cents: 500_000 }],
      events: [
        { kind: 'operator_payment', amount: 200_000, operator: 0, occurred_on: '2030-06-20' },
        { kind: 'funder_advance', amount: 500_000, occurred_on: '2030-06-18' },
        { kind: 'operator_refund', amount: 5_000, operator: 0, occurred_on: '2030-07-01' },
        { kind: 'client_payment', amount: 700_000, occurred_on: '2030-07-02' },
      ],
    })
    expect(totals1099([b], [], 2030).map((r) => [r.operator_name, r.paid_cents, r.payments])).toEqual([
      ['Example Air LLC', 200_000, 1],
    ])
    // A bill with nothing paid on it is not in the table at all.
    expect(totals1099([bill('Sample Jet Inc', 900_000)], [], 2030)).toEqual([])
  })

  it('uses $600 for payments through 2025 and $2,000 from 2026', () => {
    expect(reportableThresholdCents(2024)).toBe(60_000)
    expect(reportableThresholdCents(2025)).toBe(60_000)
    expect(reportableThresholdCents(2026)).toBe(200_000)
    expect(reportableThresholdCents(2027)).toBe(200_000)
    // From 2027 the amount rises with inflation: the figure needs checking.
    expect(thresholdNeedsChecking(2025)).toBe(false)
    expect(thresholdNeedsChecking(2026)).toBe(false)
    expect(thresholdNeedsChecking(2027)).toBe(true)
  })

  it('is reportable at $600.00 in 2025 and not a cent under', () => {
    const paidIn2025 = (cents: number) =>
      totals1099(
        [bill('Example Air LLC', cents, { flight: '2025-03-01', paid: cents, paidOn: '2025-03-10' })],
        [],
        2025,
      )
    expect(paidIn2025(60_000)[0]!.reportable).toBe(true)
    expect(paidIn2025(59_999)[0]!.reportable).toBe(false)
  })

  it('is reportable at $2,000.00 in 2026 and not a cent under', () => {
    const paidIn2026 = (cents: number) =>
      totals1099(
        [bill('Example Air LLC', cents, { flight: '2026-03-01', paid: cents, paidOn: '2026-03-10' })],
        [],
        2026,
      )
    expect(paidIn2026(200_000)[0]!.reportable).toBe(true)
    expect(paidIn2026(199_999)[0]!.reportable).toBe(false)
    // The amount that got a 1099 in 2025 does not in 2026.
    expect(paidIn2026(60_000)[0]!.reportable).toBe(false)
  })

  it('goes by the year the payment was made, not the year the trip flew', () => {
    // Flown in December 2025, paid in January 2026: the 2026 amount applies.
    const late = bill('Example Air LLC', 150_000, { flight: '2025-12-20', paid: 150_000, paidOn: '2026-01-05' })
    expect(totals1099([late], [], 2025)).toEqual([])
    expect(totals1099([late], [], 2026)[0]).toMatchObject({ paid_cents: 150_000, reportable: false })
    const early = bill('Example Air LLC', 150_000, { flight: '2025-12-20', paid: 150_000, paidOn: '2025-12-29' })
    expect(totals1099([early], [], 2025)[0]).toMatchObject({ paid_cents: 150_000, reportable: true })
  })

  it('an exempt operator is totalled but not reportable', () => {
    const bundles = [bill('Example Air LLC', 900_000, { paid: 900_000 })]
    const [row] = totals1099(bundles, [record('Example Air LLC', { exempt: true })], 2030)
    expect(row).toMatchObject({ paid_cents: 900_000, w9_on_file: true, exempt: true, reportable: false })
  })

  it('counts an old-sheet payment with no date in the year the trip flew, and says so', () => {
    const b = makeBundle({
      trip: { po: '2001', flight_date: '2030-06-10' },
      operators: [{ operator_name: 'Example Air LLC', final_cost_cents: 300_000 }],
      events: [
        { kind: 'operator_payment', amount: 300_000, operator: 0, occurred_on: null, source: 'sheet_import' },
      ],
    })
    const dated = bill('Example Air LLC', 100_000, { po: '2002', paid: 100_000, paidOn: '2030-02-02' })
    expect(totals1099([b, dated], [], 2030)).toEqual([
      expect.objectContaining({ paid_cents: 400_000, payments: 2, undated_cents: 300_000, reportable: true }),
    ])
    expect(totals1099([b, dated], [], 2031)).toEqual([])
  })

  it('once QuickBooks shows the payment, the old-sheet tick is not counted twice', () => {
    const b = makeBundle({
      trip: { po: '2001', flight_date: '2030-12-30' },
      operators: [{ operator_name: 'Example Air LLC', final_cost_cents: 300_000 }],
      events: [
        { kind: 'operator_payment', amount: 300_000, operator: 0, occurred_on: null, source: 'sheet_import' },
        { kind: 'operator_payment', amount: 300_000, operator: 0, occurred_on: '2031-01-04' },
      ],
    })
    expect(totals1099([b], [], 2030)).toEqual([])
    expect(totals1099([b], [], 2031)).toEqual([
      expect.objectContaining({ paid_cents: 300_000, payments: 1, undated_cents: 0 }),
    ])
  })

  it('a payment tied only to the trip belongs to the first operator', () => {
    const b = makeBundle({
      operators: [{ operator_name: 'Example Air LLC' }, { operator_name: 'Sample Jet Inc' }],
      events: [{ kind: 'operator_payment', amount: 80_000, occurred_on: '2030-06-20' }],
    })
    expect(totals1099([b], [], 2030).map((r) => r.operator_name)).toEqual(['Example Air LLC'])
  })

  it('keeps payments to an operator with no name in a row of their own', () => {
    const [row] = totals1099([bill('', 80_000, { paid: 80_000 })], [], 2030)
    expect(row).toMatchObject({ vendor_key: '', operator_name: '', paid_cents: 80_000, w9_on_file: false })
  })

  it('needs a whole year', () => {
    expect(totals1099([bill('Example Air LLC', 80_000, { paid: 80_000 })], [], 2030.5)).toEqual([])
  })
})
