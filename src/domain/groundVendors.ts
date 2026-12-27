/**
 * Ground vendors (couriers / hotshots / trucking) — pure logic, no I/O.
 *
 * A vendor is more than a name and a phone: vehicles with payload and cargo
 * box, a home base, a service radius, hours, rates, insurance and a vetting
 * status. Ranking is "can do it → approved first → closest". Vendors are
 * flagged, never excluded — a declined or out-of-range vendor stays listed
 * at the bottom with the reason.
 */

import { haversineMiles } from './geo'

export type GroundVehicleKind = 'cargo_van' | 'sprinter' | 'box_truck' | 'flatbed'

export type GroundVehicle = {
  id: string
  kind: GroundVehicleKind
  payload_lbs: number | null
  /** Usable cargo space, inches. Height is null on an open flatbed deck. */
  cargo_l_in: number | null
  cargo_w_in: number | null
  cargo_h_in: number | null
  liftgate: boolean
  notes: string
}

export type GroundVendorStatus = 'approved' | 'want' | 'declined' | 'new'

export type GroundVendorFields = {
  vehicles: GroundVehicle[]
  /** ICAO of the home airport when known ('' otherwise). */
  home_icao: string
  home_city: string
  home_lat: number | null
  home_lon: number | null
  service_radius_mi: number | null
  is_24_7: boolean
  rate_per_mile: number | null
  rate_minimum: number | null
  /** YYYY-MM-DD (UTC date). */
  insurance_expiry: string | null
  status: GroundVendorStatus
  last_call_note: string
  /** UTC ISO instant of the last call note. */
  last_call_at: string | null
}

/** Legacy directory fields — unchanged since the first version. */
export type GroundVendorContact = {
  id: string
  name: string
  phone: string
  email: string
  /** Free-text service area (cities, ICAOs, regions). */
  service_areas: string
  notes: string
  active: boolean
  created_at: string
  updated_at: string
}

export type GroundVendor = GroundVendorContact & GroundVendorFields

export const GROUND_VEHICLE_KINDS: Array<{
  kind: GroundVehicleKind
  label: string
  /** Typical figures offered as a starting point — always editable. */
  typical: {
    payload_lbs: number
    cargo_l_in: number
    cargo_w_in: number
    cargo_h_in: number | null
  }
}> = [
  {
    kind: 'cargo_van',
    label: 'Cargo van',
    typical: { payload_lbs: 3000, cargo_l_in: 126, cargo_w_in: 54, cargo_h_in: 54 },
  },
  {
    kind: 'sprinter',
    label: 'Sprinter',
    typical: { payload_lbs: 3500, cargo_l_in: 168, cargo_w_in: 52, cargo_h_in: 72 },
  },
  {
    kind: 'box_truck',
    label: 'Box truck',
    typical: { payload_lbs: 10000, cargo_l_in: 312, cargo_w_in: 96, cargo_h_in: 96 },
  },
  {
    kind: 'flatbed',
    label: 'Flatbed / hotshot',
    typical: { payload_lbs: 16500, cargo_l_in: 480, cargo_w_in: 96, cargo_h_in: null },
  },
]

export const GROUND_VENDOR_STATUSES: Array<{
  status: GroundVendorStatus
  label: string
}> = [
  { status: 'approved', label: 'Approved' },
  { status: 'want', label: 'Want' },
  { status: 'new', label: 'New' },
  { status: 'declined', label: 'Declined' },
]

const KIND_SET = new Set<string>(GROUND_VEHICLE_KINDS.map((k) => k.kind))
const STATUS_SET = new Set<string>(GROUND_VENDOR_STATUSES.map((s) => s.status))
const STATUS_RANK: Record<GroundVendorStatus, number> = {
  approved: 0,
  want: 1,
  new: 2,
  declined: 3,
}

export function vehicleKindLabel(kind: GroundVehicleKind): string {
  return GROUND_VEHICLE_KINDS.find((k) => k.kind === kind)?.label ?? kind
}

export function vendorStatusLabel(status: GroundVendorStatus): string {
  return GROUND_VENDOR_STATUSES.find((s) => s.status === status)?.label ?? status
}

