import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FreightLeadTracking } from '@/domain/freightLeads'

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

/** The database, as far as the store can see it. */
const remote = {
  configured: true,
  reachable: true,
  rows: [] as FreightLeadTracking[],
  upserts: [] as FreightLeadTracking[],
}

vi.mock('@/lib/db/client', () => ({
  canPersist: () => remote.configured,
}))

vi.mock('@/lib/db/freightLeadsDb', () => ({
  fetchFreightLeadTracking: async () => (remote.configured && remote.reachable ? [...remote.rows] : null),
  persistFreightLeadTracking: async (row: FreightLeadTracking) => {
    if (!remote.configured || !remote.reachable) return false
    remote.upserts.push(row)
    remote.rows = [...remote.rows.filter((r) => r.laneKey !== row.laneKey), row]
    return true
  },
}))

/** A fresh copy of the store, as the browser gets after a reload. */
async function reload() {
  vi.resetModules()
  return import('./freightLeadStore')
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('freightLeadStore', () => {
  beforeEach(() => {
    store.clear()
    remote.configured = true
    remote.reachable = true
    remote.rows = []
    remote.upserts = []
  })

  it('keeps owner, next step, due day, status and notes across a reload, with who and when', async () => {
    const first = await reload()
    const saved = first.saveFreightLead('MKG>AUO', {
      ownerId: 'staff-paige',
      ownerName: 'Paige Miller',
      nextStep: 'Call the Auburn plant',
      dueDate: '2027-01-05',
      status: 'working',
      notes: 'Sonrise flew it twice — ask Pierce first.',
    })
    expect(saved.updatedBy).toBeTruthy()
    expect(Number.isNaN(Date.parse(saved.updatedAt))).toBe(false)

    const second = await reload()
    expect(second.getFreightTracking()['MKG>AUO']).toMatchObject({
      ownerId: 'staff-paige',
      ownerName: 'Paige Miller',
      nextStep: 'Call the Auburn plant',
      dueDate: '2027-01-05',
      status: 'working',
      notes: 'Sonrise flew it twice — ask Pierce first.',
    })
  })

  it('changes only the fields it is given', async () => {
    const s = await reload()
    s.saveFreightLead('LRD>MQY', { nextStep: 'Find the buyer', status: 'working' })
    s.saveFreightLead('LRD>MQY', { status: 'won' })
    expect(s.getFreightTracking()['LRD>MQY']).toMatchObject({ nextStep: 'Find the buyer', status: 'won' })
    s.saveFreightLead('LRD>MQY', { dueDate: 'next week' })
    expect(s.getFreightTracking()['LRD>MQY']!.dueDate).toBe('')
  })

  it('works on this device alone when no database is configured', async () => {
    remote.configured = false
    const s = await reload()
    s.saveFreightLead('LRD>MQY', { status: 'working' })
    expect(await s.syncFreightLeads()).toBe('off')
    expect(remote.upserts).toEqual([])
    expect(s.getFreightTracking()['LRD>MQY']!.status).toBe('working')
  })

  it('keeps working locally when the table cannot be reached, and sends the edits up once it can', async () => {
    remote.reachable = false
    const s = await reload()
    expect(await s.syncFreightLeads()).toBe('local')
    s.saveFreightLead('LRD>MQY', { status: 'working', notes: 'offline edit' })
    await flush()
    expect(remote.upserts).toEqual([])

    remote.reachable = true
    expect(await s.syncFreightLeads()).toBe('synced')
    expect(remote.upserts.map((r) => r.laneKey)).toEqual(['LRD>MQY'])
    expect(remote.rows[0]).toMatchObject({ notes: 'offline edit', status: 'working' })
  })

  it('takes a newer row from the team and keeps a newer local one', async () => {
    const s = await reload()
    s.saveFreightLead('A>B', { notes: 'mine, newer' })
    remote.rows = [
      { ...s.getFreightTracking()['A>B']!, notes: 'theirs, older', updatedAt: '2020-01-01T00:00:00Z' },
      {
        laneKey: 'C>D',
        ownerId: 'staff-ben',
        ownerName: 'Ben Miller',
        nextStep: 'Email the plant',
        dueDate: '2027-02-01',
        status: 'working',
        notes: '',
        updatedAt: '2026-12-27T09:00:00Z',
        updatedBy: 'Ben Miller',
      },
    ]
    expect(await s.syncFreightLeads()).toBe('synced')
    expect(s.getFreightTracking()['A>B']!.notes).toBe('mine, newer')
    expect(s.getFreightTracking()['C>D']).toMatchObject({ ownerName: 'Ben Miller', status: 'working' })
    expect(remote.rows.find((r) => r.laneKey === 'A>B')!.notes).toBe('mine, newer')

    // Once in step, each save goes straight up.
    s.saveFreightLead('C>D', { status: 'won' })
    await flush()
    expect(remote.rows.find((r) => r.laneKey === 'C>D')!.status).toBe('won')
  })

  it('an empty database never clears local work', async () => {
    const first = await reload()
    first.saveFreightLead('A>B', { status: 'dropped', notes: 'their own contract' })
    const second = await reload()
    expect(await second.syncFreightLeads()).toBe('synced')
    expect(second.getFreightTracking()['A>B']).toMatchObject({ status: 'dropped', notes: 'their own contract' })
  })

  it('reads the older list shape and skips anything unusable', async () => {
    store.set(
      'onfly.freightLeads.v1',
      JSON.stringify([{ laneKey: 'A>B', status: 'won', updatedAt: '2026-12-01T00:00:00Z' }, { status: 'won' }, null]),
    )
    const s = await reload()
    expect(Object.keys(s.getFreightTracking())).toEqual(['A>B'])
    store.set('onfly.freightLeads.v1', '{not json')
    const t = await reload()
    expect(t.getFreightTracking()).toEqual({})
  })
})
