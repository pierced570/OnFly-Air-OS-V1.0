/** First sign-in on a phone: what was refused before it is loaded after it. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const live = vi.hoisted(() => ({
  signedIn: false,
  records: [] as Record<string, unknown>[],
  lines: [] as Record<string, unknown>[],
}))

vi.mock('@/lib/db/client', () => ({
  canPersist: () => true,
  db: () => ({
    from: (table: string) => ({
      select: () => ({
        order: () => ({ range: async () => (table === 'financial_records' ? live.records : live.signedIn ? live.lines : null) }),
      }),
    }),
  }),
  safeQuery: async (_label: string, run: () => Promise<unknown>) => run(),
}))

import { reloadOnSignIn } from '@/lib/db/hydrate'
import { hydrateFinancialsFromDb } from '@/lib/db/hydrateFinancials'
import { getFinancial } from '@/lib/financialsStore'

const ID = '11111111-1111-4111-8111-111111111111'

describe('a trip with two operators', () => {
  beforeEach(() => {
    live.signedIn = false
    live.records = [{ id: ID, client_name: 'Northwind Test', vendor_name: 'Alder Air', vendor_amount: 9000, client_invoiced_amount: 12000 }]
    live.lines = [
      { id: 'l1', financial_record_id: ID, kind: 'aircraft', vendor_name: 'Alder Air', amount: 5000, operator_slot: 1 },
      { id: 'l2', financial_record_id: ID, kind: 'aircraft', vendor_name: 'Birch Air', amount: 4000, operator_slot: 2 },
    ]
  })

  it('is not taken in with one operator when the second cannot be read', async () => {
    expect(await hydrateFinancialsFromDb()).toBe(0)
    expect(getFinancial(ID)).toBeNull()
  })

  it('has both once someone signs in, and keeps both if a later load is refused', async () => {
    live.signedIn = true
    expect(await hydrateFinancialsFromDb()).toBe(1)
    expect(getFinancial(ID)!.vendor_lines.map((l) => l.vendor_name)).toEqual(['Alder Air', 'Birch Air'])
    live.signedIn = false
    await hydrateFinancialsFromDb()
    expect(getFinancial(ID)!.vendor_lines).toHaveLength(2)
  })
})

describe('reloadOnSignIn', () => {
  const setup = (first: { ready: boolean; id?: string }) => {
    const reload = vi.fn()
    let snap = { ready: first.ready, state: first.id ? 'signed_in' : 'signed_out', staff: first.id ? { id: first.id } : null }
    let tell = () => {}
    reloadOnSignIn({ get: () => snap, subscribe: (fn) => (tell = fn) }, reload)
    const go = (id: string | null, ready = true) => {
      snap = { ready, state: id ? 'signed_in' : 'signed_out', staff: id ? { id } : null }
      tell()
    }
    return { reload, go }
  }

  it('loads again when someone signs in on an open page, once', () => {
    const { reload, go } = setup({ ready: true })
    go('a')
    go('a')
    expect(reload).toHaveBeenCalledTimes(1)
    go(null)
    go('b')
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('does not load twice on a page that opened already signed in', () => {
    const { reload, go } = setup({ ready: false })
    go('a')
    go('a')
    expect(reload).not.toHaveBeenCalled()
  })
})
