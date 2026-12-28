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

import { normalizeOperatorFormRow, type OperatorFormSubmission } from '@/domain/operatorForm'
import { LOCAL_FORMS_KEY } from '@/lib/operatorFormSend'
import {
  __resetOperatorFormsForTests,
  getOperatorForms,
  refreshOperatorForms,
  setOperatorFormStatus,
  type OperatorFormsRemote,
} from '@/lib/operatorFormStore'

// Made-up data only.
const A = '11111111-2222-4333-8444-555555555555'
const B = '22222222-2222-4333-8444-555555555555'

function row(id: string, company: string, at: string): Record<string, unknown> {
  return { id, company_name: company, phone_dispatch: '555 010 0100', created_at: at, status: 'pending', files: [] }
}

function form(id: string, company: string, at: string): OperatorFormSubmission {
  return normalizeOperatorFormRow(row(id, company, at))!
}

function remote(over: Partial<OperatorFormsRemote> = {}): OperatorFormsRemote & { marks: unknown[] } {
  const marks: unknown[] = []
  return {
    marks,
    canPersist: () => true,
    authState: () => 'signed_in',
    onAuthChange: () => () => {},
    pull: async () => [form(A, 'Zulu Test Charter', '2026-12-20T10:00:00Z')],
    mark: async (id, status, operatorId) => {
      marks.push({ id, status, operatorId })
      return { ...form(id, 'Zulu Test Charter', '2026-12-20T10:00:00Z'), status, operatorId, reviewedByName: 'Test Dispatcher' }
    },
    fileUrl: async () => null,
    staffName: () => 'Test Dispatcher',
    ...over,
  }
}

beforeEach(() => {
  mem.clear()
})

describe('operator forms staff see', () => {
  it('reads the shared list once a dispatcher is signed in', async () => {
    __resetOperatorFormsForTests(remote())
    await refreshOperatorForms()
    const snap = getOperatorForms()
    expect(snap.source).toBe('database')
    expect(snap.forms.map((f) => f.company)).toEqual(['Zulu Test Charter'])
    expect(snap.localIds.size).toBe(0)
  })

  it('shows nothing from the shared list to a device that is not signed in', async () => {
    let pulled = 0
    __resetOperatorFormsForTests(
      remote({
        authState: () => 'signed_out',
        pull: async () => {
          pulled++
          return []
        },
      }),
    )
    await refreshOperatorForms()
    expect(getOperatorForms().source).toBe('signed_out')
    expect(getOperatorForms().forms).toEqual([])
    // It does not even ask: the table is closed to anyone who is not staff.
    expect(pulled).toBe(0)
  })

  it('says so when the shared list cannot be read yet', async () => {
    __resetOperatorFormsForTests(remote({ pull: async () => null }))
    await refreshOperatorForms()
    expect(getOperatorForms().source).toBe('not_ready')
  })

  it('waits while the sign-in is still being checked', async () => {
    __resetOperatorFormsForTests(remote({ authState: () => 'checking' }))
    await refreshOperatorForms()
    expect(getOperatorForms().source).toBe('checking')
  })

  it('shows forms kept in this browser when there is no database, newest first', async () => {
    mem.set(
      LOCAL_FORMS_KEY,
      JSON.stringify([
        row(A, 'Zulu Test Charter', '2026-12-20T10:00:00Z'),
        row(B, 'Yankee Test Air', '2026-12-21T10:00:00Z'),
        { id: 'junk' },
      ]),
    )
    __resetOperatorFormsForTests(remote({ canPersist: () => false }))
    await refreshOperatorForms()
    const snap = getOperatorForms()
    expect(snap.source).toBe('browser')
    expect(snap.forms.map((f) => f.company)).toEqual(['Yankee Test Air', 'Zulu Test Charter'])
    expect([...snap.localIds].sort()).toEqual([A, B])
  })

  it('marks a shared form through the database, and a local one in this browser', async () => {
    const r = remote()
    mem.set(LOCAL_FORMS_KEY, JSON.stringify([row(B, 'Yankee Test Air', '2026-12-21T10:00:00Z')]))
    __resetOperatorFormsForTests(r)
    await refreshOperatorForms()

    expect(await setOperatorFormStatus(A, 'filed', 'op-1')).toBe(true)
    expect(r.marks).toEqual([{ id: A, status: 'filed', operatorId: 'op-1' }])
    expect(getOperatorForms().forms.find((f) => f.id === A)).toMatchObject({ status: 'filed', operatorId: 'op-1' })

    expect(await setOperatorFormStatus(B, 'dismissed', null)).toBe(true)
    expect(r.marks).toHaveLength(1)
    const kept = JSON.parse(mem.get(LOCAL_FORMS_KEY)!) as Array<Record<string, unknown>>
    expect(kept[0]).toMatchObject({ id: B, status: 'dismissed', reviewed_by_name: 'Test Dispatcher' })
    expect(getOperatorForms().forms.find((f) => f.id === B)?.status).toBe('dismissed')
  })

  it('says when a mark did not save, and leaves the form as it was', async () => {
    __resetOperatorFormsForTests(remote({ mark: async () => null }))
    await refreshOperatorForms()
    expect(await setOperatorFormStatus(A, 'filed', 'op-1')).toBe(false)
    expect(getOperatorForms().forms[0]!.status).toBe('pending')
  })
})
