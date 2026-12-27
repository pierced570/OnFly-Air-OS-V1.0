/**
 * Freight leads — lanes that had repeat freight flights in the last 30 days,
 * as a sales list. Pure TypeScript. Staff screens only.
 *
 * The lane pack is what the sheet says (who flew it, a likely shipper and
 * receiver, why). The companies are guesses unless `howSure` says a part was
 * checked. What staff add — owner, next step, due date, status, notes — is
 * kept apart, keyed by lane, so a new import never overwrites it.
 *
 * Rule shown on the screen: do not use this list to go around an operator
 * OnFly works with without Pierce's say. Nothing here contacts anyone.
 */

import packJson from '@/fixtures/freight_leads.json'
import {
  areaParts,
  splitAreas,
  type FreightLane,
  type FreightLaneCarrier,
  type FreightLeadPack,
} from '@/domain/freightLeadsParse'

export type { FreightLane, FreightLaneCarrier, FreightLeadPack }
export { areaParts, splitAreas }

export const FREIGHT_LEAD_PACK = packJson as unknown as FreightLeadPack
export const FREIGHT_LANES: readonly FreightLane[] = FREIGHT_LEAD_PACK.lanes

export const FREIGHT_LEAD_RULE =
  "Do not use this to go around an operator OnFly works with without Pierce's say."

export const FREIGHT_LEAD_GUESS_NOTE = 'The companies are guesses.'

// ---------------------------------------------------------------------------
// What staff add
// ---------------------------------------------------------------------------

export const FREIGHT_LEAD_STATUSES = ['new', 'working', 'won', 'dropped'] as const
export type FreightLeadStatus = (typeof FREIGHT_LEAD_STATUSES)[number]

export const FREIGHT_LEAD_STATUS_LABEL: Record<FreightLeadStatus, string> = {
  new: 'New',
  working: 'Working',
  won: 'Won',
  dropped: 'Dropped',
}

export type FreightLeadTracking = {
  laneKey: string
  /** Staff id from the roster. '' = nobody yet. */
  ownerId: string
  /** The owner's name when it was set, so the row still reads if the roster changes. */
  ownerName: string
  nextStep: string
  /** UTC calendar day, YYYY-MM-DD. '' = none. */
  dueDate: string
  status: FreightLeadStatus
  notes: string
  /** ISO UTC. '' = never touched. */
  updatedAt: string
  updatedBy: string
}

export function emptyTracking(laneKey: string): FreightLeadTracking {
  return {
    laneKey,
    ownerId: '',
    ownerName: '',
    nextStep: '',
    dueDate: '',
    status: 'new',
    notes: '',
    updatedAt: '',
    updatedBy: '',
  }
}

export function isFreightLeadStatus(v: unknown): v is FreightLeadStatus {
  return typeof v === 'string' && (FREIGHT_LEAD_STATUSES as readonly string[]).includes(v)
}

/** Keep a YYYY-MM-DD day, drop anything else. */
export function cleanDueDate(v: unknown): string {
  const s = String(v ?? '').trim().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return ''
  const ms = Date.parse(`${s}T00:00:00Z`)
  // A day that does not exist (Feb 31) rolls over when parsed — drop it.
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s ? s : ''
}

/** Read one stored or synced row. Null when it has no lane key. */
export function normalizeTracking(raw: unknown): FreightLeadTracking | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const laneKey = String(r.laneKey ?? r.lane_key ?? '').trim()
  if (!laneKey) return null
  const text = (v: unknown) => (typeof v === 'string' ? v : '')
  const status = r.status
  return {
    laneKey,
    ownerId: text(r.ownerId ?? r.owner_id),
    ownerName: text(r.ownerName ?? r.owner_name),
    nextStep: text(r.nextStep ?? r.next_step),
    dueDate: cleanDueDate(r.dueDate ?? r.due_date),
    status: isFreightLeadStatus(status) ? status : 'new',
    notes: text(r.notes),
    updatedAt: text(r.updatedAt ?? r.updated_at),
    updatedBy: text(r.updatedBy ?? r.updated_by),
  }
}

export type FreightTrackingMap = Record<string, FreightLeadTracking>

const stamp = (t: FreightLeadTracking | undefined) => {
  const ms = Date.parse(t?.updatedAt ?? '')
  return Number.isFinite(ms) ? ms : -1
}

