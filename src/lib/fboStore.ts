/**
 * Session FBO directory (schema: fbos + airports) — syncs to Supabase when configured.
 */

export type FboRow = {
  id: string
  name: string
  airport_icao: string
  phone: string
  after_hours_phone: string
  is_24hr: boolean
  forklift: boolean
  forklift_capacity_lbs: number | null
  gl_insurance: boolean
  gl_coverage: number | null
  fee_handling: number | null
  fee_ramp: number | null
  fee_overnight: number | null
  fee_callout: number | null
  fees_waived_with_fuel: boolean
  street: string
  city: string
  state: string
  zip: string
  lat: number | null
  lon: number | null
  notes: string
  last_verified: string
  needs_info: string[]
  /** Hours as published, e.g. "Mon-Fri 0600-2200". */
  hours?: string
  /** True or false when a source says so. Null or missing = nobody has said. */
  cargo_handling?: boolean | null
  website?: string
  /** The day these details were read from public web pages. Null when staff typed them. */
  web_checked_on?: string | null
  sources?: FboSource[]
  /** The day a person called and checked the details. */
  confirmed_on?: string | null
  confirmed_by?: string
  /** Set when a starting-list FBO was taken off: it stays on file, never shown. */
  closed_on?: string | null
}

export type FboSource = { url: string; for: string }

/** What the database holds and what staff changed. Always wins over the starting list. */
const fbos = new Map<string, FboRow>()
/** The starting list: FBOs looked up on public web pages, each with its source. */
let starting = new Map<string, FboRow>()
const listeners = new Set<() => void>()
let snapshot: FboRow[] = []

const placeKey = (f: Pick<FboRow, 'airport_icao' | 'name'>) =>
  `${f.airport_icao.toUpperCase()}|${f.name.toLowerCase().replace(/[^a-z0-9]+/g, '')}`

function rebuild() {
  const own = [...fbos.values()]
  const ownPlaces = new Set(own.map(placeKey))
  const rest = [...starting.values()].filter((f) => !fbos.has(f.id) && !ownPlaces.has(placeKey(f)))
  snapshot = [...own, ...rest].filter((f) => !f.closed_on).sort(
    (a, b) =>
      a.airport_icao.localeCompare(b.airport_icao) ||
      a.name.localeCompare(b.name),
  )
}

function bump(persistId?: string) {
  rebuild()
  for (const l of listeners) l()
  if (persistId) {
    const row = fbos.get(persistId)
    if (row) void import('@/lib/db/persist').then((m) => m.persistFbo(row))
  }
}

/*
 * The starting list holds real FBOs only, read from public web pages, never
 * made-up ones, and it carries no fees: nobody has quoted any. A row a person
 * edits, confirms or takes off is saved to the database, and that copy is
 * used from then on.
 */
type StartingPack = {
  checked_on: string
  fbos: Array<
    Pick<
      FboRow,
      | 'id'
      | 'airport_icao'
      | 'name'
      | 'phone'
      | 'after_hours_phone'
      | 'is_24hr'
      | 'hours'
      | 'forklift'
      | 'cargo_handling'
      | 'street'
      | 'city'
      | 'state'
      | 'zip'
      | 'website'
      | 'notes'
      | 'sources'
    >
  >
}

export function startingFbos(pack: StartingPack): FboRow[] {
  return pack.fbos.map((f) => ({
    ...f,
    forklift_capacity_lbs: null,
    gl_insurance: false,
    gl_coverage: null,
    fee_handling: null,
    fee_ramp: null,
    fee_overnight: null,
    fee_callout: null,
    fees_waived_with_fuel: false,
    lat: null,
    lon: null,
    last_verified: pack.checked_on,
    needs_info: [],
    web_checked_on: pack.checked_on,
    confirmed_on: null,
    confirmed_by: '',
  }))
}

let startingLoad: Promise<void> | null = null

/** Load the starting list once, the first time a screen asks for FBOs. */
export function loadStartingFbos(): Promise<void> {
  startingLoad ??= import('@/fixtures/fbo_research.json')
    .then((m) => {
      starting = new Map(startingFbos(m.default as StartingPack).map((f) => [f.id, f]))
      bump()
    })
    .catch((e) => {
      startingLoad = null
      console.warn('[fbos] starting list did not load', e)
    })
  return startingLoad
}

export function replaceFbosFromDb(rows: FboRow[]): void {
  if (!rows.length) return
  fbos.clear()
  for (const r of rows) fbos.set(r.id, r)
  rebuild()
  for (const l of listeners) l()
}

