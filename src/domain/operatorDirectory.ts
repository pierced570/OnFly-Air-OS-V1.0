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
export const CONFIRMED_BASE_BASES = ['Checked', 'Recent flights', 'OnFly list']

export function isBaseConfirmed(basis: string): boolean {
  return CONFIRMED_BASE_BASES.includes(basis)
}

// ---------------------------------------------------------------------------
// Directory pack (compact rows — ~1,400 operators, ~8,700 aircraft)
// ---------------------------------------------------------------------------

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
]

export type DirectoryPack = {
  version: 1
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

export type FinderAircraft = {
  tail: string
  cls: AircraftClass
  model: string
  check: string
  active: boolean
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
  base: string
  baseBasis: string
  baseConfirmed: boolean
  lat: number | null
  lon: number | null
  region: string
  faaOffice: string
  flights30d: number | null
  active: boolean
  status: OperatorStatus
  weCallThem: string
  aliases: string[]
  carriesMechanics: YesNoUnknown
  cargoDoor: YesNoUnknown
  notes: string
  phone: string
  phoneConfirmed: boolean
  callout: string
  hrs24: boolean
  usefulness: number | null
  aircraft: FinderAircraft[]
  classCounts: Partial<Record<AircraftClass, number>>
}

export type FinderIndex = {
  operators: FinderOperator[]
  byKey: Map<string, FinderOperator>
  /** Normalised name / alias → operator keys. */
  byAlias: Map<string, string[]>
  /** Tail → operator keys (a tail can sit on two certificates). */
  byTail: Map<string, string[]>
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

  for (const row of pack.operators) {
    const [key, name, part, packWorkType, hide, base, baseBasis, lat, lon, region, faaOffice, flights30d, active] = row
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
    const op: FinderOperator = {
      key,
      name,
      displayName: weCallThem || name,
      certificate: certificateOfKey(key),
      part,
      workType,
      // A relabel away from "Likely VIP" brings the operator back into view.
      hidden: own.workType ? workType === 'Likely VIP' : hide === 1,
      base,
      baseBasis,
      baseConfirmed: isBaseConfirmed(baseBasis),
      lat,
      lon,
      region,
      faaOffice,
      flights30d,
      active: active === 1,
      status: own.status ?? 'New',
      weCallThem,
      aliases: own.aliases ?? [],
      carriesMechanics,
      cargoDoor: own.cargoDoor ?? 'Unknown',
      notes: own.notes?.trim() ?? '',
      phone: own.phone?.trim() ?? '',
      phoneConfirmed: own.phoneConfirmed === true,
      callout: own.callout?.trim() ?? '',
      hrs24: own.hrs24 === true,
      usefulness: typeof own.usefulness === 'number' ? own.usefulness : null,
      aircraft: [],
      classCounts: {},
    }
    byKey.set(key, op)
    operators.push(op)
  }

  const byTail = new Map<string, string[]>()
  for (const [tail, classIdx, model, operatorKey, check, active] of pack.aircraft) {
    const op = byKey.get(operatorKey)
    if (!op) continue
    const cls = AIRCRAFT_CLASSES[classIdx] ?? 'Other prop'
    op.aircraft.push({ tail, cls, model, check, active: active === 1 })
    if (active === 1) op.classCounts[cls] = (op.classCounts[cls] ?? 0) + 1
    const list = byTail.get(tail)
    if (list) {
      if (!list.includes(operatorKey)) list.push(operatorKey)
    } else {
      byTail.set(tail, [operatorKey])
    }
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

  return { operators, byKey, byAlias, byTail }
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
