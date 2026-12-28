import { beforeEach, describe, expect, it, vi } from 'vitest'

const mem = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => {
    mem.set(k, v)
  },
  removeItem: (k: string) => {
    mem.delete(k)
  },
})

import {
  emptyGroundSignupDraft,
  encodeGroundSignup,
  validateGroundSignup,
  type GroundSignup,
} from '@/domain/groundSignup'
import { normalizeGroundSignupRow, type GroundSignupOnFile } from '@/domain/groundSignupOnFile'
import { LOCAL_GROUND_SIGNUPS_KEY } from '@/lib/groundSignupLocal'
import {
  __resetGroundSignupsForTests,
  getGroundSignups,
  refreshGroundSignups,
  setGroundSignupStatus,
  type GroundSignupsRemote,
} from '@/lib/groundSignupStore'

// Made-up data only.
const A = '11111111-2222-4333-8444-555555555555'
const B = '22222222-2222-4333-8444-555555555555'

function signup(company: string): GroundSignup {
  const r = validateGroundSignup({
    ...emptyGroundSignupDraft(),
    company,
    contact: 'Sam Example',
    phone: '(555) 010-0142',
    email: 'sam@example.test',
    home: 'Akron, OH',
    vehicles: { ...emptyGroundSignupDraft().vehicles, cargo_van: 1 },
  })
  if (!r.ok) throw new Error('bad fixture')
  return r.value
}

function row(id: string, company: string, at: string): Record<string, unknown> {
  const s = signup(company)
  return { id, company: s.company, phone: s.phone, answers: encodeGroundSignup(s), status: 'pending', created_at: at }
}

function onFile(id: string, company: string, at: string): GroundSignupOnFile {
  return normalizeGroundSignupRow(row(id, company, at))!
}

function remote(over: Partial<GroundSignupsRemote> = {}): GroundSignupsRemote & { marks: unknown[] } {
  const marks: unknown[] = []
  return {
    marks,
    canPersist: () => true,
    authState: () => 'signed_in',
    onAuthChange: () => () => {},
    pull: async () => [onFile(A, 'Zulu Test Hotshot', '2026-12-20T10:00:00Z')],
    mark: async (id, status) => {
      marks.push({ id, status })
      return { ...onFile(id, 'Zulu Test Hotshot', '2026-12-20T10:00:00Z'), status, reviewedByName: 'Test Dispatcher' }
    },
    staffName: () => 'Test Dispatcher',
    ...over,
  }
}

beforeEach(() => {
  mem.clear()
})

describe('ground sign-ups staff see', () => {
  it('reads the shared list once a dispatcher is signed in', async () => {
    __resetGroundSignupsForTests(remote())
    await refreshGroundSignups()
    const snap = getGroundSignups()
    expect(snap.source).toBe('database')
    expect(snap.rows.map((r) => r.signup.company)).toEqual(['Zulu Test Hotshot'])
  })

  it('does not even ask for the shared list on a device that is not signed in', async () => {
    let pulled = 0
    __resetGroundSignupsForTests(
      remote({
        authState: () => 'signed_out',
        pull: async () => {
          pulled++
          return []
        },
      }),
    )
    await refreshGroundSignups()
    expect(getGroundSignups().source).toBe('signed_out')
    expect(getGroundSignups().rows).toEqual([])
    expect(pulled).toBe(0)
  })

  it('says so when the shared list cannot be read yet', async () => {
    __resetGroundSignupsForTests(remote({ pull: async () => null }))
    await refreshGroundSignups()
    expect(getGroundSignups().source).toBe('not_ready')
  })

  it('shows sign-ups kept in this browser when there is no database, newest first', async () => {
    mem.set(
      LOCAL_GROUND_SIGNUPS_KEY,
      JSON.stringify([
        row(A, 'Zulu Test Hotshot', '2026-12-20T10:00:00Z'),
        row(B, 'Yankee Test Couriers', '2026-12-21T10:00:00Z'),
        { id: A, answers: 'not-a-signup' },
      ]),
    )
    __resetGroundSignupsForTests(remote({ canPersist: () => false }))
    await refreshGroundSignups()
    const snap = getGroundSignups()
    expect(snap.source).toBe('browser')
    expect(snap.rows.map((r) => r.signup.company)).toEqual(['Yankee Test Couriers', 'Zulu Test Hotshot'])
    expect([...snap.localIds].sort()).toEqual([A, B])
  })

  it('marks a shared sign-up through the database, and a local one in this browser', async () => {
    const r = remote()
    mem.set(LOCAL_GROUND_SIGNUPS_KEY, JSON.stringify([row(B, 'Yankee Test Couriers', '2026-12-21T10:00:00Z')]))
    __resetGroundSignupsForTests(r)
    await refreshGroundSignups()

    expect(await setGroundSignupStatus(A, 'added')).toBe(true)
    expect(r.marks).toEqual([{ id: A, status: 'added' }])
    expect(getGroundSignups().rows.find((x) => x.id === A)?.status).toBe('added')

    expect(await setGroundSignupStatus(B, 'dismissed')).toBe(true)
    expect(r.marks).toHaveLength(1)
    const kept = JSON.parse(mem.get(LOCAL_GROUND_SIGNUPS_KEY)!) as Array<Record<string, unknown>>
    expect(kept[0]).toMatchObject({ id: B, status: 'dismissed', reviewed_by_name: 'Test Dispatcher' })
    expect(getGroundSignups().rows.find((x) => x.id === B)?.status).toBe('dismissed')
  })

  it('says when a mark did not save, and leaves the sign-up as it was', async () => {
    __resetGroundSignupsForTests(remote({ mark: async () => null }))
    await refreshGroundSignups()
    expect(await setGroundSignupStatus(A, 'added')).toBe(false)
    expect(getGroundSignups().rows[0]!.status).toBe('pending')
  })
})
