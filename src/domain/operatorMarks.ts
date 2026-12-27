/**
 * Operator marks — what the team knows about an operator in "Who to call":
 * the lead status, the name we call them, phone, notes and so on
 * (`OwnerFields`), shared by every dispatcher instead of kept in one browser.
 *
 * What staff see is three layers, weakest first:
 *   1. the starting list that ships with the app,
 *   2. the team's shared marks,
 *   3. what this device changed and has not sent yet.
 *
 * Marks are keyed by the finder's operator key, apart from the FAA directory,
 * so a directory refresh never touches them.
 *
 * The status is a lead label. It is not the booking approval: nothing here
 * reads or writes the app's operator records or their compliance checks.
 *
 * Internal only. Pure TypeScript, UTC only.
 */

import {
  OPERATOR_STATUSES,
  type FinderOperator,
  type OperatorStatus,
  type OwnerFields,
  type OwnerSeed,
  type YesNoUnknown,
} from '@/domain/operatorDirectory'
import { formatNoteAge } from '@/domain/teamNotes'

/** One operator's shared mark, as the team list holds it. */
export type OperatorMark = {
  operatorKey: string
  /** Only what the team set. A field that is absent falls back to the starting list. */
  fields: OwnerFields
  /** Roster id of who last changed anything; null when it was not a person. */
  updatedById: string | null
  updatedByName: string
  /** ISO UTC, set by the shared list. */
  updatedAt: string
  statusById: string | null
  statusByName: string
  /** ISO UTC the status last changed; null when the team never set one. */
  statusAt: string | null
}

const STATUS_SET: ReadonlySet<string> = new Set(OPERATOR_STATUSES)
const YNU_SET: ReadonlySet<string> = new Set(['Yes', 'No', 'Unknown'])

