/**
 * Van and courier directory — the federal carrier list joined with the
 * couriers OnFly already holds on the Ground tab, as one list.
 *
 * Pure rules only: decoding the fixture pack, the facts a call fills in, the
 * call log summary, merging and ranking. No React, no storage.
 *
 * A carrier from the file is a lead, never an approved vendor. Approval stays
 * where it always was — a person sets it on the courier's own row.
 */

import { haversineMiles } from './geo'
import type { GroundVendor, GroundVendorStatus } from './groundVendors'

// ---------------------------------------------------------------------------
// The pack (reference data — safe to regenerate)
// ---------------------------------------------------------------------------

/** Types as the source file spells them. */
export const GROUND_CARRIER_TYPES = [
  'Sprinter / cargo van',
  'Expedite',
  'Courier',
  'Hot shot (pickup and flatbed)',
  'Air freight and AOG',
  'Small truck',
] as const

export type KnownGroundCarrierType = (typeof GROUND_CARRIER_TYPES)[number]

const TYPE_SHORT: Record<KnownGroundCarrierType, string> = {
  'Sprinter / cargo van': 'Cargo van',
  Expedite: 'Expedite',
  Courier: 'Courier',
  'Hot shot (pickup and flatbed)': 'Hot shot',
  'Air freight and AOG': 'Air freight',
  'Small truck': 'Small truck',
}

/** Short chip label; an unknown type shows as written. */
export function carrierTypeShort(type: string): string {
  return (TYPE_SHORT as Record<string, string>)[type] ?? (type || 'Carrier')
}

/**
 * One carrier as stored in the pack. Positional to keep 5,000 rows small.
 *
 *  0 key · 1 name · 2 also known as · 3 type (index into pack.types) ·
 *  4 phone · 5 email · 6 website · 7 city · 8 state · 9 nearest airport (ICAO) ·
 * 10 miles from that airport · 11 lat · 12 lon · 13 trucks · 14 drivers ·
 * 15 liability on file ($) · 16 MC number · 17 DOT number · 18 hazmat ·
 * 19 federal record updated (YYYY-MM-DD) · 20 good first call · 21 still on the list
 */
export type GroundCarrierRow = [
  key: string,
  name: string,
  aka: string,
  type: number,
  phone: string,
  email: string,
  website: string,
  city: string,
  state: string,
  nearestIcao: string,
  miles: number | null,
  lat: number | null,
  lon: number | null,
  trucks: number | null,
  drivers: number | null,
  liability: number | null,
  mc: string,
  dot: string,
  hazmat: 0 | 1,
  fmcsaUpdated: string,
  goodFirstCall: 0 | 1,
  active: 0 | 1,
]

export type GroundCarrierPack = {
  version: 1
  types: string[]
  carriers: GroundCarrierRow[]
}

export type GroundCarrier = {
  key: string
  name: string
  aka: string
  type: string
  phone: string
  email: string
  website: string
  city: string
  state: string
  /** ICAO of the pickup airport the file measured from ('' when none). */
  nearestIcao: string
  milesFromNearest: number | null
  lat: number | null
  lon: number | null
  trucks: number | null
  drivers: number | null
  liability: number | null
  mc: string
  dot: string
  hazmat: boolean
  fmcsaUpdated: string
  goodFirstCall: boolean
  /** False once a refresh no longer lists them — kept, never deleted. */
  active: boolean
}

export function decodeGroundCarrier(row: GroundCarrierRow, types: string[]): GroundCarrier {
  return {
    key: row[0],
    name: row[1],
    aka: row[2],
    type: types[row[3]] ?? '',
    phone: row[4],
    email: row[5],
    website: row[6],
    city: row[7],
    state: row[8],
    nearestIcao: row[9],
    milesFromNearest: row[10],
    lat: row[11],
    lon: row[12],
    trucks: row[13],
    drivers: row[14],
    liability: row[15],
    mc: row[16],
    dot: row[17],
    hazmat: row[18] === 1,
    fmcsaUpdated: row[19],
    goodFirstCall: row[20] === 1,
    active: row[21] !== 0,
  }
}

