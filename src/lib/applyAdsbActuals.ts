/**
 * Commit high-confidence tracked takeoff / landing times into trip.eta_chain.
 * Idempotent — skips stamps already set. Logs trip_events with undo path.
 * Free-feed positions are matched to the trip's airports first
 * (`resolveFeedPosition`), so only this trip's own takeoff and landing land here.
 */

import type { AdsbPosition } from '@/adapters/adsb'
import {
  adsbUpdatesForChain,
  destDwellComplete,
  proposeAdsbActuals,
} from '@/domain/adsbActuals'
import { feedPositioningPending } from '@/domain/adsbFeedActuals'
import { applyActual } from '@/domain/etaChain'
import { applyChainToLegs } from '@/domain/tripLegs'
import { MOMENT_AIRBORNE, MOMENT_LANDED } from '@/domain/allTimeInfo'
import {
  getTrip,
  isTripViewOnly,
  mutateTrip,
  recordTripMoment,
  safeTransitionTrip,
  type TripStoreRow,
} from '@/lib/tripStore'

function airAirports(trip: TripStoreRow): {
  from: string | null
  to: string | null
} {
  const air = trip.eta_chain.find((l) => l.type === 'air_leg')
  if (air) {
    return {
      from: air.from.icao ?? null,
      to: air.to.icao ?? null,
    }
  }
  const leg = trip.legs.find((l) => l.type === 'air_leg')
  return {
    from: leg?.origin ?? null,
    to: leg?.dest ?? null,
  }
}

export function applyAdsbActualsToTrip(
  tripId: string,
  adsb: AdsbPosition | null | undefined,
  opts?: { nowIso?: string },
): { applied: boolean; updates: number } {
  const trip = getTrip(tripId)
  if (!trip) return { applied: false, updates: 0 }
  if (!trip.eta_chain.length) return { applied: false, updates: 0 }
  if (
    trip.state !== 'in_progress' &&
    trip.state !== 'booked' &&
    trip.state !== 'delivered'
  ) {
    return { applied: false, updates: 0 }
  }

  const { from, to } = airAirports(trip)
  const proposal = proposeAdsbActuals({
    adsb,
    airFromIcao: from,
    airToIcao: to,
    nowIso: opts?.nowIso,
    positioningPending: feedPositioningPending(trip.eta_chain),
  })
  const updates = adsbUpdatesForChain(trip.eta_chain, proposal)
  const nowIso = opts?.nowIso ?? new Date().toISOString()

  if (updates.length) {
    mutateTrip(tripId, (t) => {
      let chain = t.eta_chain
      let slipped = 0
      for (const u of updates) {
        const r = applyActual(chain, u)
        chain = r.chain
        slipped += r.slippedMinutes
      }
      t.eta_chain = chain
      if (t.legs.length) {
        t.legs = applyChainToLegs(t.legs, chain) as typeof t.legs
      }
      t.events.push({
        at: nowIso,
        actor: 'system',
        kind: 'adsb_actual_applied',
        payload: {
          tail: adsb?.tail ?? t.quick?.tail ?? null,
          updates,
          slipped_min: slipped,
          origin_arrival: proposal.originArrivalAt,
          takeoff: proposal.takeoffAt,
          dest_landing: proposal.destLandingAt,
          air_time_min: proposal.airTimeMin,
          undo: true,
        },
      })
    })

    // On a client's tracking page this only moves the picture. The desk saves it.
    const saves = !isTripViewOnly(tripId)
    if (saves) {
      void import('@/lib/db/persistTrip').then((m) => {
        const fresh = getTrip(tripId)
        if (fresh) void m.persistTripSnapshot(fresh).catch(() => {})
      })
    }

    // All Time Info: the actual takeoff and landing the feed just gave, once each.
    for (const u of saves ? updates : []) {
      if (u.actual_start) {
        recordTripMoment(
          tripId,
          MOMENT_AIRBORNE,
          { at: u.actual_start, source: 'feed' },
          { at: nowIso, actor: 'system' },
        )
      }
      if (u.actual_end && u.actual_end === proposal.destLandingAt) {
        recordTripMoment(
          tripId,
          MOMENT_LANDED,
          { at: u.actual_end, source: 'feed' },
          { at: nowIso, actor: 'system' },
        )
      }
    }
  }

  maybeDeliverAfterDestDwell(tripId, proposal, nowIso)

  return { applied: updates.length > 0, updates: updates.length }
}

/** After ≥10 min on ground at dest, close live tracking (in_progress → delivered). */
function maybeDeliverAfterDestDwell(
  tripId: string,
  proposal: ReturnType<typeof proposeAdsbActuals>,
  nowIso: string,
): void {
  const trip = getTrip(tripId)
  if (!trip || trip.state !== 'in_progress') return
  const air = trip.eta_chain.find((l) => l.type === 'air_leg')
  const landing = air?.actual_end ?? proposal.destLandingAt
  if (!destDwellComplete(landing, nowIso)) return
  if (!air?.actual_end && !proposal.destLandingAt) return
  try {
    safeTransitionTrip(tripId, 'delivered', 'system', {
      via: 'adsb_dest_dwell',
      dest_landing: landing,
      ground_min: proposal.groundTimeDestMin,
      undo: true,
    })
  } catch (e) {
    console.warn('[adsb] dest-dwell deliver skipped', e)
  }
}

/** Poll ADS-B for dispatched (in_progress) trip tails and commit actuals. */
export async function refreshAdsbActualsForLiveTrips(
  trips: TripStoreRow[],
): Promise<number> {
  const live = trips.filter(
    (t) =>
      t.state === 'in_progress' &&
      (t.quick?.tail || t.offers.find((o) => o.state === 'selected')?.tail),
  )
  if (!live.length) return 0

  const tails = [
    ...new Set(
      live
        .map(
          (t) =>
            t.quick?.tail ||
            t.offers.find((o) => o.state === 'selected')?.tail ||
            '',
        )
        .map((t) => t.trim().toUpperCase())
        .filter(Boolean),
    ),
  ]
  if (!tails.length) return 0

  const { createAdsbAdapter } = await import('@/adapters/adsb')
  const positions = await createAdsbAdapter().positions(tails)
  const byTail = new Map(positions.map((p) => [p.tail.toUpperCase(), p]))
  let applied = 0
  for (const trip of live) {
    const tail = (
      trip.quick?.tail ||
      trip.offers.find((o) => o.state === 'selected')?.tail ||
      ''
    )
      .trim()
      .toUpperCase()
    const pos = byTail.get(tail)
    if (!pos) continue
    const r = applyAdsbActualsToTrip(trip.id, pos)
    if (r.applied) applied += 1
  }
  return applied
}