/** Positive finite number or null ("" / junk / 0 → null). */
export function positiveOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n =
    typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]/g, ''))
  return Number.isFinite(n) && n > 0 ? n : null
}

function coordOrNull(v: unknown, limit: number): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : null
}

/** YYYY-MM-DD or null. Accepts full ISO strings and trims them to the date. */
export function isoDateOrNull(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v.trim())
  if (!m) return null
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  if (!Number.isFinite(ms)) return null
  return new Date(ms).toISOString().slice(0, 10) === `${m[1]}-${m[2]}-${m[3]}`
    ? `${m[1]}-${m[2]}-${m[3]}`
    : null
}

export function normalizeGroundVehicle(
  raw: unknown,
  makeId: () => string,
): GroundVehicle | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (!KIND_SET.has(String(r.kind))) return null
  return {
    id: typeof r.id === 'string' && r.id ? r.id : makeId(),
    kind: r.kind as GroundVehicleKind,
    payload_lbs: positiveOrNull(r.payload_lbs),
    cargo_l_in: positiveOrNull(r.cargo_l_in),
    cargo_w_in: positiveOrNull(r.cargo_w_in),
    cargo_h_in: positiveOrNull(r.cargo_h_in),
    liftgate: r.liftgate === true,
    notes: String(r.notes ?? '').trim(),
  }
}

/**
 * Bring a stored row (any older shape) up to the current vendor shape.
 * Nothing is dropped: every legacy field is carried over as-is and the new
 * fields get neutral defaults (status "new", no vehicles, unknown base).
 */
export function migrateGroundVendor(
  raw: unknown,
  opts: { makeId: () => string; nowIso: string },
): GroundVendor | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const name = String(r.name ?? '').trim()
  if (!name) return null
  const vehicles = Array.isArray(r.vehicles)
    ? r.vehicles
        .map((v) => normalizeGroundVehicle(v, opts.makeId))
        .filter((v): v is GroundVehicle => v != null)
    : []
  const lat = coordOrNull(r.home_lat, 90)
  const lon = coordOrNull(r.home_lon, 180)
  return {
    id: typeof r.id === 'string' && r.id ? r.id : opts.makeId(),
    name,
    phone: String(r.phone ?? '').trim(),
    email: String(r.email ?? '').trim(),
    service_areas: String(r.service_areas ?? '').trim(),
    notes: String(r.notes ?? '').trim(),
    active: r.active !== false,
    created_at: typeof r.created_at === 'string' ? r.created_at : opts.nowIso,
    updated_at: typeof r.updated_at === 'string' ? r.updated_at : opts.nowIso,
    vehicles,
    home_icao: String(r.home_icao ?? '').trim().toUpperCase(),
    home_city: String(r.home_city ?? '').trim(),
    home_lat: lat != null && lon != null ? lat : null,
    home_lon: lat != null && lon != null ? lon : null,
    service_radius_mi: positiveOrNull(r.service_radius_mi),
    is_24_7: r.is_24_7 === true,
    rate_per_mile: positiveOrNull(r.rate_per_mile),
    rate_minimum: positiveOrNull(r.rate_minimum),
    insurance_expiry: isoDateOrNull(r.insurance_expiry),
    status: STATUS_SET.has(String(r.status))
      ? (r.status as GroundVendorStatus)
      : 'new',
    last_call_note: String(r.last_call_note ?? '').trim(),
    last_call_at: typeof r.last_call_at === 'string' ? r.last_call_at : null,
  }
}

export type GroundPiece = {
  weightLbs?: number | null
  /** Largest single piece, inches. */
  dims?: { l: number; w: number; h: number } | null
  needsLiftgate?: boolean
}

export type CarryVerdict = 'yes' | 'unknown' | 'no'

export type VehicleCarry = { verdict: CarryVerdict; reasons: string[] }

function fmtLbs(n: number): string {
  return `${Math.round(n).toLocaleString('en-US')} lb`
}

/**
 * Can this vehicle take the piece? Weight against payload; footprint against
 * the cargo floor (the piece may be turned 90°, never tipped); height against
 * the box — an open flatbed deck has no height limit. Missing capacity data
 * is "unknown", not "no".
 */
