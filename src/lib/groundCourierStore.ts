/**
 * Ground vendor directory (couriers / hotshots / trucking) — in-memory +
 * localStorage until a DB table lands. Flag-don't-exclude: incomplete rows
 * stay listed and are flagged.
 *
 * Rows saved by the first version (`name, phone, email, service_areas,
 * notes, active`) are migrated forward on load — every old field is kept and
 * the new ones (vehicles, home base, radius, rates, insurance, status, last
 * call) start empty. The storage key is unchanged and nothing is rewritten
 * until the next save.
 */

import { lookupAirport, searchAirports } from '@/domain/airports'
import {
  isoDateOrNull,
  migrateGroundVendor,
  normalizeGroundVehicle,
  positiveOrNull,
  type GroundVehicle,
  type GroundVendor,
  type GroundVendorStatus,
} from '@/domain/groundVendors'

export type GroundCourier = GroundVendor
export type { GroundVehicle, GroundVendorStatus }

export type GroundCourierInput = Partial<
  Omit<GroundCourier, 'id' | 'created_at' | 'updated_at'>
> & { id?: string; name: string }

export type GroundHomeBase = {
  home_icao: string
  home_city: string
  home_lat: number
  home_lon: number
  /** 'airport' = exact field · 'city' = placed at that city's airport. */
  via: 'airport' | 'city'
}

const KEY = 'onfly.groundCouriers.v1'
const listeners = new Set<() => void>()
let rows: GroundCourier[] = load()
let snapshot: GroundCourier[] = sorted(rows)

function sorted(list: GroundCourier[]): GroundCourier[] {
  return [...list].sort((a, b) => a.name.localeCompare(b.name))
}

function makeId(): string {
  return crypto.randomUUID()
}

/** Parse stored JSON (any version) into current vendor rows. */
export function parseStoredGroundCouriers(raw: string | null): GroundCourier[] {
  if (!raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const nowIso = new Date().toISOString()
  const out: GroundCourier[] = []
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue
    const row =
      migrateGroundVendor(item, { makeId, nowIso }) ??
      // Never drop a stored contact just because its name is blank.
      migrateGroundVendor(
        { ...(item as object), name: '(unnamed vendor)' },
        { makeId, nowIso },
      )
    if (row) out.push(row)
  }
  return out
}

function load(): GroundCourier[] {
  try {
    if (typeof localStorage === 'undefined') return []
    return parseStoredGroundCouriers(localStorage.getItem(KEY))
  } catch {
    return []
  }
}

function persist() {
  snapshot = sorted(rows)
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(KEY, JSON.stringify(rows))
    }
  } catch {
    /* ignore */
  }
  for (const l of listeners) l()
}

