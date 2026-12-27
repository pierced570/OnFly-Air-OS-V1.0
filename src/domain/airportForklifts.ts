/**
 * Forklifts by airport — who can lift a heavy piece at a field, and how sure
 * we are. Pure rules: status, staff corrections layered over the starter list,
 * and the one answer an airport page shows.
 *
 * Status is exactly three things:
 *   called  — a person at OnFly rang them and they said yes
 *   listed  — their own site or fee sheet says so; nobody has called
 *   ask     — not known; call and ask
 */

export type ForkliftStatus = 'called' | 'listed' | 'ask'

export const FORKLIFT_STATUSES: ForkliftStatus[] = ['called', 'listed', 'ask']

export const FORKLIFT_STATUS_LABEL: Record<ForkliftStatus, string> = {
  called: 'Yes — called',
  listed: 'Listed — their site says so',
  ask: 'Ask',
}

export const FORKLIFT_STATUS_TONE: Record<ForkliftStatus, 'green' | 'gold' | 'plain'> = {
  called: 'green',
  listed: 'gold',
  ask: 'plain',
}

export type AirportForklift = {
  id: string
  /** Airport code as the directory knows it (ICAO when the airport is known). */
  icao: string
  /** FBO, cargo handler or airport office. */
  name: string
  phone: string
  /** Person to ask for, when the source names one. */
  contact: string
  status: ForkliftStatus
  /** The source's own wording when it says more than the status ("Yes, with operator"). */
  said: string
  /** What was found — notes, other numbers, cautions. */
  found: string
  /** Posted fee, as written. */
  fee: string
  hours: string
  capacityLb: number | null
  forkLengthIn: number | null
  /** Who runs it after hours. */
  afterHoursOperator: string
  confirmedBy: string
  /** YYYY-MM-DD (UTC). */
  confirmedOn: string
  source: string
}

export type AirportForkliftPack = {
  version: 1
  rows: AirportForklift[]
}

/** A row a dispatcher added or corrected. Wins over the starter list by id. */
export type StaffForklift = AirportForklift & {
  /** ISO UTC. */
  updatedAt: string
  updatedBy: string
  /** Hidden by staff (wrong or closed) — kept so a refresh cannot bring it back. */
  removed?: boolean
}

export type ForkliftOrigin = 'list' | 'staff' | 'fbo'

export type AirportForkliftView = AirportForklift & {
  /** 'list' = starter file · 'staff' = added or corrected here · 'fbo' = from the FBO directory. */
  origin: ForkliftOrigin
  updatedAt: string
  updatedBy: string
}

/** The slice of an FBO directory row this needs. */
export type ForkliftFboInput = {
  id: string
  name: string
  airport_icao: string
  phone: string
  after_hours_phone: string
  is_24hr: boolean
  forklift: boolean
  forklift_capacity_lbs: number | null
  fee_handling: number | null
  last_verified: string
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')

function positive(v: unknown): number | null {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[,\s]/g, ''))
  return Number.isFinite(n) && n > 0 ? n : null
}

function statusOf(v: unknown): ForkliftStatus {
  return v === 'called' || v === 'listed' ? v : 'ask'
}

/** Any stored shape → a complete row, or null when it has no airport or name. */
export function normalizeForklift(raw: unknown): AirportForklift | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const icao = String(r.icao ?? '').trim().toUpperCase()
  const name = String(r.name ?? '').trim()
  const id = String(r.id ?? '').trim()
  if (!icao || !name || !id) return null
  return {
    id,
    icao,
    name,
    phone: String(r.phone ?? '').trim(),
    contact: String(r.contact ?? '').trim(),
    status: statusOf(r.status),
    said: String(r.said ?? '').trim(),
    found: String(r.found ?? '').trim(),
    fee: String(r.fee ?? '').trim(),
    hours: String(r.hours ?? '').trim(),
    capacityLb: positive(r.capacityLb),
    forkLengthIn: positive(r.forkLengthIn),
    afterHoursOperator: String(r.afterHoursOperator ?? '').trim(),
    confirmedBy: String(r.confirmedBy ?? '').trim(),
    confirmedOn: /^\d{4}-\d{2}-\d{2}/.test(String(r.confirmedOn ?? ''))
      ? String(r.confirmedOn).slice(0, 10)
      : '',
    source: String(r.source ?? '').trim(),
  }
}

