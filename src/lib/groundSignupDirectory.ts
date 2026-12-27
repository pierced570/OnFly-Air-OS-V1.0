/**
 * Ground carrier sign-up — dispatcher side.
 *
 * Turn a reviewed sign-up into a directory row: never approved on arrival,
 * insurance left unverified.
 */

import { nearestAirport } from '@/domain/airports'
import {
  groundSignupToVendorDraft,
  sameGroundCarrier,
  type GroundSignup,
} from '@/domain/groundSignup'
import {
  listGroundCouriers,
  resolveGroundHomeBase,
  upsertGroundCourier,
  type GroundCourier,
} from '@/lib/groundCourierStore'

/** A directory row for the same company or phone, if there is one. */
export function findGroundCarrierMatch(signup: GroundSignup): GroundCourier | undefined {
  return listGroundCouriers().find((v) => sameGroundCarrier(signup, v))
}

/**
 * Add a reviewed sign-up to the directory. A new carrier arrives as "New"
 * with no insurance expiry on file (the stated one is in the notes until a
 * certificate has been seen). A carrier already in the directory keeps its
 * status and what dispatch has typed; the sign-up only fills the gaps and
 * adds its notes.
 */
export function addGroundSignupToDirectory(signup: GroundSignup): {
  vendor: GroundCourier
  updated: boolean
  /** Airport to look the carrier up at — home field, or the nearest one. */
  near_icao: string | null
} {
  const draft = groundSignupToVendorDraft(signup, { todayIso: new Date().toISOString() })
  const base = resolveGroundHomeBase(draft.home)
  const home = {
    home_icao: base?.via === 'airport' ? base.home_icao : '',
    home_city: base ? base.home_city : draft.home,
    home_lat: base?.home_lat ?? null,
    home_lon: base?.home_lon ?? null,
  }
  const vehicles = draft.vehicles.map((v) => ({ ...v, id: crypto.randomUUID() }))
  const existing = findGroundCarrierMatch(signup)

  if (existing) {
    const firstLine = draft.notes.split('\n')[0]!
    const vendor = upsertGroundCourier({
      id: existing.id,
      name: existing.name,
      phone: existing.phone || draft.phone,
      email: existing.email || draft.email,
      notes: existing.notes.includes(firstLine)
        ? existing.notes
        : [existing.notes, draft.notes].filter(Boolean).join('\n\n'),
      ...(existing.home_lat == null || existing.home_lon == null ? home : {}),
      ...(existing.vehicles.length ? {} : { vehicles }),
      ...(existing.service_radius_mi == null
        ? { service_radius_mi: draft.service_radius_mi }
        : {}),
      ...(existing.rate_per_mile == null ? { rate_per_mile: draft.rate_per_mile } : {}),
      ...(existing.rate_minimum == null ? { rate_minimum: draft.rate_minimum } : {}),
      is_24_7: existing.is_24_7 || draft.is_24_7,
    })
    return { vendor, updated: true, near_icao: nearIcao(vendor) }
  }

  const vendor = upsertGroundCourier({
    name: draft.name,
    phone: draft.phone,
    email: draft.email,
    status: 'new',
    ...home,
    service_radius_mi: draft.service_radius_mi,
    is_24_7: draft.is_24_7,
    rate_per_mile: draft.rate_per_mile,
    rate_minimum: draft.rate_minimum,
    insurance_expiry: null,
    notes: draft.notes,
    vehicles,
    active: true,
  })
  return { vendor, updated: false, near_icao: nearIcao(vendor) }
}

function nearIcao(vendor: GroundCourier): string | null {
  if (vendor.home_icao) return vendor.home_icao
  if (vendor.home_lat == null || vendor.home_lon == null) return null
  return nearestAirport(vendor.home_lat, vendor.home_lon, { preferIata: true })?.icao ?? null
}
