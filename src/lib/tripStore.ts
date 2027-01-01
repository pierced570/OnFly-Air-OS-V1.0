/**
 * Trip/offers store — session Map + localStorage + Supabase sync via trip_transition.
 */

import type { Candidate } from '@/domain/routing'
import type { BandShortlist } from '@/domain/shortlistBands'
import type { ChainLeg, ServicePattern } from '@/domain/etaChain'
import {
  applyActual,
  applyQuotedTtp,
  BUILTIN_ETA_DEFAULTS,
  copyChainToTrip,
  DEFAULT_LEG_DEFAULTS,
  editDuration,
  projectedDeliveryUtc,
  resetDurationToDefault,
  type EtaDefaults,
  type EtaSource,
} from '@/domain/etaChain'
import type { TripState } from '@/domain/stateMachine'
import { transition } from '@/domain/stateMachine'
import {
  LoadingPlanRequiredError,
  loadingGate,
  normalizeLoadingPlan,
  releaseBlockedByLoading,
  type LoadingEnd,
  type LoadingGate,
  type LoadingPlan,
  type TripLoadingPlans,
} from '@/domain/loadingPlan'
import {
  isAssignableAircraftTail,
  normalizeAircraftTail,
} from '@/domain/aircraftTail'
import {
  generateTripCode,
  isValidTripCode,
  normalizeTripCode,
} from '@/domain/tripCode'
import { parseThreadActual } from '@/domain/threadParse'
import {
  applyChainToLegs,
  applyParsedActualToLegs,
  cascadeRecomputeFromActual,
  materializeChainToLegs,
  type AppLeg,
} from '@/domain/tripLegs'
import { raiseException } from '@/lib/exceptionStore'
import { getEtaDefaults } from '@/lib/etaDefaultsStore'
import { getReferral } from '@/lib/referralStore'
import {
  MOMENT_JOB_BOOKED,
  MOMENT_REQUEST_LOGGED,
  type LogSource,
} from '@/domain/allTimeInfo'
import { buildQuickDispatchChain } from '@/domain/quickDispatchChain'
import type { ServiceType } from '@/domain/newJob'
import { serviceTypeOfTrip } from '@/domain/newJob'
import { GROUND_HELD_SEND_REASON, customerSendsHeld } from '@/domain/brokerAuthority'
import { groundQuotesAllowedNow } from '@/lib/brokerAuthorityStore'
import {
  normalizePortalStop,
  portalStopToAddressLine,
  type PortalStopLocation,
} from '@/domain/portalStopLocation'
import {
  isPortalOpsStageKey,
  type PortalOpsStageKey,
} from '@/domain/portalTracking'
import { roleOnOpsThread } from '@/domain/tripThread'
import {
  buildProofOfDelivery,
  legRequiresPod,
  mergeProofsOfDelivery,
  podDocumentFor,
  stripInlinePodPhotos,
  validatePodDraft,
  type PodFieldErrors,
  type PodPhotoRef,
  type ProofOfDelivery,
} from '@/domain/proofOfDelivery'
import {
  mergePortalChatMessages,
  portalChatFromEvents,
  appendPortalChatMessage,
  type PortalChatMessage,
} from '@/domain/portalChat'
import {
  normalizeTripPassengers,
  normalizeTripPortalCargoDetails,
  tripPassengerNames,
  type TripPassenger,
  type TripPortalCargoDetails,
} from '@/domain/tripPassengers'
import { appPublicUrl } from '@/lib/appUrl'
import { getCachedNetwork } from '@/lib/networkData'
import { getClient } from '@/lib/clientStore'
import { listOnboardSubmissions } from '@/lib/operatorOnboardStore'
import { listOperatorDrafts } from '@/lib/operatorDraftStore'

const STORAGE_KEY = 'onfly.trips.v1'

function asTripLegs(legs: AppLeg[]): TripLegRow[] {
  return legs.map((l) => ({ ...l }))
}

/** Serialize persists per trip so a stale in-flight snapshot cannot re-upsert a just-deleted offer. */
const persistQueues = new Map<string, Promise<void>>()

function schedulePersist(tripId: string): void {
  void flushPersistTrip(tripId)
}

/** Trips a client is looking at. See `markTripViewOnly`. */
const viewOnlyIds = new Set<string>()

/**
 * A client's tracking page shows a trip; it never saves one. Its copy can be
 * hours old, or hold only what a client may see, and saving it would put blank
 * prices and old times over the desk's own.
 */
export function markTripViewOnly(tripId: string): void {
  viewOnlyIds.add(tripId)
}

/** Counts only while a client page is on screen: staff who walk back to the desk save as usual. */
export function isTripViewOnly(tripId: string): boolean {
  return viewOnlyIds.has(tripId) && typeof window !== 'undefined' && window.location.pathname.startsWith('/portal')
}

/** Flush one trip to Supabase (best-effort). */
export async function flushPersistTrip(tripId: string): Promise<void> {
  // Decided now, not when its turn comes: a client who just sent a request is
  // taken to its tracking page while the last of it is still being saved.
  const viewOnly = isTripViewOnly(tripId)
  const prev = persistQueues.get(tripId) ?? Promise.resolve()
  const next = prev
    .catch(() => {})
    .then(async () => {
      try {
        if (deletedTripIds.has(tripId) || viewOnly) return
        const m = await import('@/lib/db/persistTrip')
        const row = trips.get(tripId)
        if (!row) return
        const clone = structuredClone(row)
        clone.offers = clone.offers.filter(
          (o) => !deletedOfferKeys.has(`${tripId}:${o.id}`),
        )
        await m.persistTripSnapshot(clone)
      } catch (e) {
        console.warn('[trips] persist failed', tripId, e)
      }
    })
  persistQueues.set(tripId, next)
  try {
    await next
  } finally {
    if (persistQueues.get(tripId) === next) persistQueues.delete(tripId)
  }
}

/** Flush every trip currently in session. */
export async function flushAllTrips(): Promise<void> {
  for (const id of trips.keys()) {
    await flushPersistTrip(id)
  }
}

/**
 * Record a moment All Time Info reads: a request written down, a quote sent,
 * a job booked, a takeoff or landing from the flight feed.
 *
 * Ordinary trip events stay on this device. A moment is also added to the
 * trip's event log in the live database (when connected), so the log reads
 * the same on every computer. Because a signed-in client can read the events
 * of their own trip, the payload must stay client-safe: never an operator
 * name, an operator cost or a margin.
 */
export function recordTripMoment(
  tripId: string,
  kind: string,
  payload: Record<string, unknown> = {},
  opts?: { at?: string; actor?: string },
): void {
  const row = trips.get(tripId)
  if (!row) return
  const event = {
    at: opts?.at ?? new Date().toISOString(),
    actor: opts?.actor ?? 'dispatcher',
    kind,
    // moment_id lets the log count the moment once when it is read back.
    payload: { ...payload, moment_id: crypto.randomUUID() },
  }
  row.events.push(event)
  bump()
  schedulePersist(tripId)
  // The trip row has to be in the database before its event can be.
  const saved = persistQueues.get(tripId) ?? Promise.resolve()
  void saved
    .catch(() => {})
    .then(async () => {
      const m = await import('@/lib/db/persistTrip')
      await m.persistTripMoment({ tripId, ...event })
    })
    .catch(() => {})
}

function requestSourceOf(source: string | null | undefined): LogSource {
  return source === 'portal' || source === 'email' ? source : 'new_job'
}

function tapToken(kind: string): string {
  return `${kind}-${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`
}

function buildQuickLegs(
  meta: QuickDispatchMeta,
): TripLegRow[] {
  const legs: TripLegRow[] = []
  let seq = 1
  for (const [i, leg] of meta.legs.entries()) {
    const o = leg.origin_icao || '?'
    const d = leg.dest_icao || '?'
    legs.push({
      id: crypto.randomUUID(),
      seq: seq++,
      type: 'position',
      label: `Position to ${o}`,
      status: i === 0 ? 'active' : 'pending',
      origin: '',
      dest: o,
      est_start: null,
      est_end: null,
      actual_start: null,
      actual_end: null,
      one_tap_token: tapToken('pos'),
      party: 'pilot',
    })
    legs.push({
      id: crypto.randomUUID(),
      seq: seq++,
      type: 'air_leg',
      label: `Air ${o}→${d}`,
      status: 'pending',
      origin: o,
      dest: d,
      est_start: null,
      est_end: null,
      actual_start: null,
      actual_end: null,
      one_tap_token: tapToken('air'),
      party: 'pilot',
    })
  }
  legs.push({
    id: crypto.randomUUID(),
    seq: seq++,
    type: 'offload',
    label: 'Delivered / POD',
    status: 'pending',
    origin: meta.legs.at(-1)?.dest_icao,
    dest: meta.legs.at(-1)?.dest_icao,
    est_start: null,
    est_end: null,
    actual_start: null,
    actual_end: null,
    one_tap_token: tapToken('del'),
    party: 'driver',
  })
  return legs
}

/**
 * Ground job: one pickup and one drive per leg, then the hand-off. No
 * aircraft legs, so nothing here asks for a tail or polls a tracker.
 */
function buildGroundLegs(meta: QuickDispatchMeta): TripLegRow[] {
  const legs: TripLegRow[] = []
  let seq = 1
  for (const [i, leg] of meta.legs.entries()) {
    const o = leg.origin_icao || '?'
    const d = leg.dest_icao || '?'
    legs.push({
      id: crypto.randomUUID(),
      seq: seq++,
      type: 'truck_pickup',
      label: `Pickup at ${o}`,
      status: i === 0 ? 'active' : 'pending',
      origin: o,
      dest: o,
      est_start: null,
      est_end: null,
      actual_start: null,
      actual_end: null,
      one_tap_token: tapToken('pu'),
      party: 'driver',
    })
    legs.push({
      id: crypto.randomUUID(),
      seq: seq++,
      type: 'ground_stop',
      label: `Drive ${o}→${d}`,
      status: 'pending',
      origin: o,
      dest: d,
      est_start: null,
      est_end: null,
      actual_start: null,
      actual_end: null,
      one_tap_token: tapToken('drv'),
      party: 'driver',
    })
  }
  legs.push({
    id: crypto.randomUUID(),
    seq: seq++,
    type: 'truck_delivery',
    label: 'Delivered / POD',
    status: 'pending',
    origin: meta.legs.at(-1)?.dest_icao,
    dest: meta.legs.at(-1)?.dest_icao,
    est_start: null,
    est_end: null,
    actual_start: null,
    actual_end: null,
    one_tap_token: tapToken('del'),
    party: 'driver',
  })
  return legs
}

function buildQuickParticipants(meta: QuickDispatchMeta): TripParticipant[] {
  const opCompany = meta.operator_name || 'Operator'
  const out: TripParticipant[] = [
    {
      id: crypto.randomUUID(),
      role: 'dispatcher',
      name: 'On-shift',
      company: 'OnFly Air',
      cell: '',
      email: '',
      in_thread: true,
      released_at: null,
      invite_sent_at: null,
    },
    {
      id: crypto.randomUUID(),
      role: 'operator_ops',
      name: opCompany,
      company: opCompany,
      cell: '',
      email: '',
      in_thread: true,
      released_at: null,
      invite_sent_at: null,
    },
  ]
  if (meta.invoice_email) {
    out.push({
      id: crypto.randomUUID(),
      role: 'client_ap',
      name: 'AP',
      company: meta.client_name || '',
      cell: '',
      email: meta.invoice_email,
      in_thread: false,
      released_at: null,
      invite_sent_at: null,
    })
  }
  for (const email of meta.cc_emails) {
    out.push({
      id: crypto.randomUUID(),
      role: 'client_ap',
      name: email.split('@')[0] || 'AP CC',
      company: meta.client_name || '',
      cell: '',
      email,
      in_thread: false,
      released_at: null,
      invite_sent_at: null,
    })
  }
  for (const email of meta.eta_emails ?? []) {
    const e = email.trim()
    if (!e.includes('@')) continue
    if (out.some((p) => p.email.toLowerCase() === e.toLowerCase())) continue
    out.push({
      id: crypto.randomUUID(),
      role: 'client_supply',
      name: e.split('@')[0] || 'Ops',
      company: meta.client_name || '',
      cell: '',
      email: e,
      in_thread: false,
      released_at: null,
      invite_sent_at: null,
    })
  }
  return out
}

export type OfferState =
  | 'pinged'
  | 'available'
  | 'unavailable'
  | 'quoted'
  | 'selected'
  | 'stood_down'
  | 'expired'

export type FeeScope = 'aircraft_only' | 'aircraft_and_fees'

export type OfferRow = {
  id: string
  trip_id: string
  operator_id: string
  operator_name: string
  aircraft_id: string
  tail: string
  type_name: string | null
  state: OfferState
  ping_sent_at: string | null
  /** Set only when email/SMS notify actually ran (offer_ping). */
  notified_at: string | null
  /**
   * Dispatcher acknowledged a Declined (No) — collapse the recipient row
   * so the board stays compact while still showing they were contacted.
   */
  declined_acked_at: string | null
  replied_at: string | null
  time_to_position_min: number | null
  /** Ground time at origin after position (quick turn / load). */
  quick_turn_min: number | null
  live_leg_min: number | null
  wait_ok: boolean | null
  max_wait_hrs: number | null
  price_net: number | null
  /** Aircraft-only vs aircraft + all fees (operator landing). */
  fee_scope: FeeScope | null
  notes: string | null
  /** Roundtrip: crew duty remaining today (minutes). */
  duty_available_min: number | null
  /** Roundtrip: duty covered by this quote (minutes). */
  duty_included_min: number | null
  magic_token: string
  bookingGated: boolean
  needsInfo: string[]
  contact_cell: string
  /** True when cell was invented for mock SMS — not a real on-file number. */
  contact_cell_is_mock: boolean
  /** Blank when unknown — desk can fill before send. */
  contact_email: string
  /** Where this offer's quote link is sent (profile default or desk override). */
  quote_link_channel: 'sms' | 'email' | 'both'
}

/** Optional second aircraft operator on one shared Quick Dispatch trip. */
export type QuickDispatchOperator2 = {
  operator_name: string
  aircraft_type: string
  tail: string
  cost: number
}

