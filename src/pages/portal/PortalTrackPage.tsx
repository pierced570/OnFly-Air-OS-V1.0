/**
 * Live client tracking — magic-link token IS access for that trip.
 * Opens the same glass client portal as a signed-in session, with the
 * tracked trip already selected. Guests see only that trip.
 * Never shows cost, margin, or operator identity.
 */

import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  PortalDesktopApp,
  usePortalDesktopMedia,
  type PortalDesktopPendingIn,
} from '@/components/PortalDesktopApp'
import { PortalPhoneApp } from '@/components/PortalPhoneApp'
import { PortalOneClickLogin } from '@/components/PortalOneClickLogin'
import {
  getTrip,
  listTripsStable,
  markTripViewOnly,
  subscribeTrips,
  type TripStoreRow,
} from '@/lib/tripStore'
import {
  readPortalGuestTrack,
  rememberPortalGuestTrack,
} from '@/lib/portalGuestTrack'
import {
  endPortalSession,
  getPortalAuthSession,
  listPortalTripsForSession,
} from '@/lib/portalAuth'
import { usePortalSession } from '@/hooks/usePortalSession'
import { useAdsbForTail, adsbPollEnabledForState } from '@/hooks/useAdsbForTail'
import {
  getPortalTrackRow,
  resolvePortalTrackTripId,
} from '@/lib/portalTrackStore'
import { canPersist } from '@/lib/db/client'
import { tripToTrackingInput } from '@/domain/portalTracking'
import { ensurePortalTripTrackingReady, refreshPortalTracking } from '@/lib/portalTripHydrate'
import {
  portalShipmentFromCard,
  portalShipmentFromTrip,
  type PortalClientShipmentRow,
} from '@/lib/portalClientShipments'
import {
  getClient,
  listClients,
  sameClientId,
  subscribeClients,
} from '@/lib/clientStore'
import {
  clearPortalClient,
  getPortalClient,
  setPortalClientId,
} from '@/lib/clientOnboardStore'
import { listRequests, subscribeRequests } from '@/lib/requestStore'
import { buildPortalOpenRequestCards } from '@/domain/portalClientApp'
import type { PortalTripCard } from '@/domain/portalAuth'

const REFRESH_MS = 30_000
const TRACKING_REFRESH_MS = 60_000

function useClock(ms = REFRESH_MS): string {
  const [now, setNow] = useState(() => new Date().toISOString())
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date().toISOString()), ms)
    return () => window.clearInterval(id)
  }, [ms])
  return now
}

/** The desk's latest times and state, read again about once a minute while the page is open. */
function useFreshTracking(tripId: string | null | undefined, token: string | null | undefined): void {
  useEffect(() => {
    if (!tripId || !canPersist()) return
    const id = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      void refreshPortalTracking({ tripId, token }).catch(() => undefined)
    }, TRACKING_REFRESH_MS)
    return () => window.clearInterval(id)
  }, [tripId, token])
}

function PortalTrackStatus({
  title,
  body,
}: {
  title: string
  body: string
}) {
  return (
    <div
      className="ofa-glass"
      style={{
        minHeight: '100vh',
        background: '#08080A',
        color: '#F4F2EC',
        display: 'grid',
        placeItems: 'center',
        padding: 24,
        fontFamily:
          'Inter, SF Pro Display, -apple-system, Helvetica Neue, Arial, sans-serif',
      }}
    >
      <div
        style={{
          width: 'min(440px, 100%)',
          background: 'rgba(20,20,22,.92)',
          border: '1px solid rgba(255,255,255,.12)',
          borderRadius: 18,
          padding: '22px 22px 20px',
        }}
      >
        <div
          style={{
            fontSize: 11,
            fontWeight: 600,
            letterSpacing: '0.16em',
            textTransform: 'uppercase',
            color: '#C9A227',
          }}
        >
          OnFly Air
        </div>
        <h1 style={{ margin: '10px 0 0', fontSize: 24, fontWeight: 600 }}>
          {title}
        </h1>
        <p
          style={{
            margin: '10px 0 0',
            fontSize: 14,
            color: '#8E8E93',
            lineHeight: 1.5,
          }}
        >
          {body}
        </p>
        <div
          style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 18 }}
        >
          <Link
            to="/portal/request?mode=book"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              background: '#C9A227',
              color: '#0C0C0E',
              textDecoration: 'none',
              fontSize: 13,
              fontWeight: 700,
              padding: '10px 14px',
              borderRadius: 10,
            }}
          >
            Request a trip
          </Link>
          <Link
            to="/portal"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              color: '#E3B341',
              textDecoration: 'none',
              fontSize: 13,
              fontWeight: 600,
              padding: '10px 8px',
            }}
          >
            Portal home
          </Link>
        </div>
      </div>
    </div>
  )
}