export function decodeGroundCarrierPack(pack: GroundCarrierPack): GroundCarrier[] {
  return pack.carriers.map((r) => decodeGroundCarrier(r, pack.types))
}

// ---------------------------------------------------------------------------
// Facts only a call can fill in — every one starts at Unknown
// ---------------------------------------------------------------------------

export type YesNoUnknown = 'Yes' | 'No' | 'Unknown'
export const YES_NO_UNKNOWN: YesNoUnknown[] = ['Yes', 'No', 'Unknown']

export type GroundCarrierFacts = {
  vanLengthFt: number | null
  maxWeightLb: number | null
  liftgate: YesNoUnknown
  palletJack: YesNoUnknown
  teamDrivers: YesNoUnknown
  ratePerMile: number | null
  minimum: number | null
  cargoInsurance: number | null
  /** Holds an airport badge for ramp access. */
  rampBadge: YesNoUnknown
  answersAtNight: YesNoUnknown
  /** A corrected number typed by staff; '' = use the one on file. */
  phone: string
  /** True only after a real call reached them on the number shown. */
  phoneConfirmed: boolean
  notes: string
}

export const EMPTY_GROUND_FACTS: GroundCarrierFacts = {
  vanLengthFt: null,
  maxWeightLb: null,
  liftgate: 'Unknown',
  palletJack: 'Unknown',
  teamDrivers: 'Unknown',
  ratePerMile: null,
  minimum: null,
  cargoInsurance: null,
  rampBadge: 'Unknown',
  answersAtNight: 'Unknown',
  phone: '',
  phoneConfirmed: false,
  notes: '',
}

function ynu(v: unknown): YesNoUnknown {
  const t = String(v ?? '').trim().toLowerCase()
  return t === 'yes' ? 'Yes' : t === 'no' ? 'No' : 'Unknown'
}

function positive(v: unknown): number | null {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]/g, ''))
  return Number.isFinite(n) && n > 0 ? n : null
}

/** Any stored shape → complete facts. Unknown stays Unknown. */
export function normalizeGroundFacts(raw: unknown): GroundCarrierFacts {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    vanLengthFt: positive(r.vanLengthFt),
    maxWeightLb: positive(r.maxWeightLb),
    liftgate: ynu(r.liftgate),
    palletJack: ynu(r.palletJack),
    teamDrivers: ynu(r.teamDrivers),
    ratePerMile: positive(r.ratePerMile),
    minimum: positive(r.minimum),
    cargoInsurance: positive(r.cargoInsurance),
    rampBadge: ynu(r.rampBadge),
    answersAtNight: ynu(r.answersAtNight),
    phone: String(r.phone ?? '').trim(),
    phoneConfirmed: r.phoneConfirmed === true,
    notes: String(r.notes ?? '').trim(),
  }
}

/** Only the fields that differ from "nothing known" — what is worth storing. */
export function compactGroundFacts(f: GroundCarrierFacts): Partial<GroundCarrierFacts> {
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(EMPTY_GROUND_FACTS) as (keyof GroundCarrierFacts)[]) {
    if (f[k] !== EMPTY_GROUND_FACTS[k]) out[k] = f[k]
  }
  return out as Partial<GroundCarrierFacts>
}

/** How many of the ten call facts are still Unknown. */
export function unknownFactCount(f: GroundCarrierFacts): number {
  let n = 0
  if (f.vanLengthFt == null) n++
  if (f.maxWeightLb == null) n++
  if (f.liftgate === 'Unknown') n++
  if (f.palletJack === 'Unknown') n++
  if (f.teamDrivers === 'Unknown') n++
  if (f.ratePerMile == null) n++
  if (f.minimum == null) n++
  if (f.cargoInsurance == null) n++
  if (f.rampBadge === 'Unknown') n++
  if (f.answersAtNight === 'Unknown') n++
  return n
}

// ---------------------------------------------------------------------------
// Call log — one tap after each call
// ---------------------------------------------------------------------------

export const GROUND_CALL_RESULTS = ['quoted', 'no_answer', 'no_truck', 'wont_do'] as const
export type GroundCallResult = (typeof GROUND_CALL_RESULTS)[number]

