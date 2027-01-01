/**
 * Ground imports — pure builders that turn the two source files into fixture
 * packs:
 *
 *   onfly_ground_vans.csv   one row per trucking or courier company
 *   us_vans.csv             the rest of the country, from scripts/pull-us-vans.py
 *   registry_check.csv      which of the first file are still registered, and where
 *   onfly_forklifts.csv     one row per FBO or handler at an airport
 *
 * Deterministic: no timestamps, stable ordering, so running it twice on the
 * same files produces the same bytes. A refresh never overwrites what OnFly
 * typed: the previous seed is passed in and its values win; staff edits made in
 * the app live in the browser and are not touched at all. A carrier that drops
 * off a later file is kept and marked inactive, never deleted.
 *
 * No I/O here — `scripts/import-ground.ts` does the file reading and writing.
 */

import type { AirportForklift, AirportForkliftPack, ForkliftStatus } from './airportForklifts'
import { haversineMiles } from './geo'
import {
  compactGroundFacts,
  normalizeGroundFacts,
  type GroundCarrierFacts,
  type GroundCarrierPack,
  type GroundCarrierRow,
} from './groundCarriers'
import { parseCsvRecords } from './operatorDirectoryImport'

export type ImportAirport = {
  icao: string
  iata: string
  city: string
  state: string
  lat: number
  lon: number
}

/** What OnFly knows about a carrier, keyed like the pack. Existing values are kept. */
export type GroundCarrierSeed = Record<string, Partial<GroundCarrierFacts>>

export type GroundCarrierImportInput = {
  vansCsv: string
  /** More carriers, same columns plus lat and lon. A carrier in both keeps its row in vansCsv. */
  usVansCsv?: string
  /** dot_number, registered (Yes, No or Unknown), lat, lon — for the rows of vansCsv. */
  registryCsv?: string
  airports: ImportAirport[]
  previousPack?: GroundCarrierPack | null
  previousSeed?: GroundCarrierSeed | null
}

export type GroundCarrierImportReport = {
  rows: number
  carriers: number
  inactive: number
  goodFirstCall: number
  placedByCity: number
  notPlaced: number
  unknownAirports: string[]
  duplicateKeys: string[]
  /** Rows the government no longer lists as registered: kept, marked inactive. */
  notRegistered: number
  /** Names used by more than one company. */
  sharedNames: string[]
  /** Rows whose "email" was really a website. */
  websitesInEmail: number
  noEmail: number
  /** Rows carrying a status other than New — approval is set in the app, not by import. */
  statusesIgnored: number
  seedEntries: number
}

export type GroundCarrierImportResult = {
  pack: GroundCarrierPack
  seed: GroundCarrierSeed
  report: GroundCarrierImportReport
}

/** How far a city's map point may sit from the file's own miles before it is not trusted. */
const CITY_TOLERANCE_MI = 20

function int(raw: string | undefined): number | null {
  const t = (raw ?? '').replace(/[$,\s]/g, '')
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) ? Math.round(n) : null
}

