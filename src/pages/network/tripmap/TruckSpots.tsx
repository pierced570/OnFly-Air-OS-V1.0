/**
 * Vans and trucks for the trip map: the same carriers, places and distances as
 * Network → Ground. Draws nothing itself. Loaded only when Trucks is on.
 */

import { useEffect, useMemo, useSyncExternalStore } from 'react'
import {
  carrierTypeShort,
  groundListingPhone,
  listingMiles,
  NO_GROUND_FILTERS,
  rankGroundListings,
  type GroundListing,
} from '@/domain/groundCarriers'
import { buildGroundPins, groundPlaceLine, groundVehicleLine } from '@/domain/groundMap'
import type { MapSpot } from '@/domain/tripMap'
import {
  getGroundCallSummaries,
  groundAirportPoint,
  groundCarrierPackState,
  listGroundListings,
  loadGroundCarriers,
  subscribeGroundDirectory,
} from '@/lib/groundCarrierStore'
import type { SpotFeed } from './spotFeed'

/** "5 vehicles"; the kinds themselves for a courier whose vans are written down. */
function vehicles(l: GroundListing): string {
  if (l.vendor?.vehicles.length) return groundVehicleLine(l)
  return l.trucks == null ? '' : `${l.trucks.toLocaleString('en-US')} ${l.trucks === 1 ? 'vehicle' : 'vehicles'}`
}

export default function TruckSpots({ onFeed }: { onFeed: (feed: SpotFeed) => void }) {
  useEffect(() => {
    void loadGroundCarriers()
  }, [])
  const listings = useSyncExternalStore(subscribeGroundDirectory, listGroundListings, listGroundListings)
  const calls = useSyncExternalStore(subscribeGroundDirectory, getGroundCallSummaries, getGroundCallSummaries)
  const pack = groundCarrierPackState()

  const spots = useMemo(() => {
    const rows = rankGroundListings(listings, null, NO_GROUND_FILTERS, { airportPoint: groundAirportPoint }).filter(
      (r) => r.listing.status !== 'declined',
    )
    return buildGroundPins(rows, groundAirportPoint).pins.map((pin): MapSpot => {
      const l = pin.listing
      const base =
        l.lat != null && l.lon != null ? { lat: l.lat, lon: l.lon } : (groundAirportPoint(l.nearestIcao) ?? { lat: pin.lat, lon: pin.lon })
      return {
        key: pin.key,
        name: l.name,
        known: l.status === 'approved' || l.status === 'want',
        place: groundPlaceLine(pin),
        what: [carrierTypeShort(l.type), vehicles(l)].filter(Boolean).join(' · '),
        phone: groundListingPhone(l, calls.get(l.key)).phone,
        dot: { lat: pin.lat, lon: pin.lon },
        base,
        baseMiles: (p) => listingMiles(l, { lat: p.lat, lon: p.lon, icao: p.icao, label: p.code }, groundAirportPoint)?.miles ?? Infinity,
        href: null,
        seen: [],
      }
    })
  }, [listings, calls])

  useEffect(() => {
    if (pack === 'idle' || pack === 'loading') return
    onFeed({ mode: 'trucks', spots, credit: '', sample: false, failed: pack === 'failed' })
  }, [onFeed, spots, pack])
  return null
}