export type QuickDispatchMeta = {
  client_id: string
  client_name: string
  /** Service line. Missing on trips booked before New job — read as air. */
  service_type?: ServiceType
  /** Trip request this job answers, so the request leaves the queue. */
  request_id?: string | null
  po: string
  timing: 'asap' | 'scheduled'
  roundtrip: boolean
  cargo_only: boolean
  operator_name: string
  aircraft_type: string
  tail: string
  vendor_cost: number
  client_price: number
  pay_terms: string
  invoice_email: string
  /** Invoice CC (AP). Not used for ETA / tracking. */
  cc_emails: string[]
  /** ETA sheet + portal tracking recipients (supply chain / bases). */
  eta_emails?: string[]
  send_invoice: boolean
  referred_by: string
  /** Optional one-off profit share $ (otherwise uses referral directory default). */
  referral_share_amount?: number | null
  referral_id?: string | null
  /** Where the request came from, for All Time Info. Missing = New job. */
  request_source?: LogSource
  /** When the request was first written down (UTC). Missing = now. */
  request_received_at?: string | null
  notes: string
  /** Pickup at first-leg origin — hangar / field FBO / TBD. */
  pickup_stop?: PortalStopLocation | null
  /** Drop-off at last-leg dest. */
  dropoff_stop?: PortalStopLocation | null
  /**
   * Second aircraft operator on the same trip (one Financials line).
   * `vendor_cost` stays the combined cost for legacy readers.
   */
  operator2?: QuickDispatchOperator2 | null
  /**
   * 1-based leg index where operator 2 takes over (that leg onward).
   * Default for two-leg trips: 2.
   */
  flies_from_leg?: number | null
  legs: Array<{
    origin_icao: string
    dest_icao: string
    date: string
    pax: number
    /** HH:mm local at origin. Used when timing is scheduled. */
    pickup_time?: string
    repo_time: string
    live_leg_time: string
  }>
}

export type TripLegStatus = 'pending' | 'active' | 'done'

export type TripLegRow = {
  id: string
  seq: number
  type: string
  label: string
  status: TripLegStatus
  origin?: string
  dest?: string
  est_start: string | null
  est_end: string | null
  actual_start: string | null
  actual_end: string | null
  one_tap_token: string
  party: string
}

export type TripParticipant = {
  id: string
  role: string
  name: string
  /** Company / org for Chat roster: Name - Company - Role. */
  company: string
  cell: string
  email: string
  /** On the ops SMS thread (false for portal-only clients). */
  in_thread: boolean
  released_at: string | null
  /** When true, invite SMS/email already sent. */
  invite_sent_at: string | null
}

export type ThreadMessage = {
  id: string
  at: string
  from: string
  channel: 'sms' | 'email' | 'web'
  body: string
  parsed_kind: string | null
}

export type TripDocument = {
  id: string
  kind: 'quote' | 'eta_sheet' | 'manifest' | 'pod' | 'coi' | 'd085' | 'other'
  title: string
  at: string
  url: string
}

export type TripInvoice = {
  id: string
  qb_invoice_id: string
  total: number
  status: 'draft' | 'sent' | 'viewed' | 'paid'
  url: string
  created_at: string
}

export type TripStoreRow = {
  id: string
  ref: number
  /**
   * Internal unique trip code — 2 letters + 3 digits (e.g. AB123).
   * Shown on Dispatch cards; distinct from numeric `ref`.
   */
  code: string
  state: TripState
  lane: string
  payload_summary: string
  ready_label: string
  candidates: Candidate[]
  offers: OfferRow[]
  events: Array<{ at: string; actor: string; kind: string; payload: Record<string, unknown> }>
  /**
   * Desk default margin % when building client totals from operator NET.
   * Null/undefined → DEFAULT_OFFER_MARGIN_PCT.
   */
  offer_margin_pct?: number | null
  hard_quote?: {
    total: number
    accept_token: string
    disclosure_text?: string
    disclosure_at?: string
    /** When the hard quote was sent / locked for the client. */
    sent_at?: string
    /** Client accept/decline stamp (desk also derives from trip state). */
    client_decision?: 'accepted' | 'declined'
    accepted_at?: string
    declined_at?: string
    payload_kind: 'cargo' | 'pax' | 'both'
    /**
     * Multi-option cards. Client surfaces: label, aircraft type, timing, price.
     * Never show operator_name / cost / margin on client accept / portal.
     */
    options?: Array<{
      offer_id: string
      label: string
      client_total: number
      eta_end: string | null
      fee_scope: FeeScope | null
      /** Client-safe aircraft type (not carrier name). */
      type_name?: string | null
      time_to_position_min?: number | null
      quick_turn_min?: number | null
      live_leg_min?: number | null
      /** Desk-only — never render on client accept / portal. */
      operator_name?: string
      tail?: string | null
    }>
  }
  lost_reason?: string
  quick?: QuickDispatchMeta
  /** Single ETA chain SoT — copied onto the trip at estimate/book. */
  eta_chain: ChainLeg[]
  service_pattern: ServicePattern | null
  promised_delivery: string | null
  eta_defaults_snapshot: EtaDefaults | null
  /** Assigned SMS thread DID from pool. */
  thread_number: string | null
  thread_disbanded_at: string | null
  legs: TripLegRow[]
  participants: TripParticipant[]
  thread: ThreadMessage[]
  documents: TripDocument[]
  /**
   * Typed proof-of-delivery records (photo, recipient name + phone, UTC
   * time, leg). Older trips only have a `documents` stub — read both with
   * `listProofsOfDelivery` from `@/domain/proofOfDelivery`.
   */
  proofs_of_delivery?: ProofOfDelivery[]
  invoice: TripInvoice | null
  client_id?: string
  /** Denormalized client display name for Dispatch cards / docs. */
  client_name?: string | null
  /** Portal / dispatch request that spawned this trip. */
  request_id?: string
  /** Service line picked on New job — air cargo, air with people, or ground. */
  service_type?: ServiceType | null
  /** Closest piston / turboprop / jet shortlist (Phase A). */
  shortlist?: BandShortlist | null
  po_number?: string | null
  /** Optional OnFly vendor # printed on the client invoice (some APs require it). */
  vendor_number?: string | null
  declared_value_usd?: number | null
  hard_deadline_at?: string | null
  forklift_recommended?: boolean
  forklift_required?: boolean
  /**
   * INTL cargo: desk still needs to create a House Air Waybill.
   * Set when availability is sent (or on book); cleared when AWB is done.
   */
  awb_needed?: boolean
  awb_cleared_at?: string | null
  /**
   * Set on a trip brought over from the Lovable app (see scripts/lovable-import.ts),
   * so it can be told apart from one made here. Kept exactly as stored.
   */
  lovable?: Record<string, unknown> | null
  /** Client portal street / door addresses (pickup & drop-off cards). */
  portal_pickup_address?: string | null
  portal_dropoff_address?: string | null
  /** Structured pickup/drop-off (hangar · FBO · TBD) — syncs address lines. */
  portal_pickup_stop?: PortalStopLocation | null
  portal_dropoff_stop?: PortalStopLocation | null
  /**
   * Desk-pinned stage on the client tracking portal.
   * When set, overrides ADS-B / ETA-derived "active" stage.
   */
  portal_ops_stage?: PortalOpsStageKey | null
  /** Optional passenger names for portal cargo card. */
  portal_pax_names?: string[]
  /**
   * Structured passengers (first / last / weight / DOB) — client portal
   * capture after booking when details arrive late.
   */
  passengers?: TripPassenger[]
  /** Client portal cargo dims + total weight. */
  portal_cargo?: TripPortalCargoDetails | null
  /**
   * How a heavy piece gets loaded at each end (staff only — never sent to the
   * client). A piece over 150 lb needs both before the job is released.
   */
  loading_plans?: TripLoadingPlans
  /**
   * Client ↔ OnFly chat on the tracking portal (not the ops SMS thread).
   */
  portal_chat?: PortalChatMessage[]
  /** Referral partner attached at book (profit share → financials). */
  referral?: {
    id: string | null
    name: string
    /** A fixed dollar amount for this trip. Null = worked out from the percentage. */
    share_amount: number | null
    /** The percentage of take-home agreed when the referrer was put on the trip. */
    percent?: number | null
    /** The flat dollar fee agreed then, for a referrer on a flat fee. */
    flat?: number | null
  } | null
}

function syncLegsFromChain(t: TripStoreRow, chain: ChainLeg[]): void {
  t.eta_chain = chain
  if (!t.legs.length) {
    t.legs = asTripLegs(materializeChainToLegs(chain))
    return
  }
  t.legs = asTripLegs(applyChainToLegs(t.legs, chain))
}

const trips = new Map<string, TripStoreRow>()
/** Desk-deleted trip ids — block live hydrate from resurrecting until DB catches up. */
const deletedTripIds = new Set<string>()
/** Desk-removed offers (`tripId:offerId`) — same hydrate race guard. */
const deletedOfferKeys = new Set<string>()
/**
 * Trip ids ever seen in a successful active hydrate. Used to prune local
 * ghosts that soft-delete / close removed from the DB payload.
 */
const syncedFromDbIds = new Set<string>()

const TRIP_TOMBSTONE_KEY = 'onfly.trips.discarded.v1'
const OFFER_TOMBSTONE_KEY = 'onfly.offers.discarded.v1'

function loadTombstones(): void {
  if (typeof localStorage === 'undefined') return
  try {
    const tripsRaw = localStorage.getItem(TRIP_TOMBSTONE_KEY)
    if (tripsRaw) {
      const ids = JSON.parse(tripsRaw) as unknown
      if (Array.isArray(ids)) {
        for (const id of ids) {
          if (typeof id === 'string' && id) deletedTripIds.add(id)
        }
      }
    }
    const offersRaw = localStorage.getItem(OFFER_TOMBSTONE_KEY)
    if (offersRaw) {
      const keys = JSON.parse(offersRaw) as unknown
      if (Array.isArray(keys)) {
        for (const key of keys) {
          if (typeof key === 'string' && key.includes(':')) {
            deletedOfferKeys.add(key)
          }
        }
      }
    }
  } catch {
    /* ignore */
  }
}

function persistTombstones(): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(
      TRIP_TOMBSTONE_KEY,
      JSON.stringify([...deletedTripIds]),
    )
    localStorage.setItem(
      OFFER_TOMBSTONE_KEY,
      JSON.stringify([...deletedOfferKeys]),
    )
  } catch {
    /* ignore */
  }
}
let refSeq = 2000
const listeners = new Set<() => void>()
let snapshot: TripStoreRow[] = []

function rebuild() {
  snapshot = [...trips.values()].sort((a, b) => b.ref - a.ref)
}

function usedTripCodes(exceptId?: string): Set<string> {
  const used = new Set<string>()
  for (const t of trips.values()) {
    if (exceptId && t.id === exceptId) continue
    if (t.code && isValidTripCode(t.code)) used.add(normalizeTripCode(t.code))
  }
  return used
}

function allocateTripCode(exceptId?: string): string {
  return generateTripCode(usedTripCodes(exceptId))
}

/** Backfill missing/invalid codes on hydrated or legacy local trips. */
export function ensureTripCodes(): void {
  let changed = false
  const used = usedTripCodes()
  for (const t of trips.values()) {
    if (t.code && isValidTripCode(t.code)) {
      t.code = normalizeTripCode(t.code)
      used.add(t.code)
      continue
    }
    t.code = generateTripCode(used)
    used.add(t.code)
    changed = true
    schedulePersist(t.id)
  }
  if (changed) bump()
}

function persistLocal(): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...trips.values()]))
  } catch {
    // Quota: inline POD photos are the only large payload on a trip. Keep
    // them in memory and persist everything else rather than nothing.
    try {
      const slim = [...trips.values()].map((t) =>
        t.proofs_of_delivery?.length
          ? {
              ...t,
              proofs_of_delivery: stripInlinePodPhotos(t.proofs_of_delivery),
            }
          : t,
      )
      localStorage.setItem(STORAGE_KEY, JSON.stringify(slim))
    } catch {
      /* quota / private mode */
    }
  }
}

function loadLocal(): void {
  if (typeof localStorage === 'undefined') return
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as TripStoreRow[]
    if (!Array.isArray(parsed)) return
    for (const row of parsed) {
      if (!row?.id || !row.state) continue
      if (deletedTripIds.has(row.id)) continue
      // Backfill ETA spine fields for older localStorage snapshots
      if (!Array.isArray(row.eta_chain)) row.eta_chain = []
      if (row.service_pattern === undefined) row.service_pattern = null
      if (row.promised_delivery === undefined) row.promised_delivery = null
      if (row.eta_defaults_snapshot === undefined) row.eta_defaults_snapshot = null
      if (row.thread_number === undefined) row.thread_number = null
      if (row.thread_disbanded_at === undefined) row.thread_disbanded_at = null
      if (!Array.isArray(row.legs)) row.legs = []
      if (!Array.isArray(row.participants)) row.participants = []
      if (!row.code || !isValidTripCode(String(row.code))) {
        row.code = ''
      } else {
        row.code = normalizeTripCode(String(row.code))
      }
      row.participants = row.participants.map((p) => ({
        ...p,
        company: p.company ?? '',
        in_thread: p.in_thread ?? true,
        released_at: p.released_at ?? null,
        invite_sent_at: p.invite_sent_at ?? null,
      }))
      if (!Array.isArray(row.offers)) row.offers = []
      row.offers = row.offers
        .filter((o) => !deletedOfferKeys.has(`${row.id}:${o.id}`))
        .map((o) => ({
          ...o,
          fee_scope: o.fee_scope ?? null,
          notes: o.notes ?? null,
          duty_available_min: o.duty_available_min ?? null,
          duty_included_min: o.duty_included_min ?? null,
          declined_acked_at: o.declined_acked_at ?? null,
          notified_at: o.notified_at ?? null,
          quick_turn_min: o.quick_turn_min ?? null,
        }))
      if (row.shortlist === undefined) row.shortlist = null
      if (row.request_id === undefined) row.request_id = undefined
      row.portal_chat = mergePortalChatMessages(
        row.portal_chat,
        portalChatFromEvents(row.events),
      )
      trips.set(row.id, row)
      if (typeof row.ref === 'number' && row.ref >= refSeq) refSeq = row.ref + 1
    }
  } catch {
    /* ignore */
  }
}

function bump() {
  rebuild()
  persistLocal()
  persistTombstones()
  for (const l of listeners) l()
}

loadTombstones()
loadLocal()
ensureTripCodes()
rebuild()

