/**
 * Company-designated portal gate — /portal/c/:slug
 * Same glass client portal stack as /portal, scoped to the company.
 * Guests book/quote without account; returning clients sign in with an emailed code.
 */

import { Navigate, useParams, useSearchParams } from 'react-router-dom'
import { PortalAtmosphere } from '@/components/PortalGlass'
import { PortalLanding } from '@/components/PortalLanding'
import { effectivePortalDomains } from '@/domain/portalDomains'
import { usePortalSession } from '@/hooks/usePortalSession'
import {
  getClientByPortalSlug,
  safePortalNextPath,
} from '@/lib/portalShareLinks'

export default function PortalCompanyPage() {
  const { slug = '' } = useParams()
  const [params] = useSearchParams()
  const { signedIn, loading, setSession } = usePortalSession()
  const nextHref = safePortalNextPath(params.get('next'))
  // The name shows only where the desk's list is in this browser. A client's
  // own device does not have it; the server checks the company on sign-in.
  const client = getClientByPortalSlug(slug)

  if (loading) {
    return (
      <PortalAtmosphere className="portal-atmosphere--landing flex items-center justify-center">
        <div className="portal-glass-strong rounded-2xl px-5 py-4 text-sm text-muted">
          Checking session…
        </div>
      </PortalAtmosphere>
    )
  }

  if (signedIn) {
    return <Navigate to={nextHref ?? '/'} replace />
  }

  return (
    <PortalLanding
      onSignedIn={setSession}
      companyName={client?.name}
      companyDomains={client ? effectivePortalDomains(client) : null}
      companySlug={slug}
      nextHref={nextHref}
    />
  )
}
