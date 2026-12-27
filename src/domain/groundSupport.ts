/**
 * Ground support at a pickup / drop-off airport — pure logic, no I/O.
 *
 * For each end of the trip: the FBOs on the field with their forklift
 * capacity and hours, and the ground vendors nearby ranked
 * "can do it → approved first → closest".
 */

import {
  positiveOrNull,
  rankGroundVendors,
  type AirportRef,
  type GroundPiece,
  type GroundVendor,
  type RankedGroundVendor,
} from './groundVendors'

/** The FBO fields this module reads (structurally matches `FboRow`). */
export type GroundSupportFboInput = {
  id: string
  name: string
  airport_icao: string
  phone: string
  after_hours_phone: string
  is_24hr: boolean
  forklift: boolean
  forklift_capacity_lbs: number | null
  fee_handling: number | null
  fee_callout: number | null
  notes: string
  last_verified: string
  needs_info: string[]
}

export type GroundSupportAirport = AirportRef & {
  name: string
  state: string
}

export type ForkliftVerdict = 'yes' | 'unknown' | 'no'

export type GroundSupportFbo = {
  id: string
  name: string
  phone: string
  after_hours_phone: string
  is_24hr: boolean
  /** Human-readable hours line, e.g. "24 hr" or "Not 24 hr · after-hours line on file". */
  hours_label: string
  forklift: boolean
  forklift_capacity_lbs: number | null
  /**
   * yes = forklift rated for the piece (or a forklift and no weight given)
   * unknown = forklift on site, capacity not on file
   * no = no forklift on file, or the piece is over its capacity
   */
  forklift_ok: ForkliftVerdict
  forklift_note: string
  fee_handling: number | null
  fee_callout: number | null
  needs_info: string[]
  last_verified: string
  notes: string
}

export type GroundSupportStop = {
  role: 'pickup' | 'drop'
  /** The code that was asked for, upper-cased. */
  query: string
  /** Null when the code is not in the airports catalogue. */
  airport: GroundSupportAirport | null
  fbos: GroundSupportFbo[]
  vendors: RankedGroundVendor[]
}

export type GroundSupportResult = {
  piece: {
    weightLbs: number | null
    dims: { l: number; w: number; h: number } | null
  }
  pickup: GroundSupportStop | null
  drop: GroundSupportStop | null
}

export function forkliftVerdict(
  fbo: Pick<GroundSupportFboInput, 'forklift' | 'forklift_capacity_lbs'>,
  weightLbs: number | null,
): { verdict: ForkliftVerdict; note: string } {
  if (!fbo.forklift) return { verdict: 'no', note: 'No forklift on file' }
  const cap = positiveOrNull(fbo.forklift_capacity_lbs)
  if (cap == null) {
    return { verdict: 'unknown', note: 'Forklift on site — capacity not on file' }
  }
  const capText = `${Math.round(cap).toLocaleString('en-US')} lb forklift`
  if (weightLbs == null) return { verdict: 'yes', note: capText }
  if (weightLbs <= cap) return { verdict: 'yes', note: `${capText} — OK for this piece` }
  return {
    verdict: 'no',
    note: `${capText} — piece is ${Math.round(weightLbs - cap).toLocaleString('en-US')} lb over`,
  }
}

function hoursLabel(
  fbo: Pick<GroundSupportFboInput, 'is_24hr' | 'after_hours_phone'>,
): string {
  if (fbo.is_24hr) return '24 hr'
  return fbo.after_hours_phone.trim()
    ? 'Not 24 hr · after-hours line on file'
    : 'Not 24 hr · no after-hours line'
}

const FORK_RANK: Record<ForkliftVerdict, number> = { yes: 0, unknown: 1, no: 2 }

/** FBOs on one field: forklift that can lift it → 24 hr → name. */
export function fbosForAirport(
  fbos: GroundSupportFboInput[],
  icao: string,
  weightLbs: number | null,
): GroundSupportFbo[] {
  const key = icao.trim().toUpperCase()
  if (!key) return []
  return fbos
    .filter((f) => f.airport_icao.trim().toUpperCase() === key)
    .map((f) => {
      const fork = forkliftVerdict(f, weightLbs)
      return {
        id: f.id,
        name: f.name,
        phone: f.phone,
        after_hours_phone: f.after_hours_phone,
        is_24hr: f.is_24hr,
        hours_label: hoursLabel(f),
        forklift: f.forklift,
        forklift_capacity_lbs: positiveOrNull(f.forklift_capacity_lbs),
        forklift_ok: fork.verdict,
        forklift_note: fork.note,
        fee_handling: f.fee_handling,
        fee_callout: f.fee_callout,
        needs_info: [...f.needs_info],
        last_verified: f.last_verified,
        notes: f.notes,
      }
    })
    .sort(
      (a, b) =>
        FORK_RANK[a.forklift_ok] - FORK_RANK[b.forklift_ok] ||
        Number(b.is_24hr) - Number(a.is_24hr) ||
        a.name.localeCompare(b.name),
    )
}

function cleanDims(
  dims: { l: number; w: number; h: number } | null | undefined,
): { l: number; w: number; h: number } | null {
  const l = positiveOrNull(dims?.l)
  const w = positiveOrNull(dims?.w)
  const h = positiveOrNull(dims?.h)
  return l != null && w != null && h != null ? { l, w, h } : null
}

export function buildGroundSupport(input: {
  pickupIcao?: string | null
  dropIcao?: string | null
  weightLbs?: number | null
  dims?: { l: number; w: number; h: number } | null
  fbos: GroundSupportFboInput[]
  vendors: GroundVendor[]
  /** ICAO / IATA → airport; null when unknown. */
  lookupAirport: (code: string) => GroundSupportAirport | null
  /** UTC date (YYYY-MM-DD or ISO) for insurance checks. */
  todayIso: string
}): GroundSupportResult {
  const weightLbs = positiveOrNull(input.weightLbs)
  const dims = cleanDims(input.dims)
  const piece: GroundPiece = { weightLbs, dims }

  const stop = (
    role: 'pickup' | 'drop',
    code: string | null | undefined,
  ): GroundSupportStop | null => {
    const query = String(code ?? '').trim().toUpperCase()
    if (!query) return null
    const airport = input.lookupAirport(query)
    return {
      role,
      query,
      airport,
      // An unknown code can still match FBOs entered under that exact code.
      fbos: fbosForAirport(input.fbos, airport?.icao ?? query, weightLbs),
      vendors: rankGroundVendors(input.vendors, {
        airport,
        piece,
        todayIso: input.todayIso,
      }),
    }
  }

  return {
    piece: { weightLbs, dims },
    pickup: stop('pickup', input.pickupIcao),
    drop: stop('drop', input.dropIcao),
  }
}