export function subscribeFbos(fn: () => void): () => void {
  listeners.add(fn)
  void loadStartingFbos()
  return () => {
    listeners.delete(fn)
  }
}

export function listFbos(): FboRow[] {
  return snapshot
}

export function getFbo(id: string): FboRow | undefined {
  return fbos.get(id) ?? starting.get(id)
}

export function addFbo(
  input: Omit<FboRow, 'id' | 'last_verified' | 'needs_info'> & {
    needs_info?: string[]
    last_verified?: string
  },
): FboRow {
  const id = crypto.randomUUID()
  const row: FboRow = {
    ...input,
    id,
    street: input.street ?? '',
    city: input.city ?? '',
    state: input.state ?? '',
    zip: input.zip ?? '',
    lat: input.lat ?? null,
    lon: input.lon ?? null,
    last_verified:
      input.last_verified ?? new Date().toISOString().slice(0, 10),
    needs_info: input.needs_info ?? [],
  }
  fbos.set(id, row)
  bump(id)
  return row
}

export function updateFbo(
  id: string,
  patch: Partial<Omit<FboRow, 'id'>>,
): FboRow | undefined {
  const row = getFbo(id)
  if (!row) return undefined
  const next = { ...row, ...patch }
  fbos.set(id, next)
  bump(id)
  return next
}

export function deleteFbo(id: string): boolean {
  if (starting.has(id)) {
    // It ships with the app, so it is marked closed instead of coming back.
    return updateFbo(id, { closed_on: new Date().toISOString().slice(0, 10) }) != null
  }
  if (!fbos.has(id)) return false
  fbos.delete(id)
  rebuild()
  for (const l of listeners) l()
  void import('@/lib/db/persist').then((m) => m.deleteFboFromDb(id))
  return true
}

/** Flag common gaps so the board surfaces NEEDS-INFO. */
export function fboNeedsInfoFrom(row: Pick<
  FboRow,
  | 'phone'
  | 'after_hours_phone'
  | 'is_24hr'
  | 'forklift'
  | 'forklift_capacity_lbs'
  | 'gl_insurance'
  | 'fee_handling'
  | 'street'
>): string[] {
  const needs: string[] = []
  if (!row.phone.trim()) needs.push('phone')
  if (!row.is_24hr && !row.after_hours_phone.trim()) {
    needs.push('after_hours_phone')
  }
  if (row.forklift && row.forklift_capacity_lbs == null) {
    needs.push('forklift_capacity_lbs')
  }
  if (row.fee_handling == null) needs.push('fee_handling')
  if (!row.street.trim()) needs.push('street')
  return needs
}

/** A person called this FBO and the details are right. */
export function confirmFbo(id: string, by: string): FboRow | undefined {
  const today = new Date().toISOString().slice(0, 10)
  return updateFbo(id, { confirmed_on: today, confirmed_by: by, last_verified: today })
}

/** Prefer 24hr + forklift + insured for cargo airport choice. */
export function rankFbosForCargo(icao: string): FboRow[] {
  return snapshot
    .filter((f) => f.airport_icao.toUpperCase() === icao.toUpperCase())
    .sort((a, b) => score(b) - score(a))
}

export function bestFboForAirport(icao: string): FboRow | undefined {
  return rankFbosForCargo(icao)[0]
}

/** Handling + optional after-hours callout for quote costing. */
export function fboFeesForAirport(
  icao: string,
  afterHours = false,
): { fee: number; fbo: FboRow | null; reasoning: string[] } {
  const fbo = bestFboForAirport(icao) ?? null
  if (!fbo) return { fee: 0, fbo: null, reasoning: [] }
  let fee = fbo.fee_handling ?? 0
  const reasoning = [`FBO ${fbo.name} @ ${icao}`]
  if (afterHours && fbo.fee_callout) {
    fee += fbo.fee_callout
    reasoning.push(`+ callout $${fbo.fee_callout}`)
  }
  if (fbo.fee_handling != null) reasoning.push(`handling $${fbo.fee_handling}`)
  return { fee, fbo, reasoning }
}

function score(f: FboRow): number {
  let s = 0
  if (f.is_24hr) s += 3
  if (f.forklift) s += 3
  if (f.cargo_handling) s += 2
  if (f.gl_insurance) s += 2
  if (f.fees_waived_with_fuel) s += 1
  if (f.street) s += 1
  return s
}