export const GROUND_CALL_RESULT_LABEL: Record<GroundCallResult, string> = {
  quoted: 'Quoted',
  no_answer: 'No answer',
  no_truck: 'No truck',
  wont_do: 'Will not do it',
}

export type GroundCallEntry = {
  id: string
  carrierKey: string
  /** ISO UTC. */
  at: string
  /** Who made the call. */
  by: string
  result: GroundCallResult
  /** The carrier's price when quoted. Internal — never shown to another carrier. */
  price?: number | null
  note?: string
  pickup?: string
  dropoff?: string
}

export type GroundCallSummary = {
  total: number
  last: GroundCallEntry
  lastQuote: GroundCallEntry | null
  lastNote: string
  noAnswerStreak: number
  /** A person picked up at least once — the number works. */
  everAnswered: boolean
}

export function summarizeGroundCalls(entries: GroundCallEntry[]): Map<string, GroundCallSummary> {
  const byKey = new Map<string, GroundCallEntry[]>()
  for (const e of entries) {
    const list = byKey.get(e.carrierKey)
    if (list) list.push(e)
    else byKey.set(e.carrierKey, [e])
  }
  const out = new Map<string, GroundCallSummary>()
  for (const [key, list] of byKey) {
    list.sort((a, b) => b.at.localeCompare(a.at))
    let streak = 0
    for (const e of list) {
      if (e.result !== 'no_answer') break
      streak++
    }
    out.set(key, {
      total: list.length,
      last: list[0]!,
      lastQuote: list.find((e) => e.result === 'quoted' && e.price != null) ?? null,
      lastNote: list.find((e) => e.note?.trim())?.note?.trim() ?? '',
      noAnswerStreak: streak,
      everAnswered: list.some((e) => e.result !== 'no_answer'),
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// One list: file carriers + the couriers already on the Ground tab
// ---------------------------------------------------------------------------

export type GroundListing = GroundCarrier & {
  /** 'file' = lead from the federal list · 'couriers' = added by staff or signed up · 'both' = same company. */
  source: 'file' | 'couriers' | 'both'
  /** The courier row behind it, when there is one — that row carries approval. */
  vendor: GroundVendor | null
  /** Approval state. A file-only carrier is always 'new' (a lead). */
  status: GroundVendorStatus
  facts: GroundCarrierFacts
}

const digits = (s: string) => s.replace(/\D/g, '')
const normName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')

function vendorType(v: GroundVendor): string {
  const kinds = new Set(v.vehicles.map((x) => x.kind))
  if (kinds.has('cargo_van') || kinds.has('sprinter')) return 'Sprinter / cargo van'
  if (kinds.has('flatbed')) return 'Hot shot (pickup and flatbed)'
  if (kinds.has('box_truck')) return 'Expedite'
  return 'Courier'
}

function cityState(text: string): { city: string; state: string } {
  const m = text.match(/^(.*?),\s*([A-Za-z]{2})\s*$/)
  return m ? { city: m[1]!.trim(), state: m[2]!.toUpperCase() } : { city: text.trim(), state: '' }
}

function vendorOnlyListing(v: GroundVendor, facts: GroundCarrierFacts): GroundListing {
  const { city, state } = cityState(v.home_city)
  return {
    key: `v:${v.id}`,
    name: v.name,
    aka: '',
    type: vendorType(v),
    phone: v.phone,
    email: v.email,
    website: '',
    city,
    state,
    nearestIcao: v.home_icao,
    milesFromNearest: v.home_icao ? 0 : null,
    lat: v.home_lat,
    lon: v.home_lon,
    trucks: v.vehicles.length || null,
    drivers: null,
    liability: null,
    mc: '',
    dot: '',
    hazmat: false,
    fmcsaUpdated: '',
    goodFirstCall: false,
    active: v.active,
    source: 'couriers',
    vendor: v,
    status: v.status,
    facts,
  }
}

export type MergeGroundInput = {
  carriers: GroundCarrier[]
  vendors: GroundVendor[]
  /** Staff-typed facts by listing key. */
  facts: Record<string, unknown>
  /** Carrier key → courier id, set when staff add a lead to their couriers. */
  links: Record<string, string>
}

/**
 * One row per company. A courier that is the same company as a file carrier
 * (linked by staff, or same phone, or same name) is folded into that carrier:
 * the file gives the federal numbers, the courier row gives approval, rates and
 * vehicles. Two different companies can share a name — the phone decides.
 */
export function mergeGroundListings(input: MergeGroundInput): GroundListing[] {
  const vendorById = new Map(input.vendors.map((v) => [v.id, v]))
  const claimed = new Set<string>()
  const byCarrier = new Map<string, GroundVendor>()

  for (const [key, id] of Object.entries(input.links)) {
    const v = vendorById.get(id)
    if (v && !claimed.has(id)) {
      byCarrier.set(key, v)
      claimed.add(id)
    }
  }

  const byPhone = new Map<string, GroundCarrier[]>()
  const byName = new Map<string, GroundCarrier[]>()
  const push = (m: Map<string, GroundCarrier[]>, k: string, c: GroundCarrier) => {
    if (!k) return
    const list = m.get(k)
    if (list) list.push(c)
    else m.set(k, [c])
  }
  for (const c of input.carriers) {
    const p = digits(c.phone).slice(-10)
    if (p.length === 10) push(byPhone, p, c)
    push(byName, normName(c.name), c)
    if (c.aka) push(byName, normName(c.aka), c)
  }

  for (const v of input.vendors) {
    if (claimed.has(v.id)) continue
    const phone = digits(v.phone).slice(-10)
    const nameHits = (byName.get(normName(v.name)) ?? []).filter((c) => !byCarrier.has(c.key))
    const phoneHits = (phone.length === 10 ? (byPhone.get(phone) ?? []) : []).filter(
      (c) => !byCarrier.has(c.key),
    )
    const both = nameHits.find((c) => phoneHits.includes(c))
    // A shared phone alone is not enough when two companies use it.
    const hit = both ?? (nameHits.length === 1 ? nameHits[0] : null) ?? (phoneHits.length === 1 ? phoneHits[0] : null)
    if (hit) {
      byCarrier.set(hit.key, v)
      claimed.add(v.id)
    }
  }

  const out: GroundListing[] = []
  for (const c of input.carriers) {
    const v = byCarrier.get(c.key) ?? null
    const facts = normalizeGroundFacts(input.facts[c.key])
    out.push({
      ...c,
      // The courier row is what staff maintain — its contact details win.
      phone: v?.phone || c.phone,
      email: v?.email || c.email,
      lat: c.lat ?? v?.home_lat ?? null,
      lon: c.lon ?? v?.home_lon ?? null,
      source: v ? 'both' : 'file',
      vendor: v,
      status: v ? v.status : 'new',
      facts,
    })
  }
  for (const v of input.vendors) {
    if (claimed.has(v.id)) continue
    out.push(vendorOnlyListing(v, normalizeGroundFacts(input.facts[`v:${v.id}`])))
  }
  return out
}

// ---------------------------------------------------------------------------
// What a card shows — file values with staff answers layered on
// ---------------------------------------------------------------------------

export type GroundPhoneSource = 'confirmed' | 'couriers' | 'web, not confirmed' | ''

/** The number to dial and how far to trust it. */
export function groundListingPhone(
  l: GroundListing,
  calls?: GroundCallSummary | null,
): { phone: string; source: GroundPhoneSource } {
  const phone = l.facts.phone || l.phone
  if (!phone) return { phone: '', source: '' }
  if (l.facts.phoneConfirmed || calls?.everAnswered) return { phone, source: 'confirmed' }
  if (l.source === 'couriers') return { phone, source: 'couriers' }
  return { phone, source: 'web, not confirmed' }
}

export function listingLiftgate(l: GroundListing): YesNoUnknown {
  if (l.facts.liftgate !== 'Unknown') return l.facts.liftgate
  return l.vendor?.vehicles.some((v) => v.liftgate) ? 'Yes' : 'Unknown'
}

export function listingAnswersAtNight(l: GroundListing): YesNoUnknown {
  if (l.facts.answersAtNight !== 'Unknown') return l.facts.answersAtNight
  return l.vendor?.is_24_7 ? 'Yes' : 'Unknown'
}

export function listingRatePerMile(l: GroundListing): number | null {
  return l.facts.ratePerMile ?? l.vendor?.rate_per_mile ?? null
}

export function listingMinimum(l: GroundListing): number | null {
  return l.facts.minimum ?? l.vendor?.rate_minimum ?? null
}

// ---------------------------------------------------------------------------
// Find: nearest first, good first calls on top
// ---------------------------------------------------------------------------

export type GroundOrigin = {
  lat: number
  lon: number
  /** ICAO when the search is an airport, '' for a city. */
  icao: string
  label: string
}

export type GroundPoint = { lat: number; lon: number }

export type ListingMiles = {
  miles: number
  /** 'file' = measured in the source file · 'city' = from their city · 'rough' = from the airport they were listed under. */
  basis: 'file' | 'city' | 'rough'
}

/**
 * Straight-line miles from a search point to a carrier. The file gives exact
 * miles to one airport; anywhere else is worked out from the carrier's city, or
 * (when the city cannot be placed) roughly from that airport.
 */
export function listingMiles(
  l: Pick<GroundListing, 'nearestIcao' | 'milesFromNearest' | 'lat' | 'lon'>,
  origin: GroundOrigin,
  airportPoint: (icao: string) => GroundPoint | null,
): ListingMiles | null {
  if (origin.icao && l.nearestIcao === origin.icao && l.milesFromNearest != null) {
    return { miles: l.milesFromNearest, basis: 'file' }
  }
  if (l.lat != null && l.lon != null) {
    return { miles: haversineMiles(origin.lat, origin.lon, l.lat, l.lon), basis: 'city' }
  }
  const ap = l.nearestIcao ? airportPoint(l.nearestIcao) : null
  if (!ap) return null
  const d = haversineMiles(origin.lat, origin.lon, ap.lat, ap.lon)
  const m = l.milesFromNearest ?? 0
  // Direction from the airport is unknown — this is the typical distance.
  return { miles: Math.sqrt(d * d + m * m), basis: 'rough' }
}

export type GroundFilters = {
  /** A type from the file, or 'all'. */
  type: string
  hazmat: boolean
  liftgate: boolean
  night: boolean
  /** Name, also-known-as, city, MC or DOT number, phone digits. */
  query: string
}

export const NO_GROUND_FILTERS: GroundFilters = {
  type: 'all',
  hazmat: false,
  liftgate: false,
  night: false,
  query: '',
}

export type RankedGroundListing = {
  listing: GroundListing
  miles: number | null
  basis: ListingMiles['basis'] | null
  /** 0 approved · 1 good first call or wanted · 2 the rest · 3 declined. */
  tier: 0 | 1 | 2 | 3
  /** Asked-for facts nobody has checked yet (liftgate, nights). */
  notAskedYet: string[]
}

export const GROUND_SEARCH_RADIUS_MI = 150

function tierOf(l: GroundListing): 0 | 1 | 2 | 3 {
  if (l.status === 'declined') return 3
  if (l.status === 'approved') return 0
  if (l.goodFirstCall || l.status === 'want') return 1
  return 2
}

function matchesQuery(l: GroundListing, q: string): boolean {
  const t = q.trim().toLowerCase()
  if (!t) return true
  const d = digits(t)
  const hay = `${l.name} ${l.aka} ${l.city} ${l.state} ${l.mc} ${l.dot}`.toLowerCase()
  if (hay.includes(t)) return true
  if (d.length >= 4) {
    if (digits(l.mc).includes(d) || digits(l.dot).includes(d)) return true
    if (digits(l.facts.phone || l.phone).includes(d)) return true
  }
  return false
}

/**
 * Rank the one list for a pickup. Approved couriers first, then good first
 * calls, then everyone else — nearest first inside each group, declined last.
 *
 * Liftgate and night filters drop a known "No" and keep the ones nobody has
 * asked yet (flagged), so a blank file never hides a carrier that might say yes.
 */
export function rankGroundListings(
  listings: GroundListing[],
  origin: GroundOrigin | null,
  filters: GroundFilters,
  opts: {
    airportPoint: (icao: string) => GroundPoint | null
    radiusMi?: number
    includeInactive?: boolean
  },
): RankedGroundListing[] {
  const radius = opts.radiusMi ?? GROUND_SEARCH_RADIUS_MI
  const out: RankedGroundListing[] = []
  for (const l of listings) {
    if (!l.active && !opts.includeInactive && l.source === 'file') continue
    if (filters.type !== 'all' && l.type !== filters.type) continue
    if (filters.hazmat && !l.hazmat) continue
    if (!matchesQuery(l, filters.query)) continue
    const notAskedYet: string[] = []
    if (filters.liftgate) {
      const v = listingLiftgate(l)
      if (v === 'No') continue
      if (v === 'Unknown') notAskedYet.push('Liftgate not asked yet')
    }
    if (filters.night) {
      const v = listingAnswersAtNight(l)
      if (v === 'No') continue
      if (v === 'Unknown') notAskedYet.push('Nights not asked yet')
    }
    const m = origin ? listingMiles(l, origin, opts.airportPoint) : null
    if (origin) {
      // A courier staff placed nowhere still shows — at the bottom, flagged.
      if (m == null && l.source === 'file') continue
      if (m != null && m.miles > radius) continue
    }
    out.push({
      listing: l,
      miles: m ? m.miles : null,
      basis: m ? m.basis : null,
      tier: tierOf(l),
      notAskedYet,
    })
  }
  return out.sort(
    (a, b) =>
      a.tier - b.tier ||
      a.notAskedYet.length - b.notAskedYet.length ||
      (a.miles ?? Infinity) - (b.miles ?? Infinity) ||
      (b.listing.trucks ?? 0) - (a.listing.trucks ?? 0) ||
      a.listing.name.localeCompare(b.listing.name),
  )
}

// ---------------------------------------------------------------------------
// Driving: is a van an option, and roughly how long
// ---------------------------------------------------------------------------

/** A van is worth offering when the trip is under about this many statute miles. */
export const VAN_OPTION_MAX_MILES = 300
/** Roads are longer than the straight line. */
export const ROAD_MILES_FACTOR = 1.2
/** Door-to-door average for a cargo van, stops and traffic included. */
export const VAN_AVG_MPH = 50

export const NM_TO_STATUTE_MILES = 1.15078

export function statuteMilesFromNm(nm: number): number {
  return nm * NM_TO_STATUTE_MILES
}

/** True when the straight-line trip is short enough to offer a van beside the airplanes. */
export function vanIsAnOption(straightMiles: number | null | undefined): boolean {
  return (
    typeof straightMiles === 'number' &&
    Number.isFinite(straightMiles) &&
    straightMiles > 0 &&
    straightMiles <= VAN_OPTION_MAX_MILES
  )
}

export type RoughDrive = { roadMiles: number; minutes: number }

/** Rough road miles and drive time from a straight-line distance. A guide, not a promise. */
export function roughDrive(straightMiles: number): RoughDrive {
  const roadMiles = Math.max(0, straightMiles) * ROAD_MILES_FACTOR
  return { roadMiles, minutes: (roadMiles / VAN_AVG_MPH) * 60 }
}

/** "about 45 min", "about 4 h 30 min" — rounded to the quarter hour past the first hour. */
export function formatDriveTime(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return 'under 15 min'
  if (minutes < 60) return `about ${Math.max(15, Math.round(minutes / 5) * 5)} min`
  const q = Math.round(minutes / 15) * 15
  const h = Math.floor(q / 60)
  const m = q % 60
  return m ? `about ${h} h ${m} min` : `about ${h} h`
}

export function formatLiability(amount: number | null): string {
  if (amount == null) return 'Not on file'
  if (amount >= 1_000_000) {
    const m = amount / 1_000_000
    return `$${Number.isInteger(m) ? m : m.toFixed(1)}M`
  }
  return `$${Math.round(amount / 1000)}K`
}