export function subscribeTrips(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/** Test-only — clear in-memory trips (does not wipe localStorage). */
export function __resetTripsForTests(): void {
  trips.clear()
  deletedTripIds.clear()
  deletedOfferKeys.clear()
  syncedFromDbIds.clear()
  refSeq = 2000
  rebuild()
  for (const l of listeners) l()
}

export function listTripsStable(): TripStoreRow[] {
  return snapshot
}

function normalizePhone(raw: string | undefined | null): string | null {
  if (!raw?.trim()) return null
  const digits = raw.replace(/\D/g, '')
  if (digits.length === 10) return `+1${digits}`
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`
  if (raw.trim().startsWith('+') && digits.length >= 10) return `+${digits}`
  return null
}

export type ResolvedOperatorContacts = {
  contact_cell: string
  contact_email: string
  quote_link_channel: 'sms' | 'email' | 'both'
  /** Legacy flag — we no longer invent cells; always false for new resolves. */
  cell_is_mock: boolean
}

/**
 * Resolve RFQ contacts from network profile → onboard → drafts.
 * Never invents a phone — blank means fill before notify.
 */
export function resolveOperatorContacts(
  operatorId: string,
  operatorName: string,
): ResolvedOperatorContacts {
  const netOp = getCachedNetwork()?.operators.find((o) => o.id === operatorId)
  let cell = normalizePhone(netOp?.contact_cell) || ''
  let email = (netOp?.contact_email || netOp?.ops_email || '').trim()
  let channel: 'sms' | 'email' | 'both' =
    netOp?.quote_link_channel === 'sms' ||
    netOp?.quote_link_channel === 'email' ||
    netOp?.quote_link_channel === 'both'
      ? netOp.quote_link_channel
      : 'both'

  if (!cell || !email) {
    const onboard = listOnboardSubmissions().find(
      (s) =>
        s.company_name.trim().toLowerCase() ===
        operatorName.trim().toLowerCase(),
    )
    if (onboard) {
      if (!cell) {
        cell =
          normalizePhone(
            onboard.after_hours_phone ||
              onboard.primary_contact?.phone ||
              onboard.company_phone,
          ) || ''
      }
      if (!email) {
        email = (
          onboard.primary_contact?.email ||
          onboard.email ||
          ''
        ).trim()
      }
    }
  }
  if (!cell || !email) {
    const draft = listOperatorDrafts().find(
      (d) =>
        d.name.trim().toLowerCase() === operatorName.trim().toLowerCase(),
    )
    if (draft) {
      if (!cell) cell = normalizePhone(draft.contacts?.[0]?.cell) || ''
      if (!email) email = (draft.contacts?.[0]?.email || '').trim()
    }
  }

  return {
    contact_cell: cell,
    contact_email: email,
    quote_link_channel: channel,
    cell_is_mock: false,
  }
}

/** Resolve RFQ contact from onboard / drafts; fallback is stable E.164 from operator id. */
export function resolveOperatorContactCell(
  operatorId: string,
  operatorName: string,
): string {
  return resolveOperatorContacts(operatorId, operatorName).contact_cell
}

export function buildOfferRow(
  tripId: string,
  c: Candidate,
  _index: number,
): OfferRow {
  const contacts = resolveOperatorContacts(c.operator_id, c.operator_name)
  return {
    id: crypto.randomUUID(),
    trip_id: tripId,
    operator_id: c.operator_id,
    operator_name: c.operator_name,
    aircraft_id: c.aircraft_id,
    tail: c.tail,
    type_name: c.type_name,
    state: 'pinged',
    ping_sent_at: null,
    notified_at: null,
    declined_acked_at: null,
    replied_at: null,
    time_to_position_min: null,
    quick_turn_min: null,
    live_leg_min: null,
    wait_ok: null,
    max_wait_hrs: null,
    price_net: null,
    fee_scope: null,
    notes: null,
    duty_available_min: null,
    duty_included_min: null,
    magic_token: crypto.randomUUID().replace(/-/g, '').slice(0, 16),
    bookingGated: c.bookingGated,
    needsInfo: c.needsInfo,
    contact_cell: contacts.contact_cell,
    contact_cell_is_mock: contacts.cell_is_mock,
    contact_email: contacts.contact_email,
    quote_link_channel: contacts.quote_link_channel,
  }
}

/**
 * Create trip at draft with banded shortlist, then transition → routed.
 * No offers yet — dispatcher approves shortlist to spool.
 */
export function createRoutedTripWithShortlist(opts: {
  request_id?: string
  client_id?: string
  client_name?: string | null
  lane: string
  payload_summary: string
  ready_label: string
  payload_kind: 'cargo' | 'pax' | 'both'
  candidates: Candidate[]
  shortlist: BandShortlist
  po_number?: string
  declared_value_usd?: number | null
  hard_deadline_at?: string | null
  forklift_recommended?: boolean
  forklift_required?: boolean
  /** Where the request came from and when, for All Time Info. */
  request_source?: string | null
  request_received_at?: string | null
}): TripStoreRow {
  const id = crypto.randomUUID()
  const chain = copyChainToTrip(
    opts.candidates.find((c) => c.chain?.length)?.chain ?? [],
  )
  const defaults = getEtaDefaults()
  const legs = chain.length ? asTripLegs(materializeChainToLegs(chain)) : []
  const row: TripStoreRow = {
    id,
    ref: ++refSeq,
    code: allocateTripCode(),
    state: 'draft',
    lane: opts.lane,
    payload_summary: opts.payload_summary,
    ready_label: opts.ready_label,
    candidates: opts.candidates,
    offers: [],
    client_id: opts.client_id,
    client_name: opts.client_name?.trim() || null,
    request_id: opts.request_id,
    shortlist: opts.shortlist,
    po_number: opts.po_number ?? null,
    declared_value_usd: opts.declared_value_usd ?? null,
    hard_deadline_at: opts.hard_deadline_at ?? null,
    forklift_recommended: opts.forklift_recommended ?? false,
    forklift_required: opts.forklift_required ?? false,
    eta_chain: chain,
    service_pattern: null,
    promised_delivery: projectedDeliveryUtc(chain),
    eta_defaults_snapshot: { ...defaults },
    thread_number: null,
    thread_disbanded_at: null,
    legs,
    participants: [
      {
        id: crypto.randomUUID(),
        role: 'dispatcher',
        name: 'On-shift',
        company: 'OnFly Air',
        cell: '',
        email: '',
        in_thread: true,
        released_at: null,
        invite_sent_at: null,
      },
    ],
    thread: [],
    documents: [],
    invoice: null,
    events: [
      {
        at: new Date().toISOString(),
        actor: 'system',
        kind: 'created_from_request',
        payload: {
          request_id: opts.request_id ?? null,
          client_id: opts.client_id ?? null,
          shortlist_tails: [
            opts.shortlist.piston?.tail,
            opts.shortlist.turboprop?.tail,
            opts.shortlist.jet?.tail,
          ].filter(Boolean),
        },
      },
      {
        at: new Date().toISOString(),
        actor: 'system',
        kind: 'payload_kind',
        payload: { payload_kind: opts.payload_kind },
      },
    ],
  }
  trips.set(id, row)
  bump()
  schedulePersist(id)
  recordTripMoment(
    id,
    MOMENT_REQUEST_LOGGED,
    {
      // This path only ever answers a request sent in through the portal.
      source: opts.request_source ? requestSourceOf(opts.request_source) : 'portal',
      received_at: opts.request_received_at || row.events[0]!.at,
      request_id: opts.request_id ?? null,
    },
    { actor: 'system' },
  )
  return safeTransitionTrip(id, 'routed', 'system', {
    reason: 'Banded shortlist ready for approve → spool',
  })
}

export function createTripFromCandidates(opts: {
  lane: string
  payload_summary: string
  ready_label: string
  candidates: Candidate[]
  payload_kind: 'cargo' | 'pax' | 'both'
  client_id?: string
  client_name?: string | null
  /** Prefer this chain when materializing legs (selected option). */
  selectedChain?: ChainLeg[]
  service_pattern?: ServicePattern | null
  forklift_required?: boolean
  forklift_recommended?: boolean
  /**
   * Build the offer rows for this trip (contact overrides, no cap). Default:
   * one offer per candidate, first five.
   */
  buildOffers?: (tripId: string) => OfferRow[]
  service_type?: ServiceType | null
  request_id?: string | null
  po_number?: string | null
  /** Where the request came from and when, for All Time Info. */
  request_source?: string | null
  request_received_at?: string | null
}): TripStoreRow {
  const id = crypto.randomUUID()
  const chain = copyChainToTrip(
    opts.selectedChain ??
      opts.candidates.find((c) => c.chain?.length)?.chain ??
      [],
  )
  const defaults = getEtaDefaults()
  const legs = chain.length ? asTripLegs(materializeChainToLegs(chain)) : []
  const row: TripStoreRow = {
    id,
    ref: ++refSeq,
    code: allocateTripCode(),
    state: 'quoted_estimated',
    lane: opts.lane,
    payload_summary: opts.payload_summary,
    ready_label: opts.ready_label,
    candidates: opts.candidates,
    offers: opts.buildOffers
      ? opts.buildOffers(id)
      : opts.candidates.slice(0, 5).map((c, i) => buildOfferRow(id, c, i)),
    client_id: opts.client_id,
    client_name: opts.client_name?.trim() || null,
    service_type: opts.service_type ?? null,
    request_id: opts.request_id?.trim() || undefined,
    po_number: opts.po_number?.trim() || null,
    shortlist: null,
    eta_chain: chain,
    service_pattern: opts.service_pattern ?? null,
    forklift_required: opts.forklift_required ?? false,
    forklift_recommended: opts.forklift_recommended ?? false,
    promised_delivery: projectedDeliveryUtc(chain),
    eta_defaults_snapshot: { ...defaults },
    thread_number: null,
    thread_disbanded_at: null,
    legs,
    participants: [
      {
        id: crypto.randomUUID(),
        role: 'dispatcher',
        name: 'On-shift',
        company: 'OnFly Air',
        cell: '',
        email: '',
        in_thread: true,
        released_at: null,
        invite_sent_at: null,
      },
    ],
    thread: [],
    documents: [],
    invoice: null,
    events: [
      {
        at: new Date().toISOString(),
        actor: 'dispatcher',
        kind: 'created_from_estimate',
        payload: {
          client_id: opts.client_id ?? null,
          client_name: opts.client_name?.trim() || null,
          chain_legs: legs.length,
        },
      },
      {
        at: new Date().toISOString(),
        actor: 'system',
        kind: 'payload_kind',
        payload: { payload_kind: opts.payload_kind },
      },
    ],
  }
  trips.set(id, row)
  bump()
  schedulePersist(id)
  recordTripMoment(id, MOMENT_REQUEST_LOGGED, {
    source: requestSourceOf(opts.request_source),
    received_at: opts.request_received_at || row.events[0]!.at,
    request_id: opts.request_id ?? null,
  })
  return row
}

export function createQuickDispatchTrip(meta: QuickDispatchMeta): TripStoreRow {
  const id = crypto.randomUUID()
  const lane = meta.legs
    .map((l) => `${l.origin_icao || '?'}→${l.dest_icao || '?'}`)
    .join(' · ')
  const ground = meta.service_type === 'ground'
  // Materialize ETA spine from desk repo/live times so Tracking + ETA sheet work.
  const chain = ground
    ? []
    : copyChainToTrip(
        buildQuickDispatchChain(meta.legs, { timing: meta.timing }),
      )
  const legs = ground
    ? buildGroundLegs(meta)
    : chain.length
      ? asTripLegs(materializeChainToLegs(chain))
      : buildQuickLegs(meta)
  const tailNorm = ground ? '' : normalizeAircraftTail(meta.tail || '')
  const hasTail = !ground && isAssignableAircraftTail(tailNorm)
  // Synthetic selected offer so portal_award_by_token can recover the tail when
  // session_meta.quick is missing / late on magic-link hydrate.
  const qdOffer: OfferRow | null = hasTail
    ? {
        id: crypto.randomUUID(),
        trip_id: id,
        operator_id: '',
        operator_name: meta.operator_name.trim() || 'QD',
        aircraft_id: '',
        tail: tailNorm,
        type_name: meta.aircraft_type.trim() || null,
        state: 'selected',
        ping_sent_at: null,
        notified_at: null,
        declined_acked_at: null,
        replied_at: new Date().toISOString(),
        time_to_position_min: null,
        quick_turn_min: null,
        live_leg_min: null,
        wait_ok: null,
        max_wait_hrs: null,
        price_net: meta.vendor_cost || null,
        fee_scope: null,
        notes: 'quick_dispatch',
        duty_available_min: null,
        duty_included_min: null,
        magic_token: crypto.randomUUID().replace(/-/g, ''),
        bookingGated: false,
        needsInfo: [],
        contact_cell: '',
        contact_cell_is_mock: true,
        contact_email: '',
        quote_link_channel: 'email',
      }
    : null
  const quickMeta: QuickDispatchMeta = {
    ...structuredClone(meta),
    tail: hasTail ? tailNorm : meta.tail,
  }
  const row: TripStoreRow = {
    id,
    ref: ++refSeq,
    code: allocateTripCode(),
    state: 'booked',
    lane,
    payload_summary: ground
      ? `ground · ${meta.operator_name.trim() || 'vendor TBD'}`
      : meta.cargo_only
        ? `cargo · ${hasTail ? tailNorm : 'TBD'}`
        : `${meta.legs.reduce((n, l) => n + l.pax, 0)} pax · ${
            hasTail ? tailNorm : 'TBD'
          }`,
    ready_label: meta.timing === 'asap' ? 'ASAP' : meta.legs[0]?.date || 'scheduled',
    candidates: [],
    offers: qdOffer ? [qdOffer] : [],
    quick: quickMeta,
    service_type: meta.service_type ?? (meta.cargo_only ? 'air_cargo' : 'air_pax'),
    request_id: meta.request_id?.trim() || undefined,
    po_number: meta.po?.trim() || null,
    client_id: meta.client_id,
    client_name: meta.client_name?.trim() || null,
    eta_chain: chain,
    service_pattern: ground ? 'D2D' : 'A2A',
    promised_delivery: projectedDeliveryUtc(chain),
    eta_defaults_snapshot: { ...getEtaDefaults() },
    thread_number: null,
    thread_disbanded_at: null,
    legs,
    participants: buildQuickParticipants(meta),
    thread: [],
    documents: [
      {
        id: crypto.randomUUID(),
        kind: 'eta_sheet',
        title: `ETA sheet · PO ${meta.po || 'TBD'}`,
        at: new Date().toISOString(),
        url: `#eta-${id.slice(0, 8)}`,
      },
    ],
    invoice: null,
    hard_quote: {
      total: meta.client_price,
      accept_token: crypto.randomUUID().replace(/-/g, '').slice(0, 20),
      payload_kind: meta.cargo_only ? 'cargo' : 'pax',
      options: hasTail
        ? [
            {
              offer_id: qdOffer!.id,
              label: 'A',
              client_total: meta.client_price,
              eta_end: projectedDeliveryUtc(chain),
              fee_scope: null,
              type_name: meta.aircraft_type.trim() || null,
              operator_name: meta.operator_name.trim() || undefined,
              tail: tailNorm,
            },
          ]
        : undefined,
    },
    referral: (() => {
      const person = meta.referral_id ? getReferral(meta.referral_id) : undefined
      if (!person) return null
      const onPercent = person.share_mode === 'percent_margin'
      // A percentage is worked out from the trip's take-home whenever it is
      // read, so a later price change carries through. Only a one-off or a
      // flat amount is fixed here.
      const fixed = meta.referral_share_amount ?? (onPercent ? null : person.share_value)
      return {
        id: person.id,
        name: person.name,
        share_amount: fixed,
        percent: onPercent ? person.share_value : null,
        flat: onPercent ? null : person.share_value,
      }
    })(),
    portal_pickup_stop: meta.pickup_stop
      ? normalizePortalStop(meta.pickup_stop, meta.legs[0]?.origin_icao)
      : null,
    portal_dropoff_stop: meta.dropoff_stop
      ? normalizePortalStop(
          meta.dropoff_stop,
          meta.legs[meta.legs.length - 1]?.dest_icao,
        )
      : null,
    portal_pickup_address: meta.pickup_stop
      ? portalStopToAddressLine(
          normalizePortalStop(meta.pickup_stop, meta.legs[0]?.origin_icao),
        )
      : null,
    portal_dropoff_address: meta.dropoff_stop
      ? portalStopToAddressLine(
          normalizePortalStop(
            meta.dropoff_stop,
            meta.legs[meta.legs.length - 1]?.dest_icao,
          ),
        )
      : null,
    events: [
      {
        at: new Date().toISOString(),
        actor: 'dispatcher',
        kind: 'quick_dispatch',
        payload: {
          po: meta.po,
          client_id: meta.client_id,
          vendor_cost: meta.vendor_cost,
          client_price: meta.client_price,
          tail: hasTail ? tailNorm : null,
          aircraft_type: meta.aircraft_type.trim() || null,
          operator_name: meta.operator_name.trim() || null,
        },
      },
      {
        at: new Date().toISOString(),
        actor: 'system',
        kind: 'payload_kind',
        payload: { payload_kind: meta.cargo_only ? 'cargo' : 'pax' },
      },
      ...(chain.length
        ? [
            {
              at: new Date().toISOString(),
              actor: 'system' as const,
              kind: 'eta_chain_copied_to_trip',
              payload: { count: chain.length, pattern: 'A2A', via: 'quick_dispatch' },
            },
          ]
        : []),
    ],
  }
  trips.set(id, row)
  bump()
  schedulePersist(id)
  const bookedAt = row.events[0]!.at
  recordTripMoment(id, MOMENT_REQUEST_LOGGED, {
    source: requestSourceOf(meta.request_source),
    received_at: meta.request_received_at || bookedAt,
    request_id: meta.request_id ?? null,
  })
  // Booked straight from New job: there is no state change to read the time from.
  recordTripMoment(
    id,
    MOMENT_JOB_BOOKED,
    { client_price: meta.client_price || null },
    { at: bookedAt },
  )
  if (hasTail) {
    void import('@/lib/watchedTailsStore').then((m) => {
      m.watchTail({
        tail: tailNorm,
        type_name: meta.aircraft_type.trim() || null,
        operator_name: meta.operator_name.trim() || 'QD',
        operator_id: null,
        base_icao: meta.legs[0]?.origin_icao?.trim().toUpperCase() || null,
        source: 'manual',
      })
    })
    void import('@/adapters/adsb').then((m) => {
      if (!m.isRealAdsbEnabled()) return
      void m.createAdsbAdapter().setMovementAlert(tailNorm, true).catch((e) => {
        console.warn('[qd] ADS-B watch enable failed', tailNorm, e)
      })
    })
  }
  void import('@/lib/ensureFinancialFromTrip').then((m) => {
    // The trip can be deleted before this loads.
    const booked = getTrip(id)
    if (booked) m.ensureFinancialFromBookedTrip(booked)
  })
  return row
}

