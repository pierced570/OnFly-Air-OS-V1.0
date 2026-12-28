/**
 * Operator directory — every Part 135 certificate holder (plus the big Part 121
 * cargo carriers) with its tails, joined to what OnFly itself knows about them.
 *
 * Two layers, kept apart on purpose:
 *  - the DIRECTORY PACK is reference data rebuilt from the FAA-based files
 *    (`scripts/import-operator-directory.ts`). A refresh may add tails and mark
 *    missing ones inactive; it never touches the second layer.
 *  - OWNER FIELDS are OnFly's own knowledge — status, the name we call them,
 *    notes, phone, whether they carry mechanics. Seeded once from the files,
 *    then edited in the app.
 *
 * Internal only: none of this goes to clients or to other operators.
 * Pure TypeScript.
 */

/** The seven working classes, cheapest first, then the freighter catch-all. */
export const AIRCRAFT_CLASSES = [
  'Single-engine piston',
  'Twin piston',
  'Single-engine turboprop',
  'Twin turboprop',
  'Light jet',
  'Midsize jet',
  'Heavy jet',
  'Other prop',
] as const

export type AircraftClass = (typeof AIRCRAFT_CLASSES)[number]

/** Classes offered as filters. "Other prop" freighters stay search-only. */
export const FILTER_CLASSES: AircraftClass[] = AIRCRAFT_CLASSES.slice(0, 7)

export const CLASS_SHORT: Record<AircraftClass, string> = {
  'Single-engine piston': 'SE piston',
  'Twin piston': 'Twin piston',
  'Single-engine turboprop': 'SE turboprop',
  'Twin turboprop': 'Twin turboprop',
  'Light jet': 'Light jet',
  'Midsize jet': 'Mid jet',
  'Heavy jet': 'Heavy jet',
  'Other prop': 'Other prop',
}

export function classOrder(c: AircraftClass): number {
  return AIRCRAFT_CLASSES.indexOf(c)
}

export const OPERATOR_STATUSES = [
  'Approved',
  'Used before',
  'Want to work with',
  'Cargo only',
  'New',
  'Declined',
] as const

export type OperatorStatus = (typeof OPERATOR_STATUSES)[number]

export type YesNoUnknown = 'Yes' | 'No' | 'Unknown'

export const WORK_TYPES = [
  'Not sorted',
  'Cargo',
  'Medevac',
  'Medevac and cargo',
  'Likely VIP',
] as const

/**
 * How far a base location can be trusted. `Checked` and `Recent flights` are
 * good; `OnFly list` is the airport on OnFly's own approved sheet; the rest
 * are rough and show as "base not confirmed".
 */
export const CONFIRMED_BASE_BASES = ['Checked', 'Recent flights', 'OnFly list', 'Flight tracking']

export function isBaseConfirmed(basis: string): boolean {
  return CONFIRMED_BASE_BASES.includes(basis)
}

/**
 * How much an operator or one tail flew in the tracked 30 days. `Flying a lot`
 * is 40 hours or more, `Steady` 15 to 40, `Light` under 15 (per tail seen for
 * an operator). `Not seen` does not mean parked: older aircraft may not
 * broadcast and small airports have thin coverage.
 */
export const ACTIVITY_LEVELS = ['Not seen', 'Light', 'Steady', 'Flying a lot'] as const
export type ActivityLevel = (typeof ACTIVITY_LEVELS)[number]

export function activityForHours(hours: number | null | undefined, seen: boolean): ActivityLevel {
  if (!seen) return 'Not seen'
  const h = hours ?? 0
  return h >= 40 ? 'Flying a lot' : h >= 15 ? 'Steady' : 'Light'
}

/** Shown wherever tracked data appears. */
export const TRACKING_CAVEAT = 'Tracking shows where a plane has been, never that it is available.'
export const TRACKING_CREDIT = 'Flight data: adsb.lol'

/** Tracked and listed bases farther apart than this count as disagreeing. */
export const BASE_DISAGREE_NM = 25

// ---------------------------------------------------------------------------
// Directory pack (compact rows — ~1,400 operators, ~8,700 aircraft)
// ---------------------------------------------------------------------------

/**
 * An airport (or strip) a tracked aircraft was seen at, keyed in the pack by
 * the code the tracking file uses ("IAD", "OH22", "US-7067").
 */
