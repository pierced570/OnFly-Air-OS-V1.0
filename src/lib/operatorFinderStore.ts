/**
 * Operator finder store — the directory pack, OnFly's own fields, and the call
 * log behind the "Who to call" screen.
 *
 * Reference data ships in the bundle (`operator_directory.json`). What OnFly
 * knows about an operator — status, notes, phone, a relabel — is layered over
 * it: the starting list, then the team's shared marks, then what this device
 * changed and has not sent yet (`operatorMarksStore`). Those are keyed apart
 * from the directory, so a directory refresh never touches them. Internal
 * only: nothing here is sent to an operator or shown to a client.
 */

import packJson from '@/fixtures/operator_directory.json'
import seedJson from '@/fixtures/operator_owner_seed.json'
import { lookupAirport } from '@/domain/airports'
import {
  buildFinderIndex,
  type DirectoryPack,
  type FinderIndex,
  type OwnerFields,
  type OwnerSeed,
} from '@/domain/operatorDirectory'
import {
  buildCallListInfo,
  buildLaneHistory,
  buildMapDots,
  buildPriceHistory,
  summarizeCalls,
  type AirportLookup,
  type CallListInfo,
  type CallLogEntry,
  type CallResult,
  type CallSummary,
  type LaneHistory,
  type LedgerRow,
  type MapDot,
  type PriceSummary,
} from '@/domain/operatorFinder'
import { changedOwnerFields, layerOwnerFields, trimOwnerSeed } from '@/domain/operatorMarks'
import { callsFromNotes, operatorCallNote, operatorCallNoteId } from '@/domain/teamNoteEntries'
import { listBasePriorityLists, subscribeBasePriority } from '@/lib/basePriorityStore'
import { listFinancials, subscribeFinancials } from '@/lib/financialsStore'
import {
  __resetOperatorMarksForTests,
  onOperatorMarksChange,
  operatorMarkLayers,
  saveOperatorEdit,
  setOperatorEditTrim,
  subscribeOperatorMarks,
} from '@/lib/operatorMarksStore'
import { getSession } from '@/lib/staffStore'
import {
  __dropTeamNotesForTests,
  allTeamNotes,
  hideNote,
  onTeamNotesChange,
  saveTeamNote,
  startTeamNotesSync,
} from '@/lib/teamNotesStore'

const listeners = new Set<() => void>()

let pack = packJson as unknown as DirectoryPack
let seed = seedJson as OwnerSeed
/** The call log lives on the team notes list, so every dispatcher sees the same calls. */
let calls: CallLogEntry[] = callsFromNotes<CallLogEntry>(allTeamNotes(), 'operator')

let version = 0
let indexCache: FinderIndex | null = null
let callSummaryCache: Map<string, CallSummary> | null = null
let priceCache: { index: FinderIndex; ledger: unknown; value: Map<string, PriceSummary> } | null = null
const callListCache = new Map<string, { index: FinderIndex; lists: unknown; value: Map<string, CallListInfo> }>()
const dotsCache = new Map<string, { index: FinderIndex; value: MapDot[] }>()

function emit(): void {
  version++
  for (const l of listeners) l()
}

// A call logged here or by another dispatcher lands on the team list first.
onTeamNotesChange(({ kinds, subjects }) => {
  if (!kinds.has('call_result') || !subjects.has('operator')) return
  calls = callsFromNotes<CallLogEntry>(allTeamNotes(), 'operator')
  callSummaryCache = null
  emit()
})

// A mark changed here or by another dispatcher: the cards are built again.
onOperatorMarksChange(() => {
  indexCache = null
  version++
})

// The first time this device joins the team list, its old saved forms are cut
// down to what they changed from the starting list (see `trimOwnerSeed`).
setOperatorEditTrim((raw) => trimOwnerSeed(raw, buildFinderIndex(pack, seed, {}).byKey))

export function subscribeOperatorFinder(fn: () => void): () => void {
  listeners.add(fn)
  startTeamNotesSync()
  // Call lists and the ledger feed the ranking too — count their changes.
  const external = () => {
    version++
    fn()
  }
  const offLists = subscribeBasePriority(external)
  const offLedger = subscribeFinancials(external)
  // Marks, and the line that says whether they are shared.
  const offMarks = subscribeOperatorMarks(external)
  return () => {
    listeners.delete(fn)
    offLists()
    offLedger()
    offMarks()
  }
}

/** Changes whenever owner fields or the call log change. */
export function operatorFinderVersion(): number {
  return version
}

export function getFinderIndex(): FinderIndex {
  if (!indexCache) {
    // Starting list, then the team's marks, then this device's unsent changes.
    const marks = operatorMarkLayers()
    indexCache = buildFinderIndex(pack, layerOwnerFields(seed, marks.shared), marks.edits)
  }
  return indexCache
}

export const airportLookup: AirportLookup = (code) => {
  const a = lookupAirport(code)
  return a ? { lat: a.lat, lon: a.lon } : null
}

// ---------------------------------------------------------------------------
// Owner fields
// ---------------------------------------------------------------------------

/**
 * Save OnFly's own fields for one operator. `undefined` leaves a field alone,
 * and so does a value that is already what the card shows: only what really
 * changed is kept and sent, so saving a form cannot undo what another
 * dispatcher did to a field this person never touched.
 */
export function updateOperatorOwner(key: string, patch: OwnerFields): void {
  const shown = getFinderIndex().byKey.get(key) ?? null
  // The marks store tells every screen; nothing more to announce here.
  saveOperatorEdit(key, changedOwnerFields(patch, shown))
}

/** What this device changed and has not sent to the team yet. */
export function operatorOwnerEdits(): OwnerSeed {
  return operatorMarkLayers().edits
}

