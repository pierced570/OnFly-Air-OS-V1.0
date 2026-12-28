import { describe, expect, it } from 'vitest'
import type { BasePriorityEntry, BasePriorityList } from './basePriority'
import {
  callListStampLine,
  callListToRow,
  changedCallLists,
  layerCallLists,
  mergeTeamCallList,
  normalizeCallList,
  normalizeSharedCallList,
  planCallListSync,
  removeCallListEntry,
  sameCallList,
  type SharedCallList,
} from './callListShare'

// Made-up data throughout: no real operator, client, person or phone.

function entry(id: string, name: string, over: Partial<BasePriorityEntry> = {}): BasePriorityEntry {
  return {
    id,
    rank: 1,
    company_name: name,
    operator_id: null,
    match_status: 'unmatched',
    general_email: '',
    contact_phone: '',
    company_phone: '',
    phone_24hr: '',
    call_lines: [],
    notes: '',
    caps: { pax: true, cargo: true, hazmat: false, medevac: false, hrs24: false },
    call_out_time: '',
    usefulness: null,
    approval_tier: '',
    operator_base_icao: '',
    fleet_types_csv: '',
    aircraft_locations_csv: '',
    ...over,
  }
}

function list(id: string, entries: BasePriorityEntry[], over: Partial<BasePriorityList> = {}): BasePriorityList {
  return {
    id,
    client_name: 'Test Group',
    base_icao: 'KAAA',
    base_label: 'Testville',
    entries: entries.map((e, i) => ({ ...e, rank: i + 1 })),
    ...over,
  }
}

function row(l: BasePriorityList, at: string, by = 'Other Dispatcher'): SharedCallList {
  return { list: l, updatedById: 'staff-other', updatedByName: by, updatedAt: at }
}

const A = entry('e-a', 'Test Charter One')
const B = entry('e-b', 'Example Air Two')
const C = entry('e-c', 'Sample Freight Three')
const names = (l: BasePriorityList) => l.entries.map((e) => e.company_name)

describe('call lists: which copy staff see', () => {
  it('puts the team list over the starting list, and this device over both', () => {
    const start = [list('g__KAAA', [A, B]), list('g__KBBB', [C])]
    const team = [list('g__KAAA', [B, A])]
    const here = [list('g__KBBB', [C, A]), list('g__KCCC', [B])]

    const seen = layerCallLists(start, team, here)
    expect(seen.map((l) => l.id)).toEqual(['g__KAAA', 'g__KBBB', 'g__KCCC'])
    expect(names(seen[0]!)).toEqual(['Example Air Two', 'Test Charter One'])
    expect(names(seen[1]!)).toEqual(['Sample Freight Three', 'Test Charter One'])
    expect(names(seen[2]!)).toEqual(['Example Air Two'])
  })

  it('shows the starting lists when nothing is shared and nothing changed here', () => {
    const start = [list('g__KAAA', [A, B])]
    expect(layerCallLists(start, [], [])).toEqual(start)
  })
})

describe('call lists: reading rows safely', () => {
  it('reads a row from the shared list', () => {
    const shared = normalizeSharedCallList({
      id: 'g__KAAA',
      client_name: 'Test Group',
      base_icao: 'kaaa',
      base_label: 'Testville',
      entries: [A, { nonsense: true }, B],
      removed: [{ ...C, removed_at: '2026-06-01T10:00:00Z', removed_by: 'Test Dispatcher' }],
      updated_by: 'staff-test',
      updated_by_name: 'Test Dispatcher',
      updated_at: '2026-06-01T10:00:00+00:00',
    })
    expect(shared?.updatedAt).toBe('2026-06-01T10:00:00.000Z')
    expect(shared?.updatedByName).toBe('Test Dispatcher')
    expect(shared?.list.base_icao).toBe('KAAA')
    // The damaged operator is dropped and the rest renumbered.
    expect(shared?.list.entries.map((e) => [e.rank, e.company_name])).toEqual([
      [1, 'Test Charter One'],
      [2, 'Example Air Two'],
    ])
    expect(shared?.list.removed?.[0]?.removed_by).toBe('Test Dispatcher')
  })

  it('turns away anything that is not a list', () => {
    expect(normalizeCallList(null)).toBeNull()
    expect(normalizeCallList({ entries: [] })).toBeNull()
    expect(normalizeSharedCallList({ id: 'g__KAAA', entries: [] })).toBeNull()
  })

  it('sends the whole list, and never who or when', () => {
    const sent = callListToRow(list('g__KAAA', [A]))
    expect(Object.keys(sent).sort()).toEqual(['base_icao', 'base_label', 'client_name', 'entries', 'id', 'removed'])
    expect(sent.removed).toEqual([])
  })

  it('tells two copies of a list apart only when they say different things', () => {
    const one = list('g__KAAA', [A, B])
    // The same list with its fields in another order, as a database row can come back.
    const reordered: BasePriorityList = {
      entries: one.entries.map((e) => ({ ...e })),
      base_label: one.base_label,
      base_icao: one.base_icao,
      client_name: one.client_name,
      id: one.id,
    }
    expect(sameCallList(one, reordered)).toBe(true)
    expect(sameCallList(one, list('g__KAAA', [B, A]))).toBe(false)
    expect(sameCallList(one, list('g__KAAA', [A, { ...B, notes: 'Call after 2200Z' }]))).toBe(false)
  })
})

