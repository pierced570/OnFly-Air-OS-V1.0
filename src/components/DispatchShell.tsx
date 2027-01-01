import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import type { StaffSectionId } from '@/domain/staffAccess'
import { BrandLockup } from '@/components/BrandLockup'
import { ThemeToggle } from '@/components/ThemeToggle'
import { IncomingRequests } from '@/components/IncomingRequests'
import { PhoneAlertsAsk } from '@/components/PhoneAlertsAsk'
import { isTeamApp } from '@/lib/teamApp'
import { useStaffAuth } from '@/lib/staffAuth'
import {
  getSession,
  sessionCan,
  subscribeStaff,
} from '@/lib/staffStore'
import { startQbPaidPoller } from '@/lib/qbPaidPoller'

const nav: {
  to: string
  label: string
  section: StaffSectionId
  end?: boolean
}[] = [
  // Day-to-day ops live in Dispatch center (Board / scratchpad / parse / chat /
  // QD / new trip condensed — tools drawer keeps full pages).
  { to: '/dispatch', label: 'Dispatch center', section: 'board', end: true },
  { to: '/financials', label: 'Financials', section: 'financials' },
  { to: '/all-time', label: 'All Time Info', section: 'all_time' },
  { to: '/clients', label: 'Clients', section: 'clients' },
  { to: '/leads', label: 'Leads', section: 'leads' },
  // FBOs + Radar + recommend-by-ICAO + couriers live under Network hub tabs.
  { to: '/network', label: 'Network', section: 'network' },
  // Pictures, door and cabin sizes, and the "will it fit" checker.
  { to: '/aircraft', label: 'Aircraft guide', section: 'network' },
  { to: '/admin', label: 'Admin', section: 'admin' },
  { to: '/admin/staff', label: 'Staff access', section: 'staff_access' },
  { to: '/admin/keys', label: 'Logins & keys', section: 'vault_keys' },
  // Referrals sits at the bottom of the menu.
  { to: '/referrals', label: 'Referrals', section: 'referrals' },
]

function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  useSyncExternalStore(subscribeStaff, getSession, getSession)
  const visible = nav.filter((item) => sessionCan(item.section))
  return (
    <>
      {visible.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end}
          onClick={onNavigate}
          className={({ isActive }) =>
            [
              'rounded-md px-3 py-3 text-sm transition-colors',
              isActive
                ? 'bg-surface-2 text-gold'
                : 'text-muted hover:bg-surface-2 hover:text-cream',
            ].join(' ')
          }
        >
          {item.label}
        </NavLink>
      ))}
    </>
  )
}

