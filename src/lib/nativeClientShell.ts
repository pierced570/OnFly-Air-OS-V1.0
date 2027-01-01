/**
 * Capacitor / native WebView boot — send cold starts to the right home: the
 * client portal, or Dispatch in the team's app.
 * Safe no-op in browser.
 */

export function bootNativeClientShell(): void {
  if (typeof window === 'undefined') return
  try {
    // Avoid importing @capacitor/core in SSR/tests — detect bridge first.
    const cap = (
      window as Window & {
        Capacitor?: { isNativePlatform?: () => boolean }
      }
    ).Capacitor
    if (!cap?.isNativePlatform?.()) return
  } catch {
    return
  }

  const path = window.location.pathname
  if (path === '/' || path === '/index.html') {
    window.location.replace(import.meta.env.VITE_NATIVE_APP === 'team' ? '/dispatch' : '/portal')
  }
}
