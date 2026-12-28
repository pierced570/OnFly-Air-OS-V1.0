/**
 * Big lift store — the carrier pack, what staff add on top of it, the call
 * log, and the load being worked.
 *
 * The pack ships in the bundle (`big_lift.json`) and is only ever loaded by
 * the staff Big lift tab. Everything a person adds — a call result with its
 * price and note, "phone confirmed", a phone they typed in, the load on the
 * form — is kept in this browser's storage, keyed by carrier, so rebuilding
 * the pack never touches it. Same arrangement as the aircraft finder's call
 * log: this browser only, not synced.
 *
 * Internal only: prices here are never shown or sent to another operator, and
 * nothing here calls, texts or emails anyone.
 */

import {
  applyBigLiftOverlay,
  BIG_LIFT_CARRIERS,
  EMPTY_LOAD,
  EMPTY_PIECE,
  heavyCargoNotInBigLift,
  MAX_PIECES,
  type BigLiftCallEntry,
  type BigLiftCard,
  type BigLiftCarrier,
  type BigLiftLoadDraft,
  type BigLiftOverlay,
  type BigLiftPieceDraft,
} from '@/domain/bigLift'
import { summarizeCalls, type CallResult, type CallSummary } from '@/domain/operatorFinder'
import { bigLiftCallNote, bigLiftCallNoteId, callsFromNotes } from '@/domain/teamNoteEntries'
import { listBasePriorityLists, subscribeBasePriority } from '@/lib/basePriorityStore'
import { getSession } from '@/lib/staffStore'
import {
  __dropTeamNotesForTests,
  allTeamNotes,
  hideNote,
  onTeamNotesChange,
  saveTeamNote,
  startTeamNotesSync,
} from '@/lib/teamNotesStore'

const OWNER_KEY = 'onfly.bigLiftOwner.v1'
const LOAD_KEY = 'onfly.bigLiftLoad.v1'

const listeners = new Set<() => void>()

function readJson<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage === 'undefined') return fallback
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* storage full or blocked — the in-memory copy still works this session */
  }
}

function cleanLoad(raw: unknown): BigLiftLoadDraft {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_LOAD, pieces: [{ ...EMPTY_PIECE }] }
  const r = raw as Partial<BigLiftLoadDraft>
  const text = (v: unknown) => (typeof v === 'string' ? v : '')
  const pieces: BigLiftPieceDraft[] = (Array.isArray(r.pieces) ? r.pieces : [])
    .slice(0, MAX_PIECES)
    .map((p) => ({
      length: text(p?.length),
      width: text(p?.width),
      height: text(p?.height),
      weight: text(p?.weight),
      canTip: p?.canTip === true,
    }))
  return {
    pieces: pieces.length > 0 ? pieces : [{ ...EMPTY_PIECE }],
    pickup: text(r.pickup).toUpperCase(),
    dropoff: text(r.dropoff).toUpperCase(),
    readyUtc: text(r.readyUtc),
  }
}

let carriers: readonly BigLiftCarrier[] = BIG_LIFT_CARRIERS
let overlay: BigLiftOverlay = readJson<BigLiftOverlay>(OWNER_KEY, {})
if (!overlay || typeof overlay !== 'object' || Array.isArray(overlay)) overlay = {}
/** The call log lives on the team notes list, so every dispatcher sees the same calls. */
let calls: BigLiftCallEntry[] = callsFromNotes<BigLiftCallEntry>(allTeamNotes(), 'big_lift_carrier')
let load: BigLiftLoadDraft = cleanLoad(readJson<unknown>(LOAD_KEY, null))

let version = 0
let cardsCache: BigLiftCard[] | null = null
let summaryCache: Map<string, CallSummary> | null = null

function emit(): void {
  version++
  for (const l of listeners) l()
}

// A call logged here or by another dispatcher lands on the team list first.
onTeamNotesChange(({ kinds, subjects }) => {
  if (!kinds.has('call_result') || !subjects.has('big_lift_carrier')) return
  calls = callsFromNotes<BigLiftCallEntry>(allTeamNotes(), 'big_lift_carrier')
  summaryCache = null
  emit()
})

export function subscribeBigLift(fn: () => void): () => void {
  listeners.add(fn)
  startTeamNotesSync()
  // The team's heavy cargo list feeds this tab too.
  const offLists = subscribeBasePriority(() => {
    cardsCache = null
    version++
    fn()
  })
  return () => {
    listeners.delete(fn)
    offLists()
  }
}

/** Changes whenever staff fields, the call log or the load change. */
export function bigLiftVersion(): number {
  return version
}

const who = () => getSession()?.name ?? 'Dispatch'

// ---------------------------------------------------------------------------
// Carriers
// ---------------------------------------------------------------------------

/**
 * The pack, plus anyone on the team's heavy cargo list the pack does not hold,
 * with staff's own fields laid over it.
 */
