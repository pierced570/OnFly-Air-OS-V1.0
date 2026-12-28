/**
 * The owner edits a person's access on Staff access. This follows the edit
 * through the store to what that person can open once they are signed in:
 * the same check the menu and the route guard use.
 */
import { describe, expect, it } from 'vitest'
import { accessForPath, hasSection, OWNER_STAFF_ID } from '@/domain/staffAccess'
import {
  getSession,
  listStaff,
  loginStaff,
  logoutStaff,
  removeStaff,
  sessionCan,
  upsertStaff,
} from '@/lib/staffStore'

const NAME = 'Test Dispatcher'
const PHONE = '5550100123'

function signInOwner() {
  const owner = listStaff().find((s) => s.id === OWNER_STAFF_ID)!
  const res = loginStaff(owner.name, owner.phone)
  expect(res.ok).toBe(true)
}

function signInMember() {
  const res = loginStaff(NAME, PHONE)
  expect(res.ok).toBe(true)
  return getSession()!
}

describe('editing staff access changes what that person can open', () => {
  it('follows remove, give back, switch off and remove person', async () => {
    signInOwner()
    const { member } = await upsertStaff({
      name: NAME,
      phone: PHONE,
      sections: ['board', 'financials', 'clients'],
    })

    // With Financials on, the person opens it and sees it in the menu.
    let me = signInMember()
    expect(sessionCan('financials')).toBe(true)
    expect(accessForPath(me, '/financials')).toEqual({ allowed: true })

    // The owner removes Financials.
    signInOwner()
    await upsertStaff({ id: member.id, name: NAME, phone: PHONE, sections: ['board', 'clients'] })
    me = signInMember()
    expect(sessionCan('financials')).toBe(false)
    expect(accessForPath(me, '/financials')).toEqual({
      allowed: false,
      section: 'financials',
      label: 'Financials',
      back: { path: '/dispatch', label: 'Dispatch center' },
    })
    // Everything else they had still opens.
    expect(accessForPath(me, '/clients')).toEqual({ allowed: true })
    expect(accessForPath(me, '/dispatch')).toEqual({ allowed: true })

    // The owner gives it back.
    signInOwner()
    await upsertStaff({
      id: member.id,
      name: NAME,
      phone: PHONE,
      sections: ['board', 'clients', 'financials'],
    })
    me = signInMember()
    expect(sessionCan('financials')).toBe(true)
    expect(accessForPath(me, '/financials')).toEqual({ allowed: true })

    // Switched off: they can no longer sign in at all.
    signInOwner()
    await upsertStaff({
      id: member.id,
      name: NAME,
      phone: PHONE,
      sections: ['board', 'clients', 'financials'],
      active: false,
    })
    expect(loginStaff(NAME, PHONE).ok).toBe(false)

    // Switched back on, then removed for good.
    await upsertStaff({ id: member.id, name: NAME, phone: PHONE, sections: ['board'], active: true })
    expect(loginStaff(NAME, PHONE).ok).toBe(true)
    signInOwner()
    await removeStaff(member.id)
    expect(listStaff().some((s) => s.id === member.id)).toBe(false)
    expect(loginStaff(NAME, PHONE).ok).toBe(false)
  })

  it('a box the owner unticks stays unticked', async () => {
    signInOwner()
    const { member } = await upsertStaff({
      name: 'Second Tester',
      phone: '5550100456',
      // Trips on, Clients off: nothing may quietly add a box back.
      sections: ['board', 'trips'],
    })
    const saved = listStaff().find((s) => s.id === member.id)!
    expect(saved.sections).toEqual(['board', 'trips'])
    expect(hasSection(saved, 'clients')).toBe(false)
    // Trip contacts and New job have no box of their own: they open from
    // Dispatch center, so they follow its box.
    expect(hasSection(saved, 'chat')).toBe(true)
    expect(hasSection(saved, 'quick_dispatch')).toBe(true)
    await removeStaff(member.id)
  })

  it('only the owner can edit access', async () => {
    signInOwner()
    const { member } = await upsertStaff({ name: NAME, phone: PHONE, sections: ['board', 'admin'] })
    signInMember()
    await expect(
      upsertStaff({ id: member.id, name: NAME, phone: PHONE, sections: ['board', 'admin', 'financials'] }),
    ).rejects.toThrow(/owner/i)
    // Staff access is never a box that can be granted.
    expect(sessionCan('staff_access')).toBe(false)
    signInOwner()
    await removeStaff(member.id)
    logoutStaff()
  })
})
