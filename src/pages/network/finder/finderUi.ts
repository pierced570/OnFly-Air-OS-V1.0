/**
 * Display helpers for the operator finder — colours, phone links, short
 * formats. No state.
 */

import {
  AIRCRAFT_CLASSES,
  CLASS_SHORT,
  type ActivityLevel,
  type AircraftClass,
  type FinderOperator,
  type OperatorStatus,
} from '@/domain/operatorDirectory'
import type { TipConfidence } from '@/domain/operatorIntelPack'

export type ClassFamily = 'piston' | 'turboprop' | 'jet' | 'other'

export const CLASS_FAMILY: Record<AircraftClass, ClassFamily> = {
  'Single-engine piston': 'piston',
  'Twin piston': 'piston',
  'Single-engine turboprop': 'turboprop',
  'Twin turboprop': 'turboprop',
  'Light jet': 'jet',
  'Midsize jet': 'jet',
  'Heavy jet': 'jet',
  'Other prop': 'other',
}

/**
 * One colour per class, checked on the dark map for normal and colour-blind
 * vision. Shape carries the family as a second cue (ring = piston, dot =
 * turboprop, ringed dot = jet), so no two classes rely on colour alone.
 */
export const CLASS_COLOR: Record<AircraftClass, string> = {
  'Single-engine piston': '#bc70ee',
  'Twin piston': '#309909',
  'Single-engine turboprop': '#1961d4',
  'Twin turboprop': '#32a8c7',
  'Light jet': '#915c08',
  'Midsize jet': '#f75f4c',
  'Heavy jet': '#b22578',
  'Other prop': '#8e8e93',
}

export const STATUS_TONE: Record<OperatorStatus, 'gold' | 'green' | 'plain' | 'red'> = {
  Approved: 'green',
  'Used before': 'gold',
  'Want to work with': 'plain',
  'Cargo only': 'plain',
  New: 'plain',
  Declined: 'red',
}

/** `tel:` link for a US number; keeps an extension as a pause-dial suffix. */
export function telHref(phone: string): string | null {
  const m = phone.match(/^(.*?)(?:\s*(?:ext\.?|x)\s*(\d+))?\s*$/i)
  const main = (m?.[1] ?? phone).replace(/\D/g, '')
  const ext = m?.[2] ?? ''
  if (main.length < 10) return null
  const e164 = main.length === 10 ? `+1${main}` : main.length === 11 && main.startsWith('1') ? `+${main}` : `+${main}`
  return `tel:${e164}${ext ? `,${ext}` : ''}`
}

export function formatMoney(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2026-08-15…" → "Aug 15, 2026" (read straight off the date, no zone shift). */
export function formatDay(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return iso
  return `${MONTHS[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}, ${m[1]}`
}

/** "just now", "25 min ago", "3 h ago", "2 days ago", else the date. */
export function formatAgo(iso: string, now = Date.now()): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return iso
  const min = Math.round((now - t) / 60000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  if (d <= 14) return `${d} day${d === 1 ? '' : 's'} ago`
  return formatDay(iso)
}

/** "3 × Cessna 310, 2 × Cessna 404 +1 more" for one class (or the whole fleet). */
export function fleetSummary(op: FinderOperator, cls?: AircraftClass | null, max = 3): string {
  const counts = new Map<string, number>()
  for (const ac of op.aircraft) {
    if (!ac.active) continue
    if (cls && ac.cls !== cls) continue
    const model = ac.model || 'Unknown type'
    counts.set(model, (counts.get(model) ?? 0) + 1)
  }
  const rows = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const shown = rows.slice(0, max).map(([m, n]) => (n > 1 ? `${n} × ${m}` : m))
  const more = rows.length - shown.length
  return shown.join(', ') + (more > 0 ? ` +${more} more` : '')
}

/** "2 twin piston · 1 light jet" across the classes an operator holds. */
export function classSummary(op: Pick<FinderOperator, 'classCounts'>): string {
  return AIRCRAFT_CLASSES.filter((c) => op.classCounts[c])
    .map((c) => `${op.classCounts[c]} ${CLASS_SHORT[c].toLowerCase().replace(/^se /, 'single ')}`)
    .join(' · ')
}

/** State code off a base like "Akron, OH" or "Zanesville, OH (KZZV)". */
export function baseState(base: string): string {
  return base.match(/,\s*([A-Z]{2})\b/)?.[1] ?? ''
}

/** How many of the three activity bars are lit. */
export const ACTIVITY_BARS: Record<ActivityLevel, number> = {
  'Not seen': 0,
  Light: 1,
  Steady: 2,
  'Flying a lot': 3,
}

/** Chip tone for where a tip came from: a person twice, a person once, tracking. */
export const TIP_TONE: Record<TipConfidence, 'green' | 'gold' | 'plain'> = {
  'Told and confirmed': 'green',
  'Told once': 'gold',
  Tracked: 'plain',
}

/** Link to the airport page for a code as shown on screen ("IAD", "KIAD", "OH22"). */
export function airportHref(code: string): string {
  return `/airports/${encodeURIComponent(code.trim().toUpperCase())}`
}

/** "KIAD" → "IAD"; anything else is left as it is. */
export function shortCode(code: string): string {
  return code.replace(/^K(?=[A-Z0-9]{3}$)/, '')
}

/** "260 h", "3.5 h". */
export function formatHours(h: number): string {
  return `${h >= 10 ? Math.round(h) : Math.round(h * 10) / 10} h`
}
