/**
 * Wrap anything that needs a *real* staff session.
 *
 *   <RequireStaffSignIn section="financials">
 *     <LedgerPage />
 *   </RequireStaffSignIn>
 *
 * The rest of the app runs on the staff member chosen on this device, which
 * the database cannot check. Data that is locked to signed-in staff (the
 * finance ledger) is only readable once the person has proved who they are
 * with a texted code — until then this shows the sign-in screen in place of
 * the children, and shows the children the moment the code is accepted.
 *
 * With Supabase not configured (local dev, mock mode) there is nothing to
 * prove and nothing to protect, so the children are shown straight away.
 *
 * `section` adds the same check the database makes in staff_can(section):
 * a signed-in person without that section sees a plain "no access" note.
 * This is a courtesy for the screen — the database is what enforces it.
 */

import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { hasSection, type StaffSectionId } from '@/domain/staffAccess'
import { useStaffAuth } from '@/lib/staffAuth'
import { StaffSignIn, StaffSignInChecking } from '@/pages/StaffSignInPage'
import '@/styles/staff-signin.css'

type Props = {
  children: ReactNode
  /** Also require this section, as staff_can(section) does in the database. */
  section?: StaffSectionId
  /** One line on the sign-in screen saying why a code is needed here. */
  why?: string
}

export function RequireStaffSignIn({ children, section, why }: Props) {
  const auth = useStaffAuth()

  if (auth.state === 'off') return children
  if (auth.state === 'signed_in') {
    if (section && !hasSection(auth.staff, section)) {
      return (
        <div className="ofa-glass ssi ssi--embedded" data-theme="dispatcher">
          <main className="ssi-col">
            <section className="g-panel g-panel--dense ssi-card">
              <h2>You don’t have access to this</h2>
              <p className="ssi-note">
                You’re signed in as <b>{auth.staff?.name}</b>, but this part of the app isn’t
                switched on for you. Ask the owner to add it under Staff access.
              </p>
              <Link className="g-btn" to="/dispatch">
                Back to Dispatch
              </Link>
            </section>
          </main>
        </div>
      )
    }
    return children
  }
  if (!auth.ready) return <StaffSignInChecking embedded />
  return <StaffSignIn embedded why={why} />
}

export default RequireStaffSignIn
