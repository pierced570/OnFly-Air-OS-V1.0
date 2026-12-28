import { describe, expect, it, beforeEach } from 'vitest'
import {
  __resetReferralsForTests,
  addReferral,
  getReferral,
  getReferralByName,
  listActiveReferrals,
  listReferralPaid,
  listReferrals,
  setReferralMonthPaid,
  updateReferral,
} from '@/lib/referralStore'

describe('referralStore snapshots', () => {
  beforeEach(() => {
    __resetReferralsForTests()
  })

  it('listActiveReferrals returns a stable reference when data is unchanged', () => {
    addReferral({ name: 'Active Partner', share_mode: 'flat', share_value: 100 })
    addReferral({
      name: 'Inactive Partner',
      share_mode: 'flat',
      share_value: 50,
      active: false,
    })

    const a = listActiveReferrals()
    const b = listActiveReferrals()
    expect(a).toBe(b)
    expect(a).toHaveLength(1)
    expect(a[0]?.name).toBe('Active Partner')
  })

  it('listActiveReferrals updates after activate/deactivate', () => {
    const row = addReferral({
      name: 'Flip',
      share_mode: 'flat',
      share_value: 25,
    })
    const before = listActiveReferrals()
    expect(before.some((p) => p.id === row.id)).toBe(true)

    updateReferral(row.id, { active: false })
    const after = listActiveReferrals()
    expect(after).not.toBe(before)
    expect(after.some((p) => p.id === row.id)).toBe(false)
  })
})

describe('referralStore — referrers and paid marks', () => {
  beforeEach(() => {
    __resetReferralsForTests()
  })

  it('adds a referrer with a percentage and optional contact details', () => {
    const row = addReferral({
      name: '  Jordan Example ',
      share_mode: 'percent_margin',
      share_value: 8,
      cell: '555-0100',
      email: 'jordan@example.test',
      notes: 'Met at the hangar open day',
    })
    expect(row.id).toMatch(/^ref-/)
    expect(getReferral(row.id)).toMatchObject({
      name: 'Jordan Example',
      share_mode: 'percent_margin',
      share_value: 8,
      cell: '555-0100',
      email: 'jordan@example.test',
      notes: 'Met at the hangar open day',
      active: true,
    })
    expect(getReferralByName('jordan example')?.id).toBe(row.id)
    // Nothing about tax forms or bank details is kept.
    expect(Object.keys(row).sort()).toEqual(
      ['active', 'cell', 'created_at', 'email', 'id', 'name', 'notes', 'share_mode', 'share_value', 'updated_at'],
    )
  })

  it('edits a referrer and never removes one: switching off keeps them in the list', () => {
    const row = addReferral({ name: 'Riley Sample', share_mode: 'percent_margin', share_value: 5 })
    updateReferral(row.id, { share_value: 6.5, notes: 'Raised in June' })
    expect(getReferral(row.id)).toMatchObject({ share_value: 6.5, notes: 'Raised in June' })

    updateReferral(row.id, { active: false })
    expect(listActiveReferrals()).toHaveLength(0)
    expect(listReferrals().map((p) => p.name)).toEqual(['Riley Sample'])
    // A blank name is refused rather than saved.
    updateReferral(row.id, { name: '   ' })
    expect(getReferral(row.id)?.name).toBe('Riley Sample')
  })

  it('marks one referrer month paid, and can undo it', () => {
    const row = addReferral({ name: 'Jordan Example', share_mode: 'percent_margin', share_value: 8 })
    const before = listReferralPaid()
    setReferralMonthPaid({
      referrer_id: row.id,
      referrer_name: row.name,
      month: '2026-03',
      amount_cents: 24000,
      paid: true,
      paid_by: 'Dispatch',
    })
    const marks = listReferralPaid()
    expect(marks).not.toBe(before)
    expect(marks).toHaveLength(1)
    expect(marks[0]).toMatchObject({
      referrer_key: row.id,
      referrer_name: 'Jordan Example',
      month: '2026-03',
      amount_cents: 24000,
      paid_by: 'Dispatch',
    })
    expect(marks[0]!.paid_at).not.toBeNull()

    // Another month is its own mark.
    setReferralMonthPaid({
      referrer_id: row.id,
      referrer_name: row.name,
      month: '2026-04',
      amount_cents: 5000,
      paid: true,
      paid_by: 'Dispatch',
    })
    expect(listReferralPaid()).toHaveLength(2)

    setReferralMonthPaid({
      referrer_id: row.id,
      referrer_name: row.name,
      month: '2026-03',
      amount_cents: 24000,
      paid: false,
      paid_by: 'Dispatch',
    })
    const march = listReferralPaid().find((m) => m.month === '2026-03')!
    expect(march.paid_at).toBeNull()
    expect(listReferralPaid()).toHaveLength(2)
  })
})
