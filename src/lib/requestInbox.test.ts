/** A client's request reaches the shared list, and every desk's list follows it. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  fail: [] as string[],
  rows: [] as Record<string, unknown>[],
  take: { mine: true, status: 'taken', taken_by_name: 'Sam' } as Record<string, unknown>,
  mails: [] as Array<{ kind: string; ref: number }>,
}))

vi.mock('@/lib/db/client', () => ({
  canPersist: () => true,
  safeQuery: async () => null,
  db: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      net.calls.push({ fn, args })
      const message = net.fail.shift()
      if (message) return { data: null, error: { message } }
      return { data: fn === 'submit_trip_request' ? { ref: 10042 } : fn === 'take_trip_request' ? net.take : true, error: null }
    },
    from: () => ({ select: () => ({ in: () => ({ order: () => ({ limit: async () => ({ data: net.rows, error: null }) }) }) }) }),
  }),
}))
vi.mock('@/lib/dispatchNotify', () => ({
  notifyCostInquiry: async (r: { ref: number }) => void net.mails.push({ kind: 'estimate', ref: r.ref }),
  notifyPortalRequest: async (r: { ref: number }) => void net.mails.push({ kind: 'desk', ref: r.ref }),
  notifyHardQuoteRequest: async (r: { ref: number }) => (net.mails.push({ kind: 'firm', ref: r.ref }), { ring_id: null, ring_live: false, ring_error: null }),
  portalRequestReviewPath: (id: string) => `/dispatch?tool=quick&request=${id}`,
}))

import { emptyTripRequestDraft, newLeg } from '@/domain/tripRequest'
import { mapInboxRow, refreshRequestInbox, sendRequestToDesk, takeRequest } from '@/lib/requestInbox'
import { deleteRequest, getRequest, listRequests, requestHardQuote, submitTripRequest, updateRequestStatus } from '@/lib/requestStore'

const draft = () => ({ ...emptyTripRequestDraft(), email: 'ops@northwind.test', legs: [newLeg({ origin_icao: 'KCAK', dest_icao: 'KMDW' })] })
const dbRow = (over: Record<string, unknown> = {}) => {
  const id = String(over.id ?? 'a1')
  return { id, ref: 10007, kind: 'firm', status: 'new', firm_at: '2030-01-05T10:00:00Z', created_at: '2030-01-05T09:59:00Z', client_name: 'Northwind', email: 'ops@northwind.test', lane: 'KCAK→KMDW', summary: '2 skids', record: { ...draft(), id, ref: 9001, status: 'submitted', lane: 'KCAK→KMDW', summary: '2 skids' }, ...over }
}
const settle = () => new Promise((r) => setTimeout(r, 5))

describe('from the portal', () => {
  beforeEach(() => {
    net.calls.length = 0
    net.mails.length = 0
    net.fail.length = 0
  })

  it('sends the whole request first, so the email carries the number the desk sees', async () => {
    const row = submitTripRequest(draft(), 'portal', { alert: 'cost_inquiry' })
    await settle()
    expect(net.calls[0]).toMatchObject({ fn: 'submit_trip_request', args: { p_id: row.id, p_kind: 'estimate' } })
    expect((net.calls[0]!.args.p_record as { legs: unknown[] }).legs).toHaveLength(1)
    expect(net.mails).toEqual([{ kind: 'estimate', ref: 10042 }])
  })

  it('a firm quote makes the same request firm, and an urgent one is firm at once with no email', async () => {
    const row = submitTripRequest(draft(), 'portal', { alert: 'none' })
    await requestHardQuote(row.id)
    expect(net.calls.map((c) => c.args.p_kind)).toEqual(['estimate', 'firm'])
    expect(new Set(net.calls.map((c) => c.args.p_id)).size).toBe(1)
    net.calls.length = net.mails.length = 0
    submitTripRequest(draft(), 'portal', { alert: 'app' })
    await settle()
    expect(net.calls[0]!.args.p_kind).toBe('firm')
    expect(net.mails).toEqual([])
  })

  it('does not put the desk’s own drafts on the shared list', async () => {
    submitTripRequest(draft(), 'dispatch')
    await settle()
    expect(net.calls).toEqual([])
  })

  it('tries again after a dropped connection, but not after a refusal', async () => {
    vi.useFakeTimers()
    try {
      const row = submitTripRequest(draft(), 'dispatch')
      net.fail.push('network down')
      const sent = sendRequestToDesk(row, 'firm')
      await vi.advanceTimersByTimeAsync(2000)
      expect(await sent).toBe(10042)
      expect(net.calls).toHaveLength(2)
      net.fail.push('too_many')
      expect(await sendRequestToDesk(row, 'firm')).toBeNull()
      expect(net.calls).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('at the desk', () => {
  beforeEach(() => {
    net.calls.length = 0
    for (const r of listRequests()) deleteRequest(r.id)
    net.calls.length = 0
  })

  it('lists what the database holds, with its number, and drops what another desk closed', async () => {
    net.rows = [dbRow(), dbRow({ id: 'b2', ref: 10008, kind: 'estimate', firm_at: null })]
    expect(await refreshRequestInbox()).toBe(true)
    expect(getRequest('a1')).toMatchObject({ ref: 10007, source: 'portal', status: 'submitted', hard_quote_requested_at: '2030-01-05T10:00:00Z' })
    net.rows = [dbRow()]
    await refreshRequestInbox()
    expect(getRequest('b2')).toBeUndefined()
  })

  it('says who has it when someone else was faster', async () => {
    expect(await takeRequest('a1')).toEqual({ ok: true })
    net.take = { mine: false, status: 'taken', taken_by_name: 'Sam' }
    expect(await takeRequest('a1')).toMatchObject({ ok: false, takenBy: 'Sam', message: 'Sam already has this one.' })
  })

  it('quoting or deleting it here takes it off every desk', async () => {
    net.rows = [dbRow(), dbRow({ id: 'b2' })]
    await refreshRequestInbox()
    net.calls.length = 0
    updateRequestStatus('a1', 'quoted')
    deleteRequest('b2')
    expect(net.calls.map((c) => [c.args.p_id, c.args.p_status])).toEqual([['a1', 'done'], ['b2', 'dismissed']])
  })

  it('skips a row that is not a request', () => {
    expect(mapInboxRow({ id: 'x', record: { hello: 1 } })).toBeNull()
    expect(mapInboxRow({ id: 'x', record: null })).toBeNull()
    expect(mapInboxRow({ id: 'x', record: { legs: [null, 7] } })).toBeNull()
  })

  it('builds the request again rather than trusting what the public sent', () => {
    const row = mapInboxRow(
      dbRow({ record: { legs: [{ origin_icao: 'KCAK', dest_icao: 'KMDW', payload: 'cargo', cargo_notes: { bad: 1 } }, null], pax: [null, { name: 5 }], notes: ['not text'], cargo_weight_lbs: 250, hazmat: 'yes', evil: 'x', created_at: 7 } }),
    )!
    expect(row.record).toMatchObject({ cargo_weight_lbs: 250, hazmat: false, notes: '', pax: [], created_at: '2030-01-05T09:59:00Z' })
    expect(row.record.legs).toHaveLength(1)
    expect(row.record.legs[0]).toMatchObject({ origin_icao: 'KCAK', cargo_notes: '' })
    expect(row.record).not.toHaveProperty('evil')
  })
})