function yes(raw: string | undefined): boolean {
  return (raw ?? '').trim().toLowerCase() === 'yes'
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** The federal DOT number is the stable identity; the MC number, then the name, stand in. */
export function groundCarrierKey(r: { dot?: string; mc?: string; name: string; state?: string }): string {
  const dot = (r.dot ?? '').replace(/\D/g, '')
  if (dot) return `dot:${dot}`
  const mc = (r.mc ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  if (mc) return `mc:${mc}`
  return `x:${slug(r.name)}${r.state ? `-${r.state.toLowerCase()}` : ''}`
}

function airportIndex(airports: ImportAirport[]) {
  const byCode = new Map<string, ImportAirport>()
  const byCity = new Map<string, ImportAirport[]>()
  for (const a of airports) {
    byCode.set(a.icao.toUpperCase(), a)
    const k = `${a.city.trim().toLowerCase()}|${a.state.trim().toUpperCase()}`
    const list = byCity.get(k)
    if (list) list.push(a)
    else byCity.set(k, [a])
  }
  // IATA second, so an ICAO that happens to equal another field's IATA wins.
  for (const a of airports) {
    const iata = a.iata.toUpperCase()
    if (iata && !byCode.has(iata)) byCode.set(iata, a)
  }
  return {
    /** "CAK" or "KCAK" → the airport, preferring the US K-prefixed field. */
    byCode(code: string): ImportAirport | null {
      const c = code.trim().toUpperCase()
      if (!c) return null
      if (c.length === 3) return byCode.get(`K${c}`) ?? byCode.get(c) ?? null
      return byCode.get(c) ?? null
    },
    cityPoint(city: string, state: string): { lat: number; lon: number } | null {
      const list = byCity.get(`${city.trim().toLowerCase()}|${state.trim().toUpperCase()}`)
      if (!list?.length) return null
      const lat = list.reduce((s, a) => s + a.lat, 0) / list.length
      const lon = list.reduce((s, a) => s + a.lon, 0) / list.length
      return { lat, lon }
    },
  }
}

const round3 = (n: number) => Math.round(n * 1000) / 1000

function seedFromRow(r: Record<string, string>): Partial<GroundCarrierFacts> {
  return compactGroundFacts(
    normalizeGroundFacts({
      phoneConfirmed: yes(r.phone_confirmed),
      answersAtNight: r.runs_24_7,
      liftgate: r.has_liftgate,
      notes: r.notes,
    }),
  )
}

const SEED_FIELD_ORDER: (keyof GroundCarrierFacts)[] = [
  'phone',
  'phoneConfirmed',
  'vanLengthFt',
  'maxWeightLb',
  'liftgate',
  'palletJack',
  'teamDrivers',
  'ratePerMile',
  'minimum',
  'cargoInsurance',
  'rampBadge',
  'answersAtNight',
  'notes',
]

function orderSeedEntry(e: Partial<GroundCarrierFacts>): Partial<GroundCarrierFacts> {
  const out: Record<string, unknown> = {}
  for (const k of SEED_FIELD_ORDER) if (e[k] !== undefined) out[k] = e[k]
  return out as Partial<GroundCarrierFacts>
}

function coordinate(text: string | undefined): number | null {
  const n = Number.parseFloat(text ?? '')
  return Number.isFinite(n) ? round3(n) : null
}

export function buildGroundCarrierPack(input: GroundCarrierImportInput): GroundCarrierImportResult {
  const rows = [...parseCsvRecords(input.vansCsv), ...parseCsvRecords(input.usVansCsv ?? '')]
  const registry = new Map(parseCsvRecords(input.registryCsv ?? '').map((r) => [r.dot_number ?? '', r]))
  const idx = airportIndex(input.airports)

  const types: string[] = []
  const typeIndex = (t: string) => {
    let i = types.indexOf(t)
    if (i < 0) {
      types.push(t)
      i = types.length - 1
    }
    return i
  }
  // Fixed type order: by name, so adding a row never renumbers the others' text.
  const allTypes = [...new Set(rows.map((r) => r.type ?? '').filter(Boolean))].sort()
  for (const t of allTypes) typeIndex(t)

  const carriers = new Map<string, GroundCarrierRow>()
  const fresh: GroundCarrierSeed = {}
  const duplicateKeys: string[] = []
  const unknownAirports = new Set<string>()
  const nameCount = new Map<string, number>()
  let placedByCity = 0
  let notPlaced = 0
  let websitesInEmail = 0
  let noEmail = 0
  let statusesIgnored = 0
  let notRegistered = 0

  for (const r of rows) {
    const name = r.carrier ?? ''
    if (!name) continue
    const key = groundCarrierKey({ dot: r.dot_number, mc: r.mc_number, name, state: r.state })
    if (carriers.has(key)) {
      duplicateKeys.push(key)
      continue
    }
    nameCount.set(name.toLowerCase(), (nameCount.get(name.toLowerCase()) ?? 0) + 1)

    const rawEmail = r.email ?? ''
    const isEmail = rawEmail.includes('@')
    if (!rawEmail) noEmail++
    else if (!isEmail) websitesInEmail++

    const ap = idx.byCode(r.nearest_airport ?? '')
    if (r.nearest_airport && !ap) unknownAirports.add(r.nearest_airport)
    const miles = int(r.miles_away)

    const check = registry.get(r.dot_number ?? '')
    const registered = (check?.registered ?? '').trim().toLowerCase() !== 'no'
    if (!registered) notRegistered++

    // Its own ZIP code when a file has it; else its city, when the map agrees
    // with the file's miles.
    let lat = coordinate(r.lat) ?? coordinate(check?.lat)
    let lon = coordinate(r.lon) ?? coordinate(check?.lon)
    if (lat == null || lon == null) lat = lon = null
    const city = lat == null ? idx.cityPoint(r.city ?? '', r.state ?? '') : null
    if (city && ap && miles != null) {
      const d = haversineMiles(city.lat, city.lon, ap.lat, ap.lon)
      if (Math.abs(d - miles) <= CITY_TOLERANCE_MI) {
        lat = round3(city.lat)
        lon = round3(city.lon)
      }
    }
    if (lat == null) notPlaced++
    else placedByCity++

    if ((r.status ?? '').trim() && (r.status ?? '').trim().toLowerCase() !== 'new') statusesIgnored++

    carriers.set(key, [
      key,
      name,
      r.also_known_as ?? '',
      r.type ? typeIndex(r.type) : -1,
      r.phone ?? '',
      isEmail ? rawEmail : '',
      isEmail ? '' : rawEmail,
      r.city ?? '',
      (r.state ?? '').toUpperCase(),
      ap?.icao ?? (r.nearest_airport ?? '').toUpperCase(),
      miles,
      lat,
      lon,
      int(r.trucks),
      int(r.drivers),
      int(r.liability_on_file),
      r.mc_number ?? '',
      r.dot_number ?? '',
      yes(r.hazmat) ? 1 : 0,
      r.fmcsa_updated ?? '',
      yes(r.good_first_call) ? 1 : 0,
      registered ? 1 : 0,
    ])

    const s = seedFromRow(r)
    if (Object.keys(s).length) fresh[key] = s
  }

  // Carriers that dropped off the file: keep them, marked inactive.
  let inactive = 0
  const prev = input.previousPack
  if (prev) {
    for (const old of prev.carriers) {
      if (carriers.has(old[0])) continue
      const copy = [...old] as GroundCarrierRow
      const oldType = prev.types[old[3]] ?? ''
      copy[3] = oldType ? typeIndex(oldType) : -1
      copy[21] = 0
      carriers.set(copy[0], copy)
      inactive++
    }
  }

  // What OnFly already wrote down wins, field by field.
  const seed: GroundCarrierSeed = {}
  const prevSeed = input.previousSeed ?? {}
  for (const key of new Set([...Object.keys(fresh), ...Object.keys(prevSeed)])) {
    const merged = orderSeedEntry({ ...fresh[key], ...prevSeed[key] })
    if (Object.keys(merged).length) seed[key] = merged
  }

  const sorted = [...carriers.values()].sort((a, b) => a[0].localeCompare(b[0]))
  return {
    pack: { version: 1, types, carriers: sorted },
    seed: sortKeys(seed),
    report: {
      rows: rows.length,
      carriers: sorted.length,
      inactive,
      goodFirstCall: sorted.filter((c) => c[20] === 1).length,
      placedByCity,
      notPlaced,
      unknownAirports: [...unknownAirports].sort(),
      duplicateKeys,
      notRegistered,
      sharedNames: [...nameCount.entries()]
        .filter(([, n]) => n > 1)
        .map(([n]) => n)
        .sort(),
      websitesInEmail,
      noEmail,
      statusesIgnored,
      seedEntries: Object.keys(seed).length,
    },
  }
}

function sortKeys<T>(rec: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {}
  for (const k of Object.keys(rec).sort()) out[k] = rec[k]!
  return out
}

/** One carrier per line — small file, readable diffs. */
export function serializeGroundCarrierPack(pack: GroundCarrierPack): string {
  const lines = pack.carriers.map((c) => `    ${JSON.stringify(c)}`)
  return [
    '{',
    `  "version": ${pack.version},`,
    `  "types": ${JSON.stringify(pack.types)},`,
    '  "carriers": [',
    lines.join(',\n'),
    '  ]',
    '}',
    '',
  ].join('\n')
}

export function serializeGroundCarrierSeed(seed: GroundCarrierSeed): string {
  return `${JSON.stringify(sortKeys(seed), null, 2)}\n`
}

// ---------------------------------------------------------------------------
// Forklifts by airport
// ---------------------------------------------------------------------------

export type ForkliftImportInput = {
  forkliftsCsv: string
  airports: ImportAirport[]
  previousPack?: AirportForkliftPack | null
}

export type ForkliftImportReport = {
  rows: number
  byStatus: Record<ForkliftStatus, number>
  noPhone: number
  unknownAirports: string[]
  duplicateIds: string[]
}

export type ForkliftImportResult = {
  pack: AirportForkliftPack
  report: ForkliftImportReport
}

/** "309-314-1271 (Andrew McVietty)" → the number and the person to ask for. */
export function splitPhoneContact(raw: string): { phone: string; contact: string } {
  const t = raw.trim()
  const m = t.match(/^(.*?)\s*\(([^)]*[A-Za-z][^)]*)\)\s*$/)
  if (!m) return { phone: t, contact: '' }
  return { phone: m[1]!.trim(), contact: m[2]!.trim() }
}

