/**
 * Van option for a short trip. When the trip is under about 300 statute miles
 * this shows a rough drive time and the best few vans near the pickup, each
 * with tap-to-call. Over that distance (or when it cannot be worked out) it
 * shows nothing, unless `always` is set for a job that is already going by road.
 *
 * Self-contained and staff only: it loads the carrier list on demand and is
 * never part of a customer quote, email or the client portal. Nothing is sent
 * from here — the phone button opens the dispatcher's own dialler.
 */

import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import { haversineMiles } from '@/domain/geo'
import {
  NO_GROUND_FILTERS,
  formatDriveTime,
  groundListingPhone,
  rankGroundListings,
  roughDrive,
  statuteMilesFromNm,
  vanIsAnOption,
  VAN_OPTION_MAX_MILES,
} from '@/domain/groundCarriers'
import {
  getGroundCallSummaries,
  groundAirportPoint,
  groundCarrierPackState,
  listGroundListings,
  loadGroundCarriers,
  resolveGroundOrigin,
  subscribeGroundDirectory,
} from '@/lib/groundCarrierStore'
import { GeneratedPictureTile } from '@/components/GeneratedPictureTile'
import { carrierTypePictureName } from '@/domain/generatedPictures'
import { ClockIcon, PhoneIcon, VanIcon, milesText, telHref } from './groundUi'
import '@/styles/ground.css'

const SHOW = 3

export type VanOptionsProps = {
  /** Pickup airport (ICAO, IATA or a bare US 3-letter code). A "City, ST" also works. */
  pickupCode: string
  dropoffCode?: string | null
  /** Trip length in nautical miles when the caller already has it. */
  nm?: number | null
  /** Show the vans even when the trip is long or its length is unknown (ground jobs). */
  always?: boolean
}

export function VanOptions(props: VanOptionsProps) {
  const origin = useMemo(
    () => (props.pickupCode?.trim().length >= 3 ? resolveGroundOrigin(props.pickupCode) : null),
    [props.pickupCode],
  )
  const drop = useMemo(
    () => (props.dropoffCode && props.dropoffCode.trim().length >= 3 ? resolveGroundOrigin(props.dropoffCode) : null),
    [props.dropoffCode],
  )

  const straightMiles = useMemo(() => {
    if (typeof props.nm === 'number' && Number.isFinite(props.nm) && props.nm > 0) {
      return statuteMilesFromNm(props.nm)
    }
    if (origin && drop) return haversineMiles(origin.lat, origin.lon, drop.lat, drop.lon)
    return null
  }, [props.nm, origin, drop])

  const short = vanIsAnOption(straightMiles)
  const show = origin != null && (short || props.always === true)

  useEffect(() => {
    if (show) void loadGroundCarriers()
  }, [show])

  const listings = useSyncExternalStore(subscribeGroundDirectory, listGroundListings, listGroundListings)
  const calls = useSyncExternalStore(subscribeGroundDirectory, getGroundCallSummaries, getGroundCallSummaries)

  const top = useMemo(() => {
    if (!show || !origin) return []
    return rankGroundListings(listings, origin, NO_GROUND_FILTERS, { airportPoint: groundAirportPoint })
      .filter((r) => r.tier < 3)
      .slice(0, SHOW)
  }, [show, origin, listings])

  if (!show || !origin) return null

  const drive = straightMiles != null && straightMiles > 0 ? roughDrive(straightMiles) : null
  const state = groundCarrierPackState()
  const allHref = `/network?tab=couriers&at=${encodeURIComponent(origin.icao || props.pickupCode.trim())}`

  return (
    <section className="gnd gnd-glass gnd-van" data-testid="van-options">
      <div className="gnd-van-head">
        <GeneratedPictureTile
          name={carrierTypePictureName(top[0]?.listing.type) ?? 'van-high-roof'}
          size="thumb"
          fallback={
            <span className="gnd-van-ico">
              <VanIcon size={22} />
            </span>
          }
        />
        <div className="gnd-van-title">
          <div className="gnd-eyebrow">{short ? 'Van option' : 'Vans near the pickup'}</div>
          {drive ? (
            <div className="gnd-van-big" data-testid="van-options-drive">
              <ClockIcon size={15} /> Drive it: <b>{formatDriveTime(drive.minutes)}</b>
            </div>
          ) : (
            <div className="gnd-van-big">
              Near <b>{origin.label}</b>
            </div>
          )}
          <div className="gnd-sub">
            {drive
              ? `Roughly ${Math.round(drive.roadMiles)} road miles${drop ? ` · ${origin.label} to ${drop.label}` : ''} · a guide, not a promise`
              : `Trips under about ${VAN_OPTION_MAX_MILES} miles can often go by road`}
          </div>
        </div>
      </div>

      {state !== 'ready' && top.length === 0 ? (
        <div className="gnd-sub">
          {state === 'failed' ? 'The carrier list did not load.' : `Finding vans near ${origin.label}…`}
        </div>
      ) : top.length === 0 ? (
        <div className="gnd-sub" data-testid="van-options-empty">
          No vans on file within 150 mi of {origin.label} yet.
        </div>
      ) : (
        <div>
          {top.map((r) => {
            const l = r.listing
            const { phone, source } = groundListingPhone(l, calls.get(l.key))
            const href = telHref(phone)
            return (
              <div className="gnd-van-row" key={l.key} data-testid="van-options-row">
                <div style={{ minWidth: 0 }}>
                  <div className="t">{l.name}</div>
                  <div className="s">
                    {[
                      r.miles != null
                        ? `${r.basis === 'rough' ? 'about ' : ''}${milesText(r.miles)} mi from ${origin.label}`
                        : '',
                      l.trucks != null ? `${l.trucks} trucks` : '',
                      l.status === 'approved' ? 'Approved' : l.goodFirstCall ? 'Good first call' : '',
                      source === 'confirmed' ? 'Confirmed number' : source ? 'Number not confirmed' : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
                {href ? (
                  <a className="gnd-call gnd-call--sm" href={href} aria-label={`Call ${l.name}`} data-testid="van-options-call">
                    <PhoneIcon size={16} />
                    Call
                  </a>
                ) : (
                  <span className="gnd-chip">No phone</span>
                )}
              </div>
            )
          })}
        </div>
      )}

      <div className="gnd-row gnd-row--between">
        <span className="gnd-sub">Leads, not approved vendors. Staff only.</span>
        <Link className="gnd-link" to={allHref} data-testid="van-options-all">
          All vans near {origin.label}
        </Link>
      </div>
    </section>
  )
}

export default VanOptions