function PortalLoading() {
  return (
    <PortalTrackStatus
      title="Loading live tracking"
      body="Opening your OnFly portal for this trip."
    />
  )
}

function useCompanyPortalData(
  enabled: boolean,
  clientId: string | null,
  email: string | null,
) {
  const localTrips = useSyncExternalStore(
    subscribeTrips,
    listTripsStable,
    listTripsStable,
  )
  const requests = useSyncExternalStore(
    subscribeRequests,
    listRequests,
    listRequests,
  )
  const [remoteTrips, setRemoteTrips] = useState<PortalTripCard[]>([])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      if (!enabled || !clientId) {
        if (!cancelled) setRemoteTrips([])
        return
      }
      setPortalClientId(clientId)
      const rows = await listPortalTripsForSession()
      if (!cancelled) setRemoteTrips(rows)
    })()
    return () => {
      cancelled = true
    }
  }, [enabled, clientId, email])

  const shipments = useMemo(() => {
    if (!enabled || !clientId) return [] as PortalClientShipmentRow[]
    const byId = new Map<string, PortalClientShipmentRow>()
    for (const card of remoteTrips) {
      byId.set(card.id, portalShipmentFromCard(card, `/portal/trips/${card.id}`))
    }
    for (const trip of localTrips) {
      const sameCompany = sameClientId(trip.client_id, clientId)
      const onTrip =
        Boolean(email) &&
        trip.participants.some(
          (p) =>
            p.email?.trim().toLowerCase() === email!.toLowerCase() &&
            ['client', 'client_ap', 'client_supply'].includes(p.role),
        )
      if (!sameCompany && !onTrip) continue
      if (['closed', 'lost', 'cancelled'].includes(trip.state)) continue
      if (byId.has(trip.id)) continue
      byId.set(trip.id, portalShipmentFromTrip(trip, `/portal/trips/${trip.id}`))
    }
    return [...byId.values()].sort((a, b) => b.ref - a.ref)
  }, [enabled, clientId, email, remoteTrips, localTrips])

  const pending = useMemo(() => {
    if (!enabled || !clientId) return [] as PortalDesktopPendingIn[]
    const mine = requests.filter((r) => {
      if (r.source !== 'portal') return false
      if (r.client_id === clientId) return true
      if (email && r.email?.trim().toLowerCase() === email.toLowerCase()) {
        return true
      }
      return false
    })
    return buildPortalOpenRequestCards(mine).map((r) => ({
      id: r.id,
      ref: r.ref,
      lane: r.lane,
      statusLabel: r.statusLabel,
      summary: r.summary,
      href: r.href,
      at: r.created_at ?? null,
      hardQuote: r.hardQuote,
    }))
  }, [enabled, clientId, email, requests])

  return { shipments, pending }
}