export function getTrip(id: string) {
  return trips.get(id) ?? null
}

/** Ensure a hydrated/stub trip is editable in this session (portal address save). */
export function ensureTripInSession(row: TripStoreRow): TripStoreRow {
  const existing = trips.get(row.id)
  if (existing) return existing
  trips.set(row.id, row)
  bump()
  return row
}

/**
 * Merge ONE trip loaded from Supabase into the session (public token pages
 * such as the one-tap leg link). Unlike `replaceTripsFromDb` it never prunes
 * other trips. The DB row wins for spine fields; device-only overlays
 * (documents, thread, POD photos, unsynced events) are kept.
 */
export function upsertTripFromDb(row: TripStoreRow): TripStoreRow | null {
  if (deletedTripIds.has(row.id)) return null
  const existing = trips.get(row.id)
  if (existing) {
    if (!row.documents.length) row.documents = existing.documents
    if (!row.thread.length) row.thread = existing.thread
    if (!row.legs.length) row.legs = existing.legs
    if (!row.eta_chain.length) row.eta_chain = existing.eta_chain
    row.events = row.events.length
      ? mergeTripEvents(row.events, existing.events)
      : existing.events
    row.proofs_of_delivery = mergeProofsOfDelivery(
      row.proofs_of_delivery,
      existing.proofs_of_delivery,
    )
    if (!row.code && existing.code) row.code = existing.code
  }
  if (!row.code || !isValidTripCode(row.code)) {
    row.code = allocateTripCode(row.id)
  } else {
    row.code = normalizeTripCode(row.code)
  }
  trips.set(row.id, row)
  if (row.ref >= refSeq) refSeq = row.ref + 1
  bump()
  return row
}

/**
 * Remove a trip from the desk queue (local + soft-delete in Supabase).
 * Does not hard-DELETE — trip_events are append-only. Sets trips.discarded_at.
 */
export function deleteTrip(id: string): boolean {
  if (!trips.has(id) && !deletedTripIds.has(id)) return false
  const snapshot = trips.get(id)
  if (snapshot) {
    void import('@/lib/allTimeInfoStore')
      .then((m) => m.recordTripDiscarded(snapshot))
      .catch(() => {})
  }
  deletedTripIds.add(id)
  for (const key of [...deletedOfferKeys]) {
    if (key.startsWith(`${id}:`)) deletedOfferKeys.delete(key)
  }
  trips.delete(id)
  bump()
  void import('@/lib/db/persistTrip')
    .then(async (m) => {
      // Keep tombstone until a successful hydrate confirms the trip is gone.
      // Clearing on discard-ok races an in-flight poll and resurrects the card.
      await m.deleteTripFromDb(id)
    })
    .catch((e) => console.warn('[trips] discard in db failed', id, e))
  return true
}

/**
 * Remove one operator offer from a trip (waterfall cleanup).
 * Does not change trip state. Hard-deletes the offer row + orphan sync.
 */
export function removeOfferFromTrip(tripId: string, offerId: string): boolean {
  const trip = trips.get(tripId)
  if (!trip) return false
  const before = trip.offers.length
  const removed = trip.offers.find((o) => o.id === offerId)
  if (!removed) return false
  const tombstone = `${tripId}:${offerId}`
  deletedOfferKeys.add(tombstone)
  const at = new Date().toISOString()
  mutateTrip(tripId, (t) => {
    t.offers = t.offers.filter((o) => o.id !== offerId)
    if (t.hard_quote?.options?.length) {
      t.hard_quote.options = t.hard_quote.options.filter(
        (o) => o.offer_id !== offerId,
      )
      if (t.hard_quote.options.length) {
        t.hard_quote.total = Math.min(
          ...t.hard_quote.options.map((o) => o.client_total),
        )
      }
    }
    t.events.push({
      at,
      actor: 'dispatcher',
      kind: 'offer_removed',
      payload: {
        offer_id: offerId,
        operator_name: removed.operator_name,
        previous_count: before,
      },
    })
  })
  void import('@/lib/db/persistTrip')
    .then(async (m) => {
      await m.deleteOfferFromDb(offerId)
      await m.persistOfferRemovedEvent({
        tripId,
        offerId,
        operatorName: removed.operator_name,
        previousCount: before,
        at,
      })
      // Tombstone clears only when a non-empty hydrate omits this offer.
    })
    .catch((e) => console.warn('[trips] offer delete in db failed', offerId, e))
  return true
}

/** Merge DB rows into session (does not wipe local-only trips still syncing). */
export function replaceTripsFromDb(
  rows: TripStoreRow[],
  opts?: { emptyOk?: boolean },
): void {
  // Empty hydrate must not clear tombstones — live poll can briefly return []
  // while a delete is in flight; clearing would let the next tick resurrect.
  // Only prune when the caller confirms a successful empty active desk.
  if (!rows.length) {
    if (opts?.emptyOk) {
      for (const id of [...syncedFromDbIds]) {
        trips.delete(id)
        deletedTripIds.delete(id)
        syncedFromDbIds.delete(id)
        for (const key of [...deletedOfferKeys]) {
          if (key.startsWith(`${id}:`)) deletedOfferKeys.delete(key)
        }
      }
      bump()
      void flushLocalOnlyTrips(new Set())
    }
    return
  }

  const dbIds = new Set(rows.map((r) => r.id))
  for (const id of dbIds) syncedFromDbIds.add(id)

  const offerPersistIds = new Set<string>()

  for (const r of rows) {
    if (deletedTripIds.has(r.id)) {
      // Still present in DB after desk delete — keep out of UI and retry soft-delete.
      // Do not clear the tombstone on discard-ok (in-flight hydrate race).
      void import('@/lib/db/persistTrip')
        .then(async (m) => {
          await m.deleteTripFromDb(r.id)
        })
        .catch((e) =>
          console.warn('[trips] retry discard from db failed', r.id, e),
        )
      continue
    }

    const existing = trips.get(r.id)
    const hydratedOffers = r.offers ?? []

    // Live hydrate can return [] when offers.hydrate fails — do not wipe local
    // offers or clear tombstones (that resurrected deleted waterfall rows).
    if (!hydratedOffers.length && existing?.offers.length) {
      r.offers = existing.offers.filter(
        (o) => !deletedOfferKeys.has(`${r.id}:${o.id}`),
      )
    } else {
      const keptOffers = hydratedOffers.filter(
        (o) => !deletedOfferKeys.has(`${r.id}:${o.id}`),
      )
      if (keptOffers.length < hydratedOffers.length) {
        offerPersistIds.add(r.id)
      }
      r.offers = keptOffers

      // Only clear tombstones when a non-empty hydrate confirms the row is gone.
      if (hydratedOffers.length > 0) {
        for (const key of [...deletedOfferKeys]) {
          if (!key.startsWith(`${r.id}:`)) continue
          const offerId = key.slice(r.id.length + 1)
          if (!hydratedOffers.some((o) => o.id === offerId)) {
            deletedOfferKeys.delete(key)
          }
        }
      }
    }

    if (existing) {
      // Preserve richer session overlays until DB catches up.
      if (!r.request_id && existing.request_id) {
        r.request_id = existing.request_id
      }
      if (!r.events.length && existing.events.length) r.events = existing.events
      else if (r.events.length && existing.events.length) {
        r.events = mergeTripEvents(r.events, existing.events)
      }
      if (!r.thread.length && existing.thread.length) r.thread = existing.thread
      if (!r.documents.length && existing.documents.length) {
        r.documents = existing.documents
      }
      // A POD photo taken offline lives only on this device until it uploads.
      if (r.proofs_of_delivery?.length || existing.proofs_of_delivery?.length) {
        r.proofs_of_delivery = mergeProofsOfDelivery(
          r.proofs_of_delivery,
          existing.proofs_of_delivery,
        )
      }
      if (!r.eta_chain.length && existing.eta_chain.length) {
        r.eta_chain = existing.eta_chain
        r.service_pattern = r.service_pattern ?? existing.service_pattern
        r.promised_delivery = r.promised_delivery ?? existing.promised_delivery
      }
      // Live hydrate can briefly return empty legs before trip_legs upserts land.
      if (!r.legs.length && existing.legs.length) {
        r.legs = existing.legs
      }
      // Keep desk-parsed client name — live hydrate can briefly omit session_meta.
      if (!r.client_name?.trim() && existing.client_name?.trim()) {
        r.client_name = existing.client_name
      }
      // Same for the referrer picked on New job.
      if (!r.referral && existing.referral) r.referral = existing.referral
      r.portal_chat = mergePortalChatMessages(
        r.portal_chat,
        existing.portal_chat,
      )
      if (!r.client_id && existing.client_id) {
        r.client_id = existing.client_id
      } else if (
        existing.client_id &&
        r.client_id &&
        existing.client_id !== r.client_id &&
        getClient(existing.client_id) &&
        !getClient(r.client_id)
      ) {
        // Directory is keyed by legacy_key; hydrated trips.client_id is UUID.
        r.client_id = existing.client_id
      }
      // Desk pricing edits race the 4s live hydrate — keep local hard_quote
      // until the DB event log includes the same pricing update.
      if (existing.hard_quote) {
        const localPricing = [...existing.events]
          .reverse()
          .find((e) => e.kind === 'hard_quote_pricing_updated')
        const dbHasPricing =
          localPricing != null &&
          r.events.some(
            (e) =>
              e.kind === 'hard_quote_pricing_updated' &&
              e.at === localPricing.at,
          )
        if (localPricing && !dbHasPricing) {
          r.hard_quote = existing.hard_quote
          r.offer_margin_pct = existing.offer_margin_pct
        }
      }
    }
    if (!r.request_id) {
      const fromEvent = [...r.events]
        .reverse()
        .find((e) => e.kind === 'created_from_request')
      const rid = fromEvent?.payload?.request_id
      if (typeof rid === 'string' && rid.trim()) r.request_id = rid.trim()
    }
    if (!r.code || !isValidTripCode(r.code)) {
      r.code = allocateTripCode(r.id)
    } else {
      r.code = normalizeTripCode(r.code)
    }
    trips.set(r.id, r)
    if (r.ref >= refSeq) refSeq = r.ref + 1
  }

  // Drop local ghosts that used to be on the active desk but are gone now
  // (soft-deleted, closed, or cancelled — hydrate filters those out).
  for (const id of [...trips.keys()]) {
    if (dbIds.has(id)) continue
    if (deletedTripIds.has(id) || syncedFromDbIds.has(id)) {
      trips.delete(id)
      syncedFromDbIds.delete(id)
    }
  }

  // Trip tombstones confirmed absent from this hydrate payload.
  for (const id of [...deletedTripIds]) {
    if (!dbIds.has(id)) {
      deletedTripIds.delete(id)
      syncedFromDbIds.delete(id)
    }
  }


  bump()
  // Push any local-only trips that never made it to DB (never re-push tombstoned).
  void flushLocalOnlyTrips(dbIds)

  for (const id of offerPersistIds) {
    void flushPersistTrip(id)
  }
}

function mergeTripEvents(
  dbEvents: TripStoreRow['events'],
  localEvents: TripStoreRow['events'],
): TripStoreRow['events'] {
  // A recorded moment carries its own id, so the copy read back from the
  // database is the same event even though its time is formatted differently.
  const keyOf = (e: TripStoreRow['events'][number]) =>
    typeof e.payload?.moment_id === 'string'
      ? `moment|${e.payload.moment_id}`
      : `${e.at}|${e.kind}|${e.actor}|${JSON.stringify(e.payload ?? {})}`
  const seen = new Set(dbEvents.map(keyOf))
  const merged = [...dbEvents]
  for (const e of localEvents) {
    if (seen.has(keyOf(e))) continue
    seen.add(keyOf(e))
    merged.push(e)
  }
  return merged.sort((a, b) => a.at.localeCompare(b.at))
}

