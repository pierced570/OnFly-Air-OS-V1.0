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

import { normalizeClientSignupRow, type ClientSignup } from '@/domain/clientForm'
import { LOCAL_CLIENT_SIGNUPS_KEY } from '@/lib/clientSignupLocal'
import {
  __resetClientSignupsForTests,
  getClientSignups,
  refreshClientSignups,
  setClientSignupStatus,
  type ClientSignupsRemote,
} from '@/lib/clientSignupStore'

// Made-up data only.
const A = '11111111-2222-4333-8444-555555555555'
const row = {
  id: A,
  company_name: 'Northfield MRO',
  contact_name: 'Dana Example',
  email: 'dana@northfield.test',
  phone: '(555) 010-0142',
  invoice_email: null,
  notes: null,
  status: 'pending',
  created_at: '2026-12-28T06:00:00Z',
}
const signup = normalizeClientSignupRow(row)!

function remote(over: Partial<ClientSignupsRemote> = {}): ClientSignupsRemote {
  return {
    canPersist: () => true,
    authState: () => 'signed_in',
    onAuthChange: () => () => {},
    pull: async () => [signup],
    mark: async (id, status, clientId): Promise<ClientSignup> => ({ ...signup, id, status, clientId }),
    staffName: () => 'Sam Desk',
    ...over,
  }
}

describe('the sign-ups staff see', () => {
  beforeEach(() => mem.clear())

  it('reads the shared list and marks a row there', async () => {
    __resetClientSignupsForTests(remote())
    await refreshClientSignups()
    expect(getClientSignups()).toMatchObject({ source: 'database', rows: [{ id: A, status: 'pending' }] })
    expect(await setClientSignupStatus(A, 'added', 'client-1')).toBe(true)
    expect(getClientSignups().rows[0]).toMatchObject({ status: 'added', clientId: 'client-1' })
  })

  it('leaves the row waiting when the mark did not save', async () => {
    __resetClientSignupsForTests(remote({ mark: async () => null }))
    await refreshClientSignups()
    expect(await setClientSignupStatus(A, 'dismissed', null)).toBe(false)
    expect(getClientSignups().rows[0]?.status).toBe('pending')
  })

  it('tells "signed out" and "could not be read" apart from "nothing waiting"', async () => {
    __resetClientSignupsForTests(remote({ authState: () => 'signed_out' }))
    await refreshClientSignups()
    expect(getClientSignups()).toMatchObject({ source: 'signed_out', rows: [] })
    __resetClientSignupsForTests(remote({ pull: async () => null }))
    await refreshClientSignups()
    expect(getClientSignups()).toMatchObject({ source: 'not_ready', rows: [] })
  })

  it('handles sign-ups kept in this browser when there is no database', async () => {
    mem.set(LOCAL_CLIENT_SIGNUPS_KEY, JSON.stringify([row]))
    __resetClientSignupsForTests(remote({ canPersist: () => false }))
    await refreshClientSignups()
    expect(getClientSignups().localIds.has(A)).toBe(true)
    expect(await setClientSignupStatus(A, 'dismissed', null)).toBe(true)
    expect(getClientSignups().rows[0]).toMatchObject({ status: 'dismissed', reviewedByName: 'Sam Desk' })
  })
})
