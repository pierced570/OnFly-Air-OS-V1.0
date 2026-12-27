/**
 * Point "Add to Home Screen" at the right place for whoever is on the page.
 * Runs once at start-up, before anything is drawn.
 */
import { installProfileForPath } from '@/domain/installAudience'

export function applyInstallProfile(pathname: string = window.location.pathname): void {
  if (typeof document === 'undefined') return
  const profile = installProfileForPath(pathname)

  const link = document.querySelector('link[rel="manifest"]')
  if (profile.manifest) {
    if (link) link.setAttribute('href', profile.manifest)
  } else {
    // No manifest: the icon reopens the personal link the person is on.
    link?.remove()
  }

  for (const name of ['apple-mobile-web-app-title', 'application-name']) {
    document.querySelector(`meta[name="${name}"]`)?.setAttribute('content', profile.title)
  }
}