async function flushLocalOnlyTrips(knownDbIds: Set<string>): Promise<void> {
  for (const [id] of trips) {
    if (deletedTripIds.has(id)) continue
    if (!knownDbIds.has(id)) await flushPersistTrip(id)
  }
}

/** Attach / replace legs + eta_chain from a quote chain (book / hard-quote select). */
export function materializeTripLegsFromChain(
  tripId: string,
  chain: ChainLeg[],
  opts?: { pattern?: ServicePattern | null; lockPromised?: boolean },
): void {
  if (!chain.length) return
  const copied = copyChainToTrip(chain)
  mutateTrip(tripId, (t) => {
    if (t.legs.some((l) => l.actual_start || l.actual_end)) return
    t.eta_chain = copied
    t.legs = asTripLegs(materializeChainToLegs(copied))
    if (opts?.pattern) t.service_pattern = opts.pattern
    if (opts?.lockPromised !== false) {
      t.promised_delivery = projectedDeliveryUtc(copied)
    }
    if (!t.eta_defaults_snapshot) {
      t.eta_defaults_snapshot = { ...getEtaDefaults() }
    }
    t.events.push({
      at: new Date().toISOString(),
      actor: 'system',
      kind: 'eta_chain_copied_to_trip',
      payload: { count: copied.length, pattern: t.service_pattern },
    })
  })
}

/** Apply operator-quoted TTP onto trip chain + matching candidate → recompute. */
export function applyOfferTtpToTrip(
  tripId: string,
  offerId: string,
  ttpMin: number,
): void {
  mutateTrip(tripId, (t) => {
    const offer = t.offers.find((o) => o.id === offerId)
    if (!offer) return

    // Update candidate chain (offer board / magic link same numbers)
    const cand =
      t.candidates.find((c) => c.aircraft_id === offer.aircraft_id) ??
      t.candidates.find((c) => c.tail === offer.tail)
    if (cand?.chain?.length) {
      const { chain } = applyQuotedTtp(cand.chain, ttpMin)
      cand.chain = chain
      cand.eta_end = projectedDeliveryUtc(chain) ?? cand.eta_end
    }

    if (t.eta_chain.length) {
      const { chain, slippedMinutes } = applyQuotedTtp(t.eta_chain, ttpMin)
      syncLegsFromChain(t, chain)
      t.events.push({
        at: new Date().toISOString(),
        actor: offer.operator_name,
        kind: 'eta_ttp_quoted',
        payload: { offer_id: offerId, ttp_min: ttpMin, slipped_min: slippedMinutes },
      })
    }
  })
}

/** Apply operator-quoted live leg minutes onto the first air_leg. */
export function applyOfferLiveLegToTrip(
  tripId: string,
  offerId: string,
  liveLegMin: number,
): void {
  if (!(liveLegMin > 0)) return
  mutateTrip(tripId, (t) => {
    const offer = t.offers.find((o) => o.id === offerId)
    if (!offer) return

    const cand =
      t.candidates.find((c) => c.aircraft_id === offer.aircraft_id) ??
      t.candidates.find((c) => c.tail === offer.tail)

    const applyTo = (chain: typeof t.eta_chain) => {
      const air = chain.find((l) => l.type === 'air_leg')
      if (!air) return null
      return editDuration(chain, air.seq, liveLegMin, 'quoted')
    }

    if (cand?.chain?.length) {
      const updated = applyTo(cand.chain)
      if (updated) {
        cand.chain = updated.chain
        cand.eta_end = projectedDeliveryUtc(updated.chain) ?? cand.eta_end
      }
    }

    if (t.eta_chain.length) {
      const updated = applyTo(t.eta_chain)
      if (updated) {
        syncLegsFromChain(t, updated.chain)
        t.events.push({
          at: new Date().toISOString(),
          actor: offer.operator_name,
          kind: 'eta_live_leg_quoted',
          payload: {
            offer_id: offerId,
            live_leg_min: liveLegMin,
            slipped_min: updated.slippedMinutes,
          },
        })
      }
    }
  })
}

/** Apply operator-quoted origin turn (acft_turn) onto trip + candidate chains. */
export function applyOfferTurnToTrip(
  tripId: string,
  offerId: string,
  turnMin: number,
): void {
  if (!(turnMin >= 0) || !Number.isFinite(turnMin)) return
  const minutes = Math.max(0, Math.floor(turnMin))
  mutateTrip(tripId, (t) => {
    const offer = t.offers.find((o) => o.id === offerId)
    if (!offer) return

    const cand =
      t.candidates.find((c) => c.aircraft_id === offer.aircraft_id) ??
      t.candidates.find((c) => c.tail === offer.tail)

    const applyTo = (chain: typeof t.eta_chain) => {
      const turn = chain.find(
        (l) =>
          l.duration_key === 'acft_turn' ||
          (l.type === 'ground_stop' && l.event === 'Ready Wheels Up'),
      )
      if (!turn) return null
      return editDuration(chain, turn.seq, minutes, 'quoted')
    }

    if (cand?.chain?.length) {
      const updated = applyTo(cand.chain)
      if (updated) {
        cand.chain = updated.chain
        cand.eta_end = projectedDeliveryUtc(updated.chain) ?? cand.eta_end
      }
    }

    if (t.eta_chain.length) {
      const updated = applyTo(t.eta_chain)
      if (updated) {
        syncLegsFromChain(t, updated.chain)
        t.events.push({
          at: new Date().toISOString(),
          actor: offer.operator_name,
          kind: 'eta_turn_quoted',
          payload: {
            offer_id: offerId,
            quick_turn_min: minutes,
            slipped_min: updated.slippedMinutes,
          },
        })
      }
    }
  })
}

/** Dispatcher edits an assumption cell on the trip sheet. */
export function editTripEtaDuration(
  tripId: string,
  seq: number,
  durationMin: number,
  source: EtaSource = 'manual',
): void {
  mutateTrip(tripId, (t) => {
    if (!t.eta_chain.length) return
    const { chain, slippedMinutes } = editDuration(
      t.eta_chain,
      seq,
      durationMin,
      source,
    )
    syncLegsFromChain(t, chain)
    t.events.push({
      at: new Date().toISOString(),
      actor: 'dispatcher',
      kind: 'eta_duration_edited',
      payload: { seq, duration_min: durationMin, source, slipped_min: slippedMinutes },
    })
    const threshold =
      t.eta_defaults_snapshot?.slip_threshold ?? BUILTIN_ETA_DEFAULTS.slip_threshold
    if (Math.abs(slippedMinutes) >= threshold) {
      raiseException({
        trip_id: t.id,
        trip_ref: t.ref,
        title: `ETA slip ${slippedMinutes > 0 ? '+' : ''}${slippedMinutes}m`,
        detail: `Dispatcher edit on node #${seq}`,
        severity: 'late',
        href: `/trips/${t.id}`,
      })
    }
  })
}

export function resetTripEtaDuration(tripId: string, seq: number): void {
  mutateTrip(tripId, (t) => {
    if (!t.eta_chain.length) return
    const defaults = t.eta_defaults_snapshot ?? getEtaDefaults()
    const { chain, slippedMinutes } = resetDurationToDefault(
      t.eta_chain,
      seq,
      defaults,
    )
    syncLegsFromChain(t, chain)
    t.events.push({
      at: new Date().toISOString(),
      actor: 'dispatcher',
      kind: 'eta_duration_reset',
      payload: { seq, slipped_min: slippedMinutes },
    })
  })
}

export function getTripByOfferToken(token: string) {
  for (const t of trips.values()) {
    const o = t.offers.find((x) => x.magic_token === token)
    if (o) return { trip: t, offer: o }
  }
  return null
}

export function getTripByAcceptToken(token: string) {
  for (const t of trips.values()) {
    if (t.hard_quote?.accept_token === token) return t
  }
  return null
}

export function listTrips() {
  return [...trips.values()].sort((a, b) => b.ref - a.ref)
}

/**
 * Trips for the Chat roster — booked / in progress only.
 * Lost, offers, quotes, and trip detail stay in Dispatch waterfall.
 */
export function listChatTrips(): TripStoreRow[] {
  return [...trips.values()]
    .filter((t) => t.state === 'booked' || t.state === 'in_progress')
    .sort((a, b) => {
      if (a.state !== b.state) {
        return a.state === 'in_progress' ? -1 : 1
      }
      return b.ref - a.ref
    })
}

export function mutateTrip(id: string, fn: (t: TripStoreRow) => void) {
  const t = trips.get(id)
  if (!t) throw new Error('trip not found')
  fn(t)
  trips.set(id, t)
  bump()
  schedulePersist(id)
  return t
}

/** Client portal — save street / door addresses on pickup & drop-off cards. */
export function setPortalStopAddresses(
  tripId: string,
  patch: { pickup?: string; dropoff?: string; paxNames?: string[] },
): TripStoreRow {
  if (!trips.has(tripId)) {
    throw new Error('Trip not loaded in this session — refresh and try again')
  }
  return mutateTrip(tripId, (t) => {
    if (patch.pickup !== undefined) {
      t.portal_pickup_address = patch.pickup.trim() || null
      if (patch.pickup.trim()) {
        t.portal_pickup_stop = normalizePortalStop(
          {
            kind: 'custom',
            address: patch.pickup.trim(),
            name: t.portal_pickup_stop?.name ?? null,
            fbo_id: null,
            icao: t.portal_pickup_stop?.icao ?? null,
          },
          t.portal_pickup_stop?.icao,
        )
      } else {
        t.portal_pickup_stop = normalizePortalStop(
          { kind: 'tbd', icao: t.portal_pickup_stop?.icao },
          t.portal_pickup_stop?.icao,
        )
      }
    }
    if (patch.dropoff !== undefined) {
      t.portal_dropoff_address = patch.dropoff.trim() || null
      if (patch.dropoff.trim()) {
        t.portal_dropoff_stop = normalizePortalStop(
          {
            kind: 'custom',
            address: patch.dropoff.trim(),
            name: t.portal_dropoff_stop?.name ?? null,
            fbo_id: null,
            icao: t.portal_dropoff_stop?.icao ?? null,
          },
          t.portal_dropoff_stop?.icao,
        )
      } else {
        t.portal_dropoff_stop = normalizePortalStop(
          { kind: 'tbd', icao: t.portal_dropoff_stop?.icao },
          t.portal_dropoff_stop?.icao,
        )
      }
    }
    if (patch.paxNames !== undefined) {
      t.portal_pax_names = patch.paxNames.map((n) => n.trim()).filter(Boolean)
    }
    t.events.push({
      at: new Date().toISOString(),
      actor: 'client',
      kind: 'portal_stop_addresses',
      payload: {
        pickup: t.portal_pickup_address,
        dropoff: t.portal_dropoff_address,
        pax_names: t.portal_pax_names ?? [],
      },
    })
  })
}

/** Desk — set structured pickup / drop-off (hangar · FBO · TBD). */
export function setPortalStopLocations(
  tripId: string,
  patch: {
    pickup?: PortalStopLocation | null
    dropoff?: PortalStopLocation | null
  },
  actor = 'dispatcher',
): TripStoreRow {
  if (!trips.has(tripId)) {
    throw new Error('Trip not loaded in this session — refresh and try again')
  }
  return mutateTrip(tripId, (t) => {
    if (patch.pickup !== undefined) {
      const stop = patch.pickup
        ? normalizePortalStop(patch.pickup, patch.pickup.icao)
        : null
      t.portal_pickup_stop = stop
      t.portal_pickup_address = stop ? portalStopToAddressLine(stop) : null
    }
    if (patch.dropoff !== undefined) {
      const stop = patch.dropoff
        ? normalizePortalStop(patch.dropoff, patch.dropoff.icao)
        : null
      t.portal_dropoff_stop = stop
      t.portal_dropoff_address = stop ? portalStopToAddressLine(stop) : null
    }
    t.events.push({
      at: new Date().toISOString(),
      actor,
      kind: 'portal_stop_locations',
      payload: {
        pickup: t.portal_pickup_stop,
        dropoff: t.portal_dropoff_stop,
        pickup_line: t.portal_pickup_address,
        dropoff_line: t.portal_dropoff_address,
      },
    })
  })
}

/**
 * Desk — pin (or clear) the active stage on the client tracking portal.
 * Null clears the override so ADS-B / ETA derive the stage again.
 */
export function setPortalOpsStage(
  tripId: string,
  stage: PortalOpsStageKey | null,
  actor = 'dispatcher',
): TripStoreRow {
  if (!trips.has(tripId)) {
    throw new Error('Trip not loaded in this session — refresh and try again')
  }
  if (stage != null && !isPortalOpsStageKey(stage)) {
    throw new Error('Invalid portal stage')
  }
  return mutateTrip(tripId, (t) => {
    t.portal_ops_stage = stage
    t.events.push({
      at: new Date().toISOString(),
      actor,
      kind: 'portal_ops_stage',
      payload: { stage },
    })
  })
}

/**
 * Set structured passenger info (portal client or desk).
 * Keeps portal_pax_names in sync for the client tracker cargo card.
 */
export function setTripPassengers(
  tripId: string,
  passengers: TripPassenger[],
  actor = 'client',
): TripStoreRow {
  if (!trips.has(tripId)) {
    throw new Error('Trip not loaded in this session — refresh and try again')
  }
  const normalized = normalizeTripPassengers(passengers).filter(
    (p) =>
      Boolean(
        p.name.trim() ||
          p.first_name.trim() ||
          p.last_name.trim() ||
          p.dob ||
          p.weight_lbs !== '',
      ),
  )
  return mutateTrip(tripId, (t) => {
    t.passengers = normalized
    t.portal_pax_names = tripPassengerNames(normalized)
    t.events.push({
      at: new Date().toISOString(),
      actor,
      kind: 'passenger_info_updated',
      payload: {
        count: normalized.length,
        pax_names: t.portal_pax_names,
        passengers: normalized,
      },
    })
  })
}

/** Merge remote portal chat into session without persisting the whole trip. */
export function mergePortalChatIntoSession(
  tripId: string,
  messages: PortalChatMessage[],
): void {
  const t = trips.get(tripId)
  if (!t) return
  const next = mergePortalChatMessages(t.portal_chat, messages)
  const prev = t.portal_chat ?? []
  if (
    next.length === prev.length &&
    next.every((m, i) => m.id === prev[i]?.id && m.body === prev[i]?.body)
  ) {
    return
  }
  t.portal_chat = next
  trips.set(tripId, t)
  bump()
}

/**
 * Client ↔ OnFly portal chat (not ops SMS). Persists via session_meta + RPC.
 */
