import { beforeEach, describe, expect, it, vi } from 'vitest'

const mem = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
})

const invoke = vi.hoisted(() => vi.fn())
const from = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: { functions: { invoke }, from, rpc: from, auth: { getSession: async () => ({ data: { session: null } }) } },
}))

import { getPortalClient } from '@/lib/clientOnboardStore'
import { __resetClientsForTests } from '@/lib/clientStore'
import {
  endPortalSession,
  getPortalAuthSession,
  listPortalTripsForSession,
  savePortalAccount,
  signInPortalByWorkEmail,
  subscribePortalAuth,
} from '@/lib/portalAuth'
import { readPortalSignIn, refreshPortalSignIn, requestPortalCode, verifyPortalCode } from '@/lib/portalSignIn'

const INFO = {
  email: 'dana@fresh.test',
  client: { id: 'client-1', db_id: 'u-1', name: 'Fresh Cargo', invoice_email: 'ap@fresh.test', front_desk_phone: '', ops_callback_phone: '', address: null },
  companies: [{ id: 'client-1', name: 'Fresh Cargo' }],
}
const answer = (data: unknown) => invoke.mockResolvedValueOnce({ data, error: null })
const signIn = () => {
  answer({ ok: true, token: 'tok', session: INFO })
  return verifyPortalCode('dana@fresh.test', '123456')
}

describe('portal sign-in in the browser', () => {
  beforeEach(() => {
    mem.clear()
    invoke.mockReset()
    from.mockReset()
    __resetClientsForTests()
  })

  it('knows the company of a client this browser has never heard of', async () => {
    const seen: unknown[] = []
    const off = subscribePortalAuth((s) => seen.push(s?.clientId ?? null))
    expect(await signIn()).toMatchObject({ ok: true, session: { email: 'dana@fresh.test', clientId: 'client-1' } })
    off()
    expect(seen).toEqual(['client-1'])
    expect(readPortalSignIn()?.clientId).toBe('client-1')
    expect(getPortalClient()?.name).toBe('Fresh Cargo')
  })

  it('never reads the database itself, only asks the server', async () => {
    await signIn()
    answer({ ok: true, trips: [{ id: 't1', ref: 42, state: 'booked', lane_label: 'KCLT to KATL', payload_summary: 'AOG parts', ready_label: 'ASAP', updated_at: null, po_number: null, code: null }] })
    expect(await listPortalTripsForSession()).toMatchObject([{ id: 't1', ref: 42, lane: 'KCLT to KATL' }])
    expect(invoke.mock.calls.at(-1)).toEqual(['portal-login', { body: { action: 'trips', token: 'tok', view: 'active' } }])
    expect(from).not.toHaveBeenCalled()
  })

  it('will not sign anyone in on an email alone', async () => {
    await expect(signInPortalByWorkEmail('dana@fresh.test')).rejects.toThrow(/code/)
    expect(await getPortalAuthSession()).toBeNull()
  })

  it('stays signed in when the server cannot be reached, and out when it says so', async () => {
    await signIn()
    invoke.mockRejectedValueOnce(new Error('offline'))
    expect((await refreshPortalSignIn())?.clientId).toBe('client-1')
    answer({ ok: false, error: 'signed_out' })
    expect(await refreshPortalSignIn()).toBeNull()
    expect(readPortalSignIn()).toBeNull()
  })

  it('passes on what went wrong', async () => {
    answer({ ok: false, error: 'wrong_code', attempts_left: 2 })
    expect(await verifyPortalCode('a@b.test', '000000')).toEqual({ ok: false, reason: 'wrong_code', attemptsLeft: 2 })
    invoke.mockResolvedValueOnce({ data: null, error: new Error('500') })
    expect(await requestPortalCode('a@b.test')).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('says so when account details do not save', async () => {
    await signIn()
    answer({ ok: false, error: 'server_error' })
    expect(await savePortalAccount({ invoice_email: 'x@fresh.test', front_desk_phone: '', ops_callback_phone: '' })).toMatch(/Could not reach/)
    answer({ ok: true, session: { ...INFO, client: { ...INFO.client, invoice_email: 'x@fresh.test' } } })
    expect(await savePortalAccount({ invoice_email: 'x@fresh.test', front_desk_phone: '', ops_callback_phone: '' })).toBeNull()
    expect(getPortalClient()?.invoice_email).toBe('x@fresh.test')
  })

  it('signs out here and on the server', async () => {
    await signIn()
    answer({ ok: true })
    await endPortalSession()
    expect(readPortalSignIn()).toBeNull()
    expect(invoke.mock.calls.at(-1)).toEqual(['portal-login', { body: { action: 'sign_out', token: 'tok' } }])
  })
})