export function vehicleCarry(
  vehicle: GroundVehicle,
  piece: GroundPiece | null | undefined,
): VehicleCarry {
  const reasons: string[] = []
  let verdict: CarryVerdict = 'yes'
  const worse = (v: CarryVerdict) => {
    if (v === 'no' || (v === 'unknown' && verdict === 'yes')) verdict = v
  }

  const weight = positiveOrNull(piece?.weightLbs)
  if (weight != null) {
    if (vehicle.payload_lbs == null) {
      worse('unknown')
      reasons.push('payload not on file')
    } else if (weight > vehicle.payload_lbs) {
      worse('no')
      reasons.push(`${fmtLbs(weight - vehicle.payload_lbs)} over payload`)
    }
  }

  const d = piece?.dims
  const l = positiveOrNull(d?.l)
  const w = positiveOrNull(d?.w)
  const h = positiveOrNull(d?.h)
  if (l != null && w != null) {
    const L = vehicle.cargo_l_in
    const W = vehicle.cargo_w_in
    if (L == null || W == null) {
      worse('unknown')
      reasons.push('cargo floor not on file')
    } else if (!((l <= L && w <= W) || (l <= W && w <= L))) {
      worse('no')
      reasons.push(`${l}×${w} in will not fit a ${L}×${W} in floor`)
    }
  }
  if (h != null) {
    const H = vehicle.cargo_h_in
    if (H == null) {
      if (vehicle.kind !== 'flatbed') {
        worse('unknown')
        reasons.push('cargo height not on file')
      }
    } else if (h > H) {
      worse('no')
      reasons.push(`${h} in tall — box is ${H} in`)
    }
  }

  if (piece?.needsLiftgate && !vehicle.liftgate) {
    worse('no')
    reasons.push('no liftgate')
  }

  return { verdict, reasons }
}

const VERDICT_RANK: Record<CarryVerdict, number> = { yes: 0, unknown: 1, no: 2 }

/** Best vehicle of the vendor for this piece. No vehicles on file → unknown. */
export function vendorCarry(
  vendor: Pick<GroundVendorFields, 'vehicles'>,
  piece: GroundPiece | null | undefined,
): { verdict: CarryVerdict; vehicle: GroundVehicle | null; reasons: string[] } {
  if (!vendor.vehicles.length) {
    return { verdict: 'unknown', vehicle: null, reasons: ['no vehicles on file'] }
  }
  let best: { v: GroundVehicle; c: VehicleCarry } | null = null
  for (const v of vendor.vehicles) {
    const c = vehicleCarry(v, piece)
    if (
      !best ||
      VERDICT_RANK[c.verdict] < VERDICT_RANK[best.c.verdict] ||
      (c.verdict === best.c.verdict &&
        (v.payload_lbs ?? Infinity) < (best.v.payload_lbs ?? Infinity))
    ) {
      // Same verdict → prefer the smallest vehicle that does the job.
      best = { v, c }
    }
  }
  return { verdict: best!.c.verdict, vehicle: best!.v, reasons: best!.c.reasons }
}

export type GeoPoint = { lat: number; lon: number }

/** Straight-line statute miles from the vendor's home base, or null. */
export function vendorDistanceMi(
  vendor: Pick<GroundVendorFields, 'home_lat' | 'home_lon'>,
  point: GeoPoint | null | undefined,
): number | null {
  if (!point || vendor.home_lat == null || vendor.home_lon == null) return null
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lon)) return null
  return haversineMiles(vendor.home_lat, vendor.home_lon, point.lat, point.lon)
}

export type AirportRef = {
  icao: string
  iata?: string
  city?: string
  lat: number
  lon: number
}

