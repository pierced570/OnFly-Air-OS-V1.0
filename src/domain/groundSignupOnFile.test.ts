import { describe, expect, it } from 'vitest'
import {
  emptyGroundSignupDraft,
  encodeGroundSignup,
  validateGroundSignup,
  type GroundSignup,
} from './groundSignup'
import {
  groundSignupForLink,
  groundSignupInsertRow,
  groundSignupsToReview,
  isGroundSignupId,
  normalizeGroundSignupRow,
  sortGroundSignups,
} from './groundSignupOnFile'

// Made-up data only.
const A = '11111111-2222-4333-8444-555555555555'
const B = '22222222-2222-4333-8444-555555555555'
const C = '33333333-2222-4333-8444-555555555555'

function signup(over: Partial<ReturnType<typeof emptyGroundSignupDraft>> = {}): GroundSignup {
  const r = validateGroundSignup({
    ...emptyGroundSignupDraft(),
    company: 'Zulu Test Hotshot LLC',
    contact: 'Sam Example',
    phone: '(555) 010-0142',
    email: 'sam@zuluhotshot.example',
    home: 'Akron, OH',
    vehicles: { ...emptyGroundSignupDraft().vehicles, cargo_van: 2 },
    ...over,
  })
  if (!r.ok) throw new Error('bad fixture: ' + JSON.stringify(r.errors))
  return r.value
}

function stored(id: string, s: GroundSignup, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    company: s.company,
    phone: s.phone,
    answers: encodeGroundSignup(s),
    status: 'pending',
    created_at: '2026-12-20T10:00:00Z',
    ...over,
  }
}

describe('ground sign-up: the row the public page adds', () => {
  it('names only the company, the phone and the packed answers', () => {
    const s = signup()
    const row = groundSignupInsertRow(A, s)
    expect(row).toEqual({ id: A, company: 'Zulu Test Hotshot LLC', phone: '(555) 010-0142', answers: encodeGroundSignup(s) })
    for (const key of ['status', 'reviewed_by', 'reviewed_by_name', 'reviewed_at', 'created_at']) {
      expect(row).not.toHaveProperty(key)
    }
    // What the table checks for: a packed body, a dot, and an eight-character check.
    expect(row!.answers).toMatch(/^[A-Za-z0-9_-]+\.[0-9a-f]{8}$/)
    expect(row!.answers.length).toBeLessThanOrEqual(4000)
  })

  it('refuses an id that is not one', () => {
    expect(isGroundSignupId(A)).toBe(true)
    for (const bad of ['', 'abc', 'ABCDEF12-2222-4333-8444-555555555555', `${A}/x`, 7, null]) expect(isGroundSignupId(bad)).toBe(false)
    expect(groundSignupInsertRow('not-an-id', signup())).toBeNull()
  })
})

describe('ground sign-up: reading a stored row', () => {
  it('reads back exactly what the carrier sent', () => {
    const s = signup({ notes: 'Two vans, one on call overnight.' })
    const row = normalizeGroundSignupRow(
      stored(A, s, { status: 'added', reviewed_by_name: 'Test Dispatcher', reviewed_at: '2026-12-21T09:00:00Z' }),
    )
    expect(row).toEqual({
      id: A,
      sentAt: '2026-12-20T10:00:00.000Z',
      status: 'added',
      answers: encodeGroundSignup(s),
      signup: s,
      reviewedByName: 'Test Dispatcher',
      reviewedAt: '2026-12-21T09:00:00.000Z',
    })
  })

  it('treats an unknown status as still waiting, never as added', () => {
    expect(normalizeGroundSignupRow(stored(A, signup(), { status: 'approved' }))?.status).toBe('pending')
    expect(normalizeGroundSignupRow(stored(A, signup(), { status: undefined }))?.status).toBe('pending')
  })

  it('drops a row whose answers were cut off, altered or are not there', () => {
    const good = encodeGroundSignup(signup())
    for (const answers of [good.slice(0, -3), good.replace(/^./, 'x'), '', null, 42, '<script>alert(1)</script>']) {
      expect(normalizeGroundSignupRow(stored(A, signup(), { answers }))).toBeNull()
    }
    expect(normalizeGroundSignupRow(stored('nope', signup()))).toBeNull()
    expect(normalizeGroundSignupRow(null)).toBeNull()
    expect(normalizeGroundSignupRow('row')).toBeNull()
  })

  it('goes by the packed answers, not the loose columns beside them', () => {
    const row = normalizeGroundSignupRow(stored(A, signup(), { company: 'Someone Else Inc', phone: '000' }))
    expect(row?.signup.company).toBe('Zulu Test Hotshot LLC')
    expect(row?.signup.phone).toBe('(555) 010-0142')
  })
})

describe('ground sign-up: what a dispatcher is shown', () => {
  const zulu = signup()
  const yankee = signup({ company: 'Yankee Test Couriers', phone: '555-010-0199', email: 'ops@yankee.example' })
  const xray = signup({ company: 'Xray Test Vans', phone: '555-010-0177', email: 'ops@xray.example' })
  const rows = [
    normalizeGroundSignupRow(stored(A, zulu, { created_at: '2026-12-20T10:00:00Z' }))!,
    normalizeGroundSignupRow(stored(B, yankee, { created_at: '2026-12-22T10:00:00Z', status: 'added' }))!,
    normalizeGroundSignupRow(stored(C, xray, { created_at: '2026-12-21T10:00:00Z', status: 'dismissed' }))!,
  ]

  it('sorts newest first', () => {
    expect(sortGroundSignups(rows).map((r) => r.id)).toEqual([B, C, A])
  })

  it('shows every waiting sign-up and leaves dismissed ones out', () => {
    const shown = groundSignupsToReview(rows, [{ name: 'Yankee Test Couriers', phone: '' }])
    expect(shown.map((s) => [s.row.id, s.why])).toEqual([[A, 'new']])
  })

  it('offers an added sign-up again on a device whose directory does not hold the carrier', () => {
    const shown = groundSignupsToReview(rows, [])
    expect(shown.map((s) => [s.row.id, s.why])).toEqual([
      [B, 'added_elsewhere'],
      [A, 'new'],
    ])
    // Matching by phone is enough to count as already here.
    expect(groundSignupsToReview(rows, [{ name: 'Y. T. Couriers', phone: '+1 (555) 010-0199' }]).map((s) => s.row.id)).toEqual([A])
  })

  it('finds the stored sign-up an email link points at', () => {
    expect(groundSignupForLink(rows, encodeGroundSignup(yankee))?.id).toBe(B)
    expect(groundSignupForLink(rows, encodeGroundSignup(signup({ company: 'Nobody Known' })))).toBeUndefined()
    expect(groundSignupForLink(rows, null)).toBeUndefined()
  })
})
