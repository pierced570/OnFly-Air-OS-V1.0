/**
 * New job flow — the two ways a job moves forward, from the New job form or
 * from a trip sitting in Trip requests:
 *
 *   Award now      → the dispatcher already has the operator and the price.
 *   Request quotes → send trip offers; operators quote; the client accepts.
 *
 * Both end in `acceptHardQuote` (offerFlow). Every state change goes through
 * the trip state machine — nothing here writes a state directly.
 */

import { isSmsDeliveryEnabled } from '@/adapters/comms'
import { isAssignableAircraftTail, normalizeAircraftTail } from '@/domain/aircraftTail'
import type { ServiceType } from '@/domain/newJob'
import {
  channelIncludesEmail,
  channelIncludesSms,
  normalizeQuoteLinkChannel,
} from '@/domain/quoteLinkChannel'
import {
  buildQuickDispatchChain,
  type QuickDispatchLegInput,
} from '@/domain/quickDispatchChain'
import { unifyAircraftType } from '@/lib/aircraftTypeCatalog'
import {
  candidateFromDeskHit,
  contactOverrideFromHit,
  type DeskOperatorHit,
} from '@/lib/deskOperatorSearch'
import { getEtaDefaults } from '@/lib/etaDefaultsStore'
import {
  buildOffersFromCandidates,
  deskAcceptOfferOption,
  openTripOffers,
  submitDeskManualQuote,
  type OfferContactOverride,
} from '@/lib/offerFlow'
import { getReferral } from '@/lib/referralStore'
import { updateRequestStatus } from '@/lib/requestStore'
import {
  emptyDeskDraft,
  newDeskLeg,
  sendDeskTripOffers,
} from '@/lib/scratchDeskFlow'
import {
  getTrip,
  mutateTrip,
  safeTransitionTrip,
  type TripStoreRow,
} from '@/lib/tripStore'

/** States where nobody has been asked and nothing is booked yet. */
const UNSENT_STATES = ['draft', 'routed', 'quoted_estimated'] as const

export function isUnsentTrip(trip: { state: string }): boolean {
  return (UNSENT_STATES as readonly string[]).includes(trip.state)
}

export type NewJobLeg = {
  origin_icao: string
  dest_icao: string
  /** yyyy-mm-dd, '' for ASAP */
  date: string
  pax: number
  pickup_time?: string
  repo_time?: string
  live_leg_time?: string
}

export type RequestQuotesInput = {
  client_id: string
  client_name: string
  service_type: ServiceType
  timing: 'asap' | 'scheduled'
  roundtrip: boolean
  legs: NewJobLeg[]
  notes: string
  po?: string
  /** Trip request this job answers. */
  request_id?: string | null
  /** Who to ask — at least one. */
  operators: DeskOperatorHit[]
  /** The referrer picked at the bottom of the form, if any. */
  referral?: { id: string; name: string; percent: number | null } | null
  /** Where the request came from and when, for All Time Info. */
  request_source?: 'portal' | 'new_job' | 'email'
  request_received_at?: string | null
}

/**
 * Why a trip offer could not reach this operator, or null when it can.
 * Mirrors the send rules, so the form can ask for the missing contact before
 * a trip exists instead of failing after.
 */
export function offerContactProblem(hit: {
  name: string
  contact_email: string
  contact_cell: string
  quote_link_channel: DeskOperatorHit['quote_link_channel']
}): string | null {
  const smsLive = isSmsDeliveryEnabled()
  let channel = normalizeQuoteLinkChannel(hit.quote_link_channel)
  if (!smsLive && channel === 'sms') channel = 'email'
  const byEmail = channelIncludesEmail(channel) && hit.contact_email.includes('@')
  const bySms =
    smsLive && channelIncludesSms(channel) && Boolean(hit.contact_cell.trim())
  if (byEmail || bySms) return null
  return `${hit.name}: add an email so the trip offer can be sent`
}

