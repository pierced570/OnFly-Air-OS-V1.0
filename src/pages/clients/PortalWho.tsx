/**
 * Client page: who may sign in to this client's portal.
 *
 * Contacts on the client always can. The choice is whether everyone else at
 * the company can too, which is wrong when the email domain is wider than the
 * company (a parent airline, an outside billing firm).
 */

import { useState } from 'react'
import {
  effectivePortalDomains,
  formatPortalDomainList,
  parsePortalDomainList,
} from '@/domain/portalDomains'
import type { ClientProfile } from '@/lib/clientStore'

type Profile = NonNullable<ClientProfile['profile']>

const row = 'flex min-h-11 cursor-pointer items-center gap-3 text-sm text-cream'

export function PortalWho({
  client,
  patchProfile,
  inputClass,
}: {
  client: ClientProfile
  patchProfile: (p: Partial<Profile>) => void
  inputClass: string
}) {
  const profile = client.profile ?? {}
  const peopleOnly = profile.portal_people_only === true
  const domains = effectivePortalDomains({
    ...client,
    profile: { ...profile, portal_people_only: false },
  })
  const typed = formatPortalDomainList(domains)
  // Typed text is kept as typed and read when they leave the box: half a
  // domain is not a domain yet.
  const [draft, setDraft] = useState<string | null>(null)

  function commit() {
    if (draft === null) return
    const next = parsePortalDomainList(draft)
    if (next.length) patchProfile({ allowed_email_domains: next })
    setDraft(null)
  }

  return (
    <fieldset className="space-y-1" data-testid="portal-who">
      <legend className="text-xs text-muted">Who can sign in to the client portal</legend>
      <label className={row}>
        <input
          type="radio"
          name={`portal-who-${client.id}`}
          className="h-4 w-4 accent-gold"
          checked={peopleOnly}
          onChange={() => patchProfile({ portal_people_only: true })}
        />
        Only the contacts listed here
      </label>
      <label className={row}>
        <input
          type="radio"
          name={`portal-who-${client.id}`}
          className="h-4 w-4 accent-gold"
          checked={!peopleOnly}
          onChange={() => patchProfile({ portal_people_only: undefined })}
        />
        Anyone with a company email
      </label>
      {peopleOnly ? null : (
        <div className="pl-7">
          <input
            aria-label="Company email domains"
            className={`${inputClass} avionic`}
            value={draft ?? typed}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit()
            }}
            placeholder="company.com"
            data-testid="portal-who-domains"
          />
          <p className="mt-1 text-xs text-muted">
            {domains.length
              ? `Everyone at ${domains.map((d) => `@${d}`).join(' and ')} can see this client’s trips, and so can the contacts listed.`
              : 'No company domain on file, so only the contacts listed can sign in.'}
          </p>
        </div>
      )}
    </fieldset>
  )
}
