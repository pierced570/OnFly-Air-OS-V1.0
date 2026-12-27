/**
 * Tips, "ready now" lines and call results, carried on the team notes list.
 *
 * Each record is wrapped whole, under an id built from its own id, so the same
 * record written on two devices — or moved over from one browser's old
 * storage — is still one row on the team list.
 *
 * Internal only. A call result can hold a carrier's price: it is OnFly's own
 * history and is never shown to another carrier. Pure TypeScript, UTC only.
 */

import { lookupAirport } from '@/domain/airports'
import type { BigLiftCallEntry } from '@/domain/bigLift'
import type { GroundCallEntry } from '@/domain/groundCarriers'
import type { CallLogEntry } from '@/domain/operatorFinder'
import type { AddedTip, TipBook } from '@/domain/operatorTips'
import type { ReadyAircraft } from '@/domain/readyNow'
import {
  entryNote,
  noteEntry,
  normalizeSubjectKey,
  type NoteSubjectKind,
  type TeamNote,
} from '@/domain/teamNotes'

/** Airport code the way notes file it: ICAO when the catalogue knows the airport. */
export function airportNoteKey(code: unknown): string {
  return normalizeSubjectKey('airport', code, (c) => lookupAirport(c)?.icao)
}

/** Tail number the way notes file it: capitals, no dashes or spaces. */
export function aircraftNoteKey(tail: unknown): string {
  return normalizeSubjectKey('aircraft', tail)
}

/** The key a note is filed under, whatever kind of thing it is about. */
export function noteKeyFor(kind: NoteSubjectKind, raw: unknown): string {
  if (kind === 'airport') return airportNoteKey(raw)
  return normalizeSubjectKey(kind, raw)
}

export const tipNoteId = (tipId: string) => `tip:${tipId}`
export const tipConfirmNoteId = (tipId: string) => `tipok:${tipId}`
export const readyNoteId = (readyId: string) => `ready:${readyId}`
export const operatorCallNoteId = (callId: string) => `opcall:${callId}`
export const groundCallNoteId = (callId: string) => `gndcall:${callId}`
export const bigLiftCallNoteId = (callId: string) => `blcall:${callId}`

// ---------------------------------------------------------------------------
// Tips
// ---------------------------------------------------------------------------

/** A tip typed in the app. Filed under its airport; the operator rides inside. */
export function tipNote(tip: AddedTip): TeamNote | null {
  return entryNote({
    id: tipNoteId(tip.id),
    subjectKind: 'airport',
    subjectKey: airportNoteKey(tip.airport),
    kind: 'tip',
    entry: tip,
    body: tip.text,
    authorName: tip.saidBy,
    at: tip.at,
  })
}

/** Someone tapped "still true" on a tip. One row per tip: the latest tap. */
export function tipConfirmNote(tipId: string, at: string, by?: string): TeamNote | null {
  return entryNote({
    id: tipConfirmNoteId(tipId),
    subjectKind: 'tip',
    subjectKey: tipId,
    kind: 'tip_confirm',
    entry: { tipId, at },
    authorName: by,
    at,
  })
}

/** The tips added in the app and the "still true" taps, as the finder reads them. */
export function tipBookFromNotes(notes: Iterable<TeamNote>): TipBook {
  const added: AddedTip[] = []
  const confirmed: Record<string, string> = {}
  for (const n of notes) {
    if (n.hiddenAt) continue
    if (n.kind === 'tip') {
      const t = noteEntry<AddedTip>(n)
      if (t && typeof t.id === 'string' && typeof t.airport === 'string') added.push(t)
    } else if (n.kind === 'tip_confirm') {
      const c = noteEntry<{ tipId?: unknown; at?: unknown }>(n)
      if (c && typeof c.tipId === 'string' && typeof c.at === 'string') {
        const prev = confirmed[c.tipId]
        if (!prev || c.at > prev) confirmed[c.tipId] = c.at
      }
    }
  }
  added.sort((a, b) => String(a.at).localeCompare(String(b.at)))
  return { added, confirmed }
}

// ---------------------------------------------------------------------------
// Ready now
// ---------------------------------------------------------------------------

function readySubject(r: ReadyAircraft): [NoteSubjectKind, string] {
  const airport = airportNoteKey(r.airport)
  if (airport) return ['airport', airport]
  if (r.operatorKey) return ['operator', r.operatorKey]
  const tail = aircraftNoteKey(r.tail)
  if (tail) return ['aircraft', tail]
  return ['operator', r.operatorName || 'unknown']
}

/** An aircraft said to be ready. Filed under the airport it is ready at. */
export function readyNote(r: ReadyAircraft, by?: string): TeamNote | null {
  const [subjectKind, subjectKey] = readySubject(r)
  return entryNote({
    id: readyNoteId(r.id),
    subjectKind,
    subjectKey,
    kind: 'ready_now',
    entry: r,
    body: r.note,
    authorName: by,
    at: r.saidAt,
  })
}

