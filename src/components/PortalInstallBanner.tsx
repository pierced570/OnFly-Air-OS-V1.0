/**
 * Add to Home Screen — client portal landing only (`/` / `/portal` / company gate).
 * Never on desk, scratchpad, or signed-in portal chrome.
 * iOS: Safari Share steps. Chromium: beforeinstallprompt when offered.
 */

import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import {
  PORTAL_INSTALL_DISMISS_KEY,
  buildPortalInstallState,
  detectInstallPlatform,
  type PortalInstallPlatform,
} from '@/domain/portalPwa'

/** Public client gate only — not request/history/account/track/desk. */
function isPortalLandingPath(pathname: string): boolean {
  if (pathname === '/' || pathname === '/portal' || pathname === '/portal/')
    return true
  if (pathname.startsWith('/portal/c/')) return true
  return false
}

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

function readDismissed(): boolean {
  try {
    return sessionStorage.getItem(PORTAL_INSTALL_DISMISS_KEY) === '1'
  } catch {
    return false
  }
}

function writeDismissed(): void {
  try {
    sessionStorage.setItem(PORTAL_INSTALL_DISMISS_KEY, '1')
  } catch {
    /* ignore */
  }
}

function liveInstallFlags(dismissed: boolean) {
  const displayModeStandalone =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches
  const navigatorStandalone = Boolean(
    (window.navigator as Navigator & { standalone?: boolean }).standalone,
  )
  return buildPortalInstallState({
    userAgent: window.navigator.userAgent,
    displayModeStandalone,
    navigatorStandalone,
    referrer: document.referrer,
    dismissed,
  })
}