export type DirSpotRow = [
  /** Town as the tracking file names it. */
  name: string,
  lat: number | null,
  lon: number | null,
  /** Matching id in the app's airport catalog, '' when none. */
  icao: string,
  /** Two-letter state or province when known. */
  state: string,
]

export type DirOperatorRow = [
  /** FAA certificate designator, or `x:<slug>` when there is none. */
  key: string,
  /** Name on the certificate. */
  name: string,
  /** '135', '121', or '' (not on an FAA list we hold). */
  part: string,
  workType: string,
  /** 1 = hidden by default (likely VIP-only). */
  hide: 0 | 1,
  base: string,
  baseBasis: string,
  lat: number | null,
  lon: number | null,
  region: string,
  faaOffice: string,
  flights30d: number | null,
  /** 0 = dropped from the latest files; kept so history still resolves. */
  active: 0 | 1,
  // ---- 30-day tracking; absent when the operator was not seen ----
  hours30d?: number | null,
  tailsSeen30d?: number | null,
  /** Index into ACTIVITY_LEVELS. */
  activity?: number,
  /** Spot code where most of their tracked plane-days were spent. */
  trackedBase?: string,
  /** Share of plane-days at the tracked base, 0–100. */
  trackedShare?: number,
  /** Other places their planes sat: "OPF:4;HPN:2" (spot code : plane-days). */
  away?: string,
]

export type DirAircraftRow = [
  tail: string,
  /** Index into AIRCRAFT_CLASSES. */
  classIdx: number,
  model: string,
  operatorKey: string,
  /** Caveat from the source, e.g. "Registered to them, not proof it is flying." */
  check: string,
  active: 0 | 1,
  // ---- 30-day tracking; absent when the tail was not seen ----
  /** Index into ACTIVITY_LEVELS. */
  activity?: number,
  flights30d?: number,
  hours30d?: number,
  /** Days after `tracking.from` it was last seen; -1 when never. */
  lastSeen?: number,
  /** Spot code where it was last seen on the ground. */
  lastAirport?: string,
  /** Spot code where it spends most nights. */
  sleepsAt?: string,
  /** Share of nights at `sleepsAt`, 0–100. */
  sleepsShare?: number,
  /** Other places it sits: "OPF:18;HPN:9" (spot code : percent of nights). */
  alsoSits?: string,
  /** Routes it repeats: "APF-BUF x3; BNA-MEM x3". */
  repeatRoutes?: string,
]

export type TrackingWindow = {
  /** First and last day covered, YYYY-MM-DD. */
  from: string
  to: string
  source: string
}

export type DirectoryPack = {
  version: 1 | 2
  /** The 30 days the tracking columns cover. */
  tracking?: TrackingWindow
  /** Places tracked aircraft were seen, by the code the tracking file uses. */
  spots?: Record<string, DirSpotRow>
  operators: DirOperatorRow[]
  aircraft: DirAircraftRow[]
}

/** OnFly's own knowledge about one operator. Every field optional. */
export type OwnerFields = {
  status?: OperatorStatus
  /** The name OnFly uses day to day (Sonrise for B & F Aviation Inc). */
  weCallThem?: string
  /** Other spellings seen in the ledger and call lists. */
  aliases?: string[]
  carriesMechanics?: YesNoUnknown
  cargoDoor?: YesNoUnknown
  /** Relabel of the directory's work type (e.g. Likely VIP → Cargo). */
  workType?: string
  notes?: string
  phone?: string
  /** True once a real call got through on this number. */
  phoneConfirmed?: boolean
  /** Who to ask for: a name, a desk, an email. */
  contact?: string
  /** From the approved sheet: typical call-out time, e.g. "1.5Hrs". */
  callout?: string
  hrs24?: boolean
  /** From the approved sheet: 1–10, higher is better. */
  usefulness?: number
}

export type OwnerSeed = Record<string, OwnerFields>

// ---------------------------------------------------------------------------
// Joined view used by the finder
// ---------------------------------------------------------------------------

/** One place tracked aircraft sit, joined to the app's airport catalog. */
export type FinderSpot = {
  /** Code as the tracking file has it: "IAD", "OH22", "US-7067". */
  code: string
  /** Town. */
  name: string
  state: string
  lat: number | null
  lon: number | null
  /** Id in the app's airport catalog, '' when it is not there. */
  icao: string
  /** "Dulles, VA (IAD)". */
  label: string
}

