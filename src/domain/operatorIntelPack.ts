/**
 * Packs that ride beside the operator directory: tips ("what the old hands
 * know") and the routes operators repeat. Compact rows, built by
 * `scripts/import-operator-directory.ts`. Airports are spot codes from the
 * directory pack's `spots` table.
 *
 * Types and labels only — no imports, so the import script can load it.
 * Internal only: none of this goes to clients or to other operators.
 */

// ---------------------------------------------------------------------------
// Tips
// ---------------------------------------------------------------------------

/** Where a tip came from. A person or an email said the first two. */
export const TIP_CONFIDENCES = ['Tracked', 'Told once', 'Told and confirmed'] as const
export type TipConfidence = (typeof TIP_CONFIDENCES)[number]

export const TIP_FREQUENCIES = ['Seen once', 'Sometimes', 'Often', 'Most of the time'] as const
export type TipFrequency = (typeof TIP_FREQUENCIES)[number]

export type TipPackRow = [
  /** Spot code. */
  airport: string,
  /** Directory key; '' when the operator is not in the directory. */
  operatorKey: string,
  /** Name as the file has it — only kept when there is no directory key. */
  operatorName: string,
  aircraft: string,
  /** Index into AIRCRAFT_CLASSES; -1 when the file's class is not one of them. */
  classIdx: number,
  /** Index into TIP_FREQUENCIES. */
  howOften: number,
  /** The tip as written; '' for tracked tips, which are worded from their fields. */
  text: string,
  /** Only kept when the operator is not in the directory. */
  phone: string,
  /** Index into `sources`. */
  source: number,
  saidBy: string,
  /** Index into TIP_CONFIDENCES. */
  confidence: number,
  /** "N135CA,N255CA". */
  tails: string,
  planeDays: number | null,
  stays: number | null,
  /** Index into `dates`. */
  added: number,
]

export type TipPack = {
  version: 1
  sources: string[]
  /** YYYY-MM-DD each tip was added. */
  dates: string[]
  tips: TipPackRow[]
}

export const EMPTY_TIP_PACK: TipPack = { version: 1, sources: [], dates: [], tips: [] }

/**
 * Stable id for a tip from the file: who, where, what — and whether a person
 * said it or tracking saw it, because both can be on file for the same plane.
 */
export function tipKey(operator: string, airport: string, aircraft: string, tracked: boolean): string {
  return `${tracked ? 't' : 'p'}|${operator}|${airport}|${aircraft}`.toLowerCase()
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const ROUTE_PATTERNS = ['A few times', 'Repeat (4-7 days)', 'Contract run (8+ days)'] as const
export type RoutePattern = (typeof ROUTE_PATTERNS)[number]

export const CONTRACT_RUN: RoutePattern = 'Contract run (8+ days)'

export type RoutePackRow = [
  operatorKey: string,
  /** Spot codes, in the file's order. */
  a: string,
  b: string,
  nm: number,
  flights: number,
  daysFlown: number,
  aToB: number,
  bToA: number,
  /** Usual first departure, hour of the day in US Eastern time (0–23). */
  startHourEt: number,
  weekendFlights: number,
  /** "N1296Y,N14AP" — the file lists at most eight. */
  tails: string,
  /** Days after the tracking window's first day. */
  lastFlown: number,
  /** Index into ROUTE_PATTERNS. */
  pattern: number,
]

export type RoutePack = {
  version: 1
  routes: RoutePackRow[]
}

export const EMPTY_ROUTE_PACK: RoutePack = { version: 1, routes: [] }
