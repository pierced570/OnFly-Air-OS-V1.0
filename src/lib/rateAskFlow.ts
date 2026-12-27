/**
 * Rate ask flow — a trip offer at a stated number, answered yes or no.
 *
 *   prepare → the dispatcher picks operators and a rate; a trip offer is
 *             created for each. Nothing is sent.
 *   send    → the dispatcher taps Send on a prepared message (text or email),
 *             or copies it. Sending goes through the comms / email adapters.
 *   answer  → the operator opens their link and taps Yes or No
 *             (`rateAskOperator.ts`; this file only holds the dev-mode side).
 *   award   → the dispatcher awards a "yes" with the normal accept flow; every
 *             other operator's link then reads "covered".
 *
 * Trip state only moves through the trip state machine (via offerFlow).
 */

import { createCommsAdapter, isSmsDeliveryEnabled } from '@/adapters/comms'
import { createEmailAdapter } from '@/adapters/email'
import {
  canPrepareRateAsk,
  operatorNameKey,
  rateAskEmail,
  rateAskLinkUrl,
  rateAskOfferPatch,
  rateAskOperatorView,
  rateAskSmsBody,
  rateAskStatus,
  validateRateAskTerms,
  type RateAskAnswer,
  type RateAskOperatorView,
  type RateAskRecord,
  type RateAskTermErrors,
} from '@/domain/rateAsk'
import { appPublicUrl } from '@/lib/appUrl'
import { canPersist } from '@/lib/db/client'
import {
  candidateFromDeskHit,
  contactOverrideFromHit,
  type DeskOperatorHit,
} from '@/lib/deskOperatorSearch'
import { isUnsentTrip, openQuotesForTrip } from '@/lib/newJobFlow'
import { buildOffersFromCandidates, deskApproveTrip } from '@/lib/offerFlow'
import type { RateAskAnswerResult } from '@/lib/rateAskOperator'
import {
  getRateAsk,
  listRateAsksForTrip,
  patchRateAsk,
  pullRateAsksForTrip,
  pushRateAskToDb,
  putRateAsk,
} from '@/lib/rateAskStore'
import {
  flushPersistTrip,
  getTrip,
  getTripByOfferToken,
  mutateTrip,
  type OfferRow,
  type TripStoreRow,
} from '@/lib/tripStore'

function publicBase(): string {
  return (
    appPublicUrl() ||
    (typeof window !== 'undefined' ? window.location.origin : '')
  )
}

export class RateAskTermsError extends Error {
  errors: RateAskTermErrors
  constructor(errors: RateAskTermErrors) {
    super(Object.values(errors)[0] ?? 'Check the trip offer details')
    this.errors = errors
  }
}

const DEAD_OFFER_STATES = new Set(['unavailable', 'stood_down', 'expired'])

function liveOfferFor(trip: TripStoreRow, hit: DeskOperatorHit): OfferRow | null {
  const key = operatorNameKey(hit.name)
  return (
    trip.offers.find(
      (o) =>
        !DEAD_OFFER_STATES.has(o.state) &&
        (o.operator_id === hit.operator_id ||
          operatorNameKey(o.operator_name) === key),
    ) ?? null
  )
}

/**
 * Create (or re-price) a rate ask for each picked operator. Nothing is sent —
 * each ask waits for the dispatcher to tap Send.
 */