export function postPortalChatMessage(
  tripId: string,
  opts: { role: PortalChatMessage['role']; body: string; fromLabel?: string },
): PortalChatMessage {
  if (!trips.has(tripId)) {
    throw new Error('Trip not loaded in this session — refresh and try again')
  }
  let added: PortalChatMessage | null = null
  mutateTrip(tripId, (t) => {
    const next = appendPortalChatMessage(t.portal_chat ?? [], {
      role: opts.role,
      body: opts.body,
      from_label: opts.fromLabel,
    })
    added = next.added
    t.portal_chat = next.messages
    t.events.push({
      at: next.added.at,
      actor: next.added.from_label,
      kind: 'portal_chat_message',
      payload: {
        id: next.added.id,
        role: next.added.role,
        from_label: next.added.from_label,
        body: next.added.body,
      },
    })
  })
  if (!added) throw new Error('Could not post portal chat')
  return added
}

/** Client portal — cargo dims + total weight. */
export function setTripPortalCargo(
  tripId: string,
  cargo: TripPortalCargoDetails | null,
  actor = 'client',
): TripStoreRow {
  if (!trips.has(tripId)) {
    throw new Error('Trip not loaded in this session — refresh and try again')
  }
  const normalized = cargo ? normalizeTripPortalCargoDetails(cargo) : null
  return mutateTrip(tripId, (t) => {
    t.portal_cargo = normalized
    t.events.push({
      at: new Date().toISOString(),
      actor,
      kind: 'portal_cargo_updated',
      payload: {
        dims: normalized?.dims ?? null,
        total_weight_lbs:
          normalized?.total_weight_lbs === ''
            ? null
            : (normalized?.total_weight_lbs ?? null),
      },
    })
  })
}

/** The loading-plan gate for one trip — heaviest piece and which ends still need a plan. */
export function tripLoadingGate(
  t: Pick<TripStoreRow, 'quick' | 'payload_summary' | 'portal_cargo' | 'loading_plans'>,
): LoadingGate {
  return loadingGate({
    notes: [t.quick?.notes ?? '', t.payload_summary ?? ''].filter(Boolean).join('\n'),
    portalCargo: t.portal_cargo ?? null,
    plans: t.loading_plans ?? null,
  })
}

/**
 * Save (or clear) the loading plan for one end of a job. Staff only. The event
 * records that a plan was set and how — never the fee or the phone.
 */
export function setTripLoadingPlan(
  tripId: string,
  end: LoadingEnd,
  plan: Omit<LoadingPlan, 'setBy' | 'setAt'> | null,
  actor: string,
): TripStoreRow {
  const at = new Date().toISOString()
  const next = plan ? normalizeLoadingPlan({ ...plan, setBy: actor, setAt: at }) : null
  if (plan && !next) throw new Error('Pick how it gets loaded and who is doing it')
  return mutateTrip(tripId, (t) => {
    const plans: TripLoadingPlans = { ...(t.loading_plans ?? {}) }
    if (next) plans[end] = next
    else delete plans[end]
    t.loading_plans = plans
    t.events.push({
      at,
      actor,
      kind: next ? 'loading_plan_set' : 'loading_plan_cleared',
      payload: next ? { end, method: next.method } : { end },
    })
  })
}

export function safeTransitionTrip(
  id: string,
  to: TripState,
  actor: string,
  payload: Record<string, unknown> = {},
) {
  const prev = trips.get(id)
  if (!prev) throw new Error('trip not found')
  const fromState = prev.state
  // Validate before mutating so illegal edges never touch local state.
  transition(fromState, to, actor, payload)
  // A heavy piece needs a loading plan at both ends before the job goes out.
  const loadGate = tripLoadingGate(prev)
  const loadCheck = releaseBlockedByLoading(fromState, to, actor, payload, loadGate)
  if (loadCheck === 'blocked') throw new LoadingPlanRequiredError(loadGate)
  const result = mutateTrip(id, (t) => {
    const tr = transition(t.state, to, actor, payload)
    t.state = tr.to
    const at = new Date().toISOString()
    t.events.push({
      at,
      actor,
      kind: tr.event.kind,
      payload: tr.event.payload,
    })
    if (loadCheck === 'flag') {
      // Reported from the field with no plan on file — let it move, flag it.
      t.events.push({
        at,
        actor,
        kind: 'loading_plan_missing',
        payload: {
          heaviest_lb: loadGate.heaviest.lb,
          missing: loadGate.missing,
        },
      })
    }
  })
  if (isTripViewOnly(id)) return result
  void import('@/lib/db/persistTrip').then((m) =>
    m
      .syncTripTransition({
        trip: result,
        fromState,
        toState: to,
        actor,
        payload,
      })
      .catch((e) => {
        const msg = e instanceof Error ? e.message : String(e)
        if (/already in state/i.test(msg)) return
        console.warn('[trips] transition RPC failed — rolling back local state', msg)
        const cur = trips.get(id)
        if (!cur || cur.state !== to) return
        mutateTrip(id, (t) => {
          t.state = fromState
          for (let i = t.events.length - 1; i >= 0; i--) {
            const ev = t.events[i]
            if (
              ev?.kind === 'state_transition' &&
              (ev.payload.to === to || ev.payload.to_state === to)
            ) {
              t.events.splice(i, 1)
              break
            }
          }
        })
      }),
  )
  if (to === 'delivered') {
    // Draft only — never auto-email the client. Desk sends from Approved actions.
    void createInvoiceForTrip(id, { skipEmail: true }).catch((e) =>
      console.warn('[invoice] auto draft on delivered failed', e),
    )
  }
  return result
}

export function payloadKindOf(t: TripStoreRow): 'cargo' | 'pax' | 'both' {
  const ev = [...t.events].reverse().find((e) => e.kind === 'payload_kind')
  return (ev?.payload.payload_kind as 'cargo' | 'pax' | 'both') ?? 'cargo'
}

export function getTripByLegToken(token: string): {
  trip: TripStoreRow
  leg: TripLegRow
} | null {
  if (!token || token.startsWith('expired-')) return null
  for (const t of trips.values()) {
    if (t.thread_disbanded_at) continue
    const leg = t.legs.find((l) => l.one_tap_token === token)
    if (leg) return { trip: t, leg }
  }
  return null
}

/** Photo + recipient captured on the delivery leg of the one-tap page. */
export type PodCheckInInput = {
  photo: PodPhotoRef
  recipient_name: string
  recipient_phone: string
  note?: string
}

export type LegCheckInResult =
  | {
      ok: true
      trip: TripStoreRow
      leg: TripLegRow
      pod: ProofOfDelivery | null
    }
  | {
      ok: false
      reason: 'not_found' | 'pod_required'
      errors?: PodFieldErrors
    }

/** True when this leg cannot be completed without a proof of delivery. */
export function legTokenRequiresPod(token: string): boolean {
  const hit = getTripByLegToken(token)
  return hit ? legRequiresPod(hit.trip.legs, hit.leg.id) : false
}

/**
 * One-tap leg check-in. Every leg is a single tap except the delivery leg,
 * which needs a proof of delivery (photo + recipient name + phone).
 */
export function completeLegCheckIn(
  token: string,
  actor = 'field',
  pod?: PodCheckInInput,
): LegCheckInResult {
  const hit = getTripByLegToken(token)
  if (!hit) return { ok: false, reason: 'not_found' }
  const isPodLeg = legRequiresPod(hit.trip.legs, hit.leg.id)
  const already = hit.leg.status === 'done'
  let podValue: ReturnType<typeof validatePodDraft>['value'] | null = null
  if (isPodLeg && !already) {
    const checked = validatePodDraft({
      hasPhoto: Boolean(pod?.photo),
      recipientName: pod?.recipient_name ?? '',
      recipientPhone: pod?.recipient_phone ?? '',
      note: pod?.note,
    })
    if (!checked.ok) {
      return { ok: false, reason: 'pod_required', errors: checked.errors }
    }
    podValue = checked.value
  }
  const now = new Date().toISOString()
  let wantDelivered = false
  let wantInProgress = false
  let recorded: ProofOfDelivery | null = null
  mutateTrip(hit.trip.id, (t) => {
    const leg = t.legs.find((l) => l.id === hit.leg.id)
    if (!leg || leg.status === 'done') return
    const { legs: cascaded, slippedMinutes } = cascadeRecomputeFromActual(
      t.legs,
      leg.seq,
      { actual_start: leg.actual_start ?? now, actual_end: now },
    )
    t.legs = asTripLegs(cascaded).map((l) => {
      if (l.id !== leg.id) return l
      return {
        ...l,
        status: 'done',
        actual_start: l.actual_start ?? now,
        actual_end: now,
      }
    })
    if (t.eta_chain.length) {
      const { chain } = applyActual(t.eta_chain, {
        seq: leg.seq,
        actual_start: leg.actual_start ?? now,
        actual_end: now,
      })
      t.eta_chain = chain
    }
    const next = t.legs.find((l) => l.status === 'pending')
    if (next) {
      t.legs = t.legs.map((l) =>
        l.id === next.id ? { ...l, status: 'active' } : l,
      )
    }
    t.events.push({
      at: now,
      actor,
      kind: 'one_tap_checkin',
      payload: {
        leg_id: leg.id,
        label: leg.label,
        token,
        slipped_min: slippedMinutes,
      },
    })
    if (
      Math.abs(slippedMinutes) >= DEFAULT_LEG_DEFAULTS.slipThresholdMin
    ) {
      raiseException({
        trip_id: t.id,
        trip_ref: t.ref,
        title: `ETA slip ${slippedMinutes > 0 ? '+' : ''}${slippedMinutes}m`,
        detail: `${leg.label} actual moved the chain`,
        severity: 'late',
        href: `/trips/${t.id}`,
      })
    }
    if (isPodLeg && podValue && pod) {
      recorded = buildProofOfDelivery({
        id: crypto.randomUUID(),
        legId: leg.id,
        photo: pod.photo,
        recipientName: podValue.recipient_name,
        recipientPhone: podValue.recipient_phone,
        note: podValue.note,
        deliveredAt: now,
        capturedBy: actor,
      })
      t.proofs_of_delivery = [...(t.proofs_of_delivery ?? []), recorded]
      t.documents.push(podDocumentFor(recorded, t.ref) as TripDocument)
      // Client timeline reads `pod`; phone number stays off the event log.
      t.events.push({
        at: now,
        actor,
        kind: 'pod',
        payload: {
          pod_id: recorded.id,
          leg_id: leg.id,
          recipient_name: recorded.recipient_name,
          photo: recorded.photo?.kind ?? 'none',
        },
      })
      if (t.state === 'booked' || t.state === 'in_progress') wantDelivered = true
    } else if (t.state === 'booked') {
      wantInProgress = true
    }
  })
  if (wantInProgress) {
    try {
      safeTransitionTrip(hit.trip.id, 'in_progress', actor, { via: 'one_tap' })
    } catch {
      /* ignore */
    }
  }
  if (wantDelivered) {
    try {
      // booked → in_progress → delivered when still booked
      const cur = getTrip(hit.trip.id)
      if (cur?.state === 'booked') {
        safeTransitionTrip(hit.trip.id, 'in_progress', actor, { via: 'one_tap' })
      }
      safeTransitionTrip(hit.trip.id, 'delivered', actor, { via: 'one_tap' })
    } catch {
      /* already past */
    }
  }
  // By id, not token — tokens are expired when trip comms are disbanded.
  const tripAfter = getTrip(hit.trip.id)
  const legAfter = tripAfter?.legs.find((l) => l.id === hit.leg.id)
  if (!tripAfter || !legAfter) return { ok: false, reason: 'not_found' }
  return { ok: true, trip: tripAfter, leg: legAfter, pod: recorded }
}

export function postThreadMessage(
  tripId: string,
  opts: { from: string; channel: ThreadMessage['channel']; body: string },
): ThreadMessage | null {
  let msg: ThreadMessage | null = null
  mutateTrip(tripId, (t) => {
    const parsed = parseThreadActual(opts.body)
    msg = {
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      from: opts.from,
      channel: opts.channel,
      body: opts.body.trim(),
      parsed_kind: parsed.kind === 'unknown' ? null : parsed.kind,
    }
    t.thread.push(msg)
    t.events.push({
      at: msg.at,
      actor: opts.from,
      kind: 'thread_message',
      payload: {
        parsed: msg.parsed_kind,
        channel: opts.channel,
        confidence: parsed.confidence,
      },
    })

    if (t.legs.length && parsed.kind !== 'unknown') {
      const applied = applyParsedActualToLegs(t.legs, parsed, msg.at)
      if (applied.appliedSeq != null) {
        t.legs = asTripLegs(applied.legs)
        // Keep trip eta_chain in lockstep (SoT) via the same recompute path
        if (t.eta_chain.length) {
          if (applied.autoApplied) {
            const endKinds = new Set(['wheels_down', 'delivered', 'arrived'])
            const { chain } = applyActual(t.eta_chain, {
              seq: applied.appliedSeq,
              actual_start: msg.at,
              actual_end: endKinds.has(parsed.kind) ? msg.at : undefined,
            })
            t.eta_chain = chain
          } else {
            const bySeq = new Map(t.legs.map((l) => [l.seq, l]))
            t.eta_chain = t.eta_chain.map((c) => {
              const l = bySeq.get(c.seq)
              if (!l) return c
              return {
                ...c,
                est_start: l.est_start ?? c.est_start,
                est_end: l.est_end ?? c.est_end,
              }
            })
          }
        }
        t.events.push({
          at: msg.at,
          actor: 'system',
          kind: applied.autoApplied
            ? 'thread_actual_applied'
            : 'thread_actual_suggested',
          payload: {
            seq: applied.appliedSeq,
            slipped_min: applied.slippedMinutes,
            kind: parsed.kind,
            auto: applied.autoApplied,
          },
        })
        const threshold =
          t.eta_defaults_snapshot?.slip_threshold ??
          DEFAULT_LEG_DEFAULTS.slipThresholdMin
        if (Math.abs(applied.slippedMinutes) >= threshold) {
          raiseException({
            trip_id: t.id,
            trip_ref: t.ref,
            title: `Thread ETA slip ${applied.slippedMinutes > 0 ? '+' : ''}${applied.slippedMinutes}m`,
            detail: `${parsed.kind} from ${opts.from}`,
            severity: 'attn',
            href: `/trips/${t.id}`,
          })
        }
      }
    }
  })
  return msg
}

/** Create QB invoice for a trip (ACH on). Email = branded Resend with PO + itinerary. */
const invoiceInFlight = new Set<string>()

/** @deprecated Use createInvoiceForTrip */
export async function createMockInvoiceForTrip(tripId: string): Promise<TripInvoice | null> {
  return createInvoiceForTrip(tripId)
}

