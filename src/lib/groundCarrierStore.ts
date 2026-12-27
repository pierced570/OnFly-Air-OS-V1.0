/**
 * Van and courier directory store — the carrier pack, the couriers already on
 * the Ground tab, what a call filled in, and the call log, as one list.
 *
 * The pack (687 carriers) is loaded only when a staff screen asks for it.
 * Everything a dispatcher changes — a fact learned on a call, a corrected
 * phone, each call result — is kept in this browser, layered over the pack, so
 * a refresh of the file never touches it. Internal only: nothing here is sent
 * to a carrier or shown to a client, and one carrier's price is never shown to
 * another.
 */

import { lookupAirport } from '@/domain/airports'
import {
  compactGroundFacts,
  decodeGroundCarrierPack,
  formatLiability,
  mergeGroundListings,
  normalizeGroundFacts,
  summarizeGroundCalls,
  type GroundCallEntry,
  type GroundCallResult,
  type GroundCallSummary,
  type GroundCarrier,
  type GroundCarrierFacts,
  type GroundCarrierPack,
  type GroundListing,
  type GroundOrigin,
  type GroundPoint,
} from '@/domain/groundCarriers'
import type { GroundCarrierSeed } from '@/domain/groundImport'
import {
  listGroundCouriers,
  resolveGroundHomeBase,
  subscribeGroundCouriers,
  upsertGroundCourier,
  type GroundCourier,
} from '@/lib/groundCourierStore'
import { getSession } from '@/lib/staffStore'

const FACTS_KEY = 'onfly.groundCarrierFacts.v1'
const LINKS_KEY = 'onfly.groundCarrierLinks.v1'
const CALLS_KEY = 'onfly.groundCalls.v1'
/** Keep the log bounded — plenty for a call history, small enough for browser storage. */
const MAX_CALLS = 5000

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
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* ignore quota */
  }
}

function plainRecord<T>(raw: unknown): Record<string, T> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, T>) : {}
}

let carriers: GroundCarrier[] = []
let seed: GroundCarrierSeed = {}
let packState: 'idle' | 'loading' | 'ready' | 'failed' = 'idle'
let packPromise: Promise<void> | null = null
let staffFacts: Record<string, Partial<GroundCarrierFacts>> = plainRecord(readJson(FACTS_KEY, {}))
let links: Record<string, string> = plainRecord(readJson(LINKS_KEY, {}))
let calls: GroundCallEntry[] = (() => {
  const raw = readJson<unknown>(CALLS_KEY, [])
  return Array.isArray(raw) ? (raw as GroundCallEntry[]).filter((c) => c && c.id && c.carrierKey) : []
})()

let listingsCache: GroundListing[] | null = null
let callSummaryCache: Map<string, GroundCallSummary> | null = null

function emit(): void {
  listingsCache = null
  for (const l of listeners) l()
}

// A courier added, approved or removed on the Ground tab changes the one list.
subscribeGroundCouriers(() => emit())

export function subscribeGroundDirectory(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function groundCarrierPackState(): typeof packState {
  return packState
}

/** Load the carrier pack (once). Safe to call from every screen that needs it. */
export function loadGroundCarriers(): Promise<void> {
  if (packPromise) return packPromise
  packState = 'loading'
  packPromise = Promise.all([
    import('@/fixtures/ground_carriers.json'),
    import('@/fixtures/ground_carrier_seed.json'),
  ])
    .then(([packMod, seedMod]) => {
      carriers = decodeGroundCarrierPack((packMod.default ?? packMod) as unknown as GroundCarrierPack)
      seed = plainRecord((seedMod.default ?? seedMod) as unknown)
      packState = 'ready'
      emit()
    })
    .catch(() => {
      packState = 'failed'
      emit()
    })
  return packPromise
}

/** File facts first, what staff typed on top. */
function factsByKey(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of new Set([...Object.keys(seed), ...Object.keys(staffFacts)])) {
    out[key] = { ...seed[key], ...staffFacts[key] }
  }
  return out
}

/** The one list: file carriers and Ground-tab couriers, same company folded together. */
export function listGroundListings(): GroundListing[] {
  if (!listingsCache) {
    listingsCache = mergeGroundListings({
      carriers,
      vendors: listGroundCouriers(),
      facts: factsByKey(),
      links,
    })
  }
  return listingsCache
}

export function getGroundListing(key: string): GroundListing | undefined {
  return listGroundListings().find((l) => l.key === key)
}

/** Airport position for distance maths. */
export function groundAirportPoint(icao: string): GroundPoint | null {
  const ap = lookupAirport(icao)
  return ap ? { lat: ap.lat, lon: ap.lon } : null
}

/** Pickup text (airport code or "City, ST") → a point on the map, or null when it cannot be placed. */
export function resolveGroundOrigin(text: string): GroundOrigin | null {
  const base = resolveGroundHomeBase(text)
  if (!base || base.home_lat == null || base.home_lon == null) return null
  if (base.via === 'airport') {
    const ap = lookupAirport(base.home_icao)
    return {
      lat: base.home_lat,
      lon: base.home_lon,
      icao: base.home_icao,
      label: ap?.iata || base.home_icao,
    }
  }
  return { lat: base.home_lat, lon: base.home_lon, icao: '', label: base.home_city }
}

