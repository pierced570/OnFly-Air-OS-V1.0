/**
 * Who is adding the app to their phone's Home Screen, judged from the page
 * they are on. One web app serves three audiences, and the Home Screen icon
 * has to open the right place for each:
 *
 *  - client: the portal (book, track, invoices)
 *  - staff:  Dispatch
 *  - link:   an operator, driver or carrier who arrived on a personal link.
 *            Their icon must reopen that exact link, so no manifest is
 *            offered (a manifest's start page would replace the link).
 *
 * Pure: no window, no document.
 */

export type InstallAudience = 'client' | 'staff' | 'link'

/** First path segment of pages reached by a personal or one-off link. */
const LINK_SEGMENTS = new Set(['op', 'ask', 'offer', 't', 'vendor', 'join', 'onboard', 'ground'])

/** First path segment of client-facing pages. '' is the portal home at "/". */
const CLIENT_SEGMENTS = new Set(['', 'portal', 'client', 'quote', 'accept'])

export function installAudienceForPath(pathname: string): InstallAudience {
  const first = (pathname.split('/')[1] ?? '').toLowerCase()
  if (LINK_SEGMENTS.has(first)) return 'link'
  if (CLIENT_SEGMENTS.has(first)) return 'client'
  return 'staff'
}

export type InstallProfile = {
  /** Manifest to offer, or null to let the icon open the current link. */
  manifest: string | null
  /** Name under the Home Screen icon. */
  title: string
}

export const INSTALL_PROFILES: Record<InstallAudience, InstallProfile> = {
  client: { manifest: '/portal.webmanifest', title: 'OnFly' },
  staff: { manifest: '/staff.webmanifest', title: 'OnFly Dispatch' },
  link: { manifest: null, title: 'OnFly Jobs' },
}

export function installProfileForPath(pathname: string): InstallProfile {
  return INSTALL_PROFILES[installAudienceForPath(pathname)]
}
