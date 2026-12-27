/**
 * Build the operator directory pack, the tips and routes packs, and the first
 * owner seed from the source files. Pure TypeScript —
 * `scripts/import-operator-directory.ts` does the I/O.
 *
 * Guarantees (each has a test):
 *  - Same files in → byte-identical output. No timestamps, stable ordering.
 *  - A refresh adds new operators and tails and marks missing ones inactive.
 *    Nothing is deleted; a tip that drops out of the file is kept.
 *  - Owner fields already on file are never overwritten; a refresh may only
 *    fill a field that was empty. Where the file now says something else, the
 *    difference is reported, not applied.
 *  - Aircraft are tied to an operator by certificate + tail (operator name +
 *    tail for carriers with no Part 135 certificate), never by tail alone.
 */

import {
  ACTIVITY_LEVELS,
  AIRCRAFT_CLASSES,
  normalizeOperatorAlias,
  type DirAircraftRow,
  type DirOperatorRow,
  type DirSpotRow,
  type DirectoryPack,
  type OperatorStatus,
  type OwnerFields,
  type OwnerSeed,
  type TrackingWindow,
  type YesNoUnknown,
} from './operatorDirectory'
import {
  ROUTE_PATTERNS,
  TIP_CONFIDENCES,
  TIP_FREQUENCIES,
  tipKey,
  type RoutePack,
  type RoutePackRow,
  type TipPack,
  type TipPackRow,
} from './operatorIntelPack'

/** One row of OnFly's approved-operators sheet. */
export type ApprovedSheetRow = {
  operator: string
  company_as_listed?: string | null
  base?: string | null
  faa_cert?: string | null
  usefulness?: string | number | null
  callout?: string | null
  pax?: boolean | null
  cargo?: boolean | null
  ops_24hr?: boolean | null
  notes?: string | null
}

export type AirportCoords = {
  lat: number
  lon: number
  city: string
  state: string
  /** Three-letter code, when the airport has one. */
  iata?: string
  /** Airport name — a second chance to match a town ("Dulles"). */
  name?: string
}

export type DirectoryImportInput = {
  operatorsCsv: string
  aircraftCsv: string
  /** Routes each operator flew three or more times in the tracked 30 days. */
  routesCsv?: string
  /** Tips: where planes sit, told by people or seen in tracking. */
  tipsCsv?: string
  approved?: ApprovedSheetRow[]
  /** ICAO / FAA id → location, to place approved-sheet bases and tracked spots. */
  airports?: Record<string, AirportCoords>
  previousPack?: DirectoryPack | null
  previousSeed?: OwnerSeed | null
  previousTips?: TipPack | null
}

/** The file now says something different from what OnFly has on file. */
export type OwnerConflict = {
  key: string
  operator: string
  field: 'status' | 'notes' | 'phone' | 'weCallThem' | 'carriesMechanics' | 'contact'
  /** Kept. */
  onFile: string
  /** Not applied. */
  inFile: string
}

export type ApprovedMatch = {
  /** Name on OnFly's approved sheet. */
  approved: string
  /** Certificate name it was matched to, '' when none. */
  matchedTo: string
  key: string
  how: 'certificate' | 'name' | 'not on the FAA list'
}

export type DirectoryImportReport = {
  operators: number
  aircraft: number
  inactiveOperators: number
  inactiveAircraft: number
  ownerEntries: number
  approvedMatches: ApprovedMatch[]
  /** Aircraft rows whose operator could not be found. */
  orphanAircraft: number
  /** Places tracked aircraft were seen. */
  spots: number
  /** Spot codes that could not be put on the map (no coordinates). */
  spotsUnplaced: string[]
  routes: number
  /** Route rows whose operator could not be found. */
  orphanRoutes: number
  tips: number
  /** Tips kept from the previous pack because the new file no longer has them. */
  tipsCarried: number
  /** Tip operators that are not in the directory. */
  tipOperatorsUnmatched: string[]
  ownerConflicts: OwnerConflict[]
}

export type DirectoryImportResult = {
  pack: DirectoryPack
  seed: OwnerSeed
  routes: RoutePack
  tips: TipPack
  report: DirectoryImportReport
}