export type FinderAircraft = {
  tail: string
  cls: AircraftClass
  model: string
  check: string
  active: boolean
  activity: ActivityLevel
  flights30d: number
  hours30d: number
  /** YYYY-MM-DD it was last seen, '' when never. */
  lastSeen: string
  /** Spot codes; '' when unknown. */
  lastAirport: string
  sleepsAt: string
  /** Share of nights at `sleepsAt`, 0–100. */
  sleepsShare: number
  alsoSits: { code: string; pct: number }[]
  repeatRoutes: string
}

/** One place an operator's planes really sit, from tracking. */
export type OperatorSpot = {
  spot: FinderSpot
  /** Tails that spend most nights here. */
  sleeps: FinderAircraft[]
  /** Tails that also sit here, with the share of their nights. */
  sits: { aircraft: FinderAircraft; pct: number }[]
  /** Plane-days the operator spent here in the 30 days, when the file says. */
  planeDays: number | null
  /** This is where most of the operator's tracked plane-days were. */
  tracked: boolean
}

export type FinderOperator = {
  key: string
  /** Certificate name. */
  name: string
  /** Name to show first: what OnFly calls them, else the certificate name. */
  displayName: string
  /** FAA certificate designator, '' when none. */
  certificate: string
  part: string
  workType: string
  /** Hidden from the call list unless "Show hidden" is on. */
  hidden: boolean
  /**
   * The base to show and measure from: where tracking says the planes sit when
   * there is one, otherwise the base on the FAA-based file.
   */
  base: string
  baseBasis: string
  baseConfirmed: boolean
  lat: number | null
  lon: number | null
  /** The base on the FAA-based file, kept when tracking says otherwise. */
  listedBase: string
  listedBasis: string
  listedLat: number | null
  listedLon: number | null
  /** Spot code of the tracked base, '' when the operator was not tracked. */
  trackedCode: string
  /** Share of tracked plane-days at the tracked base, 0–100. */
  trackedShare: number | null
  /** True when the tracked base and the listed base are different places. */
  baseDisagrees: boolean
  region: string
  faaOffice: string
  flights30d: number | null
  hours30d: number | null
  tailsSeen30d: number | null
  activity: ActivityLevel
  active: boolean
  status: OperatorStatus
  weCallThem: string
  aliases: string[]
  carriesMechanics: YesNoUnknown
  cargoDoor: YesNoUnknown
  notes: string
  phone: string
  phoneConfirmed: boolean
  contact: string
  callout: string
  hrs24: boolean
  usefulness: number | null
  aircraft: FinderAircraft[]
  classCounts: Partial<Record<AircraftClass, number>>
  /** Where their planes really sit, most plane-time first. */
  spots: OperatorSpot[]
}

export type FinderIndex = {
  operators: FinderOperator[]
  byKey: Map<string, FinderOperator>
  /** Normalised name / alias → operator keys. */
  byAlias: Map<string, string[]>
  /** Tail → operator keys (a tail can sit on two certificates). */
  byTail: Map<string, string[]>
  /** Spot code → place. */
  spots: Map<string, FinderSpot>
  tracking: TrackingWindow | null
}

const CORP_WORDS = new Set([
  'inc',
  'incorporated',
  'llc',
  'ltd',
  'limited',
  'co',
  'corp',
  'corporation',
  'company',
  'the',
  'of',
  'and',
  'dba',
  'lp',
  'llp',
])

/**
 * Name key for matching: lowercase, punctuation out, company suffixes out, and
 * any trailing contact tag out ("Contrail - Charlie", "FedAir (Mario)").
 */
export function normalizeOperatorAlias(raw: string): string {
  const cleaned = raw
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+-\s+.*$/, ' ')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
  return cleaned
    .split(/\s+/)
    .filter((t) => t && !CORP_WORDS.has(t))
    .join(' ')
}

/** `x:` keys mean "no FAA certificate" — never show them as one. */
export function certificateOfKey(key: string): string {
  return key.startsWith('x:') ? '' : key
}

function mergeOwner(a: OwnerFields | undefined, b: OwnerFields | undefined): OwnerFields {
  const out: OwnerFields = { ...(a ?? {}) }
  for (const [k, v] of Object.entries(b ?? {})) {
    if (v === undefined) continue
    ;(out as Record<string, unknown>)[k] = v
  }
  return out
}

