/**
 * Finder intel store — tips, repeated routes, the ready-now list, and live
 * sightings handed in by whoever fetches them.
 *
 * The tips and routes packs ship in the bundle beside the operator directory.
 * What a dispatcher adds — a tip, a "still true", a ready-now aircraft — is
 * kept in this browser's storage, the same way the finder's call log is, so a
 * refresh of the packs never touches it. A tip is never deleted.
 *
 * Internal only: this module is loaded by staff screens alone. Nothing here
 * is sent to an operator or a client, and nothing here contacts anyone.
 */

import routesJson from '@/fixtures/operator_routes.json'
import tipsJson from '@/fixtures/operator_tips.json'
import { lookupAirport, searchAirports, type AirportInfo } from '@/domain/airports'
import { makePlaceLookup, type CatalogLookup, type Place, type PlaceLookup } from '@/domain/finderPlaces'
import type { FinderIndex } from '@/domain/operatorDirectory'
import type { RankLiveHint } from '@/domain/operatorFinder'
import type { RoutePack, TipPack } from '@/domain/operatorIntelPack'
import { decodeRoutes, groupRoutesByOperator, type OperatorRoute } from '@/domain/operatorRoutes'
import {
  buildTips,
  type AddedTip,
  type OperatorTip,
  type PlaceSearch,
  type TipBook,
} from '@/domain/operatorTips'
import { liveReady, type ReadyAircraft } from '@/domain/readyNow'
import {
  readyFromNotes,
  readyNote,
  readyNoteId,
  tipBookFromNotes,
  tipConfirmNote,
  tipNote,
} from '@/domain/teamNoteEntries'
import type { TeamNote } from '@/domain/teamNotes'
import { getFinderIndex } from '@/lib/operatorFinderStore'
import { getSession } from '@/lib/staffStore'
import {
  __dropTeamNotesForTests,
  allTeamNotes,
  hideNote,
  onTeamNotesChange,
  saveTeamNote,
  saveTeamNotes,
  startTeamNotesSync,
} from '@/lib/teamNotesStore'

const listeners = new Set<() => void>()

let tipPack = tipsJson as unknown as TipPack
let routePack = routesJson as unknown as RoutePack
// Added tips, "still true" taps and ready-now lines live on the team notes
// list, so every dispatcher sees the same ones.
let book: TipBook = tipBookFromNotes(allTeamNotes())
let ready: ReadyAircraft[] = readyFromNotes(allTeamNotes())

let version = 0
let tipsCache: { index: FinderIndex; value: OperatorTip[] } | null = null
let routesCache: { index: FinderIndex; all: OperatorRoute[]; byOperator: Map<string, OperatorRoute[]> } | null = null
let placesCache: { index: FinderIndex; value: PlaceLookup } | null = null

function emit(): void {
  version++
  for (const l of listeners) l()
}

// A tip or a ready-now line saved here or by another dispatcher lands on the
// team list first.
onTeamNotesChange(({ kinds }) => {
  const tips = kinds.has('tip') || kinds.has('tip_confirm')
  const readyNow = kinds.has('ready_now')
  if (!tips && !readyNow) return
  if (tips) {
    book = tipBookFromNotes(allTeamNotes())
    tipsCache = null
  }
  if (readyNow) ready = readyFromNotes(allTeamNotes())
  emit()
})

export function subscribeFinderIntel(fn: () => void): () => void {
  listeners.add(fn)
  startTeamNotesSync()
  return () => {
    listeners.delete(fn)
  }
}

/** Changes whenever a tip or a ready-now line changes. */
export function finderIntelVersion(): number {
  return version
}

// ---------------------------------------------------------------------------
// Places
// ---------------------------------------------------------------------------

const toCatalog = (a: AirportInfo) => ({
  icao: a.icao,
  iata: a.iata,
  name: a.name,
  city: a.city,
  state: a.state,
  lat: a.lat,
  lon: a.lon,
})

const catalogLookup: CatalogLookup = (code) => {
  const a = lookupAirport(code)
  return a ? toCatalog(a) : null
}

/** Airport code → place: tracked spots first, then the airport catalog. */
export function getPlaceLookup(): PlaceLookup {
  const index = getFinderIndex()
  if (placesCache?.index !== index) placesCache = { index, value: makePlaceLookup(index, catalogLookup) }
  return placesCache.value
}