/**
 * Extra spellings seen in the ledger that no file explains (typos, nicknames).
 * Keyed by certificate.
 */
const LEDGER_ALIASES: Record<string, string[]> = {
  S2LA: ['Exec Shuttle', 'Executive Air Shuttle'],
  EBFA: ['Tran North'],
  HEBA: ['Air Relden'],
  UY8A: ['Low Country Aviation', 'Lowcountry Aviation'],
}

/** Notes the owner asked to have on file that the CSV does not carry. */
const EXTRA_NOTES: Record<string, string> = {
  W1XA: 'Pierce thinks they fly a lot of GM auto parts; not confirmed.',
}

const STATUS_FROM_CSV: Record<string, OperatorStatus> = {
  'used before': 'Used before',
  declined: 'Declined',
  'want to work with': 'Want to work with',
  'cargo only': 'Cargo only',
  approved: 'Approved',
}

/** RFC 4180-style parse: quoted fields, doubled quotes, CRLF or LF. */
export function parseCsvRecords(text: string): Record<string, string>[] {
  const rows: string[][] = []
  let field = ''
  let row: string[] = []
  let quoted = false
  const src = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"'
          i++
        } else {
          quoted = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"') quoted = true
    else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(field)
      field = ''
      rows.push(row)
      row = []
    } else {
      field += ch
    }
  }
  if (field !== '' || row.length) {
    row.push(field)
    rows.push(row)
  }
  const header = (rows.shift() ?? []).map((h) => h.trim())
  return rows
    .filter((r) => r.some((c) => c.trim() !== ''))
    .map((r) => {
      const rec: Record<string, string> = {}
      header.forEach((h, i) => {
        rec[h] = (r[i] ?? '').trim()
      })
      return rec
    })
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** Certificate when there is one; otherwise a stable key from the name. */
export function operatorKeyFor(certificate: string, name: string): string {
  const cert = certificate.trim().toUpperCase()
  return cert || `x:${slug(name)}`
}

function num(raw: string | undefined): number | null {
  const t = (raw ?? '').trim()
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

function yesNoUnknown(raw: string | undefined): YesNoUnknown {
  const t = (raw ?? '').trim().toLowerCase()
  return t === 'yes' ? 'Yes' : t === 'no' ? 'No' : 'Unknown'
}

/** First airport code in an approved-sheet base ("KJER/KTWF" → KJER). */
function baseAirportCode(base: string | null | undefined): string {
  const first = (base ?? '').split(/[/,\s]+/)[0]?.trim().toUpperCase() ?? ''
  return /^[A-Z0-9]{3,4}$/.test(first) ? first : ''
}

function compact<T extends object>(o: T): T {
  const out = {} as Record<string, unknown>
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined || v === null || v === '') continue
    if (Array.isArray(v) && v.length === 0) continue
    out[k] = v
  }
  return out as T
}

function sortKeys<T>(rec: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {}
  for (const k of Object.keys(rec).sort()) out[k] = rec[k]!
  return out
}

/** Stable field order inside an owner entry, so output never reshuffles. */
const OWNER_FIELD_ORDER: (keyof OwnerFields)[] = [
  'status',
  'weCallThem',
  'aliases',
  'carriesMechanics',
  'cargoDoor',
  'workType',
  'phone',
  'phoneConfirmed',
  'contact',
  'callout',
  'hrs24',
  'usefulness',
  'notes',
]

function orderOwner(o: OwnerFields): OwnerFields {
  const out: Record<string, unknown> = {}
  for (const k of OWNER_FIELD_ORDER) {
    if (o[k] !== undefined) out[k] = o[k]
  }
  return out as OwnerFields
}

/**
 * "N-4827K", "N325CT Exclusive Use" and "Nn716WL" are the tails N4827K,
 * N325CT and N716WL.
 */
export function normalizeTail(raw: string): string {
  const first = raw.trim().toUpperCase().split(/\s+/)[0] ?? ''
  return first.replace(/[^A-Z0-9]/g, '').replace(/^NN(?=\d)/, 'N')
}

const DAY_MS = 86_400_000

function dayNumber(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const t = Date.parse(`${date}T00:00:00Z`)
  return Number.isFinite(t) ? Math.round(t / DAY_MS) : null
}