export async function prepareRateAsks(
  tripId: string,
  operators: DeskOperatorHit[],
  termsInput: Parameters<typeof validateRateAskTerms>[0],
): Promise<RateAskRecord[]> {
  const before = getTrip(tripId)
  if (!before) throw new Error('Trip not found')
  if (!canPrepareRateAsk(before.state)) {
    throw new Error('This trip is already booked or closed')
  }
  const checked = validateRateAskTerms(termsInput)
  if (!checked.ok) throw new RateAskTermsError(checked.errors)
  const seen = new Set<string>()
  const picks = operators.filter((h) => {
    const key = operatorNameKey(h.name)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
  if (!picks.length) throw new Error('Pick at least one operator')

  // Moves an unsent trip to "trip offers out" without messaging anyone.
  if (isUnsentTrip(before)) await openQuotesForTrip(tripId)

  const now = new Date().toISOString()
  const out: RateAskRecord[] = []
  for (const hit of picks) {
    const trip = getTrip(tripId)!
    let offer = liveOfferFor(trip, hit)
    const existing = offer ? getRateAsk(offer.id) : null
    // An operator who already answered keeps that answer.
    if (existing?.answer) {
      out.push(existing)
      continue
    }
    if (!offer) {
      const row = buildOffersFromCandidates(
        tripId,
        [candidateFromDeskHit(hit)],
        { [hit.operator_id]: contactOverrideFromHit(hit) },
      )[0]!
      mutateTrip(tripId, (t) => {
        t.offers.push(row)
        t.events.push({
          at: now,
          actor: 'dispatcher',
          kind: 'offer_added',
          payload: {
            offer_id: row.id,
            operator_id: row.operator_id,
            operator_name: row.operator_name,
            notify: false,
            via: 'rate_ask',
          },
        })
      })
      offer = row
    }
    const record: RateAskRecord = {
      ...checked.value,
      offer_id: offer.id,
      trip_id: tripId,
      prepared_at: now,
      sent_at: existing?.sent_at ?? null,
      sent_via: existing?.sent_via ?? [],
      answer: null,
      answered_at: null,
      answer_tail: null,
      answer_position_min: null,
    }
    putRateAsk(record)
    const offerId = offer.id
    const operatorName = offer.operator_name
    mutateTrip(tripId, (t) => {
      t.events.push({
        at: now,
        actor: 'dispatcher',
        kind: 'rate_ask_prepared',
        payload: {
          offer_id: offerId,
          operator_name: operatorName,
          rate: record.rate,
          distance_nm: record.distance_nm,
          flight_min: record.flight_min,
        },
      })
    })
    out.push(record)
  }

  // Offer rows must exist before the ask columns can be written beside them.
  await flushPersistTrip(tripId)
  for (const r of out) await pushRateAskToDb(r)
  return out
}

export type RateAskMessage = {
  link: string
  sms: string
  email: { subject: string; text: string; html: string }
}

/** The prepared wording for one ask — shown to the dispatcher before sending. */
export function rateAskMessage(record: RateAskRecord, token: string): RateAskMessage {
  const link = rateAskLinkUrl(token, publicBase())
  return {
    link,
    sms: rateAskSmsBody(record, link),
    email: rateAskEmail(record, link),
  }
}

/** True when a text can actually go out (always true on the mock adapter). */
export function canTextOperators(): boolean {
  return isSmsDeliveryEnabled()
}

function findAsk(
  tripId: string,
  offerId: string,
): { trip: TripStoreRow; offer: OfferRow; record: RateAskRecord } | null {
  const trip = getTrip(tripId)
  const offer = trip?.offers.find((o) => o.id === offerId)
  const record = getRateAsk(offerId)
  return trip && offer && record ? { trip, offer, record } : null
}

async function markSent(
  tripId: string,
  offerId: string,
  channel: 'sms' | 'email' | 'copied',
): Promise<void> {
  const now = new Date().toISOString()
  const cur = getRateAsk(offerId)
  if (!cur) return
  const via = cur.sent_via.includes(channel) ? cur.sent_via : [...cur.sent_via, channel]
  const next = patchRateAsk(offerId, { sent_at: cur.sent_at ?? now, sent_via: via })
  mutateTrip(tripId, (t) => {
    const o = t.offers.find((x) => x.id === offerId)
    if (o) {
      o.ping_sent_at = o.ping_sent_at ?? now
      if (channel !== 'copied') o.notified_at = now
    }
    t.events.push({
      at: now,
      actor: 'dispatcher',
      kind: 'rate_ask_sent',
      payload: { offer_id: offerId, channel },
    })
  })
  if (next) await pushRateAskToDb(next)
}

export type RateAskSendResult = { ok: true } | { ok: false; reason: string }

/**
 * Send one prepared ask by text or email. Only ever called from a dispatcher
 * tap — nothing in this app sends a rate ask on its own.
 */
export async function sendRateAsk(
  tripId: string,
  offerId: string,
  channel: 'sms' | 'email',
): Promise<RateAskSendResult> {
  const hit = findAsk(tripId, offerId)
  if (!hit) return { ok: false, reason: 'Trip offer not found' }
  const status = rateAskStatus({
    offerState: hit.offer.state,
    tripState: hit.trip.state,
    answer: hit.record.answer,
  })
  if (status !== 'open') {
    return { ok: false, reason: 'This trip offer is already answered or closed' }
  }
  const msg = rateAskMessage(hit.record, hit.offer.magic_token)
  try {
    if (channel === 'sms') {
      const to = (hit.offer.contact_cell ?? '').trim()
      if (!to) return { ok: false, reason: 'No mobile number for this operator' }
      if (!canTextOperators()) {
        return { ok: false, reason: 'Texting is not switched on — copy the message instead' }
      }
      await createCommsAdapter().send({ channel: 'sms', to, body: msg.sms })
    } else {
      const to = (hit.offer.contact_email ?? '').trim()
      if (!to.includes('@')) {
        return { ok: false, reason: 'No email address for this operator' }
      }
      await createEmailAdapter().send({
        to,
        subject: msg.email.subject,
        text: msg.email.text,
        html: msg.email.html,
      })
    }
  } catch (e) {
    return {
      ok: false,
      reason: e instanceof Error ? e.message : 'Could not send — try again',
    }
  }
  await markSent(tripId, offerId, channel)
  return { ok: true }
}

/** The dispatcher copied the message to send it from their own phone. */
export async function markRateAskCopied(
  tripId: string,
  offerId: string,
): Promise<void> {
  if (!findAsk(tripId, offerId)) return
  await markSent(tripId, offerId, 'copied')
}

/** Save a mobile number or email typed on the ask, so Send has somewhere to go. */
export function setRateAskContact(
  tripId: string,
  offerId: string,
  patch: { contact_cell?: string; contact_email?: string },
): void {
  mutateTrip(tripId, (t) => {
    const o = t.offers.find((x) => x.id === offerId)
    if (!o) return
    if (patch.contact_cell !== undefined) {
      o.contact_cell = patch.contact_cell.trim()
      o.contact_cell_is_mock = false
    }
    if (patch.contact_email !== undefined) {
      o.contact_email = patch.contact_email.trim()
    }
  })
}

// ---------------------------------------------------------------------------
// Operator side in dev mode — the page itself calls `rateAskOperator.ts`
// ---------------------------------------------------------------------------

function applyAnswerLocally(input: {
  tripId: string
  offerId: string
  answer: RateAskAnswer
  tail: string | null
  position_min: number | null
  at: string
  actor: string
}): void {
  const record = getRateAsk(input.offerId)
  if (!record) return
  patchRateAsk(input.offerId, {
    answer: input.answer,
    answered_at: input.at,
    answer_tail: input.tail,
    answer_position_min: input.position_min,
  })
  mutateTrip(input.tripId, (t) => {
    const o = t.offers.find((x) => x.id === input.offerId)
    if (!o) return
    // Never reopen an offer the desk has already settled.
    if (o.state !== 'pinged' && o.state !== 'available') return
    const patch = rateAskOfferPatch({
      record,
      answer: input.answer,
      at: input.at,
      tail: input.tail,
      position_min: input.position_min,
      currentTypeName: o.type_name,
    })
    o.state = patch.state
    o.replied_at = patch.replied_at
    if (patch.price_net != null) o.price_net = patch.price_net
    if (patch.type_name) o.type_name = patch.type_name
    if (patch.tail) o.tail = patch.tail
    if (patch.time_to_position_min != null) {
      o.time_to_position_min = patch.time_to_position_min
    }
    t.events.push({
      at: input.at,
      actor: input.actor,
      kind: 'rate_ask_answered',
      payload: {
        offer_id: o.id,
        operator_name: o.operator_name,
        answer: input.answer,
        rate: record.rate,
        tail: input.tail,
        position_min: input.position_min,
      },
    })
  })
}

/** Dev mode: the operator's view of one ask, cut from the in-memory trip. */
export function localRateAskView(token: string): RateAskOperatorView | null {
  const found = getTripByOfferToken(token)
  if (!found) return null
  const record = getRateAsk(found.offer.id)
  if (!record) return null
  return rateAskOperatorView({
    token,
    tripLabel: `T-${found.trip.ref}`,
    tripState: found.trip.state,
    offerState: found.offer.state,
    record,
  })
}

/**
 * Dev mode: record the operator's answer on the in-memory trip. The live path
 * is the `rate_ask_answer` database function (see `rateAskOperator.ts`).
 */
export function answerRateAskLocally(
  token: string,
  input: { answer: RateAskAnswer; tail: string | null; position_min: number | null },
): RateAskAnswerResult {
  const found = getTripByOfferToken(token)
  const before = localRateAskView(token)
  if (!found || !before) return { ok: false, reason: 'This link is not valid.' }
  if (before.status !== 'open') {
    return { ok: false, reason: 'This trip offer is already answered or closed.' }
  }
  applyAnswerLocally({
    tripId: found.trip.id,
    offerId: found.offer.id,
    answer: input.answer,
    tail: input.tail,
    position_min: input.position_min,
    at: new Date().toISOString(),
    actor: found.offer.operator_name,
  })
  const view = localRateAskView(token)
  return view ? { ok: true, view } : { ok: false, reason: 'This link is not valid.' }
}

// ---------------------------------------------------------------------------
// Dispatcher side — answers arriving, and the award
// ---------------------------------------------------------------------------

/**
 * Pull answers written by operators and make sure each one shows on its trip
 * offer. Safe to call on a timer; does nothing without Supabase.
 */
export async function syncRateAskAnswers(tripId: string): Promise<void> {
  if (!canPersist()) return
  await pullRateAsksForTrip(tripId)
  const trip = getTrip(tripId)
  if (!trip) return
  for (const r of listRateAsksForTrip(tripId)) {
    if (!r.answer) continue
    const offer = trip.offers.find((o) => o.id === r.offer_id)
    if (!offer || (offer.state !== 'pinged' && offer.state !== 'available')) continue
    applyAnswerLocally({
      tripId,
      offerId: r.offer_id,
      answer: r.answer,
      tail: r.answer_tail,
      position_min: r.answer_position_min,
      at: r.answered_at ?? new Date().toISOString(),
      actor: offer.operator_name,
    })
  }
}

/**
 * Award the trip to an operator who said yes. Uses the normal accept flow:
 * the trip is booked, the winner is told, and every other operator is stood
 * down — their link then reads "covered".
 */
export async function awardRateAsk(
  tripId: string,
  offerId: string,
): Promise<TripStoreRow> {
  const hit = findAsk(tripId, offerId)
  if (!hit) throw new Error('Trip offer not found')
  if (hit.record.answer !== 'yes' || hit.offer.state !== 'quoted') {
    throw new Error('Only an operator who said yes can be awarded')
  }
  if (!canPrepareRateAsk(hit.trip.state)) {
    throw new Error('This trip is already booked or closed')
  }
  return deskApproveTrip(tripId, offerId)
}
