import { describe, expect, it } from 'vitest'
import { buildFinderIndex, type DirectoryPack, type OwnerSeed } from '@/domain/operatorDirectory'
import {
  allowedOwnerPatch,
  canChangeStatus,
  changedOwnerFields,
  cleanOwnerFields,
  cleanOwnerSeed,
  layerOwnerFields,
  marksToSeed,
  normalizeOperatorMark,
  normalizeStatusRule,
  normalizeStatusRuleSetting,
  ownerPatchToRow,
  planMarkSync,
  STATUS_LOCKED_LINE,
  STATUS_RULE_DEFAULT,
  STATUS_RULE_WORDS,
  statusRuleValue,
  statusStampLine,
  trimOwnerSeed,
  type OperatorMark,
} from './operatorMarks'
import { SHARED_LINE, teamShareStatus } from './teamShare'

// Made-up data throughout: no real operator, person, phone or price.

const NOW = '2026-06-15T12:00:00.000Z'

const pack: DirectoryPack = {
  version: 2,
  operators: [
    ['TSTA', 'Test Air Charter LLC', '135', 'Not sorted', 0, 'Exampleville, OH', 'Checked', 40, -82, 'Ohio Valley', 'Test Office', 10, 1],
    ['TSTB', 'Example Freight Inc', '135', 'Cargo', 0, 'Sampleton, TX', 'Checked', 32, -97, 'Texas', 'Test Office', 4, 1],
  ],
  aircraft: [],
}

const seed: OwnerSeed = {
  TSTA: { status: 'Used before', weCallThem: 'Test Air', phone: '555-0100', notes: 'Ask for the night desk.' },
}

const mark = (over: Partial<OperatorMark> = {}): OperatorMark => ({
  operatorKey: 'TSTA',
  fields: { status: 'Approved', phone: '555-0111' },
  updatedById: 'staff-other',
  updatedByName: 'Other Dispatcher',
  updatedAt: '2026-06-15T09:00:00.000Z',
  statusById: 'staff-other',
  statusByName: 'Other Dispatcher',
  statusAt: '2026-06-15T09:00:00.000Z',
  ...over,
})

const cardFor = (shared: OwnerSeed, edits: OwnerSeed, key = 'TSTA') =>
  buildFinderIndex(pack, layerOwnerFields(seed, shared), edits).byKey.get(key)!

describe('what staff see: starting list, then the team, then this device', () => {
  it('lets the team’s mark stand over the starting list, field by field', () => {
    const op = cardFor(marksToSeed([mark()]), {})
    expect(op.status).toBe('Approved')
    expect(op.phone).toBe('555-0111')
    // Fields the team never set still come from the starting list.
    expect(op.weCallThem).toBe('Test Air')
    expect(op.notes).toBe('Ask for the night desk.')
  })

  it('lets this device’s unsent change stand over the team’s', () => {
    const op = cardFor(marksToSeed([mark()]), { TSTA: { status: 'Declined' } })
    expect(op.status).toBe('Declined')
    expect(op.phone).toBe('555-0111')
    expect(op.weCallThem).toBe('Test Air')
  })

  it('shows the starting list alone when there is no team mark and no change here', () => {
    const op = cardFor({}, {})
    expect(op.status).toBe('Used before')
    expect(cardFor({}, {}, 'TSTB').status).toBe('New')
  })

  it('layers without touching the layers it was given', () => {
    const a: OwnerSeed = { K: { status: 'New', phone: '1' } }
    const b: OwnerSeed = { K: { status: 'Approved' }, L: { notes: 'x' } }
    expect(layerOwnerFields(a, b)).toEqual({ K: { status: 'Approved', phone: '1' }, L: { notes: 'x' } })
    expect(a).toEqual({ K: { status: 'New', phone: '1' } })
    // An undefined field falls through instead of blanking the layer below.
    expect(layerOwnerFields(a, { K: { phone: undefined } })).toEqual(a)
  })

  it('keeps marks keyed apart from the directory: a refreshed directory leaves them alone', () => {
    const shared = marksToSeed([mark()])
    const refreshed: DirectoryPack = {
      ...pack,
      operators: [
        ['TSTA', 'Test Air Charter LLC', '135', 'Not sorted', 0, 'Newtown, OH', 'FAA district only', 41, -81, 'Ohio Valley', 'Test Office', 99, 1],
        ['TSTC', 'Brand New Air LLC', '135', 'Not sorted', 0, '', '', null, null, 'Ohio Valley', 'Test Office', 0, 1],
      ],
    }
    const index = buildFinderIndex(refreshed, layerOwnerFields(seed, shared), {})
    expect(index.byKey.get('TSTA')).toMatchObject({ status: 'Approved', phone: '555-0111', base: 'Newtown, OH' })
    expect(index.byKey.get('TSTC')!.status).toBe('New')
    // A mark for an operator the new list dropped is still held, just not shown.
    expect(shared.TSTA).toEqual({ status: 'Approved', phone: '555-0111' })
  })
})