function round(n: number, places: number): number {
  const f = 10 ** places
  return Math.round(n * f) / f
}

/** "0.37" → 37. */
function percent(raw: string | undefined): number {
  const n = num(raw)
  return n == null ? 0 : Math.round(n * 100)
}

function placeWords(s: string): string[] {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
}

function nmBetween(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = (d: number) => (d * Math.PI) / 180
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(a)))
}

/** "OPF (Miami) 18%; HPN (White Plains) 9%" → code, town and what follows. */
export function parseSpotList(text: string | undefined): { code: string; name: string; rest: string }[] {
  const out: { code: string; name: string; rest: string }[] = []
  for (const part of (text ?? '').split(';')) {
    const t = part.trim()
    if (!t) continue
    const m = /^(\S+)\s*\((.*)\)\s*(.*)$/.exec(t)
    if (m) out.push({ code: m[1]!.toUpperCase(), name: m[2]!.trim(), rest: m[3]!.trim() })
    else out.push({ code: t.split(/\s+/)[0]!.toUpperCase(), name: '', rest: '' })
  }
  return out
}

/** How close a catalog airport must be to coordinates in the file to be the same field. */
const SAME_FIELD_NM = 5

/**
 * Puts the tracking file's airport codes on the map. The file writes "PLD
 * (Portland)": a three-letter code can belong to several airports worldwide,
 * so the town in brackets — or coordinates, when the file gives them — picks
 * the right one. A code that cannot be placed with confidence is kept without
 * coordinates rather than guessed.
 */
function makeSpotBook(airports: Record<string, AirportCoords>) {
  const byIata = new Map<string, string[]>()
  for (const [icao, a] of Object.entries(airports)) {
    if (!a.iata) continue
    const list = byIata.get(a.iata)
    if (list) list.push(icao)
    else byIata.set(a.iata, [icao])
  }
  const spots = new Map<string, DirSpotRow>()

  const candidates = (code: string): string[] => {
    const out: string[] = []
    const add = (k: string) => {
      if (airports[k] && !out.includes(k)) out.push(k)
    }
    if (code.length === 3) {
      add(`K${code}`)
      for (const k of byIata.get(code) ?? []) add(k)
      add(`C${code}`)
    }
    add(code)
    for (const k of byIata.get(code) ?? []) add(k)
    return out
  }

  const townMatches = (icao: string, hint: string[]): boolean => {
    const a = airports[icao]!
    const town = placeWords(a.city)
    if (!town.length || !hint.length) return false
    const t = town.join(' ')
    const h = hint.join(' ')
    if (t === h || h.includes(t) || t.includes(h)) return true
    const words = new Set([...town, ...placeWords(a.name ?? '')])
    return hint.some((w) => w.length >= 4 && words.has(w))
  }

  const state = (icao: string): string => {
    const st = airports[icao]?.state ?? ''
    return /^[A-Z]{2}$/.test(st) ? st : ''
  }

  /** Register a code; later sightings may add a town or coordinates. */
  const note = (code: string, town: string, at?: { lat: number; lon: number } | null): void => {
    if (!code) return
    const have = spots.get(code)
    if (have && (have[1] != null || !at) && (have[0] || !town)) return
    const cands = candidates(code)
    const hint = placeWords(town)
    let row: DirSpotRow
    if (at) {
      // The file's own coordinates win; borrow the catalog id when one is on the field.
      let icao = ''
      let best = SAME_FIELD_NM
      for (const k of cands) {
        const d = nmBetween(at.lat, at.lon, airports[k]!.lat, airports[k]!.lon)
        if (d <= best) {
          best = d
          icao = k
        }
      }
      row = [town, round(at.lat, 4), round(at.lon, 4), icao, icao ? state(icao) : '']
    } else {
      // A town that matches no candidate means the code belongs to an airport
      // the catalog does not have ("HND (Tokyo)" is not Henderson, NV).
      const icao = cands.find((k) => townMatches(k, hint)) ?? (hint.length ? '' : cands[0]) ?? ''
      row = icao
        ? [town, round(airports[icao]!.lat, 4), round(airports[icao]!.lon, 4), icao, state(icao)]
        : [town, null, null, '', '']
    }
    if (have) {
      if (!row[0]) row[0] = have[0]
      if (row[1] == null && have[1] != null) row = [row[0], have[1], have[2], have[3], have[4]]
    }
    spots.set(code, row)
  }

  return { spots, note }
}