// ---------------------------------------------------------------------------
// Facts a call fills in
// ---------------------------------------------------------------------------

export function updateGroundCarrierFacts(key: string, patch: Partial<GroundCarrierFacts>): GroundCarrierFacts {
  const current = normalizeGroundFacts({ ...seed[key], ...staffFacts[key] })
  const next = normalizeGroundFacts({ ...current, ...patch })
  // Store the full answer so an explicit "Unknown" or a cleared number sticks.
  const stored: Partial<GroundCarrierFacts> = { ...compactGroundFacts(next) }
  for (const k of Object.keys(patch) as (keyof GroundCarrierFacts)[]) {
    ;(stored as Record<string, unknown>)[k] = next[k]
  }
  staffFacts = { ...staffFacts, [key]: stored }
  writeJson(FACTS_KEY, staffFacts)
  emit()
  return next
}

// ---------------------------------------------------------------------------
// Call log — who called, when, how it went
// ---------------------------------------------------------------------------

export function listGroundCalls(carrierKey?: string): GroundCallEntry[] {
  const list = carrierKey ? calls.filter((c) => c.carrierKey === carrierKey) : calls
  return [...list].sort((a, b) => b.at.localeCompare(a.at))
}

export function getGroundCallSummaries(): Map<string, GroundCallSummary> {
  if (!callSummaryCache) callSummaryCache = summarizeGroundCalls(calls)
  return callSummaryCache
}

export type LogGroundCallInput = {
  carrierKey: string
  result: GroundCallResult
  price?: number | null
  note?: string
  pickup?: string
  dropoff?: string
}

export function logGroundCall(input: LogGroundCallInput): GroundCallEntry {
  const entry: GroundCallEntry = {
    id:
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `gcall-${Date.now()}-${Math.round(Math.random() * 1e6)}`,
    carrierKey: input.carrierKey,
    at: new Date().toISOString(),
    by: getSession()?.name ?? 'Dispatch',
    result: input.result,
    ...(input.price != null && Number.isFinite(input.price) ? { price: input.price } : {}),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    ...(input.pickup ? { pickup: input.pickup } : {}),
    ...(input.dropoff ? { dropoff: input.dropoff } : {}),
  }
  calls = [...calls, entry].slice(-MAX_CALLS)
  writeJson(CALLS_KEY, calls)
  callSummaryCache = null
  emit()
  return entry
}

/** Change the price or note on a call that was already logged. */
export function updateGroundCall(id: string, patch: { price?: number | null; note?: string }): void {
  let changed = false
  calls = calls.map((c) => {
    if (c.id !== id) return c
    changed = true
    const next: GroundCallEntry = { ...c }
    if (patch.price !== undefined) {
      if (patch.price == null || !Number.isFinite(patch.price)) delete next.price
      else next.price = patch.price
    }
    if (patch.note !== undefined) {
      if (patch.note.trim()) next.note = patch.note.trim()
      else delete next.note
    }
    return next
  })
  if (!changed) return
  writeJson(CALLS_KEY, calls)
  callSummaryCache = null
  emit()
}

export function removeGroundCall(id: string): void {
  const next = calls.filter((c) => c.id !== id)
  if (next.length === calls.length) return
  calls = next
  writeJson(CALLS_KEY, calls)
  callSummaryCache = null
  emit()
}

// ---------------------------------------------------------------------------
// Lead → courier row (where approval happens)
// ---------------------------------------------------------------------------

/**
 * Put a file carrier on the Ground tab's own courier list so it can be
 * reviewed. It arrives as "new" — never approved. Approval stays a person's
 * decision on that row, after insurance has been seen.
 */
export function addCarrierToCouriers(key: string): GroundCourier | null {
  const l = getGroundListing(key)
  if (!l) return null
  if (l.vendor) return l.vendor
  const place = [l.city, l.state].filter(Boolean).join(', ')
  const created = upsertGroundCourier({
    name: l.name,
    phone: l.facts.phone || l.phone,
    email: l.email,
    home_city: place,
    ...(l.lat != null && l.lon != null ? { home_lat: l.lat, home_lon: l.lon } : {}),
    status: 'new',
    notes: [
      'Lead from the federal carrier list — not approved. See their insurance certificate before approving.',
      l.aka ? `Also known as ${l.aka}.` : '',
      [l.mc, l.dot ? `DOT ${l.dot}` : ''].filter(Boolean).join(' · '),
      l.liability != null ? `Liability on file with the federal record: ${formatLiability(l.liability)}.` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  })
  links = { ...links, [key]: created.id }
  writeJson(LINKS_KEY, links)
  emit()
  return created
}

export function __resetGroundDirectoryForTests(opts?: {
  carriers?: GroundCarrier[]
  seed?: GroundCarrierSeed
}): void {
  carriers = opts?.carriers ?? []
  seed = opts?.seed ?? {}
  packState = 'ready'
  packPromise = Promise.resolve()
  staffFacts = {}
  links = {}
  calls = []
  callSummaryCache = null
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(FACTS_KEY)
      localStorage.removeItem(LINKS_KEY)
      localStorage.removeItem(CALLS_KEY)
    }
  } catch {
    /* ignore */
  }
  emit()
}
