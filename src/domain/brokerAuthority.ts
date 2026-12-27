/**
 * Freight broker authority — the one switch that decides whether ground
 * transport may be shown to customers.
 *
 * Off by default. While off, nothing about OnFly-arranged ground transport
 * appears in customer quotes, emails or the client portal. Staff keep the
 * Ground tab either way.
 *
 * Pure rules: every customer-facing surface asks one of these functions, so
 * the list of what is held back lives in one place.
 */

import type { ServiceType } from './newJob'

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

/** May ground transport be shown to customers? */
export function groundQuotesAllowed(a: BrokerAuthority | null | undefined): boolean {
  return a?.confirmed === true
}

export const GROUND_HELD_TITLE = 'Ground quotes are held back'

export const GROUND_HELD_REASON =
  'Freight broker authority is not confirmed yet, so customers see nothing about ground: not in quotes, emails or the client portal. This tab stays here for the desk.'

export const GROUND_HELD_SEND_REASON =
  'This is a ground job. Customer emails for ground are held until freight broker authority is confirmed in Admin.'

export type CustomerServiceMode = 'a2a' | 'd2d' | 'mixed'

/** Service choices a customer may pick on a request. Door options need the authority. */
export function customerServiceModes(allowed: boolean): CustomerServiceMode[] {
  return allowed ? ['a2a', 'd2d', 'mixed'] : ['a2a']
}

/** The mode a customer request may actually carry. */
export function customerServiceMode(mode: CustomerServiceMode, allowed: boolean): CustomerServiceMode {
  return allowed ? mode : 'a2a'
}

/** Should the portal offer the "Ground courier" add-on (pick up at origin / deliver to site)? */
export function offerGroundCourierAddOn(allowed: boolean): boolean {
  return allowed
}

/** Customer emails (invoice, itinerary) for a ground job are held while off. */
export function customerSendsHeld(serviceType: ServiceType | null | undefined, allowed: boolean): boolean {
  return serviceType === 'ground' && !allowed
}

/**
 * Fact rows on a customer's trip card. While off, the Courier row and a
 * "Door to door" service line are left out.
 */
export function customerTripFacts<T extends { k: string; v: string }>(rows: T[], allowed: boolean): T[] {
  if (allowed) return rows
  return rows.filter((r) => {
    if (r.k === 'Courier') return false
    if (r.k === 'Service' && /door/i.test(r.v)) return false
    return true
  })
}

/**
 * Service line on a customer itinerary. While off, a "door" wording is
 * replaced by a neutral one rather than a wrong one.
 */
export function customerPatternLabel(label: string, allowed: boolean): string {
  return allowed || !/door/i.test(label) ? label : 'Air charter'
}

/** Itinerary milestones a customer email may list. A courier pickup row needs the authority. */
export function customerItineraryShowsLeg(legType: string, allowed: boolean): boolean {
  return allowed || legType !== 'truck_pickup'
}