/** Every ready-now line on the list, oldest first. Expiry is the caller's rule. */
export function readyFromNotes(notes: Iterable<TeamNote>): ReadyAircraft[] {
  const out: ReadyAircraft[] = []
  for (const n of notes) {
    if (n.hiddenAt || n.kind !== 'ready_now') continue
    const r = noteEntry<ReadyAircraft>(n)
    if (r && typeof r.id === 'string' && typeof r.saidAt === 'string') out.push(r)
  }
  return out.sort((a, b) => a.saidAt.localeCompare(b.saidAt))
}

// ---------------------------------------------------------------------------
// Call results
// ---------------------------------------------------------------------------

type AnyCall = { id: string; at: string; by: string; note?: string }

function callNote(
  id: string,
  subjectKind: NoteSubjectKind,
  subjectKey: string,
  call: AnyCall,
): TeamNote | null {
  return entryNote({
    id,
    subjectKind,
    subjectKey,
    kind: 'call_result',
    entry: call,
    body: call.note ?? '',
    authorName: call.by,
    at: call.at,
  })
}

export function operatorCallNote(call: CallLogEntry): TeamNote | null {
  return callNote(operatorCallNoteId(call.id), 'operator', call.operatorKey, call)
}

export function groundCallNote(call: GroundCallEntry): TeamNote | null {
  return callNote(groundCallNoteId(call.id), 'ground_carrier', call.carrierKey, call)
}

export function bigLiftCallNote(call: BigLiftCallEntry): TeamNote | null {
  return callNote(bigLiftCallNoteId(call.id), 'big_lift_carrier', call.operatorKey, call)
}

/** The call log for one kind of carrier, oldest first. */
export function callsFromNotes<T extends { id: string; at: string; result: string }>(
  notes: Iterable<TeamNote>,
  subjectKind: NoteSubjectKind,
): T[] {
  const out: T[] = []
  for (const n of notes) {
    if (n.hiddenAt || n.kind !== 'call_result' || n.subjectKind !== subjectKind) continue
    const c = noteEntry<T>(n)
    if (c && typeof c.id === 'string' && typeof c.at === 'string' && typeof c.result === 'string') out.push(c)
  }
  return out.sort((a, b) => a.at.localeCompare(b.at))
}

// ---------------------------------------------------------------------------
// What one browser saved before notes were shared
// ---------------------------------------------------------------------------

export type DeviceLegacy = {
  /** `{ added, confirmed }` as the finder used to keep it. */
  tips?: unknown
  ready?: unknown
  operatorCalls?: unknown
  groundCalls?: unknown
  bigLiftCalls?: unknown
}

function rows(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object' && !Array.isArray(r))
}

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0

/**
 * Turn one browser's old tips, ready-now lines and call results into notes.
 * Broken or half-written rows are skipped. Ids come from the records' own ids,
 * so running this twice — or on a list that is already shared — adds nothing.
 */
export function legacyDeviceNotes(legacy: DeviceLegacy): TeamNote[] {
  const out: TeamNote[] = []
  const push = (n: TeamNote | null) => {
    if (n) out.push(n)
  }

  const book = (legacy.tips && typeof legacy.tips === 'object' ? legacy.tips : {}) as {
    added?: unknown
    confirmed?: unknown
  }
  for (const t of rows(book.added)) {
    if (str(t.id) && str(t.airport) && str(t.at)) push(tipNote(t as unknown as AddedTip))
  }
  if (book.confirmed && typeof book.confirmed === 'object' && !Array.isArray(book.confirmed)) {
    for (const [tipId, at] of Object.entries(book.confirmed as Record<string, unknown>)) {
      if (tipId && str(at)) push(tipConfirmNote(tipId, at))
    }
  }
  for (const r of rows(legacy.ready)) {
    if (str(r.id) && str(r.saidAt)) push(readyNote(r as unknown as ReadyAircraft))
  }
  for (const c of rows(legacy.operatorCalls)) {
    if (str(c.id) && str(c.operatorKey) && str(c.at) && str(c.result)) {
      push(operatorCallNote(c as unknown as CallLogEntry))
    }
  }
  for (const c of rows(legacy.groundCalls)) {
    if (str(c.id) && str(c.carrierKey) && str(c.at) && str(c.result)) {
      push(groundCallNote(c as unknown as GroundCallEntry))
    }
  }
  for (const c of rows(legacy.bigLiftCalls)) {
    if (str(c.id) && str(c.operatorKey) && str(c.at) && str(c.result)) {
      push(bigLiftCallNote(c as unknown as BigLiftCallEntry))
    }
  }
  return out
}
