import { Suspense, lazy, useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { accessForPath } from '@/domain/staffAccess'
import { useStaffAuth } from '@/lib/staffAuth'
import {
  getSession,
  logoutStaff,
  refreshStaffFromDb,
  subscribeStaff,
} from '@/lib/staffStore'

const StaffLoginPage = lazy(() => import('@/pages/StaffLoginPage'))

/** Someone must be signed in to see any staff page. */
export function StaffGate({ children }: { children: ReactNode }) {
  const session = useSyncExternalStore(subscribeStaff, getSession, getSession)
  const auth = useStaffAuth()
  const loc = useLocation()

  // A name chosen on this device is not a sign-in: nothing it does would save.
  const halfIn = session && auth.ready && auth.state === 'signed_out'
  if (halfIn && loc.pathname !== '/login') {
    return <Navigate to={`/staff/sign-in?next=${encodeURIComponent(`${loc.pathname}${loc.search}`)}`} replace />
  }

  if (!session) {
    // Preserve destination so Login & parse / deep links return correctly
    if (loc.pathname === '/login') {
      return (
        <Suspense
          fallback={
            <div className="flex min-h-screen items-center justify-center bg-ink text-muted">
              Loading…
            </div>
          }
        >
          <StaffLoginPage />
        </Suspense>
      )
    }
    const next = `${loc.pathname}${loc.search}`
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />
  }

  return children
}

/** How often an open tab asks the cloud for the latest staff access. */
const ROSTER_REFRESH_MS = 60_000
let lastRosterRefresh = 0

/**
 * Pick up access the owner changed from another device without a reload:
 * ask again when the tab is looked at, and once a minute while it is open.
 */
function useRosterRefresh() {
  useEffect(() => {
    let stopped = false
    function refresh() {
      if (stopped || document.visibilityState === 'hidden') return
      const now = Date.now()
      if (now - lastRosterRefresh < ROSTER_REFRESH_MS / 2) return
      lastRosterRefresh = now
      void import('@/lib/supabase').then((m) => {
        // No cloud here: the copy in this browser is all there is.
        if (!stopped && m.isSupabaseConfigured) void refreshStaffFromDb()
      })
    }
    const timer = window.setInterval(refresh, ROSTER_REFRESH_MS)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      stopped = true
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
}

/**
 * Sits inside the staff menu. A page whose section is switched off for this
 * person is replaced by a plain note that names the section and offers a way
 * back; the menu stays on screen. It follows the session live, so an edit on
 * Staff access takes effect without a reload.
 */
export function StaffSectionGuard({ children }: { children: ReactNode }) {
  const session = useSyncExternalStore(subscribeStaff, getSession, getSession)
  const loc = useLocation()
  useRosterRefresh()

  const access = accessForPath(session, loc.pathname)
  if (access.allowed) return children

  return (
    <div
      className="mx-auto flex w-full min-w-0 max-w-xl flex-col gap-4 p-4 sm:p-6 lg:p-10"
      data-testid="staff-no-access"
    >
      <div className="rounded-lg border border-border bg-surface p-5 sm:p-6">
        <h1 className="text-xl font-semibold text-cream">
          You do not have access to {access.label}
        </h1>
        <p className="mt-2 text-sm text-muted">
          {session?.name ? `You are signed in as ${session.name}. ` : ''}
          {access.label} is switched off for you. Ask the owner to turn it on
          under Staff access.
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          {access.back ? (
            <Link
              to={access.back.path}
              className="inline-flex min-h-11 items-center rounded-md bg-gold px-4 text-base font-medium text-ink hover:bg-gold-lt"
              data-testid="staff-no-access-back"
            >
              Back to {access.back.label}
            </Link>
          ) : (
            <p className="w-full text-sm text-muted">
              No part of the app is switched on for you yet.
            </p>
          )}
          <button
            type="button"
            className="inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm text-cream hover:border-gold/40"
            onClick={() => logoutStaff()}
          >
            Sign out
          </button>
        </div>
      </div>
    </div>
  )
}
