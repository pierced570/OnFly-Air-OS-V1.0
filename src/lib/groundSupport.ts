/**
 * Ground support lookup for the operator finder / dispatch: FBOs with a
 * forklift and their hours at the pickup and drop-off airports, plus the
 * ground vendors nearby, ranked. Plain data — no React.
 */

import { lookupAirport } from '@/domain/airports'
import {
  buildGroundSupport,
  type GroundSupportResult,
} from '@/domain/groundSupport'
import { listFbos } from '@/lib/fboStore'
import { listGroundCouriers } from '@/lib/groundCourierStore'

export type {
  ForkliftVerdict,
  GroundSupportAirport,
  GroundSupportFbo,
  GroundSupportResult,
  GroundSupportStop,
} from '@/domain/groundSupport'
export type { RankedGroundVendor } from '@/domain/groundVendors'

export type FindGroundSupportInput = {
  /** ICAO or IATA of the pickup airport. */
  pickupIcao?: string | null
  /** ICAO or IATA of the drop-off airport. */
  dropIcao?: string | null
  /** Heaviest single piece, lb. */
  weightLbs?: number | null
  /** Largest single piece, inches. */
  dims?: { l: number; w: number; h: number } | null
  /** UTC date for insurance checks; defaults to today (UTC). */
  todayIso?: string
}

/**
 * Reads the FBO directory and the ground vendor directory as they are right
 * now. Synchronous; returns `{ piece, pickup, drop }` where each stop is
 * `null` when no airport was given.
 */
export function findGroundSupport(
  input: FindGroundSupportInput,
): GroundSupportResult {
  return buildGroundSupport({
    pickupIcao: input.pickupIcao,
    dropIcao: input.dropIcao,
    weightLbs: input.weightLbs,
    dims: input.dims,
    fbos: listFbos(),
    vendors: listGroundCouriers(),
    lookupAirport,
    todayIso: input.todayIso ?? new Date().toISOString(),
  })
}
