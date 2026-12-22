/**
 * Portal shipment rows for the glass client apps.
 * Never includes cost, margin, or operator identity.
 */

import {
  buildPortalTrackingView,
  clientOpsStageLabel,
  tripToTrackingInput,
  type PortalShipmentPhase,
} from '@/domain/portalTracking'
import type { PortalTripCard } from '@/domain/portalAuth'
import type { TripStoreRow } from '@/lib/tripStore'
import { getTrip } from '@/lib/tripStore'

export type PortalClientShipmentRow = {
  id: string
  ref: number
  state: string
  lane: string
  ready_label: string
  payload_summary: string
  trackHref: string
  nextLabel: string | null
  phase: PortalShipmentPhase
  requestedAt?: string | null
  poNumber?: string | null
  code?: string | null
}

function requestedAtOf(trip: TripStoreRow | null | undefined): string | null {
  if (!trip) return null
  return (
    [...trip.events].sort((a, b) => a.at.localeCompare(b.at))[0]?.at ??
    trip.hard_quote?.sent_at ??
    trip.invoice?.created_at ??
    null
  )
}

/** Build a glass-portal shipment row from a hydrated trip. */
export function portalShipmentFromTrip(
  trip: TripStoreRow,
  trackHref: string,
): PortalClientShipmentRow {
  const view = buildPortalTrackingView(tripToTrackingInput(trip))
  const activeOps = view.opsForecastRows.find((r) => r.status === 'active')
  return {
    id: trip.id,
    ref: trip.ref,
    state: trip.state,
    lane: trip.lane,
    ready_label: trip.ready_label,
    payload_summary: trip.payload_summary,
    trackHref,
    nextLabel: activeOps
      ? clientOpsStageLabel(activeOps)
      : view.nextMilestoneLabel,
    phase: view.phase,
    requestedAt: requestedAtOf(trip),
    poNumber: trip.po_number ?? trip.quick?.po ?? null,
    code: trip.code ?? null,
  }
}

/** Remote list card, enriched when the trip is already in session. */
export function portalShipmentFromCard(
  card: PortalTripCard,
  trackHref: string,
): PortalClientShipmentRow {
  const trip = getTrip(card.id)
  if (trip) return portalShipmentFromTrip(trip, trackHref)
  return {
    id: card.id,
    ref: card.ref,
    state: card.state,
    lane: card.lane,
    ready_label: card.ready_label,
    payload_summary: card.payload_summary,
    trackHref,
    nextLabel: null,
    phase: 'other',
    requestedAt: card.updated_at ?? null,
    poNumber: card.po_number ?? null,
    code: card.code ?? null,
  }
}