function record(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function iso(v: unknown): string | null {
  if (typeof v !== 'string' || !v) return null
  const t = Date.parse(v)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

function names(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined
  return v.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean)
}

/**
 * Keep only real owner fields with the right kind of value. Anything else in
 * storage or in a row is dropped, so a damaged value can never reach a card.
 */
export function cleanOwnerFields(raw: unknown): OwnerFields {
  const r = record(raw)
  const out: OwnerFields = {}
  if (!r) return out
  if (typeof r.status === 'string' && STATUS_SET.has(r.status)) out.status = r.status as OperatorStatus
  if (typeof r.weCallThem === 'string') out.weCallThem = r.weCallThem
  const aliases = names(r.aliases)
  if (aliases) out.aliases = aliases
  if (typeof r.carriesMechanics === 'string' && YNU_SET.has(r.carriesMechanics)) {
    out.carriesMechanics = r.carriesMechanics as YesNoUnknown
  }
  if (typeof r.cargoDoor === 'string' && YNU_SET.has(r.cargoDoor)) out.cargoDoor = r.cargoDoor as YesNoUnknown
  if (typeof r.workType === 'string') out.workType = r.workType
  if (typeof r.notes === 'string') out.notes = r.notes
  if (typeof r.phone === 'string') out.phone = r.phone
  if (typeof r.phoneConfirmed === 'boolean') out.phoneConfirmed = r.phoneConfirmed
  if (typeof r.contact === 'string') out.contact = r.contact
  if (typeof r.callout === 'string') out.callout = r.callout
  if (typeof r.hrs24 === 'boolean') out.hrs24 = r.hrs24
  if (typeof r.usefulness === 'number' && Number.isFinite(r.usefulness)) out.usefulness = r.usefulness
  return out
}

/** A saved set of device edits, cleaned. Operators with nothing left are dropped. */
export function cleanOwnerSeed(raw: unknown): OwnerSeed {
  const r = record(raw)
  const out: OwnerSeed = {}
  if (!r) return out
  for (const [key, value] of Object.entries(r)) {
    const fields = cleanOwnerFields(value)
    if (key && Object.keys(fields).length) out[key] = fields
  }
  return out
}

/** Column on the shared list for each owner field. */
const COLUMN: Record<keyof OwnerFields, string> = {
  status: 'status',
  weCallThem: 'we_call_them',
  aliases: 'aliases',
  carriesMechanics: 'carries_mechanics',
  cargoDoor: 'cargo_door',
  workType: 'work_type',
  notes: 'notes',
  phone: 'phone',
  phoneConfirmed: 'phone_confirmed',
  contact: 'contact',
  callout: 'callout',
  hrs24: 'hrs24',
  usefulness: 'usefulness',
}

const FIELDS = Object.keys(COLUMN) as (keyof OwnerFields)[]

/**
 * Accepts a mark as this app keeps it on the device or as the shared list
 * returns it (snake_case columns). Null for anything that is not a mark.
 */
export function normalizeOperatorMark(raw: unknown): OperatorMark | null {
  const r = record(raw)
  if (!r) return null
  const operatorKey = String(r.operatorKey ?? r.operator_key ?? '').trim()
  const updatedAt = iso(r.updatedAt ?? r.updated_at)
  if (!operatorKey || !updatedAt) return null
  let fields: OwnerFields
  if (record(r.fields)) {
    fields = cleanOwnerFields(r.fields)
  } else {
    const fromRow: Record<string, unknown> = {}
    for (const f of FIELDS) fromRow[f] = r[COLUMN[f]]
    fields = cleanOwnerFields(fromRow)
  }
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  return {
    operatorKey,
    fields,
    updatedById: text(r.updatedById ?? r.updated_by) || null,
    updatedByName: text(r.updatedByName ?? r.updated_by_name),
    updatedAt,
    statusById: text(r.statusById ?? r.status_changed_by) || null,
    statusByName: text(r.statusByName ?? r.status_changed_by_name),
    statusAt: iso(r.statusAt ?? r.status_changed_at),
  }
}

/**
 * The columns to send for one operator: the key and only the fields in the
 * patch, so a change to a phone never overwrites a status someone else set.
 * The "last changed" stamps are set by the shared list, not here.
 */
export function ownerPatchToRow(operatorKey: string, patch: OwnerFields): Record<string, unknown> {
  const row: Record<string, unknown> = { operator_key: operatorKey }
  const clean = cleanOwnerFields(patch)
  for (const f of FIELDS) {
    if (clean[f] !== undefined) row[COLUMN[f]] = clean[f]
  }
  return row
}

/** Later layers win, field by field. A field a layer leaves out falls through. */
export function layerOwnerFields(...layers: readonly OwnerSeed[]): OwnerSeed {
  const out: OwnerSeed = {}
  for (const layer of layers) {
    for (const [key, fields] of Object.entries(layer)) {
      const next: OwnerFields = { ...out[key] }
      for (const [k, v] of Object.entries(fields)) {
        if (v !== undefined) (next as Record<string, unknown>)[k] = v
      }
      out[key] = next
    }
  }
  return out
}

/** The fields of the team's marks, by operator key. */
export function marksToSeed(marks: Iterable<OperatorMark>): OwnerSeed {
  const out: OwnerSeed = {}
  for (const m of marks) out[m.operatorKey] = m.fields
  return out
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

/** What a card shows for one field, in the shape a patch holds it. */
function shownValue(op: FinderOperator, field: keyof OwnerFields): unknown {
  switch (field) {
    case 'status':
      return op.status
    case 'weCallThem':
      return op.weCallThem
    case 'aliases':
      return op.aliases
    case 'carriesMechanics':
      return op.carriesMechanics
    case 'cargoDoor':
      return op.cargoDoor
    case 'workType':
      return op.workType
    case 'notes':
      return op.notes
    case 'phone':
      return op.phone
    case 'phoneConfirmed':
      return op.phoneConfirmed
    case 'contact':
      return op.contact
    case 'callout':
      return op.callout
    case 'hrs24':
      return op.hrs24
    case 'usefulness':
      return op.usefulness
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return sameList(a as string[], b as string[])
  if (typeof a === 'string' && typeof b === 'string') return a.trim() === b.trim()
  return a === b
}

/**
 * The part of a save that really changes something: fields whose value differs
 * from what the card shows now. Saving a form with one field changed sends
 * that one field, so it cannot undo what another dispatcher did meanwhile.
 * `shown` is null for an operator the directory does not hold; then every
 * field counts.
 */
export function changedOwnerFields(patch: OwnerFields, shown: FinderOperator | null): OwnerFields {
  const clean = cleanOwnerFields(patch)
  if (!shown) return clean
  const out: OwnerFields = {}
  for (const f of FIELDS) {
    const v = clean[f]
    if (v === undefined || sameValue(v, shownValue(shown, f))) continue
    ;(out as Record<string, unknown>)[f] = v
  }
  return out
}

/**
 * A device's saved edits with everything taken out that says the same as the
 * cards did before the device changed anything (`before`: the directory with
 * the starting list only). Used once, the first time a device joins the team
 * list: the old form saved every field each time, so without this a device
 * would send a stale status along with the phone number it really changed.
 */
export function trimOwnerSeed(edits: OwnerSeed, before: ReadonlyMap<string, FinderOperator>): OwnerSeed {
  const out: OwnerSeed = {}
  for (const [key, patch] of Object.entries(edits)) {
    const kept = changedOwnerFields(patch, before.get(key) ?? null)
    if (Object.keys(kept).length) out[key] = kept
  }
  return out
}

// ---------------------------------------------------------------------------
// Who may change a status
// ---------------------------------------------------------------------------

/** `everyone` on staff (the default, as before), or `admins` only. */
export type StatusRule = 'everyone' | 'admins'

export const STATUS_RULE_SETTING_KEY = 'finder_status_editors'

export type StatusRuleSetting = {
  rule: StatusRule
  /** Who flipped it last; '' when it was never set. */
  by: string
  /** ISO UTC of the last change; '' when it was never set. */
  at: string
}

export const STATUS_RULE_DEFAULT: StatusRuleSetting = { rule: 'everyone', by: '', at: '' }

/** Only a literal "admins" restricts. A missing or odd value means everyone. */
export function normalizeStatusRule(raw: unknown): StatusRule {
  const r = record(raw)
  const who = r ? (r.who ?? r.rule) : raw
  return who === 'admins' ? 'admins' : 'everyone'
}

/** A saved setting (device) or a staff_settings row (shared list). */
export function normalizeStatusRuleSetting(raw: unknown): StatusRuleSetting {
  const r = record(raw)
  if (!r) return STATUS_RULE_DEFAULT
  const value = record(r.value)
  return {
    rule: normalizeStatusRule(value ?? r),
    by: String(r.by ?? r.updated_by ?? '').trim(),
    at: iso(r.at ?? r.updated_at) ?? '',
  }
}

/** The value kept in staff settings for a rule. */
export function statusRuleValue(rule: StatusRule): { who: StatusRule } {
  return { who: rule }
}

/** The one rule, asked by the screen, the store and (in SQL) the shared list. */
export function canChangeStatus(rule: StatusRule, isAdmin: boolean): boolean {
  return rule === 'everyone' || isAdmin
}

/** A patch with the status taken out when this person may not change it. */
export function allowedOwnerPatch(patch: OwnerFields, mayChangeStatus: boolean): OwnerFields {
  if (mayChangeStatus || patch.status === undefined) return patch
  const { status: _dropped, ...rest } = patch
  return rest
}

/** The line under a status control that is switched off. */
export const STATUS_LOCKED_LINE =
  'Only an admin can change the status. You can still change the phone, the notes and the rest.'

/** The switch on the Admin page, in plain words. On means admins only. */
export const STATUS_RULE_TITLE = 'Only admins change an operator status'
export const STATUS_RULE_WORDS: Record<StatusRule, string> = {
  everyone:
    'Off: everyone on staff can change an operator status in Who to call (Approved, Used before, Declined and so on).',
  admins:
    'On: only admins can change an operator status in Who to call. Everyone can still change phones, notes and the rest.',
}
/** Shown with the switch, so nobody reads the status as the booking approval. */
export const STATUS_IS_A_LEAD_LINE =
  'A status in Who to call is a lead label. It does not approve an operator for booking: insurance and certificate are still checked first.'

// ---------------------------------------------------------------------------
// Keeping a device in step with the team
// ---------------------------------------------------------------------------

export type MarkSyncPlan = {
  /** The device's edits after this round: what is left to send. */
  edits: OwnerSeed
  /** What to send now, one operator at a time. Same objects as in `edits`. */
  upload: { operatorKey: string; patch: OwnerFields }[]
  /** Operators whose status change was dropped because this person may not make it. */
  statusDropped: string[]
}

/**
 * Decide what a device sends after reading the team's marks.
 *
 *  - The team's rows are always taken as they are (last write wins there).
 *  - A field this device changed and has not sent stands over the team's and
 *    is sent, unless it now says the same thing as the team's.
 *  - A status change is dropped, not sent, when this person may not make it.
 */
export function planMarkSync(
  shared: ReadonlyMap<string, OperatorMark>,
  edits: OwnerSeed,
  mayChangeStatus: boolean,
): MarkSyncPlan {
  const next: OwnerSeed = {}
  const upload: MarkSyncPlan['upload'] = []
  const statusDropped: string[] = []
  for (const [operatorKey, raw] of Object.entries(edits)) {
    const allowed = allowedOwnerPatch(raw, mayChangeStatus)
    if (allowed !== raw) statusDropped.push(operatorKey)
    const theirs = shared.get(operatorKey)?.fields ?? {}
    let patch: OwnerFields = allowed
    for (const f of FIELDS) {
      if (allowed[f] === undefined || !sameValue(allowed[f], theirs[f])) continue
      if (patch === allowed) patch = { ...allowed }
      delete patch[f]
    }
    if (!Object.keys(patch).length) continue
    // Untouched patches keep their identity, so the store can tell whether one
    // changed again while it was being sent.
    const kept = patch === allowed && allowed === raw ? raw : patch
    next[operatorKey] = kept
    upload.push({ operatorKey, patch: kept })
  }
  return { edits: next, upload, statusDropped }
}

// ---------------------------------------------------------------------------
// Words on screen
// ---------------------------------------------------------------------------

/**
 * A status changed on this device that the team does not have yet. `at` is ''
 * for a change made before the app kept track of who and when.
 */
export type PendingStatus = { by: string; at: string }

function agoWords(iso: string, nowIso: string): string {
  const age = formatNoteAge(iso, nowIso)
  return /^\d{4}-/.test(age) ? `on ${age}` : age
}

/** "Status set by Test Dispatcher, 3 hr ago." — who last changed it and when. */
export function statusStampLine(
  mark: OperatorMark | null,
  pending: PendingStatus | null,
  nowIso: string,
): string {
  if (pending) {
    const when = pending.at
      ? `Status set by ${pending.by || 'you'}, ${agoWords(pending.at, nowIso)}.`
      : 'Status set on this device.'
    return `${when} Not shared with the team yet.`
  }
  if (!mark || !mark.statusAt || mark.fields.status === undefined) return ''
  return `Status set by ${mark.statusByName || 'the team'}, ${agoWords(mark.statusAt, nowIso)}.`
}