export function spotLabel(code: string, name: string, state: string): string {
  if (!name) return code
  return state ? `${name}, ${state} (${code})` : `${name} (${code})`
}

/** "OPF:18;HPN:9" → [{ code: 'OPF', n: 18 }, …]. */
export function parseSpotCounts(text: string | undefined | null): { code: string; n: number }[] {
  const out: { code: string; n: number }[] = []
  for (const part of (text ?? '').split(';')) {
    const i = part.lastIndexOf(':')
    if (i <= 0) continue
    const n = Number(part.slice(i + 1))
    out.push({ code: part.slice(0, i), n: Number.isFinite(n) ? n : 0 })
  }
  return out
}

/** `tracking.from` plus a day offset, as YYYY-MM-DD. */
export function trackingDay(from: string | undefined, offset: number | undefined): string {
  if (!from || offset == null || offset < 0) return ''
  const t = Date.parse(`${from}T00:00:00Z`)
  if (!Number.isFinite(t)) return ''
  return new Date(t + offset * 86_400_000).toISOString().slice(0, 10)
}

/** Great-circle NM; local copy so this file stays import-free. */
function nmBetween(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = (d: number) => (d * Math.PI) / 180
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(a)))
}

/**
 * Join the directory pack with OnFly's own fields.
 * `edits` (made in the app) win over `seed` (loaded from the files).
 */
