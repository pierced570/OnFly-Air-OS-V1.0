import { beforeEach, describe, expect, it, vi } from 'vitest'

const world = vi.hoisted(() => ({
  signedIn: false,
  saves: [] as string[],
  shared: [] as unknown[],
  fail: false,
  active: 0,
  most: 0,
}))
vi.mock('@/lib/db/client', () => ({ canPersist: () => true, db: () => ({}), safeQuery: async () => null }))
vi.mock('@/lib/db/staffSession', () => ({ hasStaffSession: async () => world.signedIn }))
vi.mock('@/lib/db/clientsDb', () => ({ fetchSharedClients: async () => world.shared, pointTripsAtClient: async () => {} }))
vi.mock('@/lib/db/persist', () => ({
  persistClient: async (c: { id: string; name: string; contacts: unknown[]; supabase_id?: string }) => {
    world.active += 1
    world.most = Math.max(world.most, world.active)
    await new Promise((r) => setTimeout(r, 5))
    world.active -= 1
    if (world.fail) return null
    world.saves.push(`${c.name}:${c.contacts.length}`)
    world.shared = [...world.shared.filter((x) => (x as { id: string }).id !== c.id), { ...structuredClone(c), supabase_id: `u-${c.id}` }]
    return `u-${c.id}`
  },
}))

import { getClientSharing, shareClients } from '@/lib/clientShare'
import { __resetClientsForTests, addClient, addClientContact, clientListIsShared, listClients, markClientListShared } from '@/lib/clientStore'

const settle = () => new Promise((r) => setTimeout(r, 60))

describe('saving the client list for everyone', () => {
  beforeEach(async () => {
    await settle()
    Object.assign(world, { signedIn: false, saves: [], shared: [], fail: false, most: 0 })
    __resetClientsForTests()
    markClientListShared()
  })

  it('keeps a client added while signed out, and saves it on sign-in', async () => {
    addClient({ name: 'Fresh Co' })
    await settle()
    expect(world.saves).toEqual([])
    expect(getClientSharing().unsaved).toBe(1)
    world.signedIn = true
    expect(await shareClients()).toBe(true)
    expect(world.saves).toEqual(['Fresh Co:0'])
    expect(getClientSharing().unsaved).toBe(0)
    expect(listClients().map((c) => c.name)).toEqual(['Fresh Co'])
  })

  it('never writes the same client twice at once, and ends with the last version', async () => {
    world.signedIn = true
    const c = addClient({ name: 'Quick Co' })
    addClientContact(c.id, 'A', 'a@quick.test', 'requester')
    addClientContact(c.id, 'B', 'b@quick.test', 'requester')
    await settle()
    addClientContact(c.id, 'C', 'c@quick.test', 'requester')
    await settle()
    expect(world.most).toBe(1)
    expect(world.saves.at(-1)).toBe('Quick Co:3')
    expect(getClientSharing().unsaved).toBe(0)
  })

  it('keeps a client that would not save, and says so', async () => {
    world.signedIn = true
    world.fail = true
    addClient({ name: 'Stuck Co' })
    await settle()
    expect(getClientSharing()).toMatchObject({ unsaved: 1, failed: true })
    expect(await shareClients()).toBe(false)
    expect(listClients().map((c) => c.name)).toEqual(['Stuck Co'])
    world.fail = false
    expect(await shareClients()).toBe(true)
    expect(getClientSharing()).toMatchObject({ unsaved: 0, failed: false })
  })

  it('starts the shared list from the one the app ships with when there is none', async () => {
    __resetClientsForTests()
    world.signedIn = true
    expect(await shareClients()).toBe(true)
    expect(clientListIsShared()).toBe(true)
    expect(listClients().length).toBeGreaterThanOrEqual(10)
    expect(world.saves.length).toBe(listClients().length)
  })
})
