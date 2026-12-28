/**
 * The app's one address. Every link the app generates (emails, texts, copied
 * links) is built here, and nowhere else: `appUrlOneSource.test.ts` fails if
 * another file starts working out its own address.
 *
 * Always prefer VITE_APP_URL (production) — never send a Vercel preview /
 * Deployment-Protection URL, which lands outsiders on a Vercel sign-in page.
 *
 * Moving the app to a new address is two steps: set VITE_APP_URL to the new
 * address where the site is hosted, and change DEFAULT_APP_PUBLIC_URL below
 * (used only when that setting is missing). Do both only once the new
 * address is live, or links in emails will not open.
 */

/** Used when VITE_APP_URL is not set. The live site today. */
export const DEFAULT_APP_PUBLIC_URL = 'https://ofaops.onflyair.com'

export function isGatedDeployOrigin(origin: string): boolean {
  const o = origin.trim().replace(/\/$/, '')
  try {
    const host = new URL(o.includes('://') ? o : `https://${o}`).hostname
    return (
      /\.vercel\.app$/i.test(host) ||
      /(^|\.)vercel\.com$/i.test(host)
    )
  } catch {
    return /\.vercel\.app$/i.test(o) || /vercel\.com/i.test(o)
  }
}

export function appPublicUrl(): string {
  const raw = (import.meta.env.VITE_APP_URL as string | undefined)?.trim()
  if (raw) {
    const cleaned = raw.replace(/\/$/, '')
    if (isGatedDeployOrigin(cleaned)) {
      console.warn(
        '[onfly] VITE_APP_URL points at a Vercel deploy URL — using',
        DEFAULT_APP_PUBLIC_URL,
        'for outbound client/operator links.',
      )
      return DEFAULT_APP_PUBLIC_URL
    }
    return cleaned
  }

  if (typeof window !== 'undefined' && window.location?.origin) {
    const origin = window.location.origin.replace(/\/$/, '')
    if (isGatedDeployOrigin(origin)) {
      console.warn(
        '[onfly] VITE_APP_URL is unset and this origin is a Vercel deploy — outbound links use',
        DEFAULT_APP_PUBLIC_URL,
        '(set VITE_APP_URL to your public production URL).',
      )
      return DEFAULT_APP_PUBLIC_URL
    }
    return origin
  }
  return DEFAULT_APP_PUBLIC_URL
}

export function absoluteAppUrl(path: string): string {
  const base = appPublicUrl()
  const p = path.startsWith('/') ? path : `/${path}`
  return `${base}${p}`
}
