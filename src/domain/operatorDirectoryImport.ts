/**
 * Build the operator directory pack + the first owner seed from the source
 * files. Pure TypeScript — `scripts/import-operator-directory.ts` does the I/O.
 *
 * Guarantees (each has a test):
 *  - Same files in → byte-identical output. No timestamps, stable ordering.
 *  - A refresh adds new operators and tails and marks missing ones inactive.
 *    Nothing is deleted.
 *  - Owner fields already on file are never overwritten; a refresh may only
 *    fill a field that was empty.
 *  - Aircraft are tied to an operator by certificate + tail (operator name +
 *    tail for carriers with no Part 135 certificate), never by tail alone.
 */

import {
  AIRCRAFT_CLASSES,
  normalizeOperatorAlias,
  type DirAircraftRow,
  type DirOperatorRow,
  type DirectoryPack,
  type OperatorStatus,
  type OwnerFields,
  type OwnerSeed,
  type YesNoUnknown,
} from './operatorDirectory'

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
}

export type DirectoryImportInput = {
  operatorsCsv: string
  aircraftCsv: string
  approved?: ApprovedSheetRow[]
  /** ICAO / FAA id → location, to place approved-sheet bases. */
  airports?: Record<string, AirportCoords>
  previousPack?: DirectoryPack | null
  previousSeed?: OwnerSeed | null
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
}

export type DirectoryImportResult = {
  pack: DirectoryPack
  seed: OwnerSeed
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

export function buildOperatorDirectory(
  input: DirectoryImportInput,
): DirectoryImportResult {
  const opRows = parseCsvRecords(input.operatorsCsv)
  const acRows = parseCsvRecords(input.aircraftCsv)
  const approved = input.approved ?? []
  const airports = input.airports ?? {}

  // ---- operators from the FAA-based file ---------------------------------
  const operators = new Map<string, DirOperatorRow>()
  const fresh: OwnerSeed = {}
  const keyByName = new Map<string, string>()

  for (const r of opRows) {
    const name = r.operator ?? ''
    if (!name) continue
    const key = operatorKeyFor(r.certificate ?? '', name)
    operators.set(key, [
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
    ])
    if (!keyByName.has(name)) keyByName.set(name, key)

    const status = STATUS_FROM_CSV[(r.status ?? '').toLowerCase()]
    const carries = yesNoUnknown(r.carries_mechanics)
    const own = compact<OwnerFields>({
      status,
      weCallThem: r.we_call_them || undefined,
      carriesMechanics: carries === 'Unknown' ? undefined : carries,
      phone: r.phone || undefined,
      phoneConfirmed: (r.phone_confirmed ?? '').toLowerCase() === 'yes' ? true : undefined,
      notes: r.notes || undefined,
    })
    if (Object.keys(own).length) fresh[key] = own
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
    // "N-4827K" and "N325CT Exclusive Use" are the same tails as N4827K / N325CT.
    const tail = ((r.tail ?? '').trim().toUpperCase().split(/\s+/)[0] ?? '').replace(/[^A-Z0-9]/g, '')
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
    aircraft.set(`${tail}|${key}`, [
      tail,
      classIdx >= 0 ? classIdx : AIRCRAFT_CLASSES.indexOf('Other prop'),
      r.model || r.model_as_filed || '',
      key,
      r.check ?? '',
      1,
    ])
  }

  // ---- carry forward anything the new files dropped, marked inactive -----
  let inactiveOperators = 0
  let inactiveAircraft = 0
  const prev = input.previousPack
  if (prev) {
    for (const row of prev.operators) {
      if (operators.has(row[0])) continue
      const kept = [...row] as DirOperatorRow
      kept[12] = 0
      operators.set(row[0], kept)
    }
    for (const row of prev.aircraft) {
      const id = `${row[0]}|${row[3]}`
      if (aircraft.has(id)) continue
      const kept = [...row] as DirAircraftRow
      kept[5] = 0
      aircraft.set(id, kept)
    }
  }
  for (const row of operators.values()) if (row[12] === 0) inactiveOperators++
  for (const row of aircraft.values()) if (row[5] === 0) inactiveAircraft++

  // ---- owner seed: what is already on file always wins -------------------
  const seed: OwnerSeed = {}
  const previousSeed = input.previousSeed ?? {}
  for (const key of new Set([...Object.keys(fresh), ...Object.keys(previousSeed)])) {
    const merged = { ...(fresh[key] ?? {}), ...(previousSeed[key] ?? {}) }
    if (Object.keys(merged).length) seed[key] = orderOwner(merged)
  }

  const pack: DirectoryPack = {
    version: 1,
    operators: [...operators.values()].sort((a, b) => a[0].localeCompare(b[0])),
    aircraft: [...aircraft.values()].sort(
      (a, b) => a[0].localeCompare(b[0]) || a[3].localeCompare(b[3]),
    ),
  }

  return {
    pack,
    seed: sortKeys(seed),
    report: {
      operators: pack.operators.length,
      aircraft: pack.aircraft.length,
      inactiveOperators,
      inactiveAircraft,
      ownerEntries: Object.keys(seed).length,
      approvedMatches,
      orphanAircraft,
    },
  }
}

/** One row per line — small diffs, and identical bytes for identical input. */
export function serializeDirectoryPack(pack: DirectoryPack): string {
  const rows = (list: unknown[][]) =>
    list.map((r) => `    ${JSON.stringify(r)}`).join(',\n')
  return `{
  "version": ${pack.version},
  "operators": [
${rows(pack.operators)}
  ],
  "aircraft": [
${rows(pack.aircraft)}
  ]
}
`
}

export function serializeOwnerSeed(seed: OwnerSeed): string {
  return `${JSON.stringify(seed, null, 2)}\n`
}