function todayLocal(): string {
  const d = new Date()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

/**
 * New job → Request quotes. Creates the trip with its legs and one trip
 * offer per picked operator, sends the offer links, and leaves the trip at
 * `offers_out` in "Trip offers to operators".
 */
export async function requestQuotesForNewJob(
  input: RequestQuotesInput,
): Promise<TripStoreRow> {
  if (input.service_type === 'ground') {
    throw new Error(
      'Ground jobs are awarded directly for now — call the vendor, then use Award now',
    )
  }
  if (!input.client_id) throw new Error('Select or create a client')
  if (!input.legs.length) throw new Error('Add at least one leg')
  for (const [i, leg] of input.legs.entries()) {
    if (!leg.origin_icao.trim() || !leg.dest_icao.trim()) {
      throw new Error(`Leg ${i + 1}: origin and destination required`)
    }
  }
  // One request per operator, even if the same one was picked twice.
  const seen = new Set<string>()
  const operators = input.operators.filter((h) => {
    if (seen.has(h.operator_id)) return false
    seen.add(h.operator_id)
    return true
  })
  if (!operators.length) throw new Error('Pick at least one operator to ask')
  // Check delivery before anything is created — no half-sent jobs.
  for (const hit of operators) {
    const problem = offerContactProblem(hit)
    if (problem) throw new Error(problem)
  }

  const people = input.service_type === 'air_pax'
  const paxCount = people ? Math.max(0, ...input.legs.map((l) => l.pax)) : 0
  const draft = emptyDeskDraft({
    client_id: input.client_id,
    client_name: input.client_name,
    timing: input.timing,
    roundtrip: input.roundtrip,
    cargo_only: !people,
    pax_count: paxCount,
    payload_kind: people ? 'pax' : 'cargo',
    notes: input.notes.trim(),
    raw_notes: input.notes.trim(),
    // Dims in the notes ("1 skid 48x40x48 @ 400") become the cargo line the
    // operator sees; anything else falls back to standard tooling.
    pieces_text: people ? '' : input.notes.trim(),
    legs: input.legs.map((l) => {
      const o = l.origin_icao.trim().toUpperCase()
      const d = l.dest_icao.trim().toUpperCase()
      return newDeskLeg({
        origin_icao: o,
        dest_icao: d,
        origin_text: o,
        dest_text: d,
        date: l.date || todayLocal(),
        pax: people ? l.pax : 0,
      })
    }),
  })

  const chainLegs: QuickDispatchLegInput[] = input.legs.map((l) => ({
    origin_icao: l.origin_icao.trim().toUpperCase(),
    dest_icao: l.dest_icao.trim().toUpperCase(),
    date: l.date,
    pax: people ? l.pax : 0,
    pickup_time: input.timing === 'scheduled' ? (l.pickup_time ?? '') : '',
    repo_time: input.timing === 'scheduled' ? '' : (l.repo_time ?? ''),
    live_leg_time: l.live_leg_time ?? '',
  }))

  const contactOverrides: Record<string, OfferContactOverride> = {}
  for (const hit of operators) {
    contactOverrides[hit.operator_id] = contactOverrideFromHit(hit)
  }

  const trip = await sendDeskTripOffers({
    draft,
    candidates: operators.map((hit) => candidateFromDeskHit(hit)),
    contactOverrides,
    chain: buildQuickDispatchChain(chainLegs, { timing: input.timing }),
    service_type: input.service_type,
    request_id: input.request_id ?? null,
    po_number: input.po?.trim() || null,
    request_source: input.request_source ?? 'new_job',
    request_received_at: input.request_received_at ?? null,
  })
  if (input.referral?.name.trim()) {
    // Same field Award now fills, so the referrer follows the trip to booking.
    const referral = input.referral
    const person = referral.percent == null ? getReferral(referral.id) : undefined
    const flat = person?.share_mode === 'flat' ? person.share_value : null
    mutateTrip(trip.id, (t) => {
      t.referral = {
        id: referral.id || null,
        name: referral.name.trim(),
        share_amount: flat,
        percent: referral.percent,
        flat,
      }
    })
  }
  if (input.request_id) updateRequestStatus(input.request_id, 'quoted')
  return getTrip(trip.id) ?? trip
}

/**
 * Trip requests → Request quotes. Moves a trip nobody has been asked about
 * to `offers_out` with no messages sent — the dispatcher then picks who to
 * ask in "Send to operators". Never pings an operator on its own.
 */
export async function openQuotesForTrip(tripId: string): Promise<TripStoreRow> {
  const trip = getTrip(tripId)
  if (!trip) throw new Error('trip not found')
  if (trip.state === 'offers_out') return trip
  if (!isUnsentTrip(trip)) {
    throw new Error(`cannot request quotes from trip state ${trip.state}`)
  }
  if (trip.state === 'draft') {
    safeTransitionTrip(tripId, 'routed', 'dispatcher', {
      reason: 'Request quotes — trip routed from Trip requests',
    })
  }
  if (getTrip(tripId)!.state === 'routed') {
    safeTransitionTrip(tripId, 'quoted_estimated', 'dispatcher', {
      reason: 'Request quotes — preparing trip offers',
    })
  }
  // The routing shortlist is a suggestion, not a send list: drop any offers
  // that were never sent so the dispatcher chooses who gets the request.
  mutateTrip(tripId, (t) => {
    t.offers = t.offers.filter((o) => Boolean(o.notified_at))
  })
  return openTripOffers(tripId)
}

export type AwardNowInput = {
  /** Picked from the operator directory, or typed. */
  operator: DeskOperatorHit
  tail: string
  type_name: string
  /** What OnFly pays the operator. */
  vendor_cost: number
  /** What the client pays. */
  client_total: number
}

/**
 * Trip requests → Award now. Books an existing trip with the operator the
 * dispatcher already agreed with: records their quote, locks the hard quote
 * without emailing the client, and books through `acceptHardQuote`.
 */
export async function awardTripNow(
  tripId: string,
  input: AwardNowInput,
): Promise<TripStoreRow> {
  const before = getTrip(tripId)
  if (!before) throw new Error('trip not found')
  if (!isUnsentTrip(before) && before.state !== 'offers_out') {
    throw new Error(`cannot award from trip state ${before.state}`)
  }
  const name = input.operator.name.trim()
  if (!name) throw new Error('Operator required')
  const tail = normalizeAircraftTail(input.tail)
  if (!isAssignableAircraftTail(tail)) {
    throw new Error('Real tail number required (not TBD) — needed for live tracking')
  }
  const typeName = unifyAircraftType(input.type_name) || input.type_name.trim()
  if (!typeName) throw new Error('Aircraft type required')
  if (!(input.vendor_cost > 0)) throw new Error('Operator cost required')
  if (!(input.client_total > 0)) throw new Error('Client price required')

  await openQuotesForTrip(tripId)

  const opened = getTrip(tripId)!
  let offer = opened.offers.find(
    (o) =>
      o.operator_id === input.operator.operator_id &&
      o.state !== 'unavailable' &&
      o.state !== 'stood_down' &&
      o.state !== 'expired',
  )
  if (!offer) {
    const row = buildOffersFromCandidates(
      tripId,
      [candidateFromDeskHit(input.operator)],
      { [input.operator.operator_id]: contactOverrideFromHit(input.operator) },
    )[0]!
    mutateTrip(tripId, (t) => {
      t.offers.push(row)
      t.events.push({
        at: new Date().toISOString(),
        actor: 'dispatcher',
        kind: 'offer_added',
        payload: {
          offer_id: row.id,
          operator_id: row.operator_id,
          operator_name: row.operator_name,
          notify: false,
          via: 'award_now',
        },
      })
    })
    offer = row
  }

  await submitDeskManualQuote(tripId, offer.id, {
    type_name: typeName,
    tail,
    // Keep the trip's ETA spine as routed — the desk has no operator times here.
    time_to_position_min: getEtaDefaults().acft_ttp,
    live_leg_min: 0,
    price_net: input.vendor_cost,
    wait_ok: false,
    max_wait_hrs: null,
    fee_scope: 'aircraft_and_fees',
    notes: 'Awarded from Trip requests',
  })

  const booked = await deskAcceptOfferOption(tripId, offer.id, input.client_total)
  if (booked.request_id) updateRequestStatus(booked.request_id, 'quoted')
  return booked
}