describe('reading marks', () => {
  it('reads a row from the shared list and a mark kept on the device the same way', () => {
    const fromRow = normalizeOperatorMark({
      operator_key: 'TSTA',
      status: 'Approved',
      we_call_them: null,
      aliases: ['Test Air Co'],
      carries_mechanics: 'Yes',
      cargo_door: null,
      work_type: null,
      notes: null,
      phone: '555-0111',
      phone_confirmed: true,
      contact: null,
      callout: null,
      hrs24: null,
      usefulness: 7,
      updated_by: 'staff-other',
      updated_by_name: 'Other Dispatcher',
      updated_at: '2026-06-15T09:00:00+00:00',
      status_changed_by: 'staff-other',
      status_changed_by_name: 'Other Dispatcher',
      status_changed_at: '2026-06-14T09:00:00+00:00',
    })!
    expect(fromRow.fields).toEqual({
      status: 'Approved',
      aliases: ['Test Air Co'],
      carriesMechanics: 'Yes',
      phone: '555-0111',
      phoneConfirmed: true,
      usefulness: 7,
    })
    expect(fromRow.updatedAt).toBe('2026-06-15T09:00:00.000Z')
    expect(fromRow.statusAt).toBe('2026-06-14T09:00:00.000Z')
    expect(normalizeOperatorMark(JSON.parse(JSON.stringify(fromRow)))).toEqual(fromRow)
  })

  it('turns away anything that is not a mark, and drops damaged fields', () => {
    expect(normalizeOperatorMark(null)).toBeNull()
    expect(normalizeOperatorMark({ operator_key: 'TSTA' })).toBeNull()
    expect(normalizeOperatorMark({ operator_key: '', updated_at: NOW })).toBeNull()
    expect(cleanOwnerFields({ status: 'Bookable', phone: 5, notes: 'ok', hrs24: 'yes', usefulness: Number.NaN })).toEqual({
      notes: 'ok',
    })
    expect(cleanOwnerSeed({ A: { status: 'Approved' }, B: { status: 'nope' }, C: 'x' })).toEqual({ A: { status: 'Approved' } })
    expect(cleanOwnerSeed('nope')).toEqual({})
  })

  it('sends only the columns of the fields in the change', () => {
    expect(ownerPatchToRow('TSTA', { phone: '555-0122', phoneConfirmed: false })).toEqual({
      operator_key: 'TSTA',
      phone: '555-0122',
      phone_confirmed: false,
    })
    expect(ownerPatchToRow('TSTA', { status: 'Declined', weCallThem: '' })).toEqual({
      operator_key: 'TSTA',
      status: 'Declined',
      we_call_them: '',
    })
    // Nothing about who or when: the shared list stamps those itself.
    expect(Object.keys(ownerPatchToRow('TSTA', { notes: 'x' }))).toEqual(['operator_key', 'notes'])
  })
})