export function normalizeStaffForklift(raw: unknown): StaffForklift | null {
  const base = normalizeForklift(raw)
  if (!base) return null
  const r = raw as Record<string, unknown>
  return {
    ...base,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : '',
    updatedBy: String(r.updatedBy ?? '').trim(),
    ...(r.removed === true ? { removed: true } : {}),
  }
}

/**
 * Apply what a dispatcher typed. Marking a row "Yes — called" stamps who and
 * when; moving it back off "called" clears the stamp, because nobody called.
 */
export function applyForkliftEdit(
  current: AirportForklift,
  patch: Partial<Omit<AirportForklift, 'id' | 'icao'>>,
  ctx: { by: string; nowIso: string },
): StaffForklift {
  const next = normalizeForklift({ ...current, ...patch })!
  const becameCalled = next.status === 'called' && current.status !== 'called'
  if (next.status !== 'called') {
    next.confirmedBy = ''
    next.confirmedOn = ''
  } else if (becameCalled || !next.confirmedOn) {
    next.confirmedBy = ctx.by
    next.confirmedOn = ctx.nowIso.slice(0, 10)
  }
  return { ...next, updatedAt: ctx.nowIso, updatedBy: ctx.by }
}

const STATUS_ORDER: Record<ForkliftStatus, number> = { called: 0, listed: 1, ask: 2 }

/**
 * Everyone known to have, or possibly have, a forklift at one airport:
 * the starter list with staff corrections on top, staff additions, and FBO
 * directory rows flagged with a forklift that are not already there.
 * Called first, then listed, then ask.
 */
export function forkliftsForAirport(input: {
  icao: string
  pack: AirportForklift[]
  staff: StaffForklift[]
  fbos?: ForkliftFboInput[]
}): AirportForkliftView[] {
  const icao = input.icao.trim().toUpperCase()
  if (!icao) return []
  const staffById = new Map(input.staff.map((s) => [s.id, s]))
  const out: AirportForkliftView[] = []
  const seen = new Set<string>()

  for (const row of input.pack) {
    const edit = staffById.get(row.id)
    if (edit) continue
    if (row.icao !== icao) continue
    out.push({ ...row, origin: 'list', updatedAt: '', updatedBy: '' })
    seen.add(row.id)
  }
  for (const s of input.staff) {
    if (s.removed || s.icao !== icao) continue
    const { removed: _removed, ...row } = s
    out.push({ ...row, origin: 'staff' })
    seen.add(s.id)
  }

  const names = new Set(out.map((r) => norm(r.name)))
  // A staff row made from an FBO keeps that FBO's id, so it replaces the FBO line.
  for (const f of input.fbos ?? []) {
    if (!f.forklift || f.airport_icao.trim().toUpperCase() !== icao) continue
    const id = `fbo:${f.id}`
    if (staffById.has(id) || names.has(norm(f.name))) continue
    out.push({
      id,
      icao,
      name: f.name,
      phone: f.phone,
      contact: '',
      status: 'listed',
      said: '',
      found: f.after_hours_phone ? `After hours: ${f.after_hours_phone}` : '',
      fee: f.fee_handling != null ? `Handling $${f.fee_handling}` : '',
      hours: f.is_24hr ? '24 hours' : '',
      capacityLb: f.forklift_capacity_lbs,
      forkLengthIn: null,
      afterHoursOperator: '',
      confirmedBy: '',
      confirmedOn: '',
      source: f.last_verified ? `FBO directory, checked ${f.last_verified}` : 'FBO directory',
      origin: 'fbo',
      updatedAt: '',
      updatedBy: '',
    })
  }

  return out.sort(
    (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.name.localeCompare(b.name),
  )
}

/** Best status at the airport — what a one-line summary should say. */
export function airportForkliftSummary(rows: AirportForkliftView[]): {
  status: ForkliftStatus | 'none'
  line: string
} {
  if (!rows.length) return { status: 'none', line: 'Nobody on file — ask the FBO' }
  const best = rows[0]!
  const n = rows.length
  const who = n === 1 ? best.name : `${best.name} +${n - 1} more`
  return { status: best.status, line: `${FORKLIFT_STATUS_LABEL[best.status]} · ${who}` }
}

/** "5,000 lb · 48 in forks", or '' when neither is known. */
export function forkliftSpecLine(r: Pick<AirportForklift, 'capacityLb' | 'forkLengthIn'>): string {
  return [
    r.capacityLb != null ? `${r.capacityLb.toLocaleString('en-US')} lb` : '',
    r.forkLengthIn != null ? `${r.forkLengthIn} in forks` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