describe('call lists: what a device changed before lists were shared', () => {
  const start = [list('g__KAAA', [A, B, C]), list('g__KBBB', [A])]

  it('keeps only the lists that differ from the starting lists', () => {
    const saved = [
      list('g__KAAA', [A, B, C]),
      list('g__KBBB', [{ ...A, notes: 'Ask for dispatch' }]),
      list('new-group__KCCC', [B], { client_name: 'New Group' }),
    ]
    expect(changedCallLists(saved, start).map((l) => l.id)).toEqual(['g__KBBB', 'new-group__KCCC'])
  })

  it('keeps on file an operator the device took off a starting list', () => {
    const [changed] = changedCallLists([list('g__KAAA', [C, A])], start)
    expect(names(changed!)).toEqual(['Sample Freight Three', 'Test Charter One'])
    expect(changed!.removed?.map((e) => e.company_name)).toEqual(['Example Air Two'])
  })

  it('reads nothing from storage that is not a list of lists', () => {
    expect(changedCallLists(null, start)).toEqual([])
    expect(changedCallLists({ lists: [] }, start)).toEqual([])
    expect(changedCallLists(['x', 7, null], start)).toEqual([])
  })
})

describe('call lists: nothing is deleted', () => {
  it('keeps an operator taken off a list, with who and when', () => {
    const l = list('g__KAAA', [A, B, C])
    expect(removeCallListEntry(l, 'e-b', 'Test Dispatcher', '2026-06-01T10:00:00.000Z')).toBe(true)
    expect(l.entries.map((e) => [e.rank, e.company_name])).toEqual([
      [1, 'Test Charter One'],
      [2, 'Sample Freight Three'],
    ])
    expect(l.removed).toHaveLength(1)
    expect(l.removed![0]).toMatchObject({
      company_name: 'Example Air Two',
      removed_by: 'Test Dispatcher',
      removed_at: '2026-06-01T10:00:00.000Z',
    })
    expect(removeCallListEntry(l, 'e-missing', 'Test Dispatcher', '2026-06-01T10:00:00.000Z')).toBe(false)
  })
})

describe('call lists: two people change the same list', () => {
  it('keeps an operator the other person added', () => {
    const mine = list('g__KAAA', [B, A])
    const theirs = list('g__KAAA', [A, B, C])
    expect(mergeTeamCallList(mine, theirs)).toBe(true)
    expect(mine.entries.map((e) => [e.rank, e.company_name])).toEqual([
      [1, 'Example Air Two'],
      [2, 'Test Charter One'],
      [3, 'Sample Freight Three'],
    ])
  })

  it('leaves off an operator the other person took off', () => {
    const mine = list('g__KAAA', [A, { ...B, notes: 'Mine' }, C])
    const theirs = list('g__KAAA', [A, C], {
      removed: [{ ...B, removed_at: '2026-06-01T10:00:00.000Z', removed_by: 'Other Dispatcher' }],
    })
    expect(mergeTeamCallList(mine, theirs)).toBe(true)
    expect(names(mine)).toEqual(['Test Charter One', 'Sample Freight Three'])
    expect(mine.removed?.map((e) => e.removed_by)).toEqual(['Other Dispatcher'])
  })

  it('does not bring back an operator this device took off', () => {
    const mine = list('g__KAAA', [A], {
      removed: [{ ...B, removed_at: '2026-06-01T10:00:00.000Z', removed_by: 'Test Dispatcher' }],
    })
    const theirs = list('g__KAAA', [A, { ...B, notes: 'Theirs' }])
    expect(mergeTeamCallList(mine, theirs)).toBe(false)
    expect(names(mine)).toEqual(['Test Charter One'])
  })

  it("keeps this device's version of an operator both hold: the later save stays", () => {
    const mine = list('g__KAAA', [{ ...A, notes: 'Mine' }])
    const theirs = list('g__KAAA', [{ ...A, notes: 'Theirs' }])
    expect(mergeTeamCallList(mine, theirs)).toBe(false)
    expect(mine.entries[0]!.notes).toBe('Mine')
  })
})

describe('call lists: joining the team list with one device', () => {
  const known = new Map<string, SharedCallList>([
    ['g__KAAA', row(list('g__KAAA', [A]), '2026-06-01T10:00:00.000Z')],
  ])

  it('takes a list that is new here, or changed there', () => {
    const plan = planCallListSync(
      [row(list('g__KAAA', [A, B]), '2026-06-01T11:00:00.000Z'), row(list('g__KBBB', [C]), '2026-06-01T11:00:01.000Z')],
      known,
      new Set(),
    )
    expect(plan.adopt.map((r) => r.list.id)).toEqual(['g__KAAA', 'g__KBBB'])
    expect(plan.remember).toEqual([])
  })

  it('does not take the same change twice', () => {
    const plan = planCallListSync([known.get('g__KAAA')!], known, new Set())
    expect(plan).toEqual({ adopt: [], remember: [] })
  })

  it("leaves a list changed here on screen, and remembers the team's copy of it", () => {
    const plan = planCallListSync([row(list('g__KAAA', [A, B]), '2026-06-01T11:00:00.000Z')], known, new Set(['g__KAAA']))
    expect(plan.adopt).toEqual([])
    expect(plan.remember.map((r) => r.list.id)).toEqual(['g__KAAA'])
  })
})

describe('call lists: the line under a list', () => {
  const now = '2026-06-01T12:00:00.000Z'

  it('says who last changed it and when', () => {
    expect(callListStampLine(row(list('g__KAAA', [A]), '2026-06-01T09:00:00.000Z', 'Test Dispatcher'), false, now)).toBe(
      'Last changed by Test Dispatcher, 3 hr ago.',
    )
    expect(callListStampLine(row(list('g__KAAA', [A]), '2026-03-01T09:00:00.000Z', ''), false, now)).toBe(
      'Last changed by the team, on 2026-03-01.',
    )
  })

  it('says when a change is waiting to be shared, and nothing for an untouched starting list', () => {
    expect(callListStampLine(null, true, now)).toBe('Changed on this device. Not shared with the team yet.')
    expect(callListStampLine(null, false, now)).toBe('')
  })
})