export function buildOperatorDirectory(
  input: DirectoryImportInput,
): DirectoryImportResult {
  const opRows = parseCsvRecords(input.operatorsCsv)
  const acRows = parseCsvRecords(input.aircraftCsv)
  const routeRows = input.routesCsv ? parseCsvRecords(input.routesCsv) : []
  const tipRows = input.tipsCsv ? parseCsvRecords(input.tipsCsv) : []
  const approved = input.approved ?? []
  const airports = input.airports ?? {}
  const book = makeSpotBook(airports)

  // ---- the 30 days the tracking columns cover -----------------------------
  let lastDay: number | null = null
  for (const r of acRows) {
    const d = dayNumber(r.last_seen ?? '')
    if (d != null && (lastDay == null || d > lastDay)) lastDay = d
  }
  for (const r of routeRows) {
    const d = dayNumber(r.last_flown ?? '')
    if (d != null && (lastDay == null || d > lastDay)) lastDay = d
  }
  // The last day seen and the 30 days before it.
  const firstDay = lastDay == null ? null : lastDay - 30
  const iso = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10)
  const tracking: TrackingWindow | undefined =
    firstDay == null || lastDay == null
      ? undefined
      : { from: iso(firstDay), to: iso(lastDay), source: 'adsb.lol' }
  const dayOffset = (date: string | undefined): number => {
    const d = dayNumber(date ?? '')
    return d == null || firstDay == null ? -1 : d - firstDay
  }

  // ---- operators from the FAA-based file ---------------------------------
  const operators = new Map<string, DirOperatorRow>()
  const fresh: OwnerSeed = {}
  /** What the operators file itself says, before the approved sheet is merged. */
  const fromFile: OwnerSeed = {}
  const keyByName = new Map<string, string>()

  // Tracked bases come with coordinates — place those first.
  for (const r of opRows) {
    const [tb] = parseSpotList(r.tracked_base)
    const lat = num(r.tracked_lat)
    const lon = num(r.tracked_lon)
    if (tb) book.note(tb.code, tb.name, lat != null && lon != null ? { lat, lon } : null)
  }

  for (const r of opRows) {
    const name = r.operator ?? ''
    if (!name) continue
    const key = operatorKeyFor(r.certificate ?? '', name)
    const row: DirOperatorRow = [
      key,
      name,
      r.part ?? '',
      r.work_type || 'Not sorted',
      (r.default_view ?? '').toLowerCase() === 'hide' ? 1 : 0,
      r.base ?? '',
      r.base_basis ?? '',
      num(r.lat),
      num(r.lon),
      r.region ?? '',
      r.faa_office ?? '',
      num(r.flights_30d),
      1,
    ]
    const [tb] = parseSpotList(r.tracked_base)
    const away = parseSpotList(r.away_spots)
    for (const s of away) book.note(s.code, s.name)
    const tailsSeen = num(r.tails_seen_30d) ?? 0
    const hours = num(r.hours_30d) ?? 0
    const activity = Math.max(0, ACTIVITY_LEVELS.indexOf((r.activity_30d ?? '') as (typeof ACTIVITY_LEVELS)[number]))
    if (tb || away.length || tailsSeen > 0 || hours > 0 || activity > 0) {
      row.push(
        round(hours, 1),
        tailsSeen,
        activity,
        tb?.code ?? '',
        tb ? percent(r.tracked_base_share) : 0,
        away.map((s) => `${s.code}:${Math.round(Number.parseFloat(s.rest)) || 0}`).join(';'),
      )
    }
    operators.set(key, row)
    if (!keyByName.has(name)) keyByName.set(name, key)

    const status = STATUS_FROM_CSV[(r.status ?? '').toLowerCase()]
    const carries = yesNoUnknown(r.carries_mechanics)
    const own = compact<OwnerFields>({
      status,
      weCallThem: r.we_call_them || undefined,
      carriesMechanics: carries === 'Unknown' ? undefined : carries,
      phone: r.phone || undefined,
      phoneConfirmed: (r.phone_confirmed ?? '').toLowerCase() === 'yes' ? true : undefined,
      contact: r.contact || undefined,
      notes: r.notes || undefined,
    })
    if (Object.keys(own).length) {
      fresh[key] = own
      fromFile[key] = { ...own }
    }
  }

  // ---- OnFly's approved sheet: match by certificate, then by name --------
  const approvedMatches: ApprovedMatch[] = []
  const byNormName = new Map<string, string>()
  for (const row of operators.values()) {
    const n = normalizeOperatorAlias(row[1])
    if (n && !byNormName.has(n)) byNormName.set(n, row[0])
  }

  for (const a of approved) {
    const sheetName = (a.operator ?? '').trim()
    if (!sheetName) continue
    const listed = (a.company_as_listed ?? '').trim()
    const cert = (a.faa_cert ?? '').trim().toUpperCase()
    let key = cert && operators.has(cert) ? cert : ''
    let how: ApprovedMatch['how'] = 'certificate'
    if (!key) {
      key =
        byNormName.get(normalizeOperatorAlias(sheetName)) ??
        byNormName.get(normalizeOperatorAlias(listed)) ??
        ''
      how = 'name'
    }
    const code = baseAirportCode(a.base)
    const apt = code ? (airports[code] ?? airports[`K${code}`]) : undefined

    if (!key) {
      // On OnFly's sheet but on no FAA list we hold — keep it as its own entry.
      key = `x:${slug(sheetName)}`
      how = 'not on the FAA list'
      operators.set(key, [
        key,
        listed || sheetName,
        '',
        'Not sorted',
        0,
        apt ? `${apt.city}, ${apt.state} (${code})` : (a.base ?? '').trim(),
        apt ? 'OnFly list' : '',
        apt ? apt.lat : null,
        apt ? apt.lon : null,
        '',
        '',
        null,
        1,
      ])
    } else if (apt) {
      // The airport on OnFly's own sheet beats a rough FAA-district guess,
      // but not a base that was checked or seen in recent flights.
      const row = operators.get(key)!
      if (row[6] !== 'Checked' && row[6] !== 'Recent flights') {
        row[5] = `${apt.city}, ${apt.state} (${code})`
        row[6] = 'OnFly list'
        row[7] = apt.lat
        row[8] = apt.lon
      }
    }

    const row = operators.get(key)!
    approvedMatches.push({
      approved: sheetName,
      matchedTo: how === 'not on the FAA list' ? '' : row[1],
      key,
      how,
    })

    const own: OwnerFields = fresh[key] ?? {}
    if (!own.status) own.status = 'Approved'
    const certNorm = normalizeOperatorAlias(row[1])
    const callNorm = normalizeOperatorAlias(own.weCallThem ?? '')
    if (!own.weCallThem && normalizeOperatorAlias(sheetName) !== certNorm) {
      own.weCallThem = sheetName
    }
    const aliasSet = new Set(own.aliases ?? [])
    for (const candidate of [sheetName, listed]) {
      const n = normalizeOperatorAlias(candidate)
      if (!n || n === certNorm || n === callNorm) continue
      if (n === normalizeOperatorAlias(own.weCallThem ?? '')) continue
      aliasSet.add(candidate)
    }
    if (aliasSet.size) own.aliases = [...aliasSet].sort()
    if (!own.carriesMechanics) {
      if (a.pax === true) own.carriesMechanics = 'Yes'
      else if (a.pax === false && a.cargo === true) own.carriesMechanics = 'No'
    }
    const callout = (a.callout ?? '').trim()
    if (callout) own.callout = callout
    if (a.ops_24hr === true) own.hrs24 = true
    const use = Number(a.usefulness)
    if (Number.isFinite(use) && use > 0) own.usefulness = use
    const sheetNotes = (a.notes ?? '').trim()
    if (sheetNotes && !(own.notes ?? '').includes(sheetNotes)) {
      own.notes = own.notes ? `${own.notes}\n${sheetNotes}` : sheetNotes
    }
    fresh[key] = own
  }

  for (const [key, names] of Object.entries(LEDGER_ALIASES)) {
    if (!operators.has(key)) continue
    const own = fresh[key] ?? {}
    own.aliases = [...new Set([...(own.aliases ?? []), ...names])].sort()
    fresh[key] = own
  }
  for (const [key, note] of Object.entries(EXTRA_NOTES)) {
    if (!operators.has(key)) continue
    const own = fresh[key] ?? {}
    if (!(own.notes ?? '').includes(note)) {
      own.notes = own.notes ? `${own.notes}\n${note}` : note
    }
    fresh[key] = own
  }

  // ---- aircraft ----------------------------------------------------------
  const aircraft = new Map<string, DirAircraftRow>()
  let orphanAircraft = 0
  for (const r of acRows) {
    const tail = normalizeTail(r.tail ?? '')
    if (!tail) continue
    const cert = (r.certificate ?? '').trim().toUpperCase()
    const key = cert || keyByName.get(r.operator ?? '') || ''
    if (!key || !operators.has(key)) {
      orphanAircraft++
      continue
    }
    const classIdx = AIRCRAFT_CLASSES.indexOf(
      (r.aircraft_class ?? '') as (typeof AIRCRAFT_CLASSES)[number],
    )
    const row: DirAircraftRow = [
      tail,
      classIdx >= 0 ? classIdx : AIRCRAFT_CLASSES.indexOf('Other prop'),
      r.model || r.model_as_filed || '',
      key,
      r.check ?? '',
      1,
    ]
    const [last] = parseSpotList(r.last_airport)
    const [sleeps] = parseSpotList(r.sleeps_at)
    const also = parseSpotList(r.also_sits_at)
    for (const s of [last, sleeps, ...also]) if (s) book.note(s.code, s.name)
    const flights = num(r.flights_30d) ?? 0
    const hours = num(r.hours_30d) ?? 0
    const seenOn = dayOffset(r.last_seen)
    if (seenOn >= 0 || flights > 0 || hours > 0 || sleeps || also.length) {
      row.push(
        Math.max(0, ACTIVITY_LEVELS.indexOf((r.activity_30d ?? '') as (typeof ACTIVITY_LEVELS)[number])),
        flights,
        round(hours, 1),
        seenOn,
        last?.code ?? '',
        sleeps?.code ?? '',
        sleeps ? percent(r.sleeps_share) : 0,
        also.map((s) => `${s.code}:${Math.round(Number.parseFloat(s.rest)) || 0}`).join(';'),
        (r.repeat_routes ?? '').replace(/\s*;\s*/g, '; '),
      )
      // Drop empty trailing text columns — they read back as ''.
      while (row.length > 6 && row[row.length - 1] === '') row.pop()
    }
    aircraft.set(`${tail}|${key}`, row)
  }

  // ---- carry forward anything the new files dropped, marked inactive -----
  let inactiveOperators = 0
  let inactiveAircraft = 0
  const prev = input.previousPack
  if (prev) {
    for (const row of prev.operators) {
      if (operators.has(row[0])) continue
      // Old tracking columns describe an older 30 days — keep only the listing.
      const kept = row.slice(0, 13) as DirOperatorRow
      kept[12] = 0
      operators.set(row[0], kept)
    }
    for (const row of prev.aircraft) {
      const id = `${normalizeTail(row[0])}|${row[3]}`
      if (aircraft.has(id)) continue
      const kept = row.slice(0, 6) as DirAircraftRow
      kept[5] = 0
      aircraft.set(id, kept)
    }
  }
  for (const row of operators.values()) if (row[12] === 0) inactiveOperators++
  for (const row of aircraft.values()) if (row[5] === 0) inactiveAircraft++

  // ---- routes ------------------------------------------------------------
  const routes: RoutePackRow[] = []
  let orphanRoutes = 0
  for (const r of routeRows) {
    const cert = (r.certificate ?? '').trim().toUpperCase()
    const key = cert && operators.has(cert) ? cert : (keyByName.get(r.operator ?? '') ?? '')
    const a = (r.airport_a ?? '').trim().toUpperCase()
    const b = (r.airport_b ?? '').trim().toUpperCase()
    if (!key || !a || !b) {
      orphanRoutes++
      continue
    }
    book.note(a, r.city_a ?? '')
    book.note(b, r.city_b ?? '')
    routes.push([
      key,
      a,
      b,
      num(r.nm) ?? 0,
      num(r.flights) ?? 0,
      num(r.days_flown) ?? 0,
      num(r.a_to_b) ?? 0,
      num(r.b_to_a) ?? 0,
      num(r.usual_start_hour_et) ?? -1,
      num(r.weekend_flights) ?? 0,
      (r.tails ?? '').split(',').map(normalizeTail).filter(Boolean).join(','),
      dayOffset(r.last_flown),
      Math.max(0, ROUTE_PATTERNS.indexOf((r.pattern ?? '') as (typeof ROUTE_PATTERNS)[number])),
    ])
  }
  routes.sort((x, y) => x[0].localeCompare(y[0]) || x[1].localeCompare(y[1]) || x[2].localeCompare(y[2]))

  // ---- tips --------------------------------------------------------------
  type LooseTip = Omit<TipPackRow, 8 | 14> & { source: string; date: string }
  const tipMap = new Map<string, LooseTip>()
  const unmatchedTipOperators = new Set<string>()
  for (const r of tipRows) {
    const airport = (r.airport ?? '').trim().toUpperCase()
    const name = r.operator ?? ''
    if (!airport || !name) continue
    const cert = (r.certificate ?? '').trim().toUpperCase()
    const key = cert && operators.has(cert) ? cert : (keyByName.get(name) ?? '')
    if (!key) unmatchedTipOperators.add(name)
    book.note(airport, r.city || r.airport_name || '')
    const confidence = Math.max(0, TIP_CONFIDENCES.indexOf((r.confidence ?? '') as (typeof TIP_CONFIDENCES)[number]))
    const tracked = TIP_CONFIDENCES[confidence] === 'Tracked'
    const aircraftName = r.aircraft ?? ''
    const tip = [
      airport,
      key,
      key ? '' : name,
      aircraftName,
      AIRCRAFT_CLASSES.indexOf((r.aircraft_class ?? '') as (typeof AIRCRAFT_CLASSES)[number]),
      Math.max(0, TIP_FREQUENCIES.indexOf((r.how_often ?? '') as (typeof TIP_FREQUENCIES)[number])),
      tracked ? '' : (r.tip ?? ''),
      key ? '' : (r.phone ?? ''),
      0,
      r.said_by ?? '',
      confidence,
      (r.tails ?? '').split(',').map(normalizeTail).filter(Boolean).join(','),
      num(r.plane_days_of_30),
      num(r.stays),
      0,
    ] as unknown as LooseTip
    tip.source = r.source ?? ''
    tip.date = /^\d{4}-\d{2}-\d{2}$/.test(r.date_added ?? '') ? r.date_added! : ''
    tipMap.set(tipKey(key || name, airport, aircraftName, tracked), tip)
  }
  // A tip is never deleted: one the new file dropped stays, with its old date.
  let tipsCarried = 0
  const prevTips = input.previousTips
  if (prevTips) {
    for (const row of prevTips.tips) {
      const id = tipKey(row[1] || row[2], row[0], row[3], TIP_CONFIDENCES[row[10]] === 'Tracked')
      if (tipMap.has(id)) continue
      const tip = [...row] as unknown as LooseTip
      tip.source = prevTips.sources[row[8]] ?? ''
      tip.date = prevTips.dates[row[14]] ?? ''
      tipMap.set(id, tip)
      tipsCarried++
    }
  }
  const tipList = [...tipMap.entries()].sort((x, y) => x[0].localeCompare(y[0])).map(([, t]) => t)
  const sources = [...new Set(tipList.map((t) => t.source))].sort()
  const dates = [...new Set(tipList.map((t) => t.date))].sort()
  const tips: TipPack = {
    version: 1,
    sources,
    dates,
    tips: tipList.map((t) => {
      const row = [...(t as unknown as unknown[])].slice(0, 15) as TipPackRow
      row[8] = sources.indexOf(t.source)
      row[14] = dates.indexOf(t.date)
      return row
    }),
  }

  // ---- owner seed: what is already on file always wins -------------------
  const seed: OwnerSeed = {}
  const previousSeed = input.previousSeed ?? {}
  for (const key of new Set([...Object.keys(fresh), ...Object.keys(previousSeed)])) {
    const merged = { ...(fresh[key] ?? {}), ...(previousSeed[key] ?? {}) }
    if (Object.keys(merged).length) seed[key] = orderOwner(merged)
  }
  const ownerConflicts: OwnerConflict[] = []
  const CONFLICT_FIELDS: OwnerConflict['field'][] = ['status', 'weCallThem', 'carriesMechanics', 'phone', 'contact', 'notes']
  const digits = (v: string) => v.replace(/\D/g, '')
  for (const key of Object.keys(fromFile).sort()) {
    const kept = seed[key] ?? {}
    for (const field of CONFLICT_FIELDS) {
      const inFile = String(fromFile[key]![field] ?? '')
      const onFile = String(kept[field] ?? '')
      if (!inFile || !onFile || inFile === onFile) continue
      if (field === 'notes' && onFile.includes(inFile)) continue
      if (field === 'phone' && digits(inFile) === digits(onFile)) continue
      // A second number already written into the note is not news.
      if (field === 'phone' && String(kept.notes ?? '').includes(inFile)) continue
      ownerConflicts.push({ key, operator: operators.get(key)?.[1] ?? key, field, onFile, inFile })
    }
  }

  // ---- spots: everything the packs point at, plus what was there before --
  const spots: Record<string, DirSpotRow> = {}
  const allSpots = new Map(book.spots)
  for (const [code, row] of Object.entries(prev?.spots ?? {})) {
    if (!allSpots.has(code)) allSpots.set(code, row)
  }
  for (const code of [...allSpots.keys()].sort()) spots[code] = allSpots.get(code)!
  const spotsUnplaced = Object.keys(spots).filter((c) => spots[c]![1] == null)

  const pack: DirectoryPack = {
    version: 2,
    ...(tracking ? { tracking } : {}),
    spots,
    operators: [...operators.values()].sort((a, b) => a[0].localeCompare(b[0])),
    aircraft: [...aircraft.values()].sort(
      (a, b) => a[0].localeCompare(b[0]) || a[3].localeCompare(b[3]),
    ),
  }

  return {
    pack,
    seed: sortKeys(seed),
    routes: { version: 1, routes },
    tips,
    report: {
      operators: pack.operators.length,
      aircraft: pack.aircraft.length,
      inactiveOperators,
      inactiveAircraft,
      ownerEntries: Object.keys(seed).length,
      approvedMatches,
      orphanAircraft,
      spots: Object.keys(spots).length,
      spotsUnplaced,
      routes: routes.length,
      orphanRoutes,
      tips: tips.tips.length,
      tipsCarried,
      tipOperatorsUnmatched: [...unmatchedTipOperators].sort(),
      ownerConflicts,
    },
  }
}

