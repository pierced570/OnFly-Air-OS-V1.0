import { Suspense, lazy, useEffect } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { DispatchShell } from '@/components/DispatchShell'
import { StaffGate, StaffSectionGuard } from '@/components/StaffGate'
import { legacyIntakeRedirect } from '@/domain/newJob'

const NetworkHubPage = lazy(() => import('@/pages/NetworkHubPage'))
const AircraftGuidePage = lazy(() => import('@/pages/AircraftGuidePage'))
const AirportPage = lazy(() => import('@/pages/AirportPage'))
const TripPage = lazy(() => import('@/pages/TripPage'))
const AdminPage = lazy(() => import('@/pages/AdminPage'))
const StaffAccessPage = lazy(() => import('@/pages/StaffAccessPage'))
const ThisPhonePage = lazy(() => import('@/pages/ThisPhonePage'))
const VaultKeysPage = lazy(() => import('@/pages/VaultKeysPage'))
const OfferPublicPage = lazy(() => import('@/pages/OfferPublicPage'))
const AcceptPage = lazy(() => import('@/pages/AcceptPage'))
const OneTapPage = lazy(() => import('@/pages/OneTapPage'))
const PortalHomePage = lazy(() => import('@/pages/portal/PortalHomePage'))
const PortalLoginPage = lazy(() => import('@/pages/portal/PortalLoginPage'))
const PortalCompanyPage = lazy(() => import('@/pages/portal/PortalCompanyPage'))
const PortalRequestPage = lazy(() => import('@/pages/portal/PortalRequestPage'))
const PortalFastQuotePage = lazy(
  () => import('@/pages/portal/PortalFastQuotePage'),
)
const PortalHistoryPage = lazy(() => import('@/pages/portal/PortalHistoryPage'))
const PortalAccountPage = lazy(() => import('@/pages/portal/PortalAccountPage'))
const PortalTrackPage = lazy(() => import('@/pages/portal/PortalTrackPage'))
const PortalTripTrackPage = lazy(() =>
  import('@/pages/portal/PortalTrackPage').then((m) => ({
    default: m.PortalTripTrackPage,
  })),
)
const LedgerPage = lazy(() => import('@/pages/ledger/LedgerPage'))
const AllTimeInfoPage = lazy(() => import('@/pages/AllTimeInfoPage'))
const ReferralsPage = lazy(() => import('@/pages/ReferralsPage'))
const ClientsPage = lazy(() => import('@/pages/ClientsPage'))
const LeadsPage = lazy(() => import('@/pages/LeadsPage'))
const ManifestPage = lazy(() => import('@/pages/ManifestPage'))
const OnboardPage = lazy(() => import('@/pages/OnboardPage'))
const ClientOnboardPage = lazy(() => import('@/pages/ClientOnboardPage'))
const VendorPacketPage = lazy(() => import('@/pages/VendorPacketPage'))
const GroundJoinPage = lazy(() => import('@/pages/GroundJoinPage'))
// Operator app: trip offer at a set rate, operator home, dispatcher's ask page.
const RateAskAnswerPage = lazy(() => import('@/pages/operator/RateAskAnswerPage'))
const OperatorHomePage = lazy(() => import('@/pages/operator/OperatorHomePage'))
const RateAskDeskPage = lazy(() => import('@/pages/operator/RateAskDeskPage'))
const DispatchCenterPage = lazy(() => import('@/pages/DispatchCenterPage'))
const OperatorPacketPage = lazy(() => import('@/pages/OperatorPacketPage'))
const StaffLoginPage = lazy(() => import('@/pages/StaffLoginPage'))
const StaffSignInPage = lazy(() => import('@/pages/StaffSignInPage'))
const StaffSignInPreview = lazy(() =>
  import('@/pages/StaffSignInPage').then((m) => ({
    default: m.StaffSignInPreview,
  })),
)
// Named apart from the component itself so a later static import of
// RequireStaffSignIn in this file does not clash with it.
const StaffGateDemo = lazy(() => import('@/components/RequireStaffSignIn'))
const MapBackdropDemoPage = lazy(
  () => import('@/pages/dev/MapBackdropDemoPage'),
)

function Fallback() {
  return (
    <div className="flex h-full min-h-screen items-center justify-center bg-ink text-muted">
      Loading…
    </div>
  )
}