export function DispatchShell({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const loc = useLocation()
  const session = useSyncExternalStore(subscribeStaff, getSession, getSession)
  // Real sign-in (a texted code). 'off' in local dev, where the name chosen
  // on this device is all there is.
  const staffAuth = useStaffAuth()

  useEffect(() => {
    setOpen(false)
  }, [loc.pathname])

  // Checkpoint ticker — fires T-minus check-ins into the exception queue
  useEffect(() => {
    let stop: (() => void) | undefined
    void import('@/lib/checkpointStore').then((m) => {
      stop = m.startCheckpointTicker()
    })
    return () => stop?.()
  }, [])

  // Clients are one list for the whole team, once someone is signed in.
  useEffect(() => {
    void import('@/lib/clientShare').then((m) => m.startClientSharing())
    void import('@/lib/requestInbox').then((m) => m.startRequestInbox())
    void import('@/lib/staffPassword').then((m) => m.startCodeDueWatch())
  }, [])

  // QuickBooks: paid→closed poll + invoice retry flush
  useEffect(() => {
    startQbPaidPoller()
  }, [])

  // All Time Info — keep CSV master rows in sync with the trip spine
  useEffect(() => {
    let stop: (() => void) | undefined
    void import('@/lib/allTimeInfoStore').then((m) => {
      stop = m.ensureAllTimeSync()
    })
    return () => stop?.()
  }, [])

  // Presence heartbeat — keeps this dispatcher on the Board "Logged in" list
  useEffect(() => {
    if (!session) return
    let cancelled = false
    const beat = () => {
      if (cancelled || !session) return
      void import('@/lib/presenceStore').then((m) => {
        m.touchPresence({
          staff_id: session.id,
          name: session.name,
          phone: session.phone,
        })
        m.prunePresence()
      })
    }
    beat()
    const id = window.setInterval(beat, 30_000)
    return () => {
      cancelled = true
      window.clearInterval(id)
    }
  }, [session])

  useEffect(() => {
    if (!open) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [open])

  return (
    <div
      className="flex h-full min-h-screen flex-col bg-ink text-cream md:flex-row"
      data-theme="dispatcher"
    >
      <header className="sticky top-0 z-40 flex items-center gap-3 border-b border-border bg-surface px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))] md:hidden">
        <button
          type="button"
          aria-label={open ? 'Close menu' : 'Open menu'}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-border text-cream"
        >
          <span className="sr-only">Menu</span>
          <span aria-hidden className="flex flex-col gap-1.5">
            <span
              className={[
                'block h-0.5 w-5 bg-cream transition-transform',
                open ? 'translate-y-2 rotate-45' : '',
              ].join(' ')}
            />
            <span
              className={[
                'block h-0.5 w-5 bg-cream transition-opacity',
                open ? 'opacity-0' : '',
              ].join(' ')}
            />
            <span
              className={[
                'block h-0.5 w-5 bg-cream transition-transform',
                open ? '-translate-y-2 -rotate-45' : '',
              ].join(' ')}
            />
          </span>
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <BrandLockup variant="mark" className="!h-8 !w-8" />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-cream">
                {session?.name ?? 'Dispatch OS'}
              </div>
            </div>
          </div>
        </div>
        <ThemeToggle compact />
        <Link
          to="/portal"
          className="flex h-11 shrink-0 items-center rounded-md px-3 text-sm text-gold"
        >
          Portal
        </Link>
      </header>

      {open && (
        <button
          type="button"
          aria-label="Close menu"
          className="fixed inset-0 z-40 bg-ink/70 md:hidden"
          onClick={() => setOpen(false)}
        />
      )}

      <aside
        className={[
          'fixed inset-y-0 left-0 z-50 flex w-[min(18rem,88vw)] flex-col border-r border-border bg-surface transition-transform duration-200 md:static md:z-0 md:w-56 md:translate-x-0 md:shrink-0',
          'pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]',
          open ? 'translate-x-0' : '-translate-x-full md:translate-x-0',
        ].join(' ')}
      >
        <div className="hidden border-b border-border px-5 py-5 md:block">
          <div className="flex items-center gap-3">
            <BrandLockup variant="mark" className="!h-11 !w-11" />
            <div className="min-w-0">
              <div className="text-lg font-semibold text-cream">Dispatch OS</div>
              {session && (
                <p className="mt-1 truncate text-xs text-muted">{session.name}</p>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center justify-between border-b border-border px-4 py-3 md:hidden">
          <div className="text-sm font-semibold text-cream">Menu</div>
          <button
            type="button"
            className="flex h-11 items-center rounded-md px-3 text-sm text-muted"
            onClick={() => setOpen(false)}
          >
            Close
          </button>
        </div>
        <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain p-3">
          <NavLinks onNavigate={() => setOpen(false)} />
        </nav>
        <div className="safe-bottom space-y-1 border-t border-border px-3 pt-3">
          <ThemeToggle />
          {isTeamApp ? (
            <Link
              to="/this-phone"
              onClick={() => setOpen(false)}
              className="flex min-h-11 items-center rounded-md px-3 text-sm text-gold hover:bg-surface-2"
            >
              This phone: alerts and Face ID
            </Link>
          ) : null}
          <Link
            to="/portal"
            onClick={() => setOpen(false)}
            className="flex min-h-11 items-center rounded-md px-3 text-sm text-gold hover:bg-surface-2"
          >
            Client portal →
          </Link>
          {session && staffAuth.state === 'signed_out' && staffAuth.ready ? (
            <Link
              to={`/staff/sign-in?next=${encodeURIComponent(`${loc.pathname}${loc.search}`)}`}
              onClick={() => setOpen(false)}
              data-testid="staff-verify-link"
              className="flex min-h-11 items-center rounded-md px-3 text-sm text-gold hover:bg-surface-2"
            >
              Sign in with a code →
            </Link>
          ) : null}
          <div className="flex min-h-11 items-center gap-1 rounded-md pl-3 text-sm text-muted">
            <span className="min-w-0 flex-1 leading-tight" data-testid="staff-signed-in-as">
              <span className="block text-[11px]">
                {staffAuth.state === 'signed_out' ? 'On this device as' : 'Signed in as'}
              </span>
              <span className="block truncate text-cream">{session?.name ?? 'nobody'}</span>
            </span>
            <button
              type="button"
              onClick={() => void staffAuth.signOut()}
              data-testid="staff-sign-out"
              className="flex min-h-11 shrink-0 items-center rounded-md px-3 hover:bg-surface-2 hover:text-cream"
            >
              Sign out
            </button>
          </div>
        </div>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Financials shows the sign-in itself, so it needs no reminder. */}
        {session && staffAuth.state === 'signed_out' && staffAuth.ready && loc.pathname !== '/financials' ? (
          <div
            className="flex shrink-0 items-center justify-between gap-x-4 border-b border-gold/40 bg-gold/10 px-4 text-sm text-cream sm:px-6"
            data-testid="not-signed-in-bar"
          >
            <p className="min-w-0 flex-1 py-2">
              You are not fully signed in, so some of your work will not save or reach the team.
            </p>
            <Link
              to={`/staff/sign-in?next=${encodeURIComponent(`${loc.pathname}${loc.search}`)}`}
              className="flex min-h-11 shrink-0 items-center font-semibold text-gold underline underline-offset-2"
            >
              Sign in
            </Link>
          </div>
        ) : null}
        <PhoneAlertsAsk />
        <IncomingRequests />
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto overscroll-contain">
          {children}
        </main>
      </div>
    </div>
  )
}
