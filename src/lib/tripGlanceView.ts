/**
 * Everything the "trip at a glance" block shows for one trip, gathered from
 * the stores. The words and rules live in src/domain/tripGlance.ts; this file
 * only looks things up (client name, the operator's phone, the loading rule).
 * Staff only.
 */

import { GROUND_HELD_SEND_REASON, customerSendsHeld } from '@/domain/brokerAuthority'
import type { LoadingGate } from '@/domain/loadingPlan'
import { SERVICE_VENDOR_LABEL, serviceTypeOfTrip } from '@/domain/newJob'
import {
  operatorsAskedLine,
  tripCarrier,
  tripMoney,
  tripMovingLine,
  tripNextStep,
  tripRoute,
  tripStanding,
  tripWhen,
  type TripCarrier,
  type TripMoney,
  type TripNextStep,
  type TripRoute,
  type TripStanding,
  type TripWhen,
} from '@/domain/tripGlance'
import { resolveTripPoNumber } from '@/domain/tripPo'
import { tripStateWords } from '@/domain/tripStateWords'
import { getClient } from '@/lib/clientStore'
import { resolveTripClientName } from '@/lib/resolveTripClientName'
import { listTripContactsForDesk } from '@/lib/tripContacts'
import { tripLoadingGate, type TripStoreRow } from '@/lib/tripStore'

export type TripGlanceView = {
  clientName: string
  route: TripRoute
  /** Public trip code (VA768), or T-2001 when there is none. */
  code: string
  po: string | null
  stateWords: string
  when: TripWhen
  moving: string
  /** True for a ground job — there is no aircraft to show. */
  ground: boolean
  carrier: TripCarrier
  /** "Operator" or "Ground vendor". */
  vendorLabel: string
  /** While nobody is picked: "3 asked · 1 quoted". Null once there is an operator. */
  asked: string | null
  /** Tap-to-call for the operator on this trip; null when no real number is on file. */
  operatorCall: { href: string; display: string } | null
  standing: TripStanding
  money: TripMoney
  loading: LoadingGate
  /** Why customer emails are on hold; null when they are not. */
  sendsHeldReason: string | null
  next: TripNextStep
}

const SOURCING = ['draft', 'routed', 'quoted_estimated', 'offers_out', 'quoted_hard']

export function tripGlanceView(trip: TripStoreRow, opts: { groundQuotesAllowed: boolean }): TripGlanceView {
  const directoryName = trip.client_id ? getClient(trip.client_id)?.name?.trim() || '' : ''
  const service = serviceTypeOfTrip(trip)
  const carrier = tripCarrier(trip)
  const loading = tripLoadingGate(trip)
  const sendsHeld = customerSendsHeld(service, opts.groundQuotesAllowed)
  const call = listTripContactsForDesk(trip).operator[0] ?? null
  const code = (trip.code ?? '').trim().toUpperCase()

  return {
    clientName: resolveTripClientName(trip, directoryName) || 'Client not set',
    route: tripRoute(trip.lane, trip.legs),
    code: code || `T-${trip.ref}`,
    po: resolveTripPoNumber(trip),
    stateWords: tripStateWords(trip.state),
    when: tripWhen(trip),
    moving: tripMovingLine(trip),
    ground: service === 'ground',
    carrier,
    vendorLabel: SERVICE_VENDOR_LABEL[service],
    asked: !carrier.operator && SOURCING.includes(trip.state) ? operatorsAskedLine(trip.offers) : null,
    operatorCall: carrier.operator && call ? { href: call.telHref, display: call.phoneDisplay } : null,
    standing: tripStanding(trip.state),
    money: tripMoney(trip),
    loading,
    sendsHeldReason: sendsHeld ? GROUND_HELD_SEND_REASON : null,
    next: tripNextStep({
      state: trip.state,
      offers: trip.offers,
      events: trip.events,
      invoice: trip.invoice,
      loadingOk: loading.ok,
      sendsHeld,
    }),
  }
}