export function getBigLiftCards(): BigLiftCard[] {
  if (!cardsCache) {
    const extra = heavyCargoNotInBigLift(listBasePriorityLists(), carriers)
    cardsCache = applyBigLiftOverlay([...carriers, ...extra], overlay)
  }
  return cardsCache
}

function setOwner(key: string, next: BigLiftOverlay[string]): void {
  overlay = { ...overlay, [key]: next }
  writeJson(OWNER_KEY, overlay)
  cardsCache = null
  emit()
}

/** A person reached someone on this number. Records who and when. */
export function confirmBigLiftPhone(key: string, digits: string): void {
  if (!digits) return
  const own = overlay[key] ?? {}
  setOwner(key, {
    ...own,
    confirmed: { ...own.confirmed, [digits]: { by: who(), at: new Date().toISOString() } },
  })
}

/** Take a confirmation back (marked by mistake). */
export function unconfirmBigLiftPhone(key: string, digits: string): void {
  const own = overlay[key]
  if (!own?.confirmed?.[digits]) return
  const confirmed = { ...own.confirmed }
  delete confirmed[digits]
  setOwner(key, { ...own, confirmed })
}

/** Save a phone a person typed in for a carrier. Blank removes it. */
export function setBigLiftPhone(key: string, phone: string): void {
  const own = { ...overlay[key] }
  if (phone.trim()) own.phone = phone.trim()
  else delete own.phone
  setOwner(key, own)
}

// ---------------------------------------------------------------------------
// Call log
// ---------------------------------------------------------------------------

export function listBigLiftCalls(key?: string): BigLiftCallEntry[] {
  const rows = key ? calls.filter((c) => c.operatorKey === key) : calls
  return [...rows].sort((a, b) => b.at.localeCompare(a.at))
}

export function getBigLiftCallSummaries(): Map<string, CallSummary> {
  if (!summaryCache) summaryCache = summarizeCalls(calls)
  return summaryCache
}

export type LogBigLiftCallInput = {
  key: string
  result: CallResult
  price?: number | null
  note?: string
  pickup?: string
  dropoff?: string
  /** The load it was about, e.g. "3 pieces, 12,400 lb, longest 312 in". */
  load?: string
}

/** Record the outcome of one call or reply. Returns the saved entry. */
export function logBigLiftCall(input: LogBigLiftCallInput): BigLiftCallEntry {
  const entry: BigLiftCallEntry = {
    id:
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `biglift-${Date.now()}-${Math.round(Math.random() * 1e6)}`,
    operatorKey: input.key,
    at: new Date().toISOString(),
    by: who(),
    result: input.result,
    ...(input.price != null && Number.isFinite(input.price) ? { price: input.price } : {}),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    ...(input.pickup ? { pickup: input.pickup } : {}),
    ...(input.dropoff ? { dropoff: input.dropoff } : {}),
    ...(input.load ? { load: input.load } : {}),
  }
  const note = bigLiftCallNote(entry)
  if (note) saveTeamNote(note)
  return entry
}

/** Change the price or note on an entry that was already logged. */
export function updateBigLiftCall(id: string, patch: { price?: number | null; note?: string }): void {
  const current = calls.find((c) => c.id === id)
  if (!current) return
  const row: BigLiftCallEntry = { ...current }
  if (patch.price !== undefined) {
    if (patch.price == null || !Number.isFinite(patch.price)) delete row.price
    else row.price = patch.price
  }
  if (patch.note !== undefined) {
    if (patch.note.trim()) row.note = patch.note.trim()
    else delete row.note
  }
  const note = bigLiftCallNote(row)
  if (note) saveTeamNote(note)
}

/** Take an entry logged by mistake off the log. It is kept on file, marked hidden. */
export function removeBigLiftCall(id: string): void {
  hideNote(bigLiftCallNoteId(id))
}

// ---------------------------------------------------------------------------
// The load on the form
// ---------------------------------------------------------------------------

export function getBigLiftLoad(): BigLiftLoadDraft {
  return load
}

export function setBigLiftLoad(next: BigLiftLoadDraft): void {
  load = cleanLoad(next)
  writeJson(LOAD_KEY, load)
  emit()
}

export function clearBigLiftLoad(): void {
  setBigLiftLoad({ ...EMPTY_LOAD, pieces: [{ ...EMPTY_PIECE }] })
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

/** Swap the pack as a rebuild would, leaving everything staff added in place. */
export function __setBigLiftPackForTests(next: readonly BigLiftCarrier[]): void {
  carriers = next
  cardsCache = null
  emit()
}

export function __resetBigLiftForTests(): void {
  carriers = BIG_LIFT_CARRIERS
  overlay = {}
  calls = []
  __dropTeamNotesForTests((n) => n.kind === 'call_result' && n.subjectKind === 'big_lift_carrier')
  load = cleanLoad(null)
  cardsCache = null
  summaryCache = null
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(OWNER_KEY)
      localStorage.removeItem(LOAD_KEY)
    }
  } catch {
    /* ignore */
  }
  emit()
}