function PortalClientTrackShell({
  trip,
  trackHref,
  tokenEmail,
}: {
  trip: TripStoreRow
  trackHref: string
  tokenEmail?: string | null
}) {
  const navigate = useNavigate()
  const isDesktop = usePortalDesktopMedia()
  const nowIso = useClock()
  const { session, signedIn, setSession } = usePortalSession()
  useSyncExternalStore(subscribeClients, listClients, listClients)
  const companyView =
    Boolean(signedIn && session?.clientId) &&
    (sameClientId(trip.client_id, session?.clientId) || !trip.client_id)
  const company = useCompanyPortalData(
    companyView,
    session?.clientId ?? null,
    session?.email ?? null,
  )

  const input = tripToTrackingInput(trip)
  const adsb = useAdsbForTail(input.tail, {
    enabled: adsbPollEnabledForState(trip.state),
    originIcao: input.eta_chain.find((l) => l.type === 'air_leg')?.from.icao,
    destIcao: input.eta_chain.find((l) => l.type === 'air_leg')?.to.icao,
  })

  useEffect(() => {
    if (!trip.id || !adsb) return
    // A flight-plan provider flags its own actual times. The free feed never
    // does: its facts are matched to this trip's airports inside the apply step.
    if (
      adsb.takeoffIsActual !== true &&
      adsb.landingIsActual !== true &&
      !adsb.feed
    ) {
      return
    }
    void import('@/lib/applyAdsbActuals').then((m) => {
      m.applyAdsbActualsToTrip(trip.id, adsb, { nowIso })
    })
  }, [
    trip.id,
    adsb?.tail,
    adsb?.lastTakeoffAt,
    adsb?.lastLandingAt,
    adsb?.takeoffIsActual,
    adsb?.landingIsActual,
    adsb?.feed?.takeoffAt,
    adsb?.feed?.landingAt,
    nowIso,
  ])

  const shipments = useMemo(() => {
    const tracked = portalShipmentFromTrip(trip, trackHref)
    if (!companyView) return [tracked]
    const byId = new Map(company.shipments.map((s) => [s.id, s]))
    byId.set(tracked.id, tracked)
    return [...byId.values()].sort((a, b) => b.ref - a.ref)
  }, [trip, trackHref, companyView, company.shipments])

  const client = companyView
    ? getPortalClient() ??
      (session?.clientId ? getClient(session.clientId) : undefined)
    : trip.client_id
      ? getClient(trip.client_id)
      : undefined

  const email =
    (companyView ? session?.email : null) ||
    tokenEmail?.trim() ||
    session?.email ||
    'Tracking link'

  function leavePortal() {
    if (companyView) {
      void endPortalSession().then(() => {
        setSession(null)
        clearPortalClient()
        navigate('/portal')
      })
      return
    }
    navigate('/portal')
  }

  const shared = {
    email,
    client,
    shipments,
    pending: companyView ? company.pending : [],
    onSignOut: leavePortal,
    initialTripId: trip.id,
    liveAdsb: adsb,
    liveAdsbTripId: trip.id,
    sessionActionLabel: companyView ? 'Sign out' : 'Portal home',
    companyLabel: trip.client_name ?? null,
  }

  if (isDesktop) return <PortalDesktopApp {...shared} />
  return <PortalPhoneApp {...shared} />
}

/** Magic-link tracker `/portal/track/:token` — same client portal, trip selected. */
export default function PortalTrackPage() {
  useSyncExternalStore(subscribeTrips, listTripsStable, listTripsStable)
  const nowIso = useClock()
  const { token } = useParams()
  const { signedIn, loading: authLoading } = usePortalSession()
  const [tripId, setTripId] = useState<string | null>(() =>
    token ? (getPortalTrackRow(token)?.tripId ?? null) : null,
  )
  const [resolving, setResolving] = useState(Boolean(token && !tripId))
  const [remoteTrip, setRemoteTrip] = useState<TripStoreRow | null>(null)
  const [etaReadyTick, setEtaReadyTick] = useState(0)
  useFreshTracking(tripId, token)

  useEffect(() => {
    if (!token) return
    let cancelled = false
    setResolving(true)
    void (async () => {
      const id = await resolvePortalTrackTripId(token)
      if (cancelled) return
      if (id) markTripViewOnly(id)
      setTripId(id)
      if (id) {
        const session = await getPortalAuthSession()
        if (!session?.clientId) {
          rememberPortalGuestTrack({ token, tripId: id })
        }
      }
      if (id && canPersist()) {
        const ready = await ensurePortalTripTrackingReady({
          tripId: id,
          token,
        })
        if (cancelled) return
        if (ready) {
          setRemoteTrip(ready)
          setEtaReadyTick((n) => n + 1)
        }
      } else if (id) {
        const local = getTrip(id)
        if (local) setRemoteTrip(local)
      }
      setResolving(false)
    })()
    return () => {
      cancelled = true
    }
  }, [token, signedIn])

  const trip = useMemo(() => {
    if (tripId) {
      const local = getTrip(tripId)
      if (local) return local
    }
    return remoteTrip
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tripId, remoteTrip, nowIso, etaReadyTick])

  if (resolving || authLoading) return <PortalLoading />

  if (!tripId || (!trip && !remoteTrip)) {
    return (
      <PortalTrackStatus
        title="Tracking link expired"
        body="This link isn't recognized. Ask dispatch for a fresh link, or request a new trip — no account needed."
      />
    )
  }

  if (!trip) {
    return (
      <PortalTrackStatus
        title="Trip not found"
        body="This tracking link couldn't load the trip. Request another move or ask the desk for a fresh link."
      />
    )
  }

  return (
    <PortalClientTrackShell
      trip={trip}
      trackHref={`/portal/track/${token}`}
      tokenEmail={token ? getPortalTrackRow(token)?.email : null}
    />
  )
}