export function buildFinderIndex(
  pack: DirectoryPack,
  seed: OwnerSeed = {},
  edits: OwnerSeed = {},
): FinderIndex {
  const byKey = new Map<string, FinderOperator>()
  const operators: FinderOperator[] = []

  const spots = new Map<string, FinderSpot>()
  for (const [code, row] of Object.entries(pack.spots ?? {})) {
    const [name, lat, lon, icao, state] = row
    spots.set(code, { code, name, state, lat, lon, icao, label: spotLabel(code, name, state) })
  }
  /** A code the pack never described still gets a place to hang tails on. */
  const spotFor = (code: string): FinderSpot => {
    let spot = spots.get(code)
    if (!spot) {
      spot = { code, name: '', state: '', lat: null, lon: null, icao: '', label: code }
      spots.set(code, spot)
    }
    return spot
  }
  const spotMaps = new Map<string, Map<string, OperatorSpot>>()
  const opSpot = (operatorKey: string, code: string): OperatorSpot => {
    let map = spotMaps.get(operatorKey)
    if (!map) {
      map = new Map()
      spotMaps.set(operatorKey, map)
    }
    let entry = map.get(code)
    if (!entry) {
      entry = { spot: spotFor(code), sleeps: [], sits: [], planeDays: null, tracked: false }
      map.set(code, entry)
    }
    return entry
  }

  for (const row of pack.operators) {
    const [key, name, part, packWorkType, hide, listedBase, listedBasis, listedLat, listedLon, region, faaOffice, flights30d, active] = row
    const hours30d = row[13] ?? null
    const tailsSeen30d = row[14] ?? null
    const trackedCode = row[16] ?? ''
    const own = mergeOwner(seed[key], edits[key])
    const workType = own.workType?.trim() || packWorkType || 'Not sorted'
    // Part 121 freighter operators carry freight only unless OnFly says otherwise.
    const freighter = part === '121' && /cargo/i.test(workType)
    const carriesMechanics: YesNoUnknown =
      own.carriesMechanics && own.carriesMechanics !== 'Unknown'
        ? own.carriesMechanics
        : freighter
          ? 'No'
          : 'Unknown'
    const weCallThem = own.weCallThem?.trim() ?? ''

    // Where tracking and the file disagree, show the tracked base and keep the other.
    const tracked = trackedCode ? spotFor(trackedCode) : null
    const trackedPlaced = tracked != null && tracked.lat != null && tracked.lon != null
    const baseDisagrees =
      tracked != null &&
      Boolean(listedBase) &&
      (trackedPlaced && listedLat != null && listedLon != null
        ? nmBetween(tracked.lat!, tracked.lon!, listedLat, listedLon) > BASE_DISAGREE_NM
        : false)
    const useTracked = tracked != null && (trackedPlaced || listedLat == null || listedLon == null)
    const baseBasis = useTracked ? 'Flight tracking' : listedBasis

    const op: FinderOperator = {
      key,
      name,
      displayName: weCallThem || name,
      certificate: certificateOfKey(key),
      part,
      workType,
      // A relabel away from "Likely VIP" brings the operator back into view.
      hidden: own.workType ? workType === 'Likely VIP' : hide === 1,
      base: useTracked ? tracked!.label : listedBase,
      baseBasis,
      baseConfirmed: isBaseConfirmed(baseBasis),
      lat: useTracked ? tracked!.lat : listedLat,
      lon: useTracked ? tracked!.lon : listedLon,
      listedBase,
      listedBasis,
      listedLat,
      listedLon,
      trackedCode,
      trackedShare: trackedCode ? (row[17] ?? null) : null,
      baseDisagrees,
      region,
      faaOffice,
      flights30d,
      hours30d,
      tailsSeen30d,
      activity: ACTIVITY_LEVELS[row[15] ?? 0] ?? 'Not seen',
      active: active === 1,
      status: own.status ?? 'New',
      weCallThem,
      aliases: own.aliases ?? [],
      carriesMechanics,
      cargoDoor: own.cargoDoor ?? 'Unknown',
      notes: own.notes?.trim() ?? '',
      phone: own.phone?.trim() ?? '',
      phoneConfirmed: own.phoneConfirmed === true,
      contact: own.contact?.trim() ?? '',
      callout: own.callout?.trim() ?? '',
      hrs24: own.hrs24 === true,
      usefulness: typeof own.usefulness === 'number' ? own.usefulness : null,
      aircraft: [],
      classCounts: {},
      spots: [],
    }
    byKey.set(key, op)
    operators.push(op)

    if (trackedCode) opSpot(key, trackedCode).tracked = true
    for (const { code, n } of parseSpotCounts(row[18])) opSpot(key, code).planeDays = n
  }

  const byTail = new Map<string, string[]>()
  for (const row of pack.aircraft) {
    const [tail, classIdx, model, operatorKey, check, active] = row
    const op = byKey.get(operatorKey)
    if (!op) continue
    const cls = AIRCRAFT_CLASSES[classIdx] ?? 'Other prop'
    const ac: FinderAircraft = {
      tail,
      cls,
      model,
      check,
      active: active === 1,
      activity: ACTIVITY_LEVELS[row[6] ?? 0] ?? 'Not seen',
      flights30d: row[7] ?? 0,
      hours30d: row[8] ?? 0,
      lastSeen: trackingDay(pack.tracking?.from, row[9]),
      lastAirport: row[10] ?? '',
      sleepsAt: row[11] ?? '',
      sleepsShare: row[12] ?? 0,
      alsoSits: parseSpotCounts(row[13]).map(({ code, n }) => ({ code, pct: n })),
      repeatRoutes: row[14] ?? '',
    }
    op.aircraft.push(ac)
    if (ac.active) {
      op.classCounts[cls] = (op.classCounts[cls] ?? 0) + 1
      if (ac.sleepsAt) opSpot(operatorKey, ac.sleepsAt).sleeps.push(ac)
      for (const s of ac.alsoSits) opSpot(operatorKey, s.code).sits.push({ aircraft: ac, pct: s.pct })
    }
    const list = byTail.get(tail)
    if (list) {
      if (!list.includes(operatorKey)) list.push(operatorKey)
    } else {
      byTail.set(tail, [operatorKey])
    }
  }

  // Most plane-time first: the tracked base, then by tails that sleep there.
  const weight = (s: OperatorSpot) =>
    (s.tracked ? 1e6 : 0) + s.sleeps.length * 1000 + (s.planeDays ?? 0) * 10 + s.sits.length
  for (const [key, map] of spotMaps) {
    const op = byKey.get(key)
    if (op) op.spots = [...map.values()].sort((a, b) => weight(b) - weight(a) || a.spot.code.localeCompare(b.spot.code))
  }

  const byAlias = new Map<string, string[]>()
  for (const op of operators) {
    const names = new Set(
      [op.name, op.weCallThem, ...op.aliases]
        .map((n) => normalizeOperatorAlias(n))
        .filter(Boolean),
    )
    for (const n of names) {
      const list = byAlias.get(n)
      if (list) list.push(op.key)
      else byAlias.set(n, [op.key])
    }
  }

  return { operators, byKey, byAlias, byTail, spots, tracking: pack.tracking ?? null }
}

