/**
 * Radar alert watchlist — which tails get movement alerts after last-known seed.
 * Pure domain: no React / Supabase.
 */

export type RadarTrackPhase = 'airborne' | 'on_ground' | 'no_data'

export type RadarLastKnown = {
  lat: number
  lon: number
  alt: number
  gs: number
  seenAt: string
  phase: RadarTrackPhase
  laddBlocked: boolean
  lastTakeoffAt: string | null
  lastLandingAt: string | null
}

export type RadarTailTrack = {
  tail: string
  /** Dispatcher opted this tail into FlightAware movement alerts. */
  alertEnabled: boolean
  /** Provider alert id when registered (FlightAware integer as string). */
  providerAlertId: string | null
  lastKnown: RadarLastKnown | null
  seededAt: string | null
  updatedAt: string
}

export function normalizeTail(raw: string): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
}

/** Chunks for seed / poll batching (edge rate limits). */
export function chunkTails(tails: string[], size = 40): string[][] {
  const clean = [...new Set(tails.map(normalizeTail).filter(Boolean))]
  const out: string[][] = []
  for (let i = 0; i < clean.length; i += size) {
    out.push(clean.slice(i, i + size))
  }
  return out
}

export function mergeLastKnown(
  prev: RadarLastKnown | null,
  next: RadarLastKnown,
): RadarLastKnown {
  if (!prev) return next
  const prevTs = Date.parse(prev.seenAt) || 0
  const nextTs = Date.parse(next.seenAt) || 0
  return nextTs >= prevTs ? next : prev
}

export function applyAlertToggle(
  row: RadarTailTrack,
  enabled: boolean,
  opts?: { providerAlertId?: string | null; nowIso?: string },
): RadarTailTrack {
  const now = opts?.nowIso ?? new Date().toISOString()
  return {
    ...row,
    alertEnabled: enabled,
    providerAlertId: enabled
      ? (opts?.providerAlertId ?? row.providerAlertId)
      : null,
    updatedAt: now,
  }
}

export function emptyTrack(
  tail: string,
  nowIso = new Date().toISOString(),
): RadarTailTrack {
  return {
    tail: normalizeTail(tail),
    alertEnabled: false,
    providerAlertId: null,
    lastKnown: null,
    seededAt: null,
    updatedAt: nowIso,
  }
}

export function applySeedHit(
  row: RadarTailTrack,
  known: RadarLastKnown,
  nowIso = new Date().toISOString(),
): RadarTailTrack {
  return {
    ...row,
    lastKnown: mergeLastKnown(row.lastKnown, known),
    seededAt: row.seededAt ?? nowIso,
    updatedAt: nowIso,
  }
}

export function alertEnabledTails(rows: RadarTailTrack[]): string[] {
  return rows.filter((r) => r.alertEnabled).map((r) => r.tail)
}

/**
 * True when there is a real place to draw. "Not blocked" is not enough: the
 * free feed (and a paid provider with an empty board) answers a tail it has
 * never seen with no position at 0/0 and `laddBlocked: false`.
 */
export function hasPositionFix(
  p:
    | {
        lat: number
        lon: number
        laddBlocked?: boolean
        phase?: RadarTrackPhase | null
      }
    | null
    | undefined,
): boolean {
  if (!p || p.laddBlocked || p.phase === 'no_data') return false
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return false
  return p.lat !== 0 || p.lon !== 0
}

export function seededCount(rows: RadarTailTrack[]): number {
  return rows.filter((r) => hasPositionFix(r.lastKnown)).length
}

export function trackingSummary(rows: RadarTailTrack[]): {
  total: number
  seeded: number
  alertOn: number
} {
  return {
    total: rows.length,
    seeded: seededCount(rows),
    alertOn: alertEnabledTails(rows).length,
  }
}
