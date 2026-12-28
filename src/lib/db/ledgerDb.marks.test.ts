/**
 * Hand marks and the database. The table arrives with migration 0060: until
 * it is there the ledger must still load, with marking by hand switched off.
 * Hand marks are never written as money events. All data here is made up.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeBundle } from '@/domain/ledger/testKit'

type Answer = { data?: unknown[]; error?: { message: string } | null }

const answers = new Map<string, Answer>()
const upserts: Array<{ table: string; rows: Array<Record<string, unknown>> }> = []
const deletes: Array<{ table: string; id: string }> = []

vi.mock('@/lib/db/client', () => ({
  db: () => ({
    from: (table: string) => ({
      select: () => ({
        order: () => ({
          range: async () => answers.get(table) ?? { data: [], error: null },
        }),
      }),
      upsert: async (rows: Array<Record<string, unknown>>) => {
        upserts.push({ table, rows })
        return { error: null }
      },
      delete: () => ({
        eq: async (_column: string, id: string) => {
          deletes.push({ table, id })
          return { error: answers.get(table)?.error ?? null }
        },
      }),
    }),
  }),
}))

import { deleteTripMark, loadTripMarks, saveBundles, saveTripMark } from '@/lib/db/ledgerDb'

beforeEach(() => {
  answers.clear()
  upserts.length = 0
  deletes.length = 0
})

describe('hand marks in the database', () => {
  it('reads the marks, skipping rows it cannot place', async () => {
    answers.set('ledger_trip_marks', {
      data: [
        { id: 'mark:client_paid:t1', ledger_trip_id: 't1', kind: 'client_paid', amount_cents: '700000', marked_on: '2030-06-20' },
        { id: 'mark:something_else:t1', ledger_trip_id: 't1', kind: 'something_else', amount_cents: 1, marked_on: '2030-06-20' },
        { id: '', ledger_trip_id: 't1', kind: 'client_paid', amount_cents: 1, marked_on: '2030-06-20' },
      ],
    })
    const out = await loadTripMarks()
    expect(out.ready).toBe(true)
    expect(out.marks.map((m) => [m.id, m.amount_cents])).toEqual([['mark:client_paid:t1', 700_000]])
  })

  it('says marking is off when the table is not there yet, and fails on anything else', async () => {
    answers.set('ledger_trip_marks', {
      error: { message: "Could not find the table 'public.ledger_trip_marks' in the schema cache" },
    })
    expect(await loadTripMarks()).toEqual({ ready: false, marks: [] })

    answers.set('ledger_trip_marks', { error: { message: 'permission denied for table ledger_trip_marks' } })
    await expect(loadTripMarks()).rejects.toThrow(/permission denied/)
  })

  it('saves and takes back one mark by its id', async () => {
    await saveTripMark({
      id: 'mark:operator_paid:t1:a1',
      ledger_trip_id: 't1',
      assignment_id: 'a1',
      kind: 'operator_paid',
      amount_cents: 500_000,
      marked_on: '2030-06-20',
      note: 'check 4410',
      marked_by: 'Test Person',
      marked_at: null,
    })
    expect(upserts).toEqual([
      {
        table: 'ledger_trip_marks',
        rows: [
          {
            id: 'mark:operator_paid:t1:a1',
            ledger_trip_id: 't1',
            assignment_id: 'a1',
            kind: 'operator_paid',
            amount_cents: 500_000,
            marked_on: '2030-06-20',
            note: 'check 4410',
            marked_by: 'Test Person',
          },
        ],
      },
    ])
    await deleteTripMark('mark:operator_paid:t1:a1')
    expect(deletes).toEqual([{ table: 'ledger_trip_marks', id: 'mark:operator_paid:t1:a1' }])
  })

  it('never writes a hand mark as a money event', async () => {
    const bundle = makeBundle({ events: [{ kind: 'client_payment', amount: 700_000 }] })
    const byHand = { ...bundle.events[0]!, id: 'mark:client_paid:x', source: 'manual' as const }
    await saveBundles([{ ...bundle, events: [...bundle.events, byHand] }])
    const written = upserts.filter((u) => u.table === 'ledger_money_events').flatMap((u) => u.rows)
    // The stored payment goes through; the one marked by hand does not.
    expect(written).toHaveLength(1)
    expect(written[0]).toMatchObject({ kind: 'client_payment', amount_cents: 700_000, source: bundle.events[0]!.source })
    expect(written.some((r) => r.source === 'manual')).toBe(false)
    expect(upserts.some((u) => u.table === 'ledger_trip_marks')).toBe(false)
  })
})
