import { describe, expect, it } from 'vitest'
import {
  accessForPath,
  enforceOwnerRules,
  findStaffByLogin,
  firstOpenPath,
  formatPhoneDisplay,
  gateSection,
  GRANTABLE_SECTIONS,
  hasSection,
  normalizePhone,
  OWNER_STAFF_ID,
  phoneDigitsInput,
  phonesMatch,
  sectionForPath,
  sectionLabel,
  type StaffMember,
} from './staffAccess'

const pierce: StaffMember = {
  id: '1',
  name: 'Pierce Demetriades',
  phone: '6105092031',
  is_admin: true,
  sections: ['board'],
  active: true,
}

const chris: StaffMember = {
  id: '2',
  name: 'Chris Hewitt',
  phone: '5025550100',
  is_admin: false,
  sections: ['board', 'radar'],
  active: true,
}

describe('staffAccess', () => {
  it('normalizes US phones and strips formatting junk', () => {
    expect(normalizePhone('+1 (610) 509-2031')).toBe('6105092031')
    expect(normalizePhone('610-509-2031')).toBe('6105092031')
    expect(normalizePhone('6105092031')).toBe('6105092031')
    expect(phonesMatch('6105092031', '(610) 509-2031')).toBe(true)
  })

  it('formats display as (XXX) XXX-XXXX while typing', () => {
    expect(formatPhoneDisplay('')).toBe('')
    expect(formatPhoneDisplay('6')).toBe('(6')
    expect(formatPhoneDisplay('610')).toBe('(610')
    expect(formatPhoneDisplay('6105')).toBe('(610) 5')
    expect(formatPhoneDisplay('6105092031')).toBe('(610) 509-2031')
    expect(phoneDigitsInput('(610) 509-2031')).toBe('6105092031')
    expect(phoneDigitsInput('610-509-2031 xyz')).toBe('6105092031')
  })

  it('logs in by name + phone', () => {
    const hit = findStaffByLogin([pierce, chris], 'Pierce', '6105092031')
    expect(hit?.id).toBe('1')
    expect(findStaffByLogin([pierce], 'Nobody', '6105092031')).toBeNull()
    expect(
      findStaffByLogin([pierce], 'Pierce Demetriades', '(610) 509-2031')?.id,
    ).toBe('1')
  })

  it('admins bypass section list; others need explicit grant', () => {
    expect(hasSection(pierce, 'vault_keys')).toBe(true)
    expect(hasSection(chris, 'vault_keys')).toBe(false)
    expect(hasSection(chris, 'board')).toBe(true)
    expect(hasSection(chris, 'network')).toBe(false)
  })

  it('a tool inside another section follows that section, and has no box of its own', () => {
    // Trip contacts and New job open from Dispatch center.
    expect(hasSection(chris, 'chat')).toBe(true)
    expect(hasSection(chris, 'quick_dispatch')).toBe(true)
    // FBOs is a tab inside Network. An old saved "radar" tick opens nothing.
    expect(hasSection(chris, 'fbos')).toBe(false)
    expect(hasSection(chris, 'radar')).toBe(false)
    const withNetwork: StaffMember = { ...chris, sections: ['network'] }
    expect(hasSection(withNetwork, 'fbos')).toBe(true)
    expect(hasSection(withNetwork, 'chat')).toBe(false)
    expect(gateSection('quotes')).toBe('trips')
    expect(gateSection('financials')).toBe('financials')

    // Every box on Staff access decides something a person can open.
    const boxes = GRANTABLE_SECTIONS.map((s) => s.id)
    for (const id of ['chat', 'quick_dispatch', 'fbos', 'radar', 'quotes', 'staff_access']) {
      expect(boxes).not.toContain(id)
    }
    for (const id of boxes) {
      const only: StaffMember = { ...chris, sections: [id] }
      const none: StaffMember = { ...chris, sections: [] }
      expect(hasSection(only, id)).toBe(true)
      expect(hasSection(none, id)).toBe(false)
    }
  })

  it('staff_access is owner/admin only — never via section grant', () => {
    const granted: StaffMember = {
      ...chris,
      sections: [...chris.sections, 'staff_access'],
    }
    expect(hasSection(granted, 'staff_access')).toBe(false)
    expect(hasSection(pierce, 'staff_access')).toBe(true)
  })

  it('enforceOwnerRules keeps sole owner; demotes everyone else', () => {
    const owner = enforceOwnerRules({
      id: OWNER_STAFF_ID,
      name: 'Pierce',
      phone: '6105092031',
      is_admin: false,
      sections: ['board'],
      active: false,
    })
    expect(owner.is_admin).toBe(true)
    expect(owner.active).toBe(true)
    expect(owner.sections).toContain('staff_access')

    const other = enforceOwnerRules({
      id: 'staff-paige',
      name: 'Paige',
      phone: '',
      is_admin: true,
      sections: ['board', 'staff_access', 'vault_keys'],
      active: true,
    })
    expect(other.is_admin).toBe(false)
    expect(other.sections).not.toContain('staff_access')
    expect(other.sections).toContain('vault_keys')
  })

  it('maps admin subpaths before generic /admin', () => {
    expect(sectionForPath('/admin/keys')).toBe('vault_keys')
    expect(sectionForPath('/admin/staff')).toBe('staff_access')
    expect(sectionForPath('/admin/tasks')).toBe('admin')
    expect(sectionForPath('/admin')).toBe('admin')
    expect(sectionForPath('/leads')).toBe('leads')
    expect(sectionForPath('/chat')).toBe('chat')
    expect(sectionForPath('/chat/abc')).toBe('chat')
    expect(sectionForPath('/board')).toBe('board')
    expect(sectionForPath('/dispatch')).toBe('board')
    expect(sectionForPath('/desk')).toBe('board')
    expect(sectionForPath('/network')).toBe('network')
    expect(sectionForPath('/radar')).toBe('network')
    expect(sectionForPath('/fbos')).toBe('network')
    expect(sectionForPath('/')).toBe(null)
  })

  it('guards the aircraft guide and airport pages with Network, like the menu', () => {
    expect(sectionForPath('/aircraft')).toBe('network')
    expect(sectionForPath('/airports/KCVG')).toBe('network')
  })

  describe('accessForPath', () => {
    const member: StaffMember = {
      id: 'staff-test-a',
      name: 'Test Dispatcher',
      phone: '5550100123',
      is_admin: false,
      sections: ['board', 'financials', 'clients'],
      active: true,
    }

    it('lets a person into the pages they have', () => {
      expect(accessForPath(member, '/financials')).toEqual({ allowed: true })
      expect(accessForPath(member, '/dispatch')).toEqual({ allowed: true })
      expect(accessForPath(member, '/clients')).toEqual({ allowed: true })
    })

    it('blocks a page once its section is removed, and names it', () => {
      const edited = { ...member, sections: ['board', 'clients'] as StaffMember['sections'] }
      expect(accessForPath(edited, '/financials')).toEqual({
        allowed: false,
        section: 'financials',
        label: 'Financials',
        back: { path: '/dispatch', label: 'Dispatch center' },
      })
      expect(accessForPath(edited, '/financials/sheet')).toMatchObject({ allowed: false })
    })

    it('lets them back in once the section is given back', () => {
      const edited = { ...member, sections: ['board', 'clients'] as StaffMember['sections'] }
      const restored = { ...edited, sections: [...edited.sections, 'financials'] as StaffMember['sections'] }
      expect(accessForPath(edited, '/financials').allowed).toBe(false)
      expect(accessForPath(restored, '/financials').allowed).toBe(true)
    })

    it('sends someone without Dispatch to the first page they do have', () => {
      const noBoard = { ...member, sections: ['clients', 'leads'] as StaffMember['sections'] }
      expect(accessForPath(noBoard, '/dispatch')).toMatchObject({
        allowed: false,
        label: 'Dispatch center',
        back: { path: '/clients', label: 'Clients' },
      })
      expect(firstOpenPath(noBoard)?.path).toBe('/clients')
    })

    it('says so when a person has no pages at all, instead of bouncing them', () => {
      const none = { ...member, sections: [] as StaffMember['sections'] }
      expect(accessForPath(none, '/dispatch')).toMatchObject({ allowed: false, back: null })
      expect(firstOpenPath(none)).toBe(null)
    })

    it('blocks someone who was switched off', () => {
      expect(accessForPath({ ...member, active: false }, '/dispatch')).toMatchObject({
        allowed: false,
        back: null,
      })
    })

    it('never lets a granted box open Staff access, and the owner opens everything', () => {
      const sneaky = { ...member, sections: ['board', 'staff_access'] as StaffMember['sections'] }
      expect(accessForPath(sneaky, '/admin/staff')).toMatchObject({ allowed: false, label: 'Staff access' })
      expect(accessForPath(pierce, '/admin/staff')).toEqual({ allowed: true })
      expect(accessForPath(pierce, '/financials')).toEqual({ allowed: true })
    })

    it('uses plain section names', () => {
      expect(sectionLabel('fbos')).toBe('FBOs')
      expect(sectionLabel('vault_keys')).toBe('Logins & keys')
    })
  })
})
