/**
 * Loading plan — how a heavy piece gets on and off at each end of a job.
 *
 * The rule: when any piece is over 150 lb, the job cannot be released to go
 * (Approved → live) until both the pickup and the drop-off have a loading
 * plan. A plan is one choice of how, plus who is doing it.
 *
 * Pure rules only. The trip store applies the gate on the release step; the
 * state machine itself is unchanged.
 */

import { parseDims } from './dimsParser'
import { parseLaneAirports } from './offerMissionDisplay'

/** A piece heavier than this needs a plan at both ends. */
export const LOADING_PLAN_OVER_LB = 150

/** Offered in this order — the first that works is the one to use. */
export const LOADING_METHODS = [
  {
    key: 'fbo_forklift',
    label: 'FBO forklift with its operator',
    short: 'FBO forklift',
    whoHint: 'Which FBO',
  },
  {
    key: 'cargo_handler',
    label: 'Cargo handler or airline on the field',
    short: 'Cargo handler',
    whoHint: 'Which handler or airline',
  },
  {
    key: 'liftgate_truck',
    label: 'Truck with a liftgate and pallet jack',
    short: 'Liftgate truck',
    whoHint: 'Which carrier',
  },
  {
    key: 'tow_truck',
    label: 'Tow or rollback truck',
    short: 'Tow or rollback',
    whoHint: 'Which tow company',
  },
  {
    key: 'rigging',
    label: 'Rigging company',
    short: 'Rigging company',
    whoHint: 'Which rigger',
  },
  {
    key: 'rented_forklift',
    label: 'Rented forklift with an operator',
    short: 'Rented forklift',
    whoHint: 'Rental company and operator',
  },
] as const

export type LoadingMethod = (typeof LOADING_METHODS)[number]['key']

const METHOD_KEYS = new Set<string>(LOADING_METHODS.map((m) => m.key))

export function loadingMethodLabel(method: LoadingMethod): string {
  return LOADING_METHODS.find((m) => m.key === method)?.label ?? method
}

export const LOADING_ENDS = ['pickup', 'drop'] as const
export type LoadingEnd = (typeof LOADING_ENDS)[number]

export const LOADING_END_LABEL: Record<LoadingEnd, string> = {
  pickup: 'Pickup',
  drop: 'Drop-off',
}

export type LoadingPlan = {
  method: LoadingMethod
  /** Company or person doing the lift. */
  who: string
  phone: string
  /** Fee as quoted — free text ("$250 first 3 pallets"). Internal. */
  fee: string
  note: string
  setBy: string
  /** ISO UTC. */
  setAt: string
}

export type TripLoadingPlans = Partial<Record<LoadingEnd, LoadingPlan | null>>

/** Ask these on the call — every one of them, every time. */
export const LOADING_CALL_SCRIPT = [
  'What can it lift, and how long are the forks?',
  'Who drives it at that hour?',
  'What is the fee, and after hours?',
  'How do you want to be paid?',
  'Can our truck get on the ramp?',
  'Will you sign for the freight?',
] as const

/** The rule in plain words. */
export const FORKLIFT_OPERATOR_RULE =
  "Mechanics, pilots and drivers must not run someone else's forklift. Whoever drives it has to be trained and signed off by their own employer."

/** Any stored shape → a plan, or null when it names no method or nobody. */
export function normalizeLoadingPlan(raw: unknown): LoadingPlan | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const method = String(r.method ?? '')
  const who = String(r.who ?? '').trim()
  if (!METHOD_KEYS.has(method) || !who) return null
  return {
    method: method as LoadingMethod,
    who,
    phone: String(r.phone ?? '').trim(),
    fee: String(r.fee ?? '').trim(),
    note: String(r.note ?? '').trim(),
    setBy: String(r.setBy ?? '').trim(),
    setAt: typeof r.setAt === 'string' ? r.setAt : '',
  }
}

export function normalizeLoadingPlans(raw: unknown): TripLoadingPlans | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const pickup = normalizeLoadingPlan(r.pickup)
  const drop = normalizeLoadingPlan(r.drop)
  if (!pickup && !drop) return undefined
  return { ...(pickup ? { pickup } : {}), ...(drop ? { drop } : {}) }
}