export function PortalInstallBanner(props: {
  variant?: 'dark' | 'cream' | 'glass'
  /** Open platform steps immediately (first portal page). */
  defaultOpen?: boolean
  /** Slim top-of-page strip on the public portal landing. */
  density?: 'card' | 'banner' | 'a2hs'
}) {
  const { pathname } = useLocation()
  const onPortalLanding = isPortalLandingPath(pathname)
  const variant = props.variant ?? 'glass'
  const density = props.density ?? 'banner'
  const [dismissed, setDismissed] = useState(false)
  const [ready, setReady] = useState(false)
  // Known from the first paint, so the banner never shows the wrong word first.
  const [platform, setPlatform] = useState<PortalInstallPlatform>(() =>
    typeof window === 'undefined'
      ? 'unknown'
      : detectInstallPlatform(window.navigator.userAgent),
  )
  const [offer, setOffer] = useState(true)
  const [showIosHint, setShowIosHint] = useState(false)
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(
    null,
  )
  const [stepsOpen, setStepsOpen] = useState(
    Boolean(props.defaultOpen) && density !== 'banner',
  )

  useEffect(() => {
    const dismissedNow = readDismissed()
    setDismissed(dismissedNow)
    const state = liveInstallFlags(dismissedNow)
    setPlatform(state.platform)
    setOffer(state.offer)
    setShowIosHint(state.showIosHint)
    setReady(true)

    if (!state.canDeferredPrompt) return

    const onBip = (e: Event) => {
      e.preventDefault()
      setDeferred(e as BeforeInstallPromptEvent)
    }
    window.addEventListener('beforeinstallprompt', onBip)
    return () => window.removeEventListener('beforeinstallprompt', onBip)
  }, [])

  useEffect(() => {
    if (!ready) return
    const state = liveInstallFlags(dismissed)
    setOffer(state.offer)
    setShowIosHint(state.showIosHint)
    setPlatform(state.platform)
  }, [dismissed, ready])

  // Portal landing only — never desk / scratch / in-app tabs.
  if (!onPortalLanding) return null
  // Hide only after we know we're standalone / dismissed — never flash-hide forever.
  if (ready && !offer) return null

  const showChromeInstall = Boolean(deferred)
  const deviceWord =
    platform === 'desktop' ? 'computer' : platform === 'unknown' ? 'device' : 'phone'
  const dark = variant === 'dark'
  const glass = variant === 'glass'
  const shell = dark
    ? 'border-gold/40 bg-gold/10 text-cream'
    : glass
      ? 'portal-glass-strong text-ink'
      : 'border-[#C9A227] bg-[#C9A227]/12 text-ink'
  const muted = dark ? 'text-cream/70' : 'text-[#4A4640]'
  const btn = dark
    ? 'bg-gold text-ink hover:bg-gold-lt'
    : 'bg-[#C9A227] text-[#0C0C0E] hover:brightness-110'

  const dismiss = () => {
    writeDismissed()
    setDismissed(true)
  }

  const installChrome = async () => {
    if (!deferred) return
    await deferred.prompt()
    try {
      const choice = await deferred.userChoice
      if (choice.outcome === 'accepted') dismiss()
    } catch {
      /* ignore */
    }
    setDeferred(null)
  }

  const a2hs = density === 'a2hs'
  const stepsMuted = a2hs ? 'text-[var(--ofa-mute)]' : muted
  const steps = (
    <ol className={`list-decimal space-y-1.5 pl-5 text-sm ${stepsMuted}`}>
      {showIosHint || platform === 'ios' ? (
        <>
          <li>
            Tap{' '}
            <span className="font-semibold text-[#C9A227]">Share</span> in
            Safari (square with ↑).
          </li>
          <li>
            Tap{' '}
            <span className="font-semibold text-[#C9A227]">
              Add to Home Screen
            </span>
            .
          </li>
          <li>
            Tap <span className="font-semibold text-[#C9A227]">Add</span> —
            open OnFly from your Home Screen for the app feel.
          </li>
        </>
      ) : platform === 'android' ? (
        <>
          <li>
            Tap browser menu{' '}
            <span className="font-semibold text-[#C9A227]">⋮</span>.
          </li>
          <li>
            Choose{' '}
            <span className="font-semibold text-[#C9A227]">Install app</span> or{' '}
            <span className="font-semibold text-[#C9A227]">
              Add to Home screen
            </span>
            .
          </li>
        </>
      ) : (
        <>
          <li>
            On iPhone: open this page in{' '}
            <span className="font-semibold text-[#C9A227]">Safari</span>, tap
            Share → Add to Home Screen.
          </li>
          <li>
            On Android Chrome: menu → Install app / Add to Home screen.
          </li>
        </>
      )}
    </ol>
  )

  if (density === 'a2hs') {
    return (
      <div
        className="ofa-a2hs"
        data-testid="portal-install-banner"
        id="add-to-home-screen"
        role="region"
        aria-label="Install"
      >
        <span className="ofa-a2hs-txt">
          <b>Add to Home Screen</b>
          <span className="sep"> — </span>
          <span className="rest">
            full-screen OnFly on this {deviceWord}: book, quote, track.
          </span>
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          {showChromeInstall ? (
            <button
              type="button"
              className="g-pill g-pill--gold"
              onClick={() => void installChrome()}
            >
              Add
            </button>
          ) : (
            <button
              type="button"
              className="g-pill g-pill--gold"
              onClick={() => setStepsOpen((v) => !v)}
            >
              {stepsOpen ? 'Hide' : 'How'}
            </button>
          )}
          <button
            type="button"
            className="ofa-a2hs-later"
            onClick={dismiss}
            aria-label="Dismiss Add to Home Screen"
          >
            Not now
          </button>
        </span>
        {stepsOpen && !showChromeInstall ? (
          <div
            className="w-full basis-full border-t border-white/10 px-1 pt-2"
            style={{ flexBasis: '100%' }}
          >
            {steps}
          </div>
        ) : null}
      </div>
    )
  }

  if (density === 'banner') {
    const bar = dark
      ? 'border-b border-gold/35 bg-gold/10 text-cream'
      : glass
        ? 'border-b border-[rgba(201,162,39,0.28)] bg-[rgba(255,253,248,0.55)] text-ink backdrop-blur-xl'
        : 'border-b border-[#C9A227]/40 bg-[#C9A227]/12 text-ink'
    return (
      <div
        className={bar}
        data-testid="portal-install-banner"
        id="add-to-home-screen"
      >
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 sm:px-8">
          <p className={`min-w-0 flex-1 text-xs leading-snug sm:text-sm ${muted}`}>
            <span className="font-semibold text-[#C9A227]">
              Add to Home Screen
            </span>
            {' · '}
            Full-screen OnFly on this {deviceWord} — book, quote, track.
          </p>
          <div className="flex shrink-0 items-center gap-2">
            {showChromeInstall ? (
              <button
                type="button"
                onClick={() => void installChrome()}
                className={`inline-flex min-h-9 items-center rounded-xl px-3 text-xs font-semibold ${btn}`}
              >
                Add
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setStepsOpen((v) => !v)}
                className={`inline-flex min-h-9 items-center rounded-xl px-3 text-xs font-semibold ${btn}`}
              >
                {stepsOpen ? 'Hide' : 'How'}
              </button>
            )}
            <button
              type="button"
              onClick={dismiss}
              className={`text-xs ${muted} hover:underline`}
              aria-label="Dismiss Add to Home Screen"
            >
              Not now
            </button>
          </div>
        </div>
        {stepsOpen && !showChromeInstall ? (
          <div className="mx-auto max-w-6xl border-t border-gold/20 px-4 py-3 sm:px-8">
            {steps}
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <div
      className={`rounded-2xl px-4 py-4 ${glass ? shell : `border-2 ${shell}`}`}
      data-testid="portal-install-banner"
      id="add-to-home-screen"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#C9A227]">
            Add to Home Screen
          </div>
          <p className={`mt-1 text-sm leading-snug ${muted}`}>
            Get the full-screen OnFly app feel on this phone — icon on your Home
            Screen, then book, quote, track, and sign in.
          </p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          className={`shrink-0 text-xs ${muted} hover:underline`}
          aria-label="Dismiss Add to Home Screen"
        >
          Not now
        </button>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {showChromeInstall ? (
          <button
            type="button"
            onClick={() => void installChrome()}
            className={`inline-flex min-h-12 items-center rounded-xl px-4 text-sm font-semibold ${btn}`}
          >
            Add to Home Screen
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setStepsOpen((v) => !v)}
            className={`inline-flex min-h-12 items-center rounded-xl px-4 text-sm font-semibold ${btn}`}
          >
            {stepsOpen ? 'Hide steps' : 'Show me how'}
          </button>
        )}
      </div>

      {stepsOpen && !showChromeInstall ? (
        <div className="mt-3">{steps}</div>
      ) : null}
    </div>
  )
}
