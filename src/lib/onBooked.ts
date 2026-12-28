/**
 * Post-accept automations (minus QuickBooks email).
 * Confirm operator + stand-down already happen in offerFlow.
 * Invoice + ETA sheet emails NEVER auto-send — desk reviews recipients
 * on Approved and sends explicitly. This only attaches the manifest,
 * flags AWB, upserts the financial ledger, and schedules checkpoints.
 */

import { buildManifestModel, renderManifestHtml } from '@/domain/manifest'
import { tripRouteIcaos } from '@/domain/tripRouteIcaos'
import { listEtaTrackingEmails } from '@/lib/clientStore'
import { scheduleCheckpointsForTrip } from '@/lib/checkpointStore'
import { customerSendsHeld } from '@/domain/brokerAuthority'
import { serviceTypeOfTrip } from '@/domain/newJob'
import { groundQuotesAllowedNow } from '@/lib/brokerAuthorityStore'
import { sendBookedEtaSheetToTrackers } from '@/lib/etaSheetSender'
import {
  addTripDocument,
  getTrip,
  mutateTrip,
  type TripStoreRow,
} from '@/lib/tripStore'

export async function runOnBookedAutomations(
  tripId: string,
  opts?: {
    /**
     * Opt-in only. Default false — ETA sheet requires dispatcher approval
     * (Approved → Send ETA sheet). Do not pass true from accept / QD submit.
     */
    sendEtaEmail?: boolean
    /** @deprecated Use sendEtaEmail. Ignored when sendEtaEmail is set. */
    skipEtaEmail?: boolean
  },
): Promise<{
  etaSentTo: string[]
  checkpoints: number
}> {
  const trip = getTrip(tripId)
  if (!trip) return { etaSentTo: [], checkpoints: 0 }

  attachManifestDocument(trip)

  try {
    const { flagAwbIfNeeded } = await import('@/lib/awbFlagFlow')
    flagAwbIfNeeded(tripId)
  } catch (e) {
    console.warn('[onBooked] AWB flag failed', e)
  }

  try {
    const { ensureFinancialFromBookedTrip } = await import(
      '@/lib/ensureFinancialFromTrip'
    )
    ensureFinancialFromBookedTrip(trip)
  } catch (e) {
    console.warn('[onBooked] financial ledger upsert failed', e)
  }

  // Timers for T-minus check-ins with pilot / ground / on-shift
  const scheduled = scheduleCheckpointsForTrip(tripId)

  const sendEta =
    opts?.sendEtaEmail === true ||
    (opts?.sendEtaEmail === undefined &&
      opts?.skipEtaEmail === false)

  if (!sendEta) {
    mutateTrip(tripId, (t) => {
      t.events.push({
        at: new Date().toISOString(),
        actor: 'system',
        kind: 'eta_sheet_awaiting_desk',
        payload: {
          reason: 'dispatcher_approval_required',
          client_id: t.client_id ?? null,
          suggested_recipients: resolveTrackerRecipients(t),
        },
      })
    })
    return { etaSentTo: [], checkpoints: scheduled.length }
  }

  const recipients = resolveTrackerRecipients(trip)
  if (!recipients.length) {
    mutateTrip(tripId, (t) => {
      t.events.push({
        at: new Date().toISOString(),
        actor: 'system',
        kind: 'eta_sheet_skipped',
        payload: {
          reason: 'no tracker/base/supply_chain emails on client',
          client_id: t.client_id ?? null,
        },
      })
    })
    return { etaSentTo: [], checkpoints: scheduled.length }
  }

  if (customerSendsHeld(serviceTypeOfTrip(getTrip(tripId)!), groundQuotesAllowedNow())) {
    mutateTrip(tripId, (t) => {
      t.events.push({
        at: new Date().toISOString(),
        actor: 'system',
        kind: 'eta_sheet_skipped',
        payload: { reason: 'ground-only job — freight broker authority not confirmed' },
      })
    })
    return { etaSentTo: [], checkpoints: scheduled.length }
  }

  const { sentTo } = await sendBookedEtaSheetToTrackers({
    trip: getTrip(tripId)!,
    recipients,
  })
  return { etaSentTo: sentTo, checkpoints: scheduled.length }
}

function resolveTrackerRecipients(trip: TripStoreRow): string[] {
  const legs = tripRouteIcaos(trip)
  const fromClient = trip.client_id
    ? listEtaTrackingEmails(trip.client_id, { legIcaos: legs })
    : []
  // Quick Dispatch ETA section (bases + supply chain) — not invoice CC
  const fromQuickEta = trip.quick?.eta_emails ?? []
  return [
    ...new Set(
      [...fromClient, ...fromQuickEta].map((e) => e.trim().toLowerCase()),
    ),
  ].filter((e) => e.includes('@'))
}

function attachManifestDocument(trip: TripStoreRow): void {
  if (trip.documents.some((d) => d.kind === 'manifest')) return
  const selected = trip.offers.find((o) => o.state === 'selected')
  const model = buildManifestModel({
    tripRef: trip.ref,
    lane: trip.lane,
    po: trip.quick?.po,
    operatorName:
      selected?.operator_name || trip.quick?.operator_name || 'TBD',
    tail: selected?.tail || trip.quick?.tail || 'TBD',
    typeName:
      selected?.type_name || trip.quick?.aircraft_type || 'TBD',
    pieces: [],
    etaSummary: trip.legs.map((l) => ({
      label: l.label,
      est_end: l.est_end,
    })),
  })
  const html = renderManifestHtml(model)
  const url =
    typeof URL !== 'undefined' && typeof Blob !== 'undefined'
      ? URL.createObjectURL(new Blob([html], { type: 'text/html' }))
      : `/trips/${trip.id}/manifest`
  addTripDocument(trip.id, {
    kind: 'manifest',
    title: `Manifest · T-${trip.ref}`,
    url,
  })
  mutateTrip(trip.id, (t) => {
    t.events.push({
      at: new Date().toISOString(),
      actor: 'system',
      kind: 'manifest_created',
      payload: { trip_ref: trip.ref },
    })
  })
}