function isPublic(pathname: string) {
  return (
    pathname === '/' ||
    pathname === '/login' ||
    pathname === '/staff/sign-in' ||
    pathname === '/quote' ||
    pathname === '/book' ||
    pathname.startsWith('/offer/') ||
    pathname.startsWith('/accept/') ||
    pathname.startsWith('/t/') ||
    pathname.startsWith('/ask/') ||
    pathname.startsWith('/op/') ||
    pathname.startsWith('/portal') ||
    pathname === '/portal/login' ||
    pathname === '/portal/auth' ||
    pathname === '/client' ||
    pathname.startsWith('/client/') ||
    pathname === '/onboard' ||
    pathname.startsWith('/onboard/') ||
    pathname.startsWith('/join/') ||
    pathname === '/vendor' ||
    pathname.startsWith('/vendor/') ||
    pathname === '/ground/join' ||
    (import.meta.env.DEV && pathname.startsWith('/dev/'))
  )
}

/** Cream client surfaces — keep <html> theme in sync so tokens aren't dark. */
function isClientThemePath(pathname: string) {
  return (
    pathname === '/' ||
    pathname.startsWith('/portal') ||
    pathname === '/quote' ||
    pathname === '/book' ||
    pathname === '/client' ||
    pathname.startsWith('/client/') ||
    pathname.startsWith('/accept/') ||
    pathname.startsWith('/join/') ||
    pathname === '/vendor' ||
    pathname.startsWith('/vendor/') ||
    pathname.startsWith('/dev/')
  )
}

/**
 * Retired intake screens (old trip form, estimate preview, scratchpad, parse
 * desk, per-trip offers page). Each lands on the New job form or the Dispatch
 * drawer that replaced it, so old links and bookmarks never dead-end.
 */
function LegacyIntake() {
  const loc = useLocation()
  return (
    <Navigate
      to={legacyIntakeRedirect(loc.pathname, loc.search) ?? '/dispatch'}
      replace
    />
  )
}