export async function createInvoiceForTrip(
  tripId: string,
  opts?: {
    /**
     * Skip payment-request email. Defaults to true — invoice emails never
     * auto-send; desk must call sendTripInvoiceEmail explicitly.
     */
    skipEmail?: boolean
    to?: string[]
    cc?: string[]
    bcc?: string[]
    /** Force a PO; otherwise allocate last+1 for the client. */
    poNumber?: string
  },
): Promise<TripInvoice | null> {
  const t = trips.get(tripId)
  if (!t) return null
  if (t.invoice) return t.invoice
  if (invoiceInFlight.has(tripId)) return t.invoice
  invoiceInFlight.add(tripId)
  try {
  const total = t.quick?.client_price ?? t.hard_quote?.total ?? 0
  if (!(total > 0)) return null
  const { createAccountingAdapter, isRealQbEnabled } = await import('@/adapters/accounting')
  /** False while QuickBooks is off: then this is a draft, and only a sent email makes it an invoice. */
  const inBooks = isRealQbEnabled()
  const { getClient, listInvoiceEmails } = await import('@/lib/clientStore')
  const { ONFLY_INFO_BCC } = await import('@/domain/onflyEmails')
  const { invoiceTripFacts } = await import('@/lib/invoiceTripFacts')
  const { resolveTripPoNumber } = await import('@/domain/tripPo')
  const acct = createAccountingAdapter()
  const client = t.client_id ? getClient(t.client_id) : undefined
  const clientName =
    t.quick?.client_name ?? client?.name ?? 'Client'
  const po =
    opts?.poNumber?.trim() || resolveTripPoNumber(t) || ''
  // Do not invent CLI0001 / sequential POs here — desk must enter the real PO.
  if (!po) return null
  mutateTrip(tripId, (row) => {
    row.po_number = po
    if (row.quick) row.quick.po = po
  })
  const txnDate = new Date().toISOString().slice(0, 10)
  const { getTaxRates } = await import('@/lib/taxRatesStore')
  const { buildTripInvoiceLines } = await import('@/domain/tripInvoiceBuild')
  const selected =
    t.offers.find((o) => o.state === 'selected') ??
    t.offers.find((o) => o.state === 'quoted')
  const { resolveAircraftMtowLbs } = await import('@/lib/resolveAircraftMtow')
  const mtow = resolveAircraftMtowLbs({
    selectedAircraftId: selected?.aircraft_id,
    tail: selected?.tail ?? t.quick?.tail,
    typeName: selected?.type_name ?? t.quick?.aircraft_type,
    candidates: t.candidates,
  })
  const payloadKind =
    t.hard_quote?.payload_kind ??
    (t.quick ? (t.quick.cargo_only ? 'cargo' : 'pax') : payloadKindOf(t))
  const facts = invoiceTripFacts(trips.get(tripId) ?? t, {
    poNumber: po,
    clientName,
  })
  const payTerms = t.quick?.pay_terms ?? client?.pay_terms ?? facts.payTerms
  const { buildInvoiceCustomerMemo } = await import('@/domain/qbInvoice')
  const memo = buildInvoiceCustomerMemo({
    lane: facts.lane,
    flightDate: facts.flightDate,
    aircraftType: facts.aircraftType,
    tail: facts.tail,
    tailLines: facts.tailLines,
    poNumber: po,
    payTerms,
    vendorNumber: (trips.get(tripId) ?? t).vendor_number,
    itineraryLines: facts.itineraryLines,
    pickupAddress: facts.pickupAddress,
    dropoffAddress: facts.dropoffAddress,
    extraNotes: facts.extraNotes,
  })
  const built = buildTripInvoiceLines({
    tripRef: t.ref,
    lane: facts.lane,
    flightDate: facts.flightDate,
    clientTotal: total,
    aircraftType: facts.aircraftType,
    tail: facts.tail,
    poNumber: po,
    payloadKind,
    mtowLbs: mtow,
    rates: getTaxRates(),
  })
  const lines = built.lines
  // Omit BillEmail on create — some QBO company settings auto-email the blank
  // company template when BillEmail is set. Bill email is stamped in prepare_invoice
  // immediately before branded Resend delivery.
  let created
  try {
    created = await acct.createInvoice({
      customerName: clientName,
      customerId: client?.qb_customer_id ?? undefined,
      poNumber: po,
      txnDate,
      payTerms,
      tripRef: t.ref,
      lines,
      notes: memo,
      billEmail: null,
      allowOnlineAch: true,
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.warn('[invoice] create failed — queued for retry', msg)
    const { enqueueInvoiceRetry } = await import('@/lib/invoiceRetryQueue')
    enqueueInvoiceRetry(tripId, msg)
    mutateTrip(tripId, (row) => {
      row.events.push({
        at: new Date().toISOString(),
        actor: 'system',
        kind: 'invoice_create_failed',
        payload: { error: msg },
      })
    })
    return null
  }

  // Persist QBO customer id on the client directory when we learn it
  if (inBooks && t.client_id && created.customerId && !client?.qb_customer_id) {
    const { updateClient } = await import('@/lib/clientStore')
    updateClient(t.client_id, { qb_customer_id: created.customerId })
  }
  // Branded payment-request email (PO in subject + trip itinerary in body).
  const defaultTo = [
    ...(opts?.to ?? []),
    t.quick?.invoice_email,
    client?.invoice_email,
    ...(t.client_id ? listInvoiceEmails(t.client_id) : []),
    ...t.participants
      .filter((p) => p.role === 'client_ap' && p.email)
      .map((p) => p.email),
  ]
    .filter((e): e is string => Boolean(e?.includes('@')))
    .map((e) => e.toLowerCase())
  const uniqueTo = [...new Set(opts?.to?.length ? opts.to.map((e) => e.toLowerCase()) : defaultTo)]
  const uniqueCc = [
    ...new Set(
      (opts?.cc ?? [])
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e.includes('@') && !uniqueTo.includes(e)),
    ),
  ]
  const uniqueBcc = [
    ...new Set(
      [...(opts?.bcc ?? []), ONFLY_INFO_BCC]
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e.includes('@')),
    ),
  ]
  const shouldEmail =
    inBooks &&
    opts?.skipEmail === false &&
    uniqueTo.length > 0 &&
    t.quick?.send_invoice === true
  let emailedOk = false
  if (shouldEmail) {
    try {
      const wire = await (await import('@/lib/invoiceWireFile')).wireAttachment()
      const mail = await buildTripInvoiceMailPayload({
        wireAttached: Boolean(wire),
        trip: trips.get(tripId) ?? t,
        poNumber: po,
        clientName: facts.clientName,
        amountUsd: facts.amountUsd,
        payUrl: created.url || null,
        contractUrl: facts.contractUrl,
        toEmail: uniqueTo[0]!,
        customerMemo: memo,
      })
      await acct.sendInvoiceEmail({
        to: uniqueTo,
        cc: uniqueCc,
        bcc: uniqueBcc,
        poNumber: po,
        qbInvoiceId: created.qbInvoiceId,
        extraAttachments: wire ? [wire] : [],
        ...mail,
      })
      emailedOk = true
    } catch (e) {
      console.warn('[invoice] branded email failed (invoice still created)', e)
    }
  }

  const inv: TripInvoice = {
    id: crypto.randomUUID(),
    qb_invoice_id: created.qbInvoiceId,
    total,
    status: emailedOk ? 'sent' : 'draft',
    url: created.url,
    created_at: new Date().toISOString(),
  }
  const wasDelivered = t.state === 'delivered'
  mutateTrip(tripId, (row) => {
    row.invoice = inv
    // Desk-entered PO is the spine — never replace with a QBO-assigned /
    // suffixed DocNumber (that looked like "typed 00002 → sent 00003").
    row.po_number = po
    if (row.quick) row.quick.po = po
    if (inBooks) {
      row.documents.push({
        id: crypto.randomUUID(),
        kind: 'other',
        title: `Invoice ${po}${
          created.qbInvoiceNumber && created.qbInvoiceNumber !== po
            ? ` (QB ${created.qbInvoiceNumber})`
            : ''
        }`,
        at: inv.created_at,
        url: inv.url,
      })
    }
    row.events.push({
      at: inv.created_at,
      actor: 'system',
      kind: 'invoice_created',
      payload: {
        qb_invoice_id: inv.qb_invoice_id,
        doc_number: created.qbInvoiceNumber,
        requested_po: po,
        total,
        auto: wasDelivered,
        emailed: shouldEmail,
        to: uniqueTo,
        cc: uniqueCc,
        bcc: uniqueBcc,
        tax_total: built.taxTotal,
        tax_breakdown: built.taxBreakdown,
      },
    })
  })
  // Ledger: all-in on QBO; FET / segment logged on Financials only.
  try {
    const { ensureFinancialFromBookedTrip, financialIdForTrip } = await import(
      '@/lib/ensureFinancialFromTrip'
    )
    const { getFinancial, upsertFinancial } = await import('@/lib/financialsStore')
    const freshest = trips.get(tripId) ?? t
    ensureFinancialFromBookedTrip(freshest)
    const finId = financialIdForTrip(tripId)
    const fin = getFinancial(finId)
    if (fin) {
      upsertFinancial({
        ...fin,
        client_subtotal_pre_tax: built.airAmount,
        tax_total: built.taxTotal,
        tax_breakdown: built.taxBreakdown.map((l) => ({
          code: l.code,
          amount: l.amount,
          note: l.note,
        })),
        client_invoiced_amount: total,
        po_number: po,
        operator_po: po,
        // A draft is not an invoice: Financials says "Invoiced" once it has gone out.
        ...(inBooks
          ? {
              qb_invoice_id: inv.qb_invoice_id,
              qb_invoice_number: po,
              invoice_date: txnDate,
              bill_logged_in_qb: true,
            }
          : {}),
      })
    }
  } catch (e) {
    console.warn('[invoice] financials tax sync failed', e)
  }
  if (wasDelivered && inBooks) {
    try {
      safeTransitionTrip(tripId, 'invoiced', 'system', {
        qb_invoice_id: inv.qb_invoice_id,
        doc_number: created.qbInvoiceNumber,
      })
    } catch {
      /* ignore */
    }
  }
  return inv
  } finally {
    invoiceInFlight.delete(tripId)
  }
}

/**
 * Send (or re-send) the QuickBooks invoice via branded payment-request email.
 * Stamps PO + itinerary onto the QBO invoice, attaches PDF, fills subject/body.
 * Creates the QB invoice first when missing.
 */
export async function sendTripInvoiceEmail(
  tripId: string,
  opts: {
    to: string[]
    cc?: string[]
    bcc?: string[]
    /** Dispatcher-confirmed aircraft type (dropdown) before client send. */
    aircraftType?: string
  },
): Promise<{ poNumber: string; emailed: boolean }> {
  let trip = trips.get(tripId)
  if (!trip) throw new Error('trip not found')
  // Nothing about a ground-only job goes to a customer until authority is confirmed.
  if (customerSendsHeld(serviceTypeOfTrip(trip), groundQuotesAllowedNow())) {
    throw new Error(GROUND_HELD_SEND_REASON)
  }
  const confirmedType = opts.aircraftType?.trim()
  if (confirmedType) {
    mutateTrip(tripId, (t) => {
      if (t.quick) t.quick.aircraft_type = confirmedType
      const selected = t.offers.find((o) => o.state === 'selected')
      if (selected) selected.type_name = confirmedType
      if (t.hard_quote?.options?.length) {
        for (const opt of t.hard_quote.options) {
          if (!selected || opt.offer_id === selected.id) {
            opt.type_name = confirmedType
          }
        }
      }
    })
    void import('@/lib/ensureFinancialFromTrip').then((m) => {
      const row = trips.get(tripId)
      if (row) m.ensureFinancialFromBookedTrip(row)
    })
    trip = trips.get(tripId)
  }
  if (!trip) throw new Error('trip not found')
  const { resolveTripPoNumber } = await import('@/domain/tripPo')
  const poReady = resolveTripPoNumber(trip)
  if (!poReady) {
    throw new Error('Enter PO # before sending the invoice')
  }
  if (!trip.invoice) {
    await createInvoiceForTrip(tripId, {
      skipEmail: true,
      to: opts.to,
      cc: opts.cc,
      bcc: opts.bcc,
      poNumber: poReady,
    })
    trip = trips.get(tripId)
  }
  if (!trip?.invoice) {
    throw new Error('Could not create invoice — client total or PO # missing?')
  }
  const { createAccountingAdapter, isRealQbEnabled } = await import('@/adapters/accounting')
  const inBooks = isRealQbEnabled()
  const { getClient } = await import('@/lib/clientStore')
  const { ONFLY_INFO_BCC } = await import('@/domain/onflyEmails')
  const { isInvoicePoPlaceholder } = await import('@/domain/invoiceEmail')
  const acct = createAccountingAdapter()
  const client = trip.client_id ? getClient(trip.client_id) : undefined
  const clientName =
    trip.quick?.client_name ?? client?.name ?? 'Client'
  const po = resolveTripPoNumber(trip) || poReady
  if (isInvoicePoPlaceholder(po)) {
    throw new Error('Enter a real PO number before sending the invoice')
  }
  const to = [...new Set(opts.to.map((e) => e.trim().toLowerCase()).filter((e) => e.includes('@')))]
  if (!to.length) throw new Error('Add at least one To email for the invoice')
  const cc = [
    ...new Set(
      (opts.cc ?? [])
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e.includes('@') && !to.includes(e)),
    ),
  ]
  const bcc = [
    ...new Set(
      [...(opts.bcc ?? []), ONFLY_INFO_BCC]
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e.includes('@')),
    ),
  ]
  const { invoiceTripFacts } = await import('@/lib/invoiceTripFacts')
  const { buildInvoiceCustomerMemo } = await import('@/domain/qbInvoice')
  const facts = invoiceTripFacts(trip, { poNumber: po, clientName })
  const memo = buildInvoiceCustomerMemo({
    lane: facts.lane,
    flightDate: facts.flightDate,
    aircraftType: facts.aircraftType,
    tail: facts.tail,
    tailLines: facts.tailLines,
    poNumber: po,
    payTerms: facts.payTerms,
    vendorNumber: trip.vendor_number,
    itineraryLines: facts.itineraryLines,
    pickupAddress: facts.pickupAddress,
    dropoffAddress: facts.dropoffAddress,
    extraNotes: facts.extraNotes,
  })
  // Opened before anything is written, so a file that will not open stops the send.
  const wire = await (await import('@/lib/invoiceWireFile')).wireAttachment()
  const mail = await buildTripInvoiceMailPayload({
    wireAttached: Boolean(wire),
    trip,
    poNumber: po,
    clientName: facts.clientName,
    amountUsd: facts.amountUsd,
    // Only QuickBooks has a page to pay on. The app's own invoice says how on the PDF.
    payUrl: inBooks ? trip.invoice.url || null : null,
    contractUrl: facts.contractUrl,
    toEmail: to[0]!,
    customerMemo: memo,
  })
  const pdf = inBooks
    ? await acct.getInvoicePdfBase64(trip.invoice.qb_invoice_id)
    : await (await import('@/lib/ownInvoicePdf')).ownInvoicePdfBase64({
        trip,
        facts,
        client,
        poNumber: po,
        invoiceEmail: to[0]!,
        wireAttached: Boolean(wire),
      })
  await acct.sendInvoiceEmail({
    to,
    cc,
    bcc,
    poNumber: po,
    qbInvoiceId: trip.invoice.qb_invoice_id,
    pdfBase64: pdf ?? undefined,
    extraAttachments: wire ? [wire] : [],
    ...mail,
  })
  mutateTrip(tripId, (row) => {
    if (row.invoice) row.invoice.status = 'sent'
    row.events.push({
      at: new Date().toISOString(),
      actor: 'dispatcher',
      kind: 'invoice_emailed',
      payload: { to, cc, bcc, po_number: po, wire_instructions: Boolean(wire) },
    })
  })
  if (!inBooks) await markOwnInvoiceSent(tripId, po)
  return { poNumber: po, emailed: true }
}