/** Towns by name, for "Add a tip". Only an exact town is taken. */
export const placeSearch: PlaceSearch = (text) => {
  const lookup = getPlaceLookup()
  const q = text.trim().toLowerCase()
  const out: Place[] = []
  for (const a of searchAirports(q, 12)) {
    if (a.city.toLowerCase() !== q) continue
    const p = lookup(a.icao)
    if (p && !out.some((x) => x.code === p.code)) out.push(p)
  }
  return out
}

/** IANA zone of a place, to read "0600L" in an availability email. */
export function zoneOfPlace(place: Place): string | null {
  const a = lookupAirport(place.icao || place.code)
  return a?.tz || null
}

// ---------------------------------------------------------------------------
// Tips
// ---------------------------------------------------------------------------

/** Every tip on file: the pack, plus the ones added here, with confirmations applied. */
export function getTips(): OperatorTip[] {
  const index = getFinderIndex()
  if (tipsCache?.index !== index) tipsCache = { index, value: buildTips(tipPack, book, index) }
  return tipsCache.value
}

/** Save a tip someone typed. The caller has already shown what was understood. */
export function addTip(tip: AddedTip): void {
  const note = tipNote(tip)
  if (note) saveTeamNote(note)
}

/** "Still true" — sets the tip's last-confirmed time to now. */
export function confirmTip(id: string, at: string = new Date().toISOString()): void {
  const note = tipConfirmNote(id, at, currentStaffName())
  if (note) saveTeamNote(note)
}

/** Name to put on a tip or a ready-now line. */
export function currentStaffName(): string {
  return getSession()?.name ?? 'Dispatch'
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

function routes() {
  const index = getFinderIndex()
  if (routesCache?.index !== index) {
    const all = decodeRoutes(routePack, index.tracking?.from)
    routesCache = { index, all, byOperator: groupRoutesByOperator(all) }
  }
  return routesCache
}

export function getRoutes(): OperatorRoute[] {
  return routes().all
}

export function getRoutesByOperator(): Map<string, OperatorRoute[]> {
  return routes().byOperator
}

// ---------------------------------------------------------------------------
// Ready now
// ---------------------------------------------------------------------------

/** Everything said to be ready, live or not. Use `getReadyNow` for the live ones. */
export function listReady(): ReadyAircraft[] {
  return ready
}

/** Aircraft said to be ready in the last 24 hours, newest first. */
export function getReadyNow(nowIso: string = new Date().toISOString()): ReadyAircraft[] {
  return liveReady(ready, nowIso)
}

export function addReady(list: readonly ReadyAircraft[]): void {
  const by = currentStaffName()
  // The same line pasted again replaces the first; week-old lines drop off the device.
  saveTeamNotes(list.map((r) => readyNote(r, by)).filter((n): n is TeamNote => n != null))
}

/**
 * Take a line off the list — the plane went out, or it was entered by mistake.
 * It is kept on file, marked hidden.
 */
export function removeReady(id: string): void {
  hideNote(readyNoteId(id))
}

// ---------------------------------------------------------------------------
// Live sightings
// ---------------------------------------------------------------------------

let liveHints: ReadonlyMap<string, RankLiveHint> | null = null

/**
 * Where an operator's aircraft was last seen near the pickup, by operator key.
 * This store never fetches anything: whoever holds live positions hands the
 * hints in here and the call list picks them up. Pass null to clear.
 */
export function setLiveHints(hints: ReadonlyMap<string, RankLiveHint> | null): void {
  if (!hints?.size && !liveHints?.size) return
  liveHints = hints?.size ? hints : null
  emit()
}

export function getLiveHints(): ReadonlyMap<string, RankLiveHint> | undefined {
  return liveHints ?? undefined
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

export function __resetFinderIntelForTests(opts?: { tips?: TipPack; routes?: RoutePack }): void {
  tipPack = opts?.tips ?? (tipsJson as unknown as TipPack)
  routePack = opts?.routes ?? (routesJson as unknown as RoutePack)
  book = { added: [], confirmed: {} }
  ready = []
  liveHints = null
  tipsCache = null
  routesCache = null
  placesCache = null
  __dropTeamNotesForTests((n) => n.kind === 'tip' || n.kind === 'tip_confirm' || n.kind === 'ready_now')
  emit()
}
