/**
 * `/trips/:id/ask` — the rate ask panel on its own page, for dispatchers.
 * The same panel can be mounted on the trip page.
 */
import { useSyncExternalStore } from 'react'
import { Link, useParams } from 'react-router-dom'
import { RateAskPanel } from '@/components/RateAskPanel'
import { getTrip, listTripsStable, subscribeTrips } from '@/lib/tripStore'

export default function RateAskDeskPage() {
  const { id = '' } = useParams()
  useSyncExternalStore(subscribeTrips, listTripsStable, listTripsStable)
  const trip = getTrip(id)

  return (
    <div className="ofa-glass ra-page" data-theme="dispatcher">
      <div>
        <header style={{ display: 'grid', gap: 4 }}>
          <Link
            to={trip ? `/trips/${trip.id}` : '/dispatch'}
            className="g-label"
            style={{ textDecoration: 'none', padding: '8px 0', fontSize: 13 }}
          >
            ← {trip ? `Trip T-${trip.ref}` : 'Dispatch center'}
          </Link>
          <div className="g-kicker">Trip offer at a set rate</div>
          <h1 className="g-title" style={{ margin: 0 }}>
            {trip ? trip.lane : 'Trip not found'}
          </h1>
          {trip ? (
            <p className="g-body" style={{ margin: 0 }}>
              {[trip.payload_summary, trip.ready_label].filter(Boolean).join(' · ')}
            </p>
          ) : null}
        </header>
        {trip ? (
          <RateAskPanel tripId={trip.id} />
        ) : (
          <p className="g-detail">
            Open a trip from Dispatch center, then choose “Ask at a set rate”.
          </p>
        )}
      </div>
    </div>
  )
}