/** The app's own invoice went out: Financials and the trip say so, from today. */
async function markOwnInvoiceSent(tripId: string, po: string): Promise<void> {
  const trip = trips.get(tripId)
  if (!trip) return
  try {
    const { ensureFinancialFromBookedTrip, financialIdForTrip } = await import('@/lib/ensureFinancialFromTrip')
    const { getFinancial, upsertFinancial } = await import('@/lib/financialsStore')
    ensureFinancialFromBookedTrip(trip)
    const fin = getFinancial(financialIdForTrip(tripId))
    if (fin) {
      upsertFinancial({
        ...fin,
        qb_invoice_number: po,
        invoice_date: fin.invoice_date || (await import('@/lib/ownInvoicePdf')).officeDay(),
      })
    }
  } catch (e) {
    console.warn('[invoice] sent, but Financials was not updated', e)
  }
  if (trip.state === 'delivered') {
    try {
      safeTransitionTrip(tripId, 'invoiced', 'dispatcher', { doc_number: po })
    } catch (e) {
      console.warn('[invoice] sent, but the trip did not move to Invoiced', e)
    }
  }
}

/** ETA-sheet-chrome invoice email + QBO memo fields for send. */
async function buildTripInvoiceMailPayload(opts: {
  trip: TripStoreRow
  poNumber: string
  clientName: string
  amountUsd: number
  payUrl?: string | null
  contractUrl?: string | null
  wireAttached?: boolean
  toEmail: string
  customerMemo: string
}) {
  const { portalTrackingUrlForTrip } = await import('@/lib/etaSheetSender')
  const { buildInvoiceEmailTemplate } = await import('@/lib/buildInvoiceEmail')
  const {
    hasInvoicePlaceholderCopy,
    invoiceEmailSubject,
    renderInvoiceEmailHtml,
    renderInvoiceEmailText,
  } = await import('@/domain/invoiceEmail')
  const { invoiceEmailLogoUrl } = await import('@/lib/invoiceEmailLogo')
  const portalUrl = portalTrackingUrlForTrip(opts.trip.id, opts.toEmail)
  const tpl = buildInvoiceEmailTemplate({
    trip: opts.trip,
    portalUrl,
    amountUsd: opts.amountUsd,
    poNumber: opts.poNumber,
    payUrl: opts.payUrl,
    contractUrl: opts.contractUrl,
    wireAttached: opts.wireAttached,
    clientName: opts.clientName,
  })
  if (
    hasInvoicePlaceholderCopy(opts.customerMemo) ||
    hasInvoicePlaceholderCopy(tpl.tail)
  ) {
    throw new Error(
      'Invoice trip details still contain ENTER placeholders — confirm tail / route before send',
    )
  }
  return {
    clientName: opts.clientName,
    logoUrl: invoiceEmailLogoUrl(),
    amountUsd: opts.amountUsd,
    lane: tpl.laneShort,
    aircraftType: tpl.aircraftType,
    tail: tpl.tail,
    itineraryLines: tpl.itineraryLines ?? [],
    contractUrl: opts.contractUrl ?? null,
    payUrl: opts.payUrl ?? null,
    portalUrl,
    customerMemo: opts.customerMemo,
    subject: invoiceEmailSubject({
      poNumber: tpl.poNumber,
      laneShort: tpl.laneShort,
      tail: tpl.tail,
    }),
    html: renderInvoiceEmailHtml(tpl),
    text: renderInvoiceEmailText(tpl),
  }
}

export function addTripDocument(
  tripId: string,
  doc: Omit<TripDocument, 'id' | 'at'> & { at?: string },
): void {
  mutateTrip(tripId, (t) => {
    t.documents.push({
      id: crypto.randomUUID(),
      at: doc.at ?? new Date().toISOString(),
      kind: doc.kind,
      title: doc.title,
      url: doc.url,
    })
  })
}

/** The app's one address (see `appUrl.ts`); it always returns one. */
function originBase(): string {
  return appPublicUrl()
}

/** Assign a pool DID and open the trip SMS thread (idempotent). */
export async function ensureTripThread(tripId: string): Promise<string | null> {
  const trip = getTrip(tripId)
  if (!trip) return null
  if (trip.thread_number && !trip.thread_disbanded_at) return trip.thread_number

  const { assignThreadNumber } = await import('@/lib/threadPoolStore')
  const active = listTrips().filter(
    (t) =>
      t.id !== tripId &&
      t.thread_number &&
      !t.thread_disbanded_at &&
      !['closed', 'cancelled', 'lost'].includes(t.state),
  )
  const number = assignThreadNumber({
    tripId,
    candidateCells: trip.participants.map((p) => p.cell).filter(Boolean),
    activeTrips: active.map((t) => ({
      id: t.id,
      thread_number: t.thread_number,
      cells: t.participants.map((p) => p.cell).filter(Boolean),
    })),
  })
  if (!number) return null

  mutateTrip(tripId, (t) => {
    t.thread_number = number
    t.thread_disbanded_at = null
    t.events.push({
      at: new Date().toISOString(),
      actor: 'system',
      kind: 'thread_assigned',
      payload: { thread_number: number },
    })
  })
  return number
}

export function addTripParticipant(
  tripId: string,
  input: {
    name: string
    role: string
    company?: string
    cell?: string
    email?: string
    /** Force onto ops thread; default by role. */
    in_thread?: boolean
  },
): TripParticipant {
  const inThread = input.in_thread ?? roleOnOpsThread(input.role)
  const company =
    (input.company ?? '').trim() ||
    (input.role === 'dispatcher' ? 'OnFly Air' : '')
  let created!: TripParticipant
  mutateTrip(tripId, (t) => {
    created = {
      id: crypto.randomUUID(),
      name: input.name.trim(),
      company,
      role: input.role,
      cell: (input.cell ?? '').trim(),
      email: (input.email ?? '').trim(),
      in_thread: inThread,
      released_at: null,
      invite_sent_at: null,
    }
    t.participants.push(created)
    t.events.push({
      at: new Date().toISOString(),
      actor: 'dispatcher',
      kind: 'participant_added',
      payload: {
        participant_id: created.id,
        role: created.role,
        company: created.company,
        in_thread: created.in_thread,
      },
    })
  })
  return created
}

/** Send intro / portal / track / one-tap invite to a participant's phone. */
export async function inviteTripParticipant(
  tripId: string,
  participantId: string,
): Promise<{ ok: boolean; channel: string; detail: string }> {
  const trip = getTrip(tripId)
  if (!trip) return { ok: false, channel: '', detail: 'trip not found' }
  const p = trip.participants.find((x) => x.id === participantId)
  if (!p) return { ok: false, channel: '', detail: 'participant not found' }

  const {
    introSmsBody,
    portalInviteSmsBody,
    trackLinkSmsBody,
    roleGetsPortalInvite,
    roleOnOpsThread,
  } = await import('@/domain/tripThread')
  const { createCommsAdapter } = await import('@/adapters/comms')
  const { createEmailAdapter } = await import('@/adapters/email')
  const comms = createCommsAdapter()

  if (roleOnOpsThread(p.role) && p.in_thread && !p.released_at) {
    const number = trip.thread_number ?? (await ensureTripThread(tripId))
    if (!number) {
      return { ok: false, channel: 'sms', detail: 'no thread number available' }
    }
    if (!p.cell) {
      return { ok: false, channel: 'sms', detail: 'participant has no cell' }
    }
    const body = introSmsBody({
      tripRef: trip.ref,
      lane: trip.lane,
      threadNumber: number,
    })
    try {
      await comms.send({ channel: 'sms', to: p.cell, from: number, body })
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e)
      console.warn('[invite] thread SMS failed', p.name, detail)
      return { ok: false, channel: 'sms', detail }
    }
    mutateTrip(tripId, (t) => {
      const row = t.participants.find((x) => x.id === participantId)!
      row.invite_sent_at = new Date().toISOString()
      t.events.push({
        at: row.invite_sent_at,
        actor: 'comms',
        kind: 'participant_invite_sms',
        payload: { participant_id: participantId, to: p.cell },
      })
      t.thread.push({
        id: crypto.randomUUID(),
        at: row.invite_sent_at,
        from: 'OnFly Dispatch',
        channel: 'sms',
        body: `[invite → ${p.name}] ${body}`,
        parsed_kind: null,
      })
    })
    return { ok: true, channel: 'sms', detail: `Intro SMS → ${p.cell}` }
  }

  if (roleGetsPortalInvite(p.role)) {
    const { createPortalTrackToken } = await import('@/lib/portalTrackStore')
    const token = createPortalTrackToken({
      tripId,
      email: p.email || `trip-${trip.ref}@track.onfly`,
    })
    const trackUrl = `${originBase()}/portal/track/${token}`
    const portalUrl = `${originBase()}/portal/login`
    if (p.cell) {
      const body = trackLinkSmsBody({ tripRef: trip.ref, trackUrl })
      await comms.send({ channel: 'sms', to: p.cell, body })
      mutateTrip(tripId, (t) => {
        const row = t.participants.find((x) => x.id === participantId)!
        row.invite_sent_at = new Date().toISOString()
        t.events.push({
          at: row.invite_sent_at,
          actor: 'comms',
          kind: 'participant_track_sms',
          payload: { participant_id: participantId, to: p.cell },
        })
      })
      return { ok: true, channel: 'sms', detail: `Tracking link → ${p.cell}` }
    }
    if (p.email) {
      const email = createEmailAdapter()
      await email.send({
        to: p.email,
        subject: `OnFly Trip #${trip.ref} — portal & tracking`,
        text: `${portalInviteSmsBody({ portalUrl })}\n\nLive tracking: ${trackUrl}`,
        html: `<p>${portalInviteSmsBody({ portalUrl })}</p><p><a href="${trackUrl}">Open live tracking</a></p>`,
      })
      mutateTrip(tripId, (t) => {
        const row = t.participants.find((x) => x.id === participantId)!
        row.invite_sent_at = new Date().toISOString()
        t.events.push({
          at: row.invite_sent_at,
          actor: 'comms',
          kind: 'participant_portal_email',
          payload: { participant_id: participantId, to: p.email },
        })
      })
      return { ok: true, channel: 'email', detail: `Portal invite → ${p.email}` }
    }
    return { ok: false, channel: '', detail: 'need cell or email for portal invite' }
  }

  return { ok: false, channel: '', detail: 'no invite path for this role' }
}

export async function releaseTripParticipant(
  tripId: string,
  participantId: string,
): Promise<void> {
  const trip = getTrip(tripId)
  if (!trip) return
  const p = trip.participants.find((x) => x.id === participantId)
  if (!p || p.released_at) return
  const { releaseSmsBody } = await import('@/domain/tripThread')
  const { createCommsAdapter } = await import('@/adapters/comms')
  if (p.cell && p.in_thread && trip.thread_number) {
    await createCommsAdapter().send({
      channel: 'sms',
      to: p.cell,
      from: trip.thread_number,
      body: releaseSmsBody({ tripRef: trip.ref, lane: trip.lane }),
    })
  }
  mutateTrip(tripId, (t) => {
    const row = t.participants.find((x) => x.id === participantId)!
    row.released_at = new Date().toISOString()
    row.in_thread = false
    t.events.push({
      at: row.released_at,
      actor: 'dispatcher',
      kind: 'participant_released',
      payload: { participant_id: participantId },
    })
  })
}

/**
 * Close trip communications: release everyone on the thread, free the DID
 * (+24h grace), expire one-tap tokens, optionally bank contacts.
 */
export async function disbandTripComms(
  tripId: string,
  opts?: { bankContacts?: boolean; promoteToClient?: boolean },
): Promise<{ banked: number; promoted: number }> {
  const trip = getTrip(tripId)
  if (!trip) return { banked: 0, promoted: 0 }
  if (trip.thread_disbanded_at) {
    return { banked: 0, promoted: 0 }
  }

  const { disbandSmsBody } = await import('@/domain/tripThread')
  const { createCommsAdapter } = await import('@/adapters/comms')
  const { releaseThreadNumber } = await import('@/lib/threadPoolStore')
  const comms = createCommsAdapter()
  const now = new Date().toISOString()

  for (const p of trip.participants) {
    if (p.released_at || !p.in_thread) continue
    if (p.cell && trip.thread_number) {
      await comms.send({
        channel: 'sms',
        to: p.cell,
        from: trip.thread_number,
        body: disbandSmsBody({ tripRef: trip.ref, lane: trip.lane }),
      })
    }
  }

  if (trip.thread_number) {
    releaseThreadNumber(trip.id)
  }

  let banked = 0
  let promoted = 0
  if (opts?.bankContacts !== false) {
    const { bankParticipants, promoteBankedToClientContacts } = await import(
      '@/lib/contactBankStore'
    )
    const saved = bankParticipants({
      participants: trip.participants,
      client_id: trip.client_id,
      trip_id: trip.id,
      trip_ref: trip.ref,
    })
    banked = saved.length
    if (opts?.promoteToClient && trip.client_id) {
      promoted = await promoteBankedToClientContacts(trip.client_id, saved)
    }
  }

  mutateTrip(tripId, (t) => {
    t.thread_disbanded_at = now
    for (const p of t.participants) {
      if (!p.released_at && p.in_thread) {
        p.released_at = now
        p.in_thread = false
      }
    }
    // Expire one-tap tokens by blanking them
    t.legs = t.legs.map((l) => ({
      ...l,
      one_tap_token: l.one_tap_token ? `expired-${l.id.slice(0, 8)}` : l.one_tap_token,
    }))
    t.events.push({
      at: now,
      actor: 'dispatcher',
      kind: 'thread_disbanded',
      payload: {
        banked,
        promoted,
        prior_thread: trip.thread_number,
      },
    })
  })

  return { banked, promoted }
}

