/**
 * Client sign-in at /portal/login.
 *   ?company=slug   only that company (links the desk sends)
 *   ?next=/portal/… where to go afterwards
 *   ?switch=1       signed in and on several companies: pick another
 *   #email=…&code=… the button in the sign-in email; one tap finishes. It
 *                   does not sign in by itself, because mail scanners open
 *                   links before people do.
 */

import { useEffect, useState } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import { PortalLanding } from '@/components/PortalLanding'
import { effectivePortalDomains } from '@/domain/portalDomains'
import { usePortalSession } from '@/hooks/usePortalSession'
import { getClientByPortalSlug, safePortalNextPath } from '@/lib/portalShareLinks'
import { portalCompanies } from '@/lib/portalSignIn'

function fromEmailLink(): { email: string; code: string } | null {
  const hash = new URLSearchParams(window.location.hash.slice(1))
  const email = (hash.get('email') ?? '').trim().toLowerCase()
  const code = (hash.get('code') ?? '').trim()
  return email.includes('@') && /^\d{6}$/.test(code) ? { email, code } : null
}

export default function PortalLoginPage() {
  const { signedIn, loading, setSession } = usePortalSession()
  const [params] = useSearchParams()
  const [link] = useState(fromEmailLink)
  const companySlug = (params.get('company') ?? '').trim() || null
  const nextHref = safePortalNextPath(params.get('next'))
  // Known only where the desk's list is in this browser; the server decides.
  const company = companySlug ? getClientByPortalSlug(companySlug) : null
  const companies = params.get('switch') ? portalCompanies() : []

  useEffect(() => {
    // Keep the code out of the address bar and the browser history.
    if (link) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
  }, [link])

  if (loading) {
    return (
      <div
        className="portal-atmosphere flex min-h-screen items-center justify-center text-sm text-muted"
        data-theme="client"
      >
        <div className="portal-glass-strong rounded-2xl px-5 py-4">Checking session…</div>
      </div>
    )
  }
  const picking = signedIn && companies.length > 1
  if (signedIn && !picking) return <Navigate to={nextHref ?? '/portal'} replace />
  return (
    <PortalLanding
      loginFocus
      onSignedIn={setSession}
      companyName={company?.name}
      companyDomains={company ? effectivePortalDomains(company) : null}
      companySlug={companySlug}
      nextHref={nextHref}
      email={link?.email}
      code={link?.code}
      pickFrom={picking ? companies : undefined}
    />
  )
}