/**
 * Yes (called) only when the file says a call confirmed it. A "Yes" that came
 * off a website or fee sheet is Listed. Anything else is Ask.
 */
export function forkliftStatusFromFile(forklift: string, confirmedByCall: string): ForkliftStatus {
  const says = forklift.trim().toLowerCase()
  if (!says.startsWith('yes')) return 'ask'
  return yes(confirmedByCall) ? 'called' : 'listed'
}

export function forkliftId(icao: string, name: string): string {
  return `f:${icao.toLowerCase()}:${slug(name)}`
}

export function buildForkliftPack(input: ForkliftImportInput): ForkliftImportResult {
  const rows = parseCsvRecords(input.forkliftsCsv)
  const idx = airportIndex(input.airports)
  const out = new Map<string, AirportForklift>()
  const duplicateIds: string[] = []
  const unknownAirports = new Set<string>()
  let noPhone = 0

  for (const r of rows) {
    const name = r.fbo_or_handler ?? ''
    const code = (r.airport ?? '').toUpperCase()
    if (!name || !code) continue
    const ap = idx.byCode(code)
    if (!ap) unknownAirports.add(code)
    const icao = ap?.icao ?? code
    const id = forkliftId(icao, name)
    if (out.has(id)) {
      duplicateIds.push(id)
      continue
    }
    const { phone, contact } = splitPhoneContact(r.phone ?? '')
    if (!phone) noPhone++
    const said = (r.forklift ?? '').trim()
    const plain = ['yes', 'yes, listed', 'ask', ''].includes(said.toLowerCase())
    const confirmedOn = /^\d{4}-\d{2}-\d{2}/.test(r.confirmed_on ?? '') ? r.confirmed_on!.slice(0, 10) : ''
    out.set(id, {
      id,
      icao,
      name,
      phone,
      contact,
      status: forkliftStatusFromFile(said, r.confirmed_by_call ?? ''),
      said: plain ? '' : said,
      found: r.what_we_found ?? '',
      fee: r.posted_fee ?? '',
      hours: r.hours ?? '',
      capacityLb: int(r.capacity_lb),
      forkLengthIn: int(r.fork_length_in),
      afterHoursOperator: r.after_hours_operator ?? '',
      confirmedBy: r.confirmed_by ?? '',
      confirmedOn,
      source: r.source ?? '',
    })
  }

  const sorted = [...out.values()].sort((a, b) => a.id.localeCompare(b.id))
  const byStatus: Record<ForkliftStatus, number> = { called: 0, listed: 0, ask: 0 }
  for (const r of sorted) byStatus[r.status]++
  return {
    pack: { version: 1, rows: sorted },
    report: {
      rows: rows.length,
      byStatus,
      noPhone,
      unknownAirports: [...unknownAirports].sort(),
      duplicateIds,
    },
  }
}

export function serializeForkliftPack(pack: AirportForkliftPack): string {
  return `${JSON.stringify(pack, null, 2)}\n`
}