describe('only what really changed is kept', () => {
  it('drops fields that already say what the card shows', () => {
    const shown = cardFor(marksToSeed([mark()]), {})
    const saved = changedOwnerFields(
      {
        status: 'Approved',
        weCallThem: 'Test Air',
        carriesMechanics: 'Unknown',
        cargoDoor: 'Unknown',
        phone: ' 555-0199 ',
        phoneConfirmed: false,
        workType: 'Not sorted',
        notes: 'Ask for the night desk.',
      },
      shown,
    )
    expect(saved).toEqual({ phone: ' 555-0199 ' })
  })

  it('keeps every field for an operator the directory does not hold', () => {
    expect(changedOwnerFields({ status: 'New', notes: '' }, null)).toEqual({ status: 'New', notes: '' })
  })

  it('cuts an old saved form down to what it changed from the starting list', () => {
    const before = buildFinderIndex(pack, seed, {}).byKey
    const old: OwnerSeed = {
      // The whole form was saved, but only the phone was changed.
      TSTA: {
        status: 'Used before',
        weCallThem: 'Test Air',
        carriesMechanics: 'Unknown',
        cargoDoor: 'Unknown',
        phone: '555-0177',
        phoneConfirmed: false,
        workType: 'Not sorted',
        notes: 'Ask for the night desk.',
      },
      // Saved without changing anything at all.
      TSTB: { status: 'New', weCallThem: '', phone: '', notes: '', workType: 'Cargo' },
    }
    expect(trimOwnerSeed(old, before)).toEqual({ TSTA: { phone: '555-0177' } })
  })
})

describe('who may change a status', () => {
  it('lets everyone when the switch says everyone, and only admins when it says admins', () => {
    expect(canChangeStatus('everyone', false)).toBe(true)
    expect(canChangeStatus('everyone', true)).toBe(true)
    expect(canChangeStatus('admins', false)).toBe(false)
    expect(canChangeStatus('admins', true)).toBe(true)
  })

  it('means everyone when the switch was never set or holds something odd', () => {
    expect(normalizeStatusRule(undefined)).toBe('everyone')
    expect(normalizeStatusRule({})).toBe('everyone')
    expect(normalizeStatusRule({ who: 'nobody' })).toBe('everyone')
    expect(normalizeStatusRule({ who: 'admins' })).toBe('admins')
    expect(normalizeStatusRule('admins')).toBe('admins')
    expect(statusRuleValue('admins')).toEqual({ who: 'admins' })
    expect(normalizeStatusRuleSetting(null)).toEqual(STATUS_RULE_DEFAULT)
    expect(
      normalizeStatusRuleSetting({
        key: 'finder_status_editors',
        value: { who: 'admins' },
        updated_by: 'Test Admin',
        updated_at: '2026-06-15T09:00:00+00:00',
      }),
    ).toEqual({ rule: 'admins', by: 'Test Admin', at: '2026-06-15T09:00:00.000Z' })
    expect(normalizeStatusRuleSetting({ rule: 'admins', by: 'Test Admin', at: NOW })).toEqual({
      rule: 'admins',
      by: 'Test Admin',
      at: NOW,
    })
  })

  it('takes the status out of a change from someone who may not make it, and keeps the rest', () => {
    const patch = { status: 'Approved' as const, phone: '555-0133' }
    expect(allowedOwnerPatch(patch, true)).toBe(patch)
    expect(allowedOwnerPatch(patch, false)).toEqual({ phone: '555-0133' })
    const noStatus = { notes: 'x' }
    expect(allowedOwnerPatch(noStatus, false)).toBe(noStatus)
  })

  it('says why in plain words', () => {
    expect(STATUS_LOCKED_LINE).toMatch(/^Only an admin can change the status\./)
    expect(STATUS_RULE_WORDS.everyone).toMatch(/^Off: everyone on staff/)
    expect(STATUS_RULE_WORDS.admins).toMatch(/^On: only admins/)
    for (const words of [STATUS_LOCKED_LINE, ...Object.values(STATUS_RULE_WORDS)]) expect(words).not.toMatch(/—|bookable/i)
  })
})