/** A plan counts once it says how and who. */
export function hasLoadingPlan(plans: TripLoadingPlans | null | undefined, end: LoadingEnd): boolean {
  return normalizeLoadingPlan(plans?.[end]) != null
}

// ---------------------------------------------------------------------------
// How heavy is the heaviest piece?
// ---------------------------------------------------------------------------

const KG_TO_LB = 2.20462

const WEIGHT_PATTERNS: Array<{ re: RegExp; kg?: boolean }> = [
  { re: /@\s*(\d[\d,]*(?:\.\d+)?)\s*(?:lbs?|pounds?|#)?\s*(?:ea|each)\b/i },
  { re: /(\d[\d,]*(?:\.\d+)?)\s*(?:kgs?|kilos?|kilograms?)\b/i, kg: true },
  { re: /(\d[\d,]*(?:\.\d+)?)\s*(?:lbs?|pounds?)\b/i },
  // Freight shorthand "400#" — only when the sign touches the number.
  { re: /(\d[\d,]*(?:\.\d+)?)#(?!\d)/ },
]

/**
 * Weight of one piece from a single notes line, in pounds.
 *
 *   "48x40x48 @ 400ea"            → 400   (the "What are we moving?" row)
 *   "2 skids 48x40x60 @ 800ea"    → 800   (each, not the total)
 *   "Engine cowl, 400 lb"         → 400
 *   "180 kg"                      → 397
 *   "Call Bob at 0400"            → null  (a number with no weight unit is not a weight)
 */
export function pieceWeightFromLine(line: string): number | null {
  const text = line.trim()
  if (!text) return null
  const fromDims = parseDims(text).pieces.reduce((m, p) => Math.max(m, p.weight_lbs), 0)
  if (fromDims > 0) return fromDims
  for (const { re, kg } of WEIGHT_PATTERNS) {
    const m = text.match(re)
    if (!m) continue
    const n = Number(m[1]!.replace(/,/g, ''))
    if (Number.isFinite(n) && n > 0) return kg ? Math.round(n * KG_TO_LB) : n
  }
  return null
}

export type HeaviestPiece = {
  /** Pounds, or null when no weight is written anywhere. */
  lb: number | null
  /** Where the number came from. */
  from: 'cargo_row' | 'notes' | 'portal' | null
  /** The line it was read from, for the screen. */
  line: string
}

export type CargoWeightInput = {
  /** The job's notes — the first line is the "What are we moving?" row. */
  notes?: string | null
  /** What the client typed on the portal, when they did. */
  portalCargo?: { dims?: string | null; total_weight_lbs?: number | '' | null } | null
}

/**
 * The heaviest single piece on a job. The first notes line (the "What are we
 * moving?" row) is read first; later notes lines and the client's portal entry
 * count too, so a heavier piece mentioned further down is not missed. A portal
 * total with no piece count is treated as one piece — the safe reading.
 */
export function heaviestPiece(input: CargoWeightInput): HeaviestPiece {
  let best: HeaviestPiece = { lb: null, from: null, line: '' }
  const consider = (lb: number | null, from: HeaviestPiece['from'], line: string) => {
    if (lb == null || !(lb > 0)) return
    if (best.lb == null || lb > best.lb) best = { lb, from, line: line.trim() }
  }

  const lines = String(input.notes ?? '')
    .split(/[\n;]+/)
    .map((l) => l.trim())
    .filter(Boolean)
  lines.forEach((line, i) => consider(pieceWeightFromLine(line), i === 0 ? 'cargo_row' : 'notes', line))

  const portal = input.portalCargo
  if (portal) {
    const dims = String(portal.dims ?? '')
    const parsed = parseDims(dims).pieces
    const each = parsed.reduce((m, p) => Math.max(m, p.weight_lbs), 0)
    if (each > 0) {
      consider(each, 'portal', dims)
    } else {
      const total = Number(portal.total_weight_lbs)
      if (Number.isFinite(total) && total > 0) {
        const count =
          parsed.reduce((s, p) => s + p.count, 0) ||
          Number(dims.match(/(\d+)\s*(?:pcs?|pieces?|skids?|pallets?|crates?|boxes?)\b/i)?.[1] ?? 0)
        consider(count > 1 ? total / count : total, 'portal', dims ? `${dims} · ${total} lb total` : `${total} lb total`)
      }
    }
  }
  return best
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

export type LoadingGate = {
  /** True when a piece is over the limit, so both ends need a plan. */
  required: boolean
  heaviest: HeaviestPiece
  /** Ends still without a plan (empty when not required). */
  missing: LoadingEnd[]
  /** True when the job may be released. */
  ok: boolean
  /** Friendly sentence for the screen; '' when ok. */
  reason: string
}

export type LoadingGateInput = CargoWeightInput & {
  plans?: TripLoadingPlans | null
}

function lbText(lb: number): string {
  return `${Math.round(lb).toLocaleString('en-US')} lb`
}

export function loadingGate(input: LoadingGateInput): LoadingGate {
  const heaviest = heaviestPiece(input)
  const required = heaviest.lb != null && heaviest.lb > LOADING_PLAN_OVER_LB
  const missing = required ? LOADING_ENDS.filter((end) => !hasLoadingPlan(input.plans, end)) : []
  const ok = missing.length === 0
  let reason = ''
  if (!ok) {
    const where =
      missing.length === 2 ? 'pickup and drop-off' : missing[0] === 'pickup' ? 'pickup' : 'drop-off'
    reason = `This job has a ${lbText(heaviest.lb!)} piece. Pick how it gets loaded at ${where} before it goes out.`
  }
  return { required, heaviest, missing, ok, reason }
}

/** The step where a booked job is released to go. */
export function isReleaseStep(from: string, to: string): boolean {
  return from === 'booked' && to === 'in_progress'
}

/** Thrown when a release is tried on a heavy job with a plan missing. */
export class LoadingPlanRequiredError extends Error {
  readonly gate: LoadingGate
  constructor(gate: LoadingGate) {
    super(gate.reason || 'A loading plan is needed at pickup and drop-off before this job goes out.')
    this.name = 'LoadingPlanRequiredError'
    this.gate = gate
  }
}

export function isLoadingPlanRequiredError(e: unknown): e is LoadingPlanRequiredError {
  return e instanceof Error && e.name === 'LoadingPlanRequiredError'
}

/**
 * Should this release be stopped? People at the desk are held to the rule.
 * A tap from the field (a driver or pilot reporting what already happened) or
 * an automatic tracking update is let through and flagged instead, so the
 * record never falls behind the truck.
 */
export function releaseBlockedByLoading(
  from: string,
  to: string,
  actor: string,
  payload: Record<string, unknown>,
  gate: LoadingGate,
): 'blocked' | 'flag' | 'clear' {
  if (!isReleaseStep(from, to) || gate.ok) return 'clear'
  const fromField = payload.via === 'one_tap' || actor === 'system'
  return fromField ? 'flag' : 'blocked'
}

/**
 * The airport at each end of a job: where the freight is picked up and where
 * it comes off. A round trip drops at the far end, not back at the start.
 */
export function loadingEndAirports(input: {
  legs?: Array<{ origin_icao?: string | null; dest_icao?: string | null }> | null
  roundtrip?: boolean | null
  lane?: string | null
}): Record<LoadingEnd, string> {
  const legs = (input.legs ?? []).filter((l) => l && (l.origin_icao || l.dest_icao))
  const code = (v: string | null | undefined) => String(v ?? '').trim().toUpperCase()
  if (legs.length) {
    const first = legs[0]!
    const last = legs[legs.length - 1]!
    const outAndBack =
      legs.length > 1 && (input.roundtrip === true || code(last.dest_icao) === code(first.origin_icao))
    return {
      pickup: code(first.origin_icao),
      drop: code(outAndBack ? first.dest_icao : last.dest_icao),
    }
  }
  const lane = parseLaneAirports(String(input.lane ?? ''))
  return { pickup: lane?.origin ?? '', drop: lane?.dest ?? '' }
}

/** One line for a card: "FBO forklift with its operator · Avflight · $250". */
export function loadingPlanLine(plan: LoadingPlan): string {
  return [loadingMethodLabel(plan.method), plan.who, plan.fee].filter(Boolean).join(' · ')
}