const rowLines = (list: readonly unknown[][]) => list.map((r) => `    ${JSON.stringify(r)}`).join(',\n')

/** One row per line — small diffs, and identical bytes for identical input. */
export function serializeDirectoryPack(pack: DirectoryPack): string {
  const spots = Object.entries(pack.spots ?? {})
    .map(([code, row]) => `    ${JSON.stringify(code)}: ${JSON.stringify(row)}`)
    .join(',\n')
  return `{
  "version": ${pack.version},${pack.tracking ? `\n  "tracking": ${JSON.stringify(pack.tracking)},` : ''}
  "spots": {
${spots}
  },
  "operators": [
${rowLines(pack.operators)}
  ],
  "aircraft": [
${rowLines(pack.aircraft)}
  ]
}
`
}

export function serializeRoutePack(pack: RoutePack): string {
  return `{
  "version": ${pack.version},
  "routes": [
${rowLines(pack.routes)}
  ]
}
`
}

export function serializeTipPack(pack: TipPack): string {
  return `{
  "version": ${pack.version},
  "sources": ${JSON.stringify(pack.sources)},
  "dates": ${JSON.stringify(pack.dates)},
  "tips": [
${rowLines(pack.tips)}
  ]
}
`
}

export function serializeOwnerSeed(seed: OwnerSeed): string {
  return `${JSON.stringify(seed, null, 2)}\n`
}