/** Does the legacy free-text service area name this airport or its city? */
export function serviceAreaMentions(
  serviceAreas: string,
  airport: Pick<AirportRef, 'icao' | 'iata' | 'city'>,
): boolean {
  const text = String(serviceAreas ?? '').toUpperCase()
  if (!text.trim()) return false
  const tokens = new Set(text.split(/[^A-Z0-9]+/).filter(Boolean))
  const icao = airport.icao.toUpperCase()
  if (tokens.has(icao)) return true
  if (airport.iata && tokens.has(airport.iata.toUpperCase())) return true
  if (icao.length === 4 && icao.startsWith('K') && tokens.has(icao.slice(1))) {
    return true
  }
  const city = String(airport.city ?? '').trim().toUpperCase()
  return city.length >= 3 && new RegExp(`(^|[^A-Z])${escapeRe(city)}([^A-Z]|$)`).test(text)
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export type InsuranceState = 'ok' | 'expiring' | 'expired' | 'unknown'

/** Compared as UTC dates. "Expiring" = within 30 days. */
export function insuranceState(
  expiry: string | null | undefined,
  todayIso: string,
): InsuranceState {
  const exp = isoDateOrNull(expiry ?? null)
  const today = isoDateOrNull(todayIso)
  if (!exp || !today) return 'unknown'
  if (exp < today) return 'expired'
  const days = (Date.parse(`${exp}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000
  return days <= 30 ? 'expiring' : 'ok'
}

export type GroundVendorFlag =
  | 'declined'
  | 'inactive'
  | 'outside_radius'
  | 'insurance_expired'
  | 'insurance_expiring'
  | 'insurance_unknown'
  | 'no_phone'
  | 'no_vehicles'
  | 'no_home_base'

export const GROUND_VENDOR_FLAG_LABELS: Record<GroundVendorFlag, string> = {
  declined: 'Declined',
  inactive: 'Inactive',
  outside_radius: 'Outside their radius',
  insurance_expired: 'Insurance expired',
  insurance_expiring: 'Insurance expiring',
  insurance_unknown: 'Insurance not on file',
  no_phone: 'No phone',
  no_vehicles: 'No vehicles on file',
  no_home_base: 'Home base unknown',
}

export type RankedGroundVendor<V extends GroundVendor = GroundVendor> = {
  vendor: V
  /** Straight-line miles from home base to the airport; null when unknown. */
  distance_mi: number | null
  /** Inside the stated service radius; null when distance or radius unknown. */
  in_radius: boolean | null
  /** Legacy service-area text names this airport / city. */
  listed_area: boolean
  carry: CarryVerdict
  best_vehicle: GroundVehicle | null
  /** yes = carries it and is in range · maybe = data missing · no = cannot. */
  can_do: 'yes' | 'maybe' | 'no'
  flags: GroundVendorFlag[]
  reasons: string[]
}

export type RankGroundVendorsOptions = {
  /** Pickup or drop-off airport. Null → distance is unknown for everyone. */
  airport?: AirportRef | null
  piece?: GroundPiece | null
  /** UTC date (YYYY-MM-DD or ISO) used for insurance checks. */
  todayIso: string
}

export function assessGroundVendor<V extends GroundVendor>(
  vendor: V,
  opts: RankGroundVendorsOptions,
): RankedGroundVendor<V> {
  const airport = opts.airport ?? null
  const distance = vendorDistanceMi(vendor, airport)
  const inRadius =
    distance != null && vendor.service_radius_mi != null
      ? distance <= vendor.service_radius_mi
      : null
  const listed = airport ? serviceAreaMentions(vendor.service_areas, airport) : false
  const carry = vendorCarry(vendor, opts.piece)
  const reasons = [...carry.reasons]
  const flags: GroundVendorFlag[] = []

  if (vendor.status === 'declined') flags.push('declined')
  if (!vendor.active) flags.push('inactive')
  if (inRadius === false && distance != null && vendor.service_radius_mi != null) {
    flags.push('outside_radius')
    reasons.push(
      `${Math.round(distance - vendor.service_radius_mi)} mi beyond their ${Math.round(vendor.service_radius_mi)} mi radius`,
    )
  }
  const ins = insuranceState(vendor.insurance_expiry, opts.todayIso)
  if (ins === 'expired') flags.push('insurance_expired')
  else if (ins === 'expiring') flags.push('insurance_expiring')
  else if (ins === 'unknown') flags.push('insurance_unknown')
  if (!vendor.phone.trim()) flags.push('no_phone')
  if (!vendor.vehicles.length) flags.push('no_vehicles')
  if (vendor.home_lat == null || vendor.home_lon == null) {
    flags.push('no_home_base')
    if (airport && listed) reasons.push('service area lists this airport')
  }
  if (airport && distance != null && vendor.service_radius_mi == null) {
    reasons.push('service radius not on file')
  }

  let canDo: RankedGroundVendor['can_do']
  if (carry.verdict === 'no' || inRadius === false) canDo = 'no'
  else if (carry.verdict === 'yes' && (inRadius === true || !airport)) canDo = 'yes'
  else canDo = 'maybe'

  return {
    vendor,
    distance_mi: distance,
    in_radius: inRadius,
    listed_area: listed,
    carry: carry.verdict,
    best_vehicle: carry.vehicle,
    can_do: canDo,
    flags,
    reasons,
  }
}

const CAN_DO_RANK = { yes: 0, maybe: 1, no: 2 } as const

/**
 * Rank vendors for a pickup or drop-off: can do it → approved first →
 * closest. Declined and inactive vendors are kept, flagged, at the bottom.
 */
export function rankGroundVendors<V extends GroundVendor>(
  vendors: V[],
  opts: RankGroundVendorsOptions,
): RankedGroundVendor<V>[] {
  const parked = (r: RankedGroundVendor<V>) =>
    r.vendor.status === 'declined' || !r.vendor.active ? 1 : 0
  return vendors
    .map((v) => assessGroundVendor(v, opts))
    .sort(
      (a, b) =>
        parked(a) - parked(b) ||
        CAN_DO_RANK[a.can_do] - CAN_DO_RANK[b.can_do] ||
        STATUS_RANK[a.vendor.status] - STATUS_RANK[b.vendor.status] ||
        (a.distance_mi ?? Infinity) - (b.distance_mi ?? Infinity) ||
        Number(b.listed_area) - Number(a.listed_area) ||
        a.vendor.name.localeCompare(b.vendor.name),
    )
}

/** Gaps worth chasing on the next call — shown as NEEDS-INFO chips. */
export function groundVendorNeedsInfo(v: GroundVendor): string[] {
  const needs: string[] = []
  if (!v.phone.trim()) needs.push('phone')
  if (v.home_lat == null || v.home_lon == null) needs.push('home base')
  if (v.service_radius_mi == null) needs.push('service radius')
  if (!v.vehicles.length) needs.push('vehicles')
  else if (v.vehicles.some((x) => x.payload_lbs == null)) needs.push('payload')
  if (v.rate_per_mile == null && v.rate_minimum == null) needs.push('rates')
  if (!v.insurance_expiry) needs.push('insurance expiry')
  return needs
}

export function vehicleSummary(v: GroundVehicle): string {
  const dims =
    v.cargo_l_in != null && v.cargo_w_in != null
      ? `${v.cargo_l_in}×${v.cargo_w_in}${v.cargo_h_in != null ? `×${v.cargo_h_in}` : ''} in`
      : null
  return [
    vehicleKindLabel(v.kind),
    v.payload_lbs != null ? fmtLbs(v.payload_lbs) : 'payload ?',
    dims ?? 'cargo dims ?',
    v.liftgate ? 'liftgate' : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

export function rateSummary(
  v: Pick<GroundVendorFields, 'rate_per_mile' | 'rate_minimum'>,
): string {
  const parts: string[] = []
  if (v.rate_per_mile != null) parts.push(`$${v.rate_per_mile.toFixed(2)}/mi`)
  if (v.rate_minimum != null) {
    parts.push(`$${Math.round(v.rate_minimum).toLocaleString('en-US')} min`)
  }
  return parts.join(' · ')
}

/** `tel:` href with only digits and a leading +. Empty when not dialable. */
export function groundTelHref(phone: string): string {
  const s = String(phone ?? '').trim()
  const digits = s.replace(/\D/g, '')
  if (digits.length < 7) return ''
  return `tel:${s.startsWith('+') ? '+' : ''}${digits}`
}