export function subscribeGroundCouriers(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function listGroundCouriers(): GroundCourier[] {
  return snapshot
}

export function getGroundCourier(id: string): GroundCourier | undefined {
  return rows.find((r) => r.id === id)
}

/**
 * Home base → lat/lon from the bundled airports catalogue. Accepts an
 * airport code (ICAO / IATA / bare US 3-letter) or a city ("Akron, OH").
 */
export function resolveGroundHomeBase(text: string): GroundHomeBase | null {
  const q = String(text ?? '').trim()
  if (!q) return null
  if (/^[A-Za-z0-9]{3,4}$/.test(q)) {
    const ap = lookupAirport(q)
    if (ap) {
      return {
        home_icao: ap.icao,
        home_city: ap.state ? `${ap.city}, ${ap.state}` : ap.city,
        home_lat: ap.lat,
        home_lon: ap.lon,
        via: 'airport',
      }
    }
  }
  const [cityPart, statePart] = q.split(',').map((s) => s.trim().toLowerCase())
  if (!cityPart || cityPart.length < 3) return null
  const hit = searchAirports(q, 12).find(
    (a) =>
      a.city.toLowerCase() === cityPart &&
      (!statePart || a.state.toLowerCase() === statePart),
  )
  if (!hit) return null
  return {
    home_icao: '',
    home_city: hit.state ? `${hit.city}, ${hit.state}` : hit.city,
    home_lat: hit.lat,
    home_lon: hit.lon,
    via: 'city',
  }
}

type HomeFields = Pick<
  GroundCourier,
  'home_icao' | 'home_city' | 'home_lat' | 'home_lon'
>

function homeFrom(input: GroundCourierInput, current: HomeFields): HomeFields {
  const touched =
    input.home_icao !== undefined ||
    input.home_city !== undefined ||
    input.home_lat !== undefined ||
    input.home_lon !== undefined
  if (!touched) {
    // Only the four home fields — `current` is the whole stored row.
    return {
      home_icao: current.home_icao,
      home_city: current.home_city,
      home_lat: current.home_lat,
      home_lon: current.home_lon,
    }
  }

  const icao = (input.home_icao ?? current.home_icao).trim().toUpperCase()
  const city = (input.home_city ?? current.home_city).trim()
  // Caller already resolved coordinates (panel preview) — trust them.
  if (
    typeof input.home_lat === 'number' &&
    typeof input.home_lon === 'number' &&
    Number.isFinite(input.home_lat) &&
    Number.isFinite(input.home_lon)
  ) {
    return {
      home_icao: icao,
      home_city: city,
      home_lat: input.home_lat,
      home_lon: input.home_lon,
    }
  }
  const base = resolveGroundHomeBase(icao) ?? resolveGroundHomeBase(city)
  if (!base) {
    // Unknown place — keep what was typed, flag as "home base unknown".
    return { home_icao: icao, home_city: city, home_lat: null, home_lon: null }
  }
  return {
    home_icao: base.via === 'airport' ? base.home_icao : '',
    home_city: city || base.home_city,
    home_lat: base.home_lat,
    home_lon: base.home_lon,
  }
}

function vehiclesFrom(input: unknown): GroundVehicle[] {
  if (!Array.isArray(input)) return []
  return input
    .map((v) => normalizeGroundVehicle(v, makeId))
    .filter((v): v is GroundVehicle => v != null)
}

const STATUSES: GroundVendorStatus[] = ['approved', 'want', 'declined', 'new']

export function upsertGroundCourier(input: GroundCourierInput): GroundCourier {
  const now = new Date().toISOString()
  const name = input.name.trim()
  if (!name) throw new Error('Courier name required')
  const existing = input.id ? rows.find((r) => r.id === input.id) : undefined
  const base: GroundCourier =
    existing ??
    migrateGroundVendor({ name }, { makeId, nowIso: now })!

  const note =
    input.last_call_note !== undefined
      ? input.last_call_note.trim()
      : base.last_call_note
  const next: GroundCourier = {
    ...base,
    name,
    phone: (input.phone ?? base.phone).trim(),
    email: (input.email ?? base.email).trim(),
    service_areas: (input.service_areas ?? base.service_areas).trim(),
    notes: (input.notes ?? base.notes).trim(),
    active: input.active ?? base.active,
    vehicles:
      input.vehicles !== undefined ? vehiclesFrom(input.vehicles) : base.vehicles,
    ...homeFrom(input, base),
    service_radius_mi:
      input.service_radius_mi !== undefined
        ? positiveOrNull(input.service_radius_mi)
        : base.service_radius_mi,
    is_24_7: input.is_24_7 ?? base.is_24_7,
    rate_per_mile:
      input.rate_per_mile !== undefined
        ? positiveOrNull(input.rate_per_mile)
        : base.rate_per_mile,
    rate_minimum:
      input.rate_minimum !== undefined
        ? positiveOrNull(input.rate_minimum)
        : base.rate_minimum,
    insurance_expiry:
      input.insurance_expiry !== undefined
        ? isoDateOrNull(input.insurance_expiry)
        : base.insurance_expiry,
    status:
      input.status && STATUSES.includes(input.status)
        ? input.status
        : base.status,
    last_call_note: note,
    last_call_at:
      input.last_call_at !== undefined
        ? input.last_call_at
        : note !== base.last_call_note
          ? note
            ? now
            : null
          : base.last_call_at,
    updated_at: now,
  }

  if (existing) {
    rows = rows.map((r) => (r.id === existing.id ? next : r))
  } else {
    rows = [next, ...rows]
  }
  persist()
  return next
}

export function removeGroundCourier(id: string): void {
  rows = rows.filter((r) => r.id !== id)
  persist()
}

export function __resetGroundCouriersForTests(): void {
  rows = []
  persist()
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(KEY)
  } catch {
    /* ignore */
  }
}