/** Tier 1 = approved or used before, 2 = wanted, 3 = new, 9 = declined. */
export function statusTier(status: OperatorStatus): 1 | 2 | 3 | 9 {
  switch (status) {
    case 'Approved':
    case 'Used before':
      return 1
    case 'Want to work with':
    case 'Cargo only':
      return 2
    case 'Declined':
      return 9
    default:
      return 3
  }
}

/** True when OnFly has worked with, approved, or flagged interest in them. */
export function isKnownToOnFly(op: FinderOperator): boolean {
  return statusTier(op.status) <= 2
}

const GENERIC_WORDS = new Set([
  'aviation',
  'air',
  'airlines',
  'airline',
  'airways',
  'charter',
  'charters',
  'jet',
  'jets',
  'services',
  'service',
  'flight',
  'flying',
  'aircraft',
  'freight',
  'cargo',
  'group',
])

const MAX_LOOSE_MATCHES = 4

/**
 * Find the operator behind a free-typed name (ledger vendor, call-list row).
 * Exact alias match first. Failing that, a looser match on the distinctive
 * words — but only among operators OnFly already knows, and only when exactly
 * one fits, so "Royal Air" never lands on a stranger.
 */
export function resolveOperatorByName(
  index: FinderIndex,
  rawName: string,
): FinderOperator | null {
  const norm = normalizeOperatorAlias(rawName)
  if (!norm) return null
  const exact = index.byAlias.get(norm)
  if (exact?.length) {
    if (exact.length === 1) return index.byKey.get(exact[0]!) ?? null
    const known = exact
      .map((k) => index.byKey.get(k)!)
      .filter((o) => isKnownToOnFly(o))
    return known.length === 1 ? known[0]! : null
  }
  const tokens = norm.split(' ').filter((t) => !GENERIC_WORDS.has(t))
  if (!tokens.length) return null
  const hits = new Set<string>()
  const everyone = new Set<string>()
  for (const [alias, keys] of index.byAlias) {
    const words = alias.split(' ')
    if (!tokens.every((t) => words.includes(t))) continue
    for (const k of keys) {
      everyone.add(k)
      const op = index.byKey.get(k)
      if (op && isKnownToOnFly(op)) hits.add(k)
    }
  }
  // A word half the industry uses ("Executive", "Premier") identifies nobody.
  if (everyone.size > MAX_LOOSE_MATCHES) return null
  return hits.size === 1 ? (index.byKey.get([...hits][0]!) ?? null) : null
}

export type NameCandidates = {
  /** Operators whose certificate name, "we call them" name or alias is this name. */
  exact: string[]
  /** Operators whose name shares this name's distinctive words. Never a sure match. */
  loose: string[]
}

/**
 * Every operator a name could belong to, for a caller that shows the answer
 * to a person instead of acting on it. Same rules as `resolveOperatorByName`:
 * company suffixes are dropped, words half the industry uses are not
 * distinctive, and a name that fits more than a handful of operators
 * identifies nobody. The loose match works both ways round: "Test" finds
 * "Test Air Charter", and "Test Air of Ohio" finds "Test Air", but only when
 * both names start with the same distinctive word, so a name does not land on
 * an operator just because one of its later words is that operator's name.
 */
export function operatorNameCandidates(index: FinderIndex, rawName: string): NameCandidates {
  const norm = normalizeOperatorAlias(rawName)
  if (!norm) return { exact: [], loose: [] }
  const exact = [...(index.byAlias.get(norm) ?? [])]
  const words = norm.split(' ')
  const tokens = words.filter((t) => !GENERIC_WORDS.has(t))
  if (!tokens.length) return { exact, loose: [] }
  const loose = new Set<string>()
  for (const [alias, keys] of index.byAlias) {
    if (alias === norm) continue
    const theirWords = alias.split(' ')
    const theirTokens = theirWords.filter((t) => !GENERIC_WORDS.has(t))
    const oursInTheirs = tokens.every((t) => theirWords.includes(t))
    const theirsInOurs =
      theirTokens.length > 0 && theirTokens[0] === tokens[0] && theirTokens.every((t) => words.includes(t))
    if (!oursInTheirs && !theirsInOurs) continue
    for (const k of keys) if (!exact.includes(k)) loose.add(k)
  }
  // A word half the industry uses ("Executive", "Premier") identifies nobody.
  return { exact, loose: loose.size > MAX_LOOSE_MATCHES ? [] : [...loose] }
}
