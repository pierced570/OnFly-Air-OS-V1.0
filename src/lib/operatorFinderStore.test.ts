import { beforeEach, describe, expect, it, vi } from 'vitest'

const store = new Map<string, string>()

vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => {
    store.set(k, v)
  },
  removeItem: (k: string) => {
    store.delete(k)
  },
  clear: () => store.clear(),
})

/** A fresh copy of the store, as the browser gets after a reload. */
async function reload() {
  vi.resetModules()
  return import('./operatorFinderStore')
}

describe('operatorFinderStore', () => {
  beforeEach(() => store.clear())

  it('keeps a logged call across a reload — who, when, result, price', async () => {
    const first = await reload()
    const entry = first.logOperatorCall({
      operatorKey: '2BZA',
      result: 'quoted',
      price: 6200,
      note: 'Can go at 0400',
      pickup: 'KCAK',
      dropoff: 'KBGR',
      people: 2,
    })
    expect(entry.by).toBeTruthy()
    expect(Number.isNaN(Date.parse(entry.at))).toBe(false)

    const second = await reload()
    const calls = second.listOperatorCalls('2BZA')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ result: 'quoted', price: 6200, note: 'Can go at 0400', pickup: 'KCAK' })
    expect(second.getCallSummaries().get('2BZA')?.lastQuote?.price).toBe(6200)
  })

  it('keeps status, notes and phone edits across a reload and shows them on the operator', async () => {
    const first = await reload()
    first.updateOperatorOwner('CSJA', {
      status: 'Declined',
      notes: 'Stopped taking our calls.',
      phone: '330-555-0100',
      phoneConfirmed: true,
    })

    const second = await reload()
    const op = second.getFinderIndex().byKey.get('CSJA')
    expect(op?.status).toBe('Declined')
    expect(op?.notes).toBe('Stopped taking our calls.')
    expect(op?.phone).toBe('330-555-0100')
    expect(op?.phoneConfirmed).toBe(true)
  })

  it('can undo and amend a logged call', async () => {
    const s = await reload()
    const a = s.logOperatorCall({ operatorKey: 'CSJA', result: 'no_answer' })
    const b = s.logOperatorCall({ operatorKey: 'CSJA', result: 'quoted', price: 4000 })
    s.updateOperatorCall(b.id, { price: 4250, note: 'Revised' })
    s.removeOperatorCall(a.id)

    const again = await reload()
    const calls = again.listOperatorCalls('CSJA')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ result: 'quoted', price: 4250, note: 'Revised' })
  })

  it('tells subscribers when something changes', async () => {
    const s = await reload()
    let hits = 0
    const off = s.subscribeOperatorFinder(() => hits++)
    const before = s.operatorFinderVersion()
    s.logOperatorCall({ operatorKey: 'CSJA', result: 'no_plane' })
    expect(hits).toBe(1)
    expect(s.operatorFinderVersion()).toBeGreaterThan(before)
    off()
  })
})
