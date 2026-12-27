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
  return import('./bigLiftStore')
}

describe('bigLiftStore', () => {
  beforeEach(() => store.clear())

  it('keeps a logged result across a reload — who, when, result, price, note', async () => {
    const first = await reload()
    const entry = first.logBigLiftCall({
      key: 'lynden-air-cargo',
      result: 'quoted',
      price: 299500,
      note: 'From Paine Field, fuel included',
      pickup: 'KPAE',
      dropoff: 'KABE',
      load: '2 pieces, 8,200 lb, longest 120 in',
    })
    expect(entry.by).toBeTruthy()
    expect(Number.isNaN(Date.parse(entry.at))).toBe(false)

    const second = await reload()
    const calls = second.listBigLiftCalls('lynden-air-cargo')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      result: 'quoted',
      price: 299500,
      note: 'From Paine Field, fuel included',
      pickup: 'KPAE',
      load: '2 pieces, 8,200 lb, longest 120 in',
    })
    expect(second.getBigLiftCallSummaries().get('lynden-air-cargo')?.lastQuote?.price).toBe(299500)
    expect(second.listBigLiftCalls('atlas-air')).toEqual([])
  })

  it('can amend and undo a logged result', async () => {
    const s = await reload()
    const a = s.logBigLiftCall({ key: 'atlas-air', result: 'no_answer' })
    const b = s.logBigLiftCall({ key: 'atlas-air', result: 'quoted', price: 400000 })
    s.updateBigLiftCall(b.id, { price: 410000, note: 'Revised' })
    s.removeBigLiftCall(a.id)

    const again = await reload()
    const calls = again.listBigLiftCalls('atlas-air')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ result: 'quoted', price: 410000, note: 'Revised' })
  })

  it('shows "phone not confirmed" until a person marks it, and keeps the mark after a reload', async () => {
    const first = await reload()
    const before = first.getBigLiftCards().find((c) => c.key === 'lynden-air-cargo')!
    expect(before.phoneConfirmed).toBe(false)
    first.confirmBigLiftPhone('lynden-air-cargo', before.phones[0]!.digits)

    const second = await reload()
    const after = second.getBigLiftCards().find((c) => c.key === 'lynden-air-cargo')!
    expect(after.phoneConfirmed).toBe(true)
    expect(after.phones[0]).toMatchObject({ confirmed: true })
    expect(after.phones[0]!.confirmedBy).toBeTruthy()
    expect(after.phones[1]!.confirmed).toBe(false)

    second.unconfirmBigLiftPhone('lynden-air-cargo', after.phones[0]!.digits)
    const third = await reload()
    expect(third.getBigLiftCards().find((c) => c.key === 'lynden-air-cargo')!.phoneConfirmed).toBe(false)
  })

  it('keeps a phone a person typed in for a carrier the sheet has none for', async () => {
    const first = await reload()
    expect(first.getBigLiftCards().find((c) => c.key === 'win-win-aviation')!.phones).toEqual([])
    first.setBigLiftPhone('win-win-aviation', '210-555-0142')

    const second = await reload()
    const card = second.getBigLiftCards().find((c) => c.key === 'win-win-aviation')!
    expect(card.phones[0]).toMatchObject({ number: '210-555-0142', fromStaff: true, href: 'tel:+12105550142' })
    second.setBigLiftPhone('win-win-aviation', '')
    expect(second.getBigLiftCards().find((c) => c.key === 'win-win-aviation')!.phones).toEqual([])
  })

  it('a rebuilt pack does not touch what staff logged', async () => {
    const s = await reload()
    const main = s.getBigLiftCards().find((c) => c.key === 'ameristar')!.phones[0]!
    s.logBigLiftCall({ key: 'ameristar', result: 'no_plane', note: 'Both DC-9s out' })
    s.confirmBigLiftPhone('ameristar', main.digits)

    // The next import lands: same carriers, new text from a later sheet.
    const { BIG_LIFT_CARRIERS } = await import('@/domain/bigLift')
    s.__setBigLiftPackForTests(BIG_LIFT_CARRIERS.map((c) => ({ ...c, lastResult: 'New text from a later sheet' })))

    const card = s.getBigLiftCards().find((c) => c.key === 'ameristar')!
    expect(card.lastResult).toBe('New text from a later sheet')
    expect(card.phoneConfirmed).toBe(true)
    expect(s.listBigLiftCalls('ameristar')[0]).toMatchObject({ result: 'no_plane', note: 'Both DC-9s out' })

    s.__resetBigLiftForTests()
    expect(s.listBigLiftCalls()).toEqual([])
    expect(s.getBigLiftCards().find((c) => c.key === 'ameristar')!.phoneConfirmed).toBe(false)
  })

  it('remembers the load on the form and tidies what it reads back', async () => {
    const first = await reload()
    expect(first.getBigLiftLoad().pieces).toHaveLength(1)
    first.setBigLiftLoad({
      pieces: [
        { length: '120', width: '48', height: '60', weight: '4000', canTip: true },
        { length: '96', width: '48', height: '40', weight: '', canTip: false },
      ],
      pickup: 'kpae',
      dropoff: 'KABE',
      readyUtc: '2026-12-28T22:00:00Z',
    })

    const second = await reload()
    expect(second.getBigLiftLoad()).toEqual({
      pieces: [
        { length: '120', width: '48', height: '60', weight: '4000', canTip: true },
        { length: '96', width: '48', height: '40', weight: '', canTip: false },
      ],
      pickup: 'KPAE',
      dropoff: 'KABE',
      readyUtc: '2026-12-28T22:00:00Z',
    })

    store.set('onfly.bigLiftLoad.v1', '{"pieces":"nonsense"}')
    const third = await reload()
    expect(third.getBigLiftLoad().pieces).toEqual([{ length: '', width: '', height: '', weight: '', canTip: false }])
    third.clearBigLiftLoad()
    expect(third.getBigLiftLoad().pickup).toBe('')
  })

  it('tells subscribers when something changes', async () => {
    const s = await reload()
    let n = 0
    const off = s.subscribeBigLift(() => n++)
    const v = s.bigLiftVersion()
    s.logBigLiftCall({ key: 'atlas-air', result: 'wont_do' })
    expect(n).toBe(1)
    expect(s.bigLiftVersion()).toBe(v + 1)
    off()
    s.logBigLiftCall({ key: 'atlas-air', result: 'wont_do' })
    expect(n).toBe(1)
  })
})