describe('keeping a device in step with the team', () => {
  const team = new Map([['TSTA', mark()]])

  it('sends a field this device changed, and lets it stand over the team’s', () => {
    const mine = { TSTA: { status: 'Declined' as const }, TSTB: { notes: 'Good on short notice.' } }
    const plan = planMarkSync(team, mine, true)
    expect(plan.upload).toEqual([
      { operatorKey: 'TSTA', patch: { status: 'Declined' } },
      { operatorKey: 'TSTB', patch: { notes: 'Good on short notice.' } },
    ])
    // Untouched changes are handed back as they were, so the store can tell
    // whether one changed again while it was being sent.
    expect(plan.edits.TSTA).toBe(mine.TSTA)
    expect(plan.upload[0]!.patch).toBe(mine.TSTA)
    expect(plan.statusDropped).toEqual([])
  })

  it('does not send a field that already says what the team’s says', () => {
    const plan = planMarkSync(team, { TSTA: { status: 'Approved', phone: '555-0144' } }, true)
    expect(plan.upload).toEqual([{ operatorKey: 'TSTA', patch: { phone: '555-0144' } }])
    const nothing = planMarkSync(team, { TSTA: { status: 'Approved', phone: ' 555-0111 ' } }, true)
    expect(nothing.upload).toEqual([])
    expect(nothing.edits).toEqual({})
  })

  it('drops a status change from someone who may not make it, and still sends the rest', () => {
    const plan = planMarkSync(team, { TSTA: { status: 'Declined', notes: 'Stopped answering.' }, TSTB: { status: 'Approved' } }, false)
    expect(plan.upload).toEqual([{ operatorKey: 'TSTA', patch: { notes: 'Stopped answering.' } }])
    expect(plan.edits).toEqual({ TSTA: { notes: 'Stopped answering.' } })
    expect(plan.statusDropped.sort()).toEqual(['TSTA', 'TSTB'])
  })

  it('has nothing to send when nothing was changed here', () => {
    expect(planMarkSync(team, {}, true)).toEqual({ edits: {}, upload: [], statusDropped: [] })
  })
})

describe('words on screen', () => {
  it('says who last changed a status and when', () => {
    expect(statusStampLine(mark(), null, NOW)).toBe('Status set by Other Dispatcher, 3 hr ago.')
    expect(statusStampLine(mark({ statusAt: '2026-03-01T09:00:00.000Z' }), null, NOW)).toBe(
      'Status set by Other Dispatcher, on 2026-03-01.',
    )
    expect(statusStampLine(mark({ statusByName: '' }), null, NOW)).toBe('Status set by the team, 3 hr ago.')
  })

  it('says nothing when nobody on the team set a status', () => {
    expect(statusStampLine(null, null, NOW)).toBe('')
    expect(statusStampLine(mark({ fields: { phone: '555-0111' }, statusAt: null }), null, NOW)).toBe('')
  })

  it('says when a status change made here has not reached the team', () => {
    expect(statusStampLine(mark(), { by: 'Test Dispatcher', at: '2026-06-15T11:58:00.000Z' }, NOW)).toBe(
      'Status set by Test Dispatcher, 2 min ago. Not shared with the team yet.',
    )
    expect(statusStampLine(null, { by: '', at: '' }, NOW)).toBe('Status set on this device. Not shared with the team yet.')
  })

  it('says in one line whether it is on this device only or shared', () => {
    expect(teamShareStatus('checking')).toEqual({ mode: 'checking', shared: false, line: null })
    expect(teamShareStatus('shared')).toEqual({ mode: 'shared', shared: true, line: SHARED_LINE })
    expect(teamShareStatus('signed_out').line).toBe('Saved on this device only. Sign in with a code to share with the team.')
    expect(teamShareStatus('off').line).toBe('Saved on this device only. Sign in with a code to share with the team.')
    expect(teamShareStatus('unreachable').line).toMatch(/^Saved on this device only for now\./)
    expect(teamShareStatus('unreachable').shared).toBe(false)
  })
})
