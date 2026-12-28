/**
 * Freight broker authority — the one switch that decides whether a
 * ground-only job may be shown to customers.
 *
 * Off by default. While off:
 *   - a ground-only job (a van with no flight) is hidden from customers: not
 *     in quotes, emails or the client portal;
 *   - ground that is part of an air shipment (a van leg to or from the
 *     aircraft on a trip that has an air leg) DOES show. OnFly is selling the
 *     flight; the van is how the freight reaches it.
 * While on, everything shows. Staff keep the Ground tab either way, and
 * customers never see carrier names or margins in any case.
 *
 * Pure rules: every customer-facing surface asks one of these functions, so
 * the list of what is held back lives in one place.
 */

import { serviceTypeOfTrip, type ServiceType } from './newJob'

export type BrokerAuthority = {
  confirmed: boolean
  /** Who flipped it last. */
  by: string
  /** ISO UTC of the last change. */
  at: string
}

export const BROKER_AUTHORITY_OFF: BrokerAuthority = { confirmed: false, by: '', at: '' }

export function normalizeBrokerAuthority(raw: unknown): BrokerAuthority {
  if (!raw || typeof raw !== 'object') return BROKER_AUTHORITY_OFF
  const r = raw as Record<string, unknown>
  return {
    // Only a literal true turns it on — a missing or odd value stays off.
    confirmed: r.confirmed === true,
    by: String(r.by ?? '').trim(),
    at: typeof r.at === 'string' ? r.at : '',
  }
}

/** Is the switch on? On means ground-only jobs may be shown to customers too. */
export function groundQuotesAllowed(a: BrokerAuthority | null | undefined): boolean {
  return a?.confirmed === true
}

/** What kind of trip the ground belongs to. */
export type GroundTripContext = {
  /** Service line of the trip. 'ground' is a ground-only job. */
  serviceType?: ServiceType | null
  /** Leg types of the trip's chain, when it has one ('air_leg', 'truck_pickup', ...). */
  legTypes?: readonly string[] | null
}

/**
 * A customer's request in the portal is always for a flight, so the van
 * add-on there (pick up at origin, deliver to site) is ground paired with an
 * air shipment.
 */
export const AIR_REQUEST: GroundTripContext = { serviceType: 'air_cargo' }

/**
 * Is the ground on this trip part of an air shipment?
 * Yes when the trip has an air leg or is an air job. No for a ground-only
 * job, and no when nothing says what the trip is (the safe side).
 */
export function groundIsPartOfAirShipment(ctx: GroundTripContext | null | undefined): boolean {
  if (!ctx) return false
  if (ctx.serviceType === 'ground') return false
  if (ctx.legTypes?.some((t) => t === 'air_leg')) return true
  return ctx.serviceType === 'air_cargo' || ctx.serviceType === 'air_pax'
}

/** The ground context of a stored trip: its service line and the legs it has. */
export function groundContextOfTrip(
  trip: Parameters<typeof serviceTypeOfTrip>[0] & {
    eta_chain?: readonly { type: string }[] | null
  },
): GroundTripContext {
  return {
    serviceType: serviceTypeOfTrip(trip),
    legTypes: (trip.eta_chain ?? []).map((l) => l.type),
  }
}

/**
 * May the ground on this trip be shown to the customer?
 * Switch on: always. Switch off: only when it is part of an air shipment.
 */
export function customerSeesGround(
  allowed: boolean,
  ctx: GroundTripContext | null | undefined,
): boolean {
  return allowed || groundIsPartOfAirShipment(ctx)
}

export const GROUND_HELD_TITLE = 'Ground-only quotes are held back'

export const GROUND_HELD_REASON =
  'Freight broker authority is not confirmed yet, so customers see nothing about a ground-only job: not in quotes, emails or the client portal. A van that is part of an air shipment still shows. This tab stays here for the desk.'

export const GROUND_HELD_SEND_REASON =
  'This is a ground-only job. Customer emails for ground-only jobs are held until freight broker authority is confirmed in Admin.'

/** The two lines under the Admin switch. */
export const BROKER_SWITCH_OFF_WORDS =
  'Off: ground-only jobs are hidden from customers. A van that is part of an air shipment still shows.'
export const BROKER_SWITCH_ON_WORDS =
  'On: ground-only jobs show to customers too, in quotes, emails and the client portal.'

export type CustomerServiceMode = 'a2a' | 'd2d' | 'mixed'

/** Service choices a customer may pick on a request. Door options need ground that may be shown. */
export function customerServiceModes(
  allowed: boolean,
  ctx: GroundTripContext | null | undefined,
): CustomerServiceMode[] {
  return customerSeesGround(allowed, ctx) ? ['a2a', 'd2d', 'mixed'] : ['a2a']
}

/** The mode a customer request may actually carry. */
export function customerServiceMode(
  mode: CustomerServiceMode,
  allowed: boolean,
  ctx: GroundTripContext | null | undefined,
): CustomerServiceMode {
  return customerSeesGround(allowed, ctx) ? mode : 'a2a'
}

/** Should the portal offer the "Ground courier" add-on (pick up at origin / deliver to site)? */
export function offerGroundCourierAddOn(
  allowed: boolean,
  ctx: GroundTripContext | null | undefined,
): boolean {
  return customerSeesGround(allowed, ctx)
}

/** Customer emails (invoice, itinerary) for a ground-only job are held while off. */
export function customerSendsHeld(serviceType: ServiceType | null | undefined, allowed: boolean): boolean {
  return serviceType === 'ground' && !allowed
}

/**
 * Fact rows on a customer's trip card. When the ground may not be shown, the
 * Courier row and a "Door to door" service line are left out.
 */
export function customerTripFacts<T extends { k: string; v: string }>(
  rows: T[],
  allowed: boolean,
  ctx: GroundTripContext | null | undefined,
): T[] {
  if (customerSeesGround(allowed, ctx)) return rows
  return rows.filter((r) => {
    if (r.k === 'Courier') return false
    if (r.k === 'Service' && /door/i.test(r.v)) return false
    return true
  })
}

/**
 * Service line on a customer itinerary. When the ground may not be shown, a
 * "door" wording is replaced by a neutral one rather than a wrong one.
 */
export function customerPatternLabel(
  label: string,
  allowed: boolean,
  ctx: GroundTripContext | null | undefined,
): string {
  return customerSeesGround(allowed, ctx) || !/door/i.test(label) ? label : 'Air charter'
}

/** Itinerary milestones a customer email may list. A courier pickup row needs ground that may be shown. */
export function customerItineraryShowsLeg(
  legType: string,
  allowed: boolean,
  ctx: GroundTripContext | null | undefined,
): boolean {
  return customerSeesGround(allowed, ctx) || legType !== 'truck_pickup'
}