/** Session tracker `/portal/trips/:id` — same client portal for signed-in clients. */
export function PortalTripTrackPage() {
  useSyncExternalStore(subscribeTrips, listTripsStable, listTripsStable)
  const nowIso = useClock()
  const { id } = useParams()
  const { signedIn, loading: authLoading, setSession } = usePortalSession()
  const [remoteTrip, setRemoteTrip] = useState<TripStoreRow | null>(null)
  const [loading, setLoading] = useState(false)
  const [etaReadyTick, setEtaReadyTick] = useState(0)
  const guest = readPortalGuestTrack()
  useFreshTracking(signedIn ? id : null, null)

  useEffect(() => {
    if (!id || !signedIn) return
    let cancelled = false
    markTripViewOnly(id)
    setLoading(true)
    void (async () => {
      const ready = await ensurePortalTripTrackingReady({ tripId: id })
      if (cancelled) return
      if (ready) {
        setRemoteTrip(ready)
        setEtaReadyTick((n) => n + 1)
      }
      setLoading(false)
    })()
    return () => {
      cancelled = true
    }
  }, [id, signedIn])

  const trip = useMemo(() => {
    return (id ? getTrip(id) : null) ?? remoteTrip
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, remoteTrip, nowIso, etaReadyTick])

  if (authLoading || (signedIn && loading)) return <PortalLoading />

  if (!signedIn && id && guest?.tripId === id && guest.token) {
    return <Navigate to={`/portal/track/${guest.token}`} replace />
  }

  if (!signedIn) {
    const nextHref = id ? `/portal/trips/${id}` : '/portal'
    return (
      <div
        className="ofa-glass"
        style={{
          minHeight: '100vh',
          background: '#08080A',
          color: '#F4F2EC',
          padding: 24,
        }}
      >
        <div style={{ maxWidth: 520, margin: '40px auto' }}>
          <h1 style={{ fontSize: 24, fontWeight: 600 }}>Open live tracking</h1>
          <p
            style={{
              marginTop: 8,
              fontSize: 14,
              color: '#8E8E93',
              lineHeight: 1.5,
            }}
          >
            Use the tracking link from your email, or sign in with a verified
            desk email. You can always request another trip without an account.
          </p>
          <div style={{ marginTop: 24 }}>
            <PortalOneClickLogin
              onSignedIn={setSession}
              nextHref={nextHref}
              title="Sign in for this trip"
              hint="Work email on file at the desk — opens your company portal."
            />
          </div>
          <div style={{ marginTop: 16 }}>
            <Link to="/portal" style={{ color: '#E3B341', fontSize: 14 }}>
              Portal home
            </Link>
          </div>
        </div>
      </div>
    )
  }

  if (!trip) {
    return (
      <PortalTrackStatus
        title="Trip not found"
        body="Open a trip from your shipments list, or use the tracking link from email."
      />
    )
  }

  return (
    <PortalClientTrackShell
      trip={trip}
      trackHref={`/portal/trips/${trip.id}`}
    />
  )
}
