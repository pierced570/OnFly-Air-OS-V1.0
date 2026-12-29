/**
 * What the Financials sheet needs to know about a trip's aircraft and load
 * to work out the tax line: the aircraft's maximum takeoff weight, and
 * whether the trip carried cargo or passengers.
 *
 * Weights come from the network (the weight on file for a tail, else the
 * typical weight for the aircraft type). Until the network has loaded the
 * weight is simply not known, and the sheet says so.
 */

import {
  commonTypeWeightLbs,
  indexTypeWeights,
  taxWeightLbs,
  type LedgerTrip,
  type OperatorAssignment,
  type TripTaxPayload,
  type TypeWeightIndex,
} from '@/domain/ledger'
import { fetExemptMtowThreshold } from '@/domain/tax'
import { getCachedNetwork, loadNetwork, subscribeNetworkCache, type LoadedNetwork } from '@/lib/networkData'
import { getTaxRates, loadTaxRates } from '@/lib/taxRatesStore'
import { getTrip, payloadKindOf } from '@/lib/tripStore'

/** Answers already worked out, for the network and weight line they were worked out against. */
let memo: {
  net: LoadedNetwork
  threshold: number
  types: TypeWeightIndex
  byAircraft: Map<string, number | null>
} | null = null
let watching = false

function memoFor(net: LoadedNetwork, threshold: number) {
  if (!watching) {
    watching = true
    // An aircraft edited elsewhere in the app changes the answers.
    subscribeNetworkCache(() => {
      memo = null
    })
  }
  if (!memo || memo.net !== net || memo.threshold !== threshold) {
    memo = {
      net,
      threshold,
      types: indexTypeWeights(net.type_specs ?? []),
      byAircraft: new Map(),
    }
  }
  return memo
}

/** Maximum takeoff weight of an operator's aircraft, in pounds. Null = not known. */
export function weightOfAssignment(
  assignment: Pick<OperatorAssignment, 'tail' | 'aircraft_type'>,
): number | null {
  const net = getCachedNetwork()
  if (!net) return null
  const threshold = fetExemptMtowThreshold(getTaxRates())
  const known = memoFor(net, threshold)
  const key = `${assignment.tail ?? ''}|${assignment.aircraft_type ?? ''}`
  const hit = known.byAircraft.get(key)
  if (hit !== undefined) return hit
  const weight = taxWeightLbs({
    tail: assignment.tail,
    aircraft_type: assignment.aircraft_type,
    fleet: net.aircraft ?? [],
    types: known.types,
    threshold_lbs: threshold,
  }) ?? commonTypeWeightLbs(assignment.aircraft_type)
  known.byAircraft.set(key, weight)
  return weight
}

/** What a booked trip carried, from the trip record. Null for a trip with no record. */
export function payloadOfLedgerTrip(trip: LedgerTrip): TripTaxPayload | null {
  if (!trip.trip_id) return null
  const record = getTrip(trip.trip_id)
  return record ? payloadKindOf(record) : null
}

/** The referrer's terms saved on the trip record. Null for a trip with none. */
export function referralTermsOfLedgerTrip(
  trip: LedgerTrip,
): { percent: number | null; flat: number | null } | null {
  const referral = trip.trip_id ? getTrip(trip.trip_id)?.referral : null
  return referral ? { percent: referral.percent ?? null, flat: referral.flat ?? null } : null
}

/** True once aircraft weights can be looked up. */
export function weightsLoaded(): boolean {
  return getCachedNetwork() != null
}

let loading: Promise<void> | null = null

function loadTaxInputs(): Promise<void> {
  loading ??= Promise.all([
    loadNetwork().catch((e) => console.warn('[ledger] aircraft weights could not be loaded', e)),
    loadTaxRates().catch((e) => console.warn('[ledger] tax rates could not be loaded', e)),
  ]).then(() => undefined)
  return loading
}

/**
 * Load the aircraft weights and the tax table (once), and call `onChange`
 * when they arrive or change. Returns the unsubscribe.
 */
export function watchTaxInputs(onChange: () => void): () => void {
  let live = true
  const off = subscribeNetworkCache(() => {
    if (live) onChange()
  })
  void loadTaxInputs().then(() => {
    if (live) onChange()
  })
  return () => {
    live = false
    off()
  }
}