/**
 * Merge two copies (this browser and the database). For each lane the row
 * that was edited last wins; a row only one side has is kept. Returns the
 * merged map and the lanes where the local copy is the newer one, which the
 * caller should send up.
 */
export function mergeTracking(
  local: FreightTrackingMap,
  remote: readonly FreightLeadTracking[],
): { merged: FreightTrackingMap; toPush: FreightLeadTracking[] } {
  const merged: FreightTrackingMap = { ...local }
  const remoteByKey = new Map<string, FreightLeadTracking>()
  for (const r of remote) {
    if (stamp(r) > stamp(remoteByKey.get(r.laneKey))) remoteByKey.set(r.laneKey, r)
  }
  for (const [key, r] of remoteByKey) {
    if (stamp(r) > stamp(local[key])) merged[key] = r
  }
  const toPush = Object.values(local).filter((row) => stamp(row) > stamp(remoteByKey.get(row.laneKey)))
  return { merged, toPush }
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

export type FreightLeadRow = {
  lane: FreightLane
  tracking: FreightLeadTracking
  /** True when the due date is before today (UTC) and the lead is still open. */
  overdue: boolean
}

export function utcToday(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10)
}

export function isOpenStatus(status: FreightLeadStatus): boolean {
  return status === 'new' || status === 'working'
}

export function joinFreightLeads(
  lanes: readonly FreightLane[],
  tracking: FreightTrackingMap,
  nowMs: number = Date.now(),
): FreightLeadRow[] {
  const today = utcToday(nowMs)
  return lanes.map((lane) => {
    const t = tracking[lane.key] ?? emptyTracking(lane.key)
    return { lane, tracking: t, overdue: !!t.dueDate && t.dueDate < today && isOpenStatus(t.status) }
  })
}

export type FreightLeadFilter = {
  status?: FreightLeadStatus | 'open' | 'all'
  /** Staff id, or 'none' for leads nobody owns. */
  ownerId?: string
  query?: string
}

export function filterFreightLeads(rows: readonly FreightLeadRow[], f: FreightLeadFilter): FreightLeadRow[] {
  const words = (f.query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean)
  return rows.filter(({ lane, tracking }) => {
    if (f.status && f.status !== 'all') {
      if (f.status === 'open' ? !isOpenStatus(tracking.status) : tracking.status !== f.status) return false
    }
    if (f.ownerId) {
      if (f.ownerId === 'none' ? tracking.ownerId !== '' : tracking.ownerId !== f.ownerId) return false
    }
    if (words.length === 0) return true
    const text = [
      lane.fromArea,
      lane.toArea,
      lane.likelyShipper,
      lane.likelyReceiver,
      lane.why,
      lane.whoFlewIt.map((w) => w.name).join(' '),
      tracking.ownerName,
      tracking.nextStep,
      tracking.notes,
    ]
      .join(' ')
      .toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

/** Counts for the chips above the list. */
export function countByStatus(rows: readonly FreightLeadRow[]): Record<FreightLeadStatus, number> {
  const out: Record<FreightLeadStatus, number> = { new: 0, working: 0, won: 0, dropped: 0 }
  for (const r of rows) out[r.tracking.status]++
  return out
}

export type Sureness = 'part' | 'unchecked' | 'none'

/**
 * How much of the lane was checked, read off the sheet's own words:
 * part = something was checked online, unchecked = general knowledge, none = no idea yet.
 */
export function laneSureness(lane: Pick<FreightLane, 'howSure'>): Sureness {
  const s = lane.howSure.toLowerCase()
  if (!s || s.includes('no idea')) return 'none'
  if (s.includes('not checked')) return 'unchecked'
  if (s.includes('checked')) return 'part'
  return 'unchecked'
}

export const SURENESS_LABEL: Record<Sureness, string> = {
  part: 'Partly checked',
  unchecked: 'Not checked',
  none: 'No idea yet',
}

/** "MKG → GDC / GSP" from the codes; falls back to the place names. */
export function laneCodes(area: string): string {
  return splitAreas(area)
    .map((seg) => areaParts(seg).code || areaParts(seg).place)
    .join(' / ')
}

/** "Muskegon" / "Greenville, Greenville/Greer/Spartanburg" — the places without the codes. */
export function lanePlaces(area: string): string {
  const seen: string[] = []
  for (const seg of splitAreas(area)) {
    const place = areaParts(seg).place
    if (place && !seen.includes(place)) seen.push(place)
  }
  return seen.join(', ')
}
