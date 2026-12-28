import { describe, expect, it } from 'vitest'
import { OWNER_STAFF_ID } from '@/domain/staffAccess'
import {
  dropRetiredSections,
  mergeStaffFromDbAndLocal,
  staffMemberFromDbRow,
  staffRowsNeedingFlush,
} from './staffDirectorySync'

describe('staffDirectorySync', () => {
  it('keeps a phone and grants edited on this device that the cloud does not have yet', () => {
    const db = [
      staffMemberFromDbRow({
        id: OWNER_STAFF_ID,
        name: 'Pierce Demetriades',
        phone: '6105092031',
        is_admin: true,
        sections: ['board', 'staff_access'],
        active: true,
      }),
      staffMemberFromDbRow({
        id: 'staff-paige',
        name: 'Paige Miller',
        phone: '',
        sections: ['board', 'clients'],
        active: true,
      }),
    ]
    const localFixed = [
      db[0]!,
      staffMemberFromDbRow({
        id: 'staff-paige',
        name: 'Paige Miller',
        phone: '5551234567',
        sections: ['board', 'clients', 'financials'],
        active: true,
        updated_at: '2026-06-01T00:00:00.000Z',
      }),
    ]
    const merged = mergeStaffFromDbAndLocal(db, localFixed, {
      unsyncedIds: ['staff-paige'],
    })
    const paige = merged.find((s) => s.id === 'staff-paige')
    expect(paige?.phone).toBe('5551234567')
    expect(paige?.sections).toEqual(
      expect.arrayContaining(['board', 'clients', 'financials']),
    )
  })

  it('does not bring back a phone the owner cleared in the cloud', () => {
    // The person's own browser still holds the old phone. It is not an edit
    // made there, so the cloud (phone cleared, one section removed) wins.
    const db = [
      staffMemberFromDbRow({
        id: 'staff-test-a',
        name: 'Test Dispatcher',
        phone: '',
        sections: ['board'],
        active: true,
        updated_at: '2026-06-01T00:00:00.000Z',
      }),
    ]
    const local = [
      staffMemberFromDbRow({
        id: 'staff-test-a',
        name: 'Test Dispatcher',
        phone: '5550100123',
        sections: ['board', 'financials'],
        active: true,
        updated_at: '2026-05-01T00:00:00.000Z',
      }),
    ]
    const merged = mergeStaffFromDbAndLocal(db, local)
    expect(merged).toEqual([db[0]])
    expect(staffRowsNeedingFlush(db, merged)).toEqual([])
  })

  it('DB phone wins when already set and local is not newer', () => {
    const db = [
      staffMemberFromDbRow({
        id: 'staff-paige',
        name: 'Paige Miller',
        phone: '1112223333',
        sections: ['board'],
        active: true,
        updated_at: '2026-01-01T00:00:00.000Z',
      }),
    ]
    const local = [
      staffMemberFromDbRow({
        id: 'staff-paige',
        name: 'Paige Miller',
        phone: '9998887777',
        sections: ['board', 'clients'],
        active: true,
        updated_at: '2025-01-01T00:00:00.000Z',
      }),
    ]
    const merged = mergeStaffFromDbAndLocal(db, local)
    expect(merged.find((s) => s.id === 'staff-paige')?.phone).toBe('1112223333')
  })

  it('an edit made here that has not reached the cloud wins phone and grants', () => {
    const db = [
      staffMemberFromDbRow({
        id: 'staff-austin',
        name: 'Austin Ouellette',
        phone: '',
        sections: ['board', 'clients'],
        active: true,
        updated_at: '2026-01-01T00:00:00.000Z',
      }),
    ]
    const local = [
      staffMemberFromDbRow({
        id: 'staff-austin',
        name: 'Austin Ouellette',
        phone: '8585551212',
        sections: ['board', 'trips', 'quotes'],
        active: true,
        updated_at: '2026-06-01T00:00:00.000Z',
      }),
    ]
    const merged = mergeStaffFromDbAndLocal(db, local, {
      unsyncedIds: ['staff-austin'],
    })
    const austin = merged.find((s) => s.id === 'staff-austin')
    expect(austin?.phone).toBe('8585551212')
    expect(austin?.sections).toEqual(['board', 'trips', 'quotes'])
  })

  it('a newer copy in this browser does not beat the cloud unless it was edited here', () => {
    // A fresh browser builds its starter list "now". That is not an edit, so
    // it must not undo what the owner saved, and nothing is pushed back.
    const db = [
      staffMemberFromDbRow({
        id: 'staff-test-a',
        name: 'Test Dispatcher',
        phone: '5550100123',
        sections: ['board'],
        active: true,
        updated_at: '2026-01-01T00:00:00.000Z',
      }),
    ]
    const starter = [
      staffMemberFromDbRow({
        id: 'staff-test-a',
        name: 'Test Dispatcher',
        phone: '',
        sections: ['board', 'financials', 'clients', 'network'],
        active: true,
        updated_at: '2026-12-28T00:00:00.000Z',
      }),
    ]
    const merged = mergeStaffFromDbAndLocal(db, starter)
    expect(merged.find((s) => s.id === 'staff-test-a')?.sections).toEqual(['board'])
    expect(merged.find((s) => s.id === 'staff-test-a')?.phone).toBe('5550100123')
    expect(staffRowsNeedingFlush(db, merged)).toEqual([])
  })

  it('the cloud wins over an unsynced edit when the cloud row changed later', () => {
    const db = [
      staffMemberFromDbRow({
        id: 'staff-test-a',
        name: 'Test Dispatcher',
        phone: '5550100123',
        sections: ['board'],
        active: true,
        updated_at: '2026-07-01T00:00:00.000Z',
      }),
    ]
    const local = [
      staffMemberFromDbRow({
        id: 'staff-test-a',
        name: 'Test Dispatcher',
        phone: '5550100123',
        sections: ['board', 'financials'],
        active: true,
        updated_at: '2026-06-01T00:00:00.000Z',
      }),
    ]
    const merged = mergeStaffFromDbAndLocal(db, local, { unsyncedIds: ['staff-test-a'] })
    expect(merged[0]?.sections).toEqual(['board'])
  })

  it('a person removed in the cloud does not come back from an old copy', () => {
    const db = [
      staffMemberFromDbRow({
        id: OWNER_STAFF_ID,
        name: 'Owner',
        phone: '5550100001',
        is_admin: true,
        sections: [],
        active: true,
      }),
    ]
    const local = [
      db[0]!,
      staffMemberFromDbRow({
        id: 'staff-test-gone',
        name: 'Former Dispatcher',
        phone: '5550100999',
        sections: ['board', 'financials'],
        active: true,
        updated_at: '2026-06-01T00:00:00.000Z',
      }),
    ]
    const merged = mergeStaffFromDbAndLocal(db, local)
    expect(merged.map((s) => s.id)).toEqual([OWNER_STAFF_ID])
    expect(staffRowsNeedingFlush(db, merged)).toEqual([])
  })

  it('a person added here and not pushed yet is kept and pushed', () => {
    const db = [
      staffMemberFromDbRow({
        id: OWNER_STAFF_ID,
        name: 'Owner',
        phone: '5550100001',
        is_admin: true,
        sections: [],
        active: true,
      }),
    ]
    const added = staffMemberFromDbRow({
      id: 'staff-test-new',
      name: 'New Dispatcher',
      phone: '5550100555',
      sections: ['board'],
      active: true,
      updated_at: '2026-06-01T00:00:00.000Z',
    })
    const merged = mergeStaffFromDbAndLocal(db, [db[0]!, added], {
      unsyncedIds: ['staff-test-new'],
    })
    expect(merged.map((s) => s.id)).toEqual([OWNER_STAFF_ID, 'staff-test-new'])
    expect(staffRowsNeedingFlush(db, merged).map((s) => s.id)).toEqual(['staff-test-new'])
  })

  it('a removal made here that the cloud has not taken yet stays removed', () => {
    const db = [
      staffMemberFromDbRow({
        id: OWNER_STAFF_ID,
        name: 'Owner',
        phone: '5550100001',
        is_admin: true,
        sections: [],
        active: true,
      }),
      staffMemberFromDbRow({
        id: 'staff-test-gone',
        name: 'Former Dispatcher',
        phone: '5550100999',
        sections: ['board'],
        active: true,
      }),
    ]
    const merged = mergeStaffFromDbAndLocal(db, [db[0]!], { removedIds: ['staff-test-gone'] })
    expect(merged.map((s) => s.id)).toEqual([OWNER_STAFF_ID])
    // The owner can never be dropped this way.
    const kept = mergeStaffFromDbAndLocal(db, [db[0]!], { removedIds: [OWNER_STAFF_ID] })
    expect(kept.some((s) => s.id === OWNER_STAFF_ID)).toBe(true)
  })

  it('tidying a row never adds a section back', () => {
    const row = staffMemberFromDbRow({
      id: 'staff-test-a',
      name: 'Test Dispatcher',
      sections: ['board', 'trips'],
      active: true,
    })
    // Trips without Trip contacts is what the owner chose; it stays that way.
    expect(dropRetiredSections(row).sections).toEqual(['board', 'trips'])
    const stale = { ...row, sections: ['board', 'tasks', 'briefing'] as never[] }
    expect(dropRetiredSections(stale).sections).toEqual(['board'])
  })

  it('staffRowsNeedingFlush only returns changed rows', () => {
    const db = [
      staffMemberFromDbRow({
        id: 'staff-paige',
        name: 'Paige Miller',
        phone: '',
        sections: ['board'],
        active: true,
      }),
      staffMemberFromDbRow({
        id: 'staff-ben',
        name: 'Ben Miller',
        phone: '1111111111',
        sections: ['board', 'clients'],
        active: true,
      }),
    ]
    const merged = [
      staffMemberFromDbRow({
        id: 'staff-paige',
        name: 'Paige Miller',
        phone: '5551234567',
        sections: ['board', 'financials'],
        active: true,
      }),
      db[1]!,
    ]
    const flush = staffRowsNeedingFlush(db, merged)
    expect(flush).toHaveLength(1)
    expect(flush[0]?.id).toBe('staff-paige')
  })
})