export function App() {
  const loc = useLocation()
  const publicRoute = isPublic(loc.pathname)

  useEffect(() => {
    document.documentElement.dataset.theme = isClientThemePath(loc.pathname)
      ? 'client'
      : 'dispatcher'
  }, [loc.pathname])

  const routes = (
    <Suspense fallback={<Fallback />}>
      <Routes>
        {/* ofaops.onflyair.com — client portal is the public home */}
        <Route path="/" element={<PortalHomePage />} />
        <Route path="/scratch" element={<LegacyIntake />} />
        <Route path="/login" element={<StaffLoginPage />} />
        {/* Real staff sign-in: a texted code proves who is at the desk */}
        <Route path="/staff/sign-in" element={<StaffSignInPage />} />
        <Route path="/dispatch" element={<DispatchCenterPage />} />
        <Route path="/desk" element={<LegacyIntake />} />
        {/* Legacy Board → Dispatch center */}
        <Route path="/board" element={<Navigate to="/dispatch" replace />} />
        {/* Trip contacts lives inside Dispatch — old /chat links land there. */}
        <Route
          path="/chat"
          element={<Navigate to="/dispatch?tool=chat" replace />}
        />
        <Route
          path="/chat/:tripId"
          element={<Navigate to="/dispatch?tool=chat" replace />}
        />
        <Route path="/trips/new" element={<LegacyIntake />} />
        <Route
          path="/quick-dispatch"
          element={<Navigate to="/dispatch?tool=quick" replace />}
        />
        <Route path="/financials" element={<LedgerPage />} />
        {/* The old second sheet is gone: one sheet, at /financials. */}
        <Route path="/financials/sheet" element={<Navigate to="/financials" replace />} />
        <Route path="/all-time" element={<AllTimeInfoPage />} />
        <Route path="/referrals" element={<ReferralsPage />} />
        <Route path="/clients" element={<ClientsPage />} />
        <Route path="/leads" element={<LeadsPage />} />
        <Route
          path="/fbos"
          element={<Navigate to="/network?tab=fbos" replace />}
        />
        <Route path="/intake" element={<Navigate to="/dispatch" replace />} />
        <Route path="/intake/:id" element={<Navigate to="/dispatch" replace />} />
        <Route path="/trips/:id/offers" element={<LegacyIntake />} />
        <Route path="/trips/:id/manifest" element={<ManifestPage />} />
        <Route path="/trips/:id/ask" element={<RateAskDeskPage />} />
        <Route path="/trips/:id" element={<TripPage />} />
        <Route path="/quotes/preview" element={<LegacyIntake />} />
        <Route path="/network" element={<NetworkHubPage />} />
        <Route path="/aircraft" element={<AircraftGuidePage />} />
        <Route path="/airports/:code" element={<AirportPage />} />
        <Route
          path="/radar"
          element={<Navigate to="/network?tab=finder&view=map" replace />}
        />
        <Route
          path="/briefing"
          element={<Navigate to="/dispatch" replace />}
        />
        <Route path="/admin" element={<AdminPage />} />
        <Route path="/admin/tasks" element={<Navigate to="/admin" replace />} />
        <Route path="/admin/staff" element={<StaffAccessPage />} />
        <Route path="/this-phone" element={<ThisPhonePage />} />
        <Route
          path="/admin/portal-access"
          element={<Navigate to="/clients?tab=portal" replace />}
        />
        <Route path="/admin/keys" element={<VaultKeysPage />} />
        <Route path="/offer/:token" element={<OfferPublicPage />} />
        <Route path="/accept/:token" element={<AcceptPage />} />
        <Route path="/t/:legToken" element={<OneTapPage />} />
        <Route path="/ask/:token" element={<RateAskAnswerPage />} />
        <Route path="/op/:token" element={<OperatorHomePage />} />
        {/* Short guest URLs — fast rough estimate vs traditional book form */}
        <Route path="/quote" element={<PortalFastQuotePage />} />
        <Route
          path="/book"
          element={<Navigate to="/portal/request?mode=book" replace />}
        />
        <Route path="/portal" element={<PortalHomePage />} />
        <Route path="/portal/login" element={<PortalLoginPage />} />
        {/* Legacy magic-link bookmarks → instant work-email login */}
        <Route
          path="/portal/auth"
          element={<Navigate to="/portal/login" replace />}
        />
        <Route path="/portal/c/:slug" element={<PortalCompanyPage />} />
        <Route path="/portal/request" element={<PortalRequestPage />} />
        <Route path="/portal/history" element={<PortalHistoryPage />} />
        <Route path="/portal/account" element={<PortalAccountPage />} />
        {/* Legacy bookmarks → history hub */}
        <Route
          path="/portal/documents"
          element={<Navigate to="/portal/history" replace />}
        />
        <Route
          path="/portal/support"
          element={<Navigate to="/portal/account" replace />}
        />
        <Route path="/portal/track/:token" element={<PortalTrackPage />} />
        <Route path="/portal/trips/:id" element={<PortalTripTrackPage />} />
        {/* Public client page — send this link; not part of the portal */}
        <Route path="/client" element={<ClientOnboardPage />} />
        <Route path="/client/onboard" element={<Navigate to="/client" replace />} />
        {/* Legacy portal onboard URL */}
        <Route path="/portal/onboard" element={<Navigate to="/client" replace />} />
        <Route path="/onboard" element={<OnboardPage />} />
        <Route path="/join/:token" element={<OperatorPacketPage />} />
        <Route path="/vendor" element={<VendorPacketPage />} />
        {/* Public ground carrier sign-up — text this link to a courier */}
        <Route path="/ground/join" element={<GroundJoinPage />} />
        {/* Isolated glass redesign previews (docs 02+) — local dev only */}
        {import.meta.env.DEV ? (
          <Route path="/dev/map-backdrop" element={<MapBackdropDemoPage />} />
        ) : null}
        {/* Staff sign-in screens on a made-up roster, and the gate that
            finance sits behind — local dev only */}
        {import.meta.env.DEV ? (
          <Route path="/dev/staff-sign-in" element={<StaffSignInPreview />} />
        ) : null}
        {import.meta.env.DEV ? (
          <Route
            path="/dev/staff-gate"
            element={
              <StaffGateDemo section="financials">
                <p data-testid="staff-gate-inside" className="p-6 text-sm">
                  This is what sits behind the staff sign-in gate.
                </p>
              </StaffGateDemo>
            }
          />
        ) : null}
        {/* Unknown staff URL → back to the desk, never the client portal. */}
        <Route path="*" element={<Navigate to="/dispatch" replace />} />
      </Routes>
    </Suspense>
  )

  if (publicRoute) return routes
  return (
    <StaffGate>
      <DispatchShell>
        <StaffSectionGuard>{routes}</StaffSectionGuard>
      </DispatchShell>
    </StaffGate>
  )
}