// ---------------------------------------------------------------------------
// Call log
// ---------------------------------------------------------------------------

export function listOperatorCalls(operatorKey?: string): CallLogEntry[] {
  const rows = operatorKey ? calls.filter((c) => c.operatorKey === operatorKey) : calls
  return [...rows].sort((a, b) => b.at.localeCompare(a.at))
}

export function getCallSummaries(): Map<string, CallSummary> {
  if (!callSummaryCache) callSummaryCache = summarizeCalls(calls)
  return callSummaryCache
}

export type LogCallInput = {
  operatorKey: string
  result: CallResult
  price?: number | null
  note?: string
  pickup?: string
  dropoff?: string
  people?: number
}

/** Record the outcome of one call. Returns the saved entry. */
export function logOperatorCall(input: LogCallInput): CallLogEntry {
  const who = getSession()
  const entry: CallLogEntry = {
    id:
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `call-${Date.now()}-${Math.round(Math.random() * 1e6)}`,
    operatorKey: input.operatorKey,
    at: new Date().toISOString(),
    by: who?.name ?? 'Dispatch',
    result: input.result,
    ...(input.price != null && Number.isFinite(input.price) ? { price: input.price } : {}),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    ...(input.pickup ? { pickup: input.pickup } : {}),
    ...(input.dropoff ? { dropoff: input.dropoff } : {}),
    ...(input.people != null ? { people: input.people } : {}),
  }
  const note = operatorCallNote(entry)
  if (note) saveTeamNote(note)
  return entry
}

/** Change the price or note on a call that was already logged. */
export function updateOperatorCall(
  id: string,
  patch: { price?: number | null; note?: string },
): void {
  const current = calls.find((c) => c.id === id)
  if (!current) return
  const next: CallLogEntry = { ...current }
  if (patch.price !== undefined) {
    if (patch.price == null || !Number.isFinite(patch.price)) delete next.price
    else next.price = patch.price
  }
  if (patch.note !== undefined) {
    if (patch.note.trim()) next.note = patch.note.trim()
    else delete next.note
  }
  const note = operatorCallNote(next)
  if (note) saveTeamNote(note)
}

/** Take a call logged by mistake off the log. It is kept on file, marked hidden. */
export function removeOperatorCall(id: string): void {
  hideNote(operatorCallNoteId(id))
}

// ---------------------------------------------------------------------------
// Joined context for ranking
// ---------------------------------------------------------------------------

/** One ledger row per aircraft vendor, so shared trips price each operator. */
function ledgerRows(): LedgerRow[] {
  const out: LedgerRow[] = []
  for (const r of listFinancials()) {
    const lines = (r.vendor_lines ?? []).filter((l) => l.kind === 'aircraft' && l.vendor_name)
    if (lines.length) {
      for (const l of lines) {
        out.push({
          vendor_name: l.vendor_name,
          vendor_amount: l.amount,
          date_of_flight: r.date_of_flight,
          route_text: r.route_text,
          aircraft_type: l.aircraft_type ?? r.aircraft_type,
        })
      }
    } else {
      out.push({
        vendor_name: r.vendor_name,
        vendor_amount: r.vendor_amount,
        date_of_flight: r.date_of_flight,
        route_text: r.route_text,
        aircraft_type: r.aircraft_type,
      })
    }
  }
  return out
}

/** What OnFly has paid each operator, from the financial ledger. */
export function getPriceHistory(): Map<string, PriceSummary> {
  const index = getFinderIndex()
  const ledger = listFinancials()
  if (priceCache && priceCache.index === index && priceCache.ledger === ledger) {
    return priceCache.value
  }
  const value = buildPriceHistory(index, ledgerRows(), airportLookup)
  priceCache = { index, ledger, value }
  return value
}

/** What this lane cost before (pickup → drop-off, or every trip out of the pickup). */
export function getLaneHistory(pickup: string | null, dropoff?: string | null): LaneHistory | null {
  if (!pickup) return null
  return buildLaneHistory(getFinderIndex(), ledgerRows(), pickup, dropoff)
}

/** OnFly's per-airport call lists joined to the directory. */
export function getCallListInfo(pickupCode: string | null): Map<string, CallListInfo> {
  const index = getFinderIndex()
  const lists = listBasePriorityLists()
  const cacheKey = (pickupCode ?? '').toUpperCase()
  const hit = callListCache.get(cacheKey)
  if (hit && hit.index === index && hit.lists === lists) return hit.value
  const value = buildCallListInfo(index, lists, pickupCode)
  if (callListCache.size > 24) callListCache.clear()
  callListCache.set(cacheKey, { index, lists, value })
  return value
}

export function getMapDots(showHidden: boolean): MapDot[] {
  const index = getFinderIndex()
  const cacheKey = showHidden ? 'all' : 'default'
  const hit = dotsCache.get(cacheKey)
  if (hit && hit.index === index) return hit.value
  const value = buildMapDots(index, { showHidden })
  dotsCache.set(cacheKey, { index, value })
  return value
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

export function __resetOperatorFinderForTests(opts?: {
  pack?: DirectoryPack
  seed?: OwnerSeed
}): void {
  pack = opts?.pack ?? (packJson as unknown as DirectoryPack)
  seed = opts?.seed ?? (seedJson as OwnerSeed)
  __resetOperatorMarksForTests()
  calls = []
  indexCache = null
  callSummaryCache = null
  priceCache = null
  callListCache.clear()
  dotsCache.clear()
  __dropTeamNotesForTests((n) => n.kind === 'call_result' && n.subjectKind === 'operator')
  emit()
}
