import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import './index.css'
import { App } from './App'
import { AppErrorBoundary } from '@/components/AppErrorBoundary'
import { initAppearance } from '@/lib/appearanceStore'
import { applyInstallProfile } from '@/lib/installProfile'
import { registerPortalServiceWorker } from '@/lib/registerPortalServiceWorker'
import { bootNativeClientShell } from '@/lib/nativeClientShell'
import { isTeamApp } from '@/lib/teamApp'
import { installPhoneFiles } from '@/lib/teamAppFiles'
import { TeamAppFrame } from '@/components/TeamAppFrame'

initAppearance()
applyInstallProfile()
bootNativeClientShell()
if (isTeamApp) installPhoneFiles()
// An app on the phone is its own copy: nothing to cache, nothing to go stale.
else registerPortalServiceWorker()

/**
 * Pages an outsider opens with no sign-in: operator links (/op/…, /ask/…)
 * and the public forms (/onboard, /ground/join, /client). Operator links read
 * only that operator's own rows through token-checked database functions,
 * and the forms only add one row. None of them may pull the staff roster or
 * the desk's trips and clients into an outsider's browser, or try to save
 * sample clients from it.
 */
const isOutsiderPage = /^\/(?:(?:op|ask)\/|onboard(?:\/|$)|client(?:\/|$)|ground\/join(?:\/|$))/.test(
  window.location.pathname,
)

/** Staff roster must load before login — do not defer behind idle hydrate. */
if (!isOutsiderPage) {
  void import('@/lib/staffStore').then((m) => {
    void m.ensureStaffHydrated()
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <BrowserRouter>
        {isTeamApp ? (
          <TeamAppFrame>
            <App />
          </TeamAppFrame>
        ) : (
          <App />
        )}
      </BrowserRouter>
    </AppErrorBoundary>
  </StrictMode>,
)

/** Defer DB hydrate so first paint isn't blocked by the operating-data graph. */
function scheduleHydrate() {
  const run = () => {
    void import('@/lib/db/hydrate').then((m) =>
      m.hydrateOperatingData().then(async (r) => {
        if (r.ok) {
          console.info(
            `[onfly] hydrated — clients ${r.clients}, fbos ${r.fbos}, tasks ${r.tasks}, leads ${r.leads}, trips ${r.trips}`,
          )
        }
        // Offline / empty DB: restore historical clients from financials fixture.
        if (!r.clients) {
          const { ensureClientsDirectorySeeded } = await import(
            '@/lib/clientStore'
          )
          const n = await ensureClientsDirectorySeeded()
          if (n) console.info(`[onfly] seeded ${n} clients from financials fixture`)
        }
        // Always enrich blanks with the clients-export CSV (contacts, bases, rules).
        const { ensureClientsExportHydrated } = await import(
          '@/lib/clientExportSeed'
        )
        const en = await ensureClientsExportHydrated()
        if (en.created || en.updated) {
          console.info(
            `[onfly] clients export — created ${en.created}, enriched ${en.updated}, removed ${en.removed}`,
          )
        }
      }),
    )
  }
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(() => run(), { timeout: 2500 })
  } else {
    setTimeout(run, 50)
  }
}

if (!isOutsiderPage) {
  scheduleHydrate()
  void Promise.all([import('@/lib/db/hydrate'), import('@/lib/staffAuth')]).then(([h, auth]) =>
    h.reloadOnSignIn({ get: auth.getStaffAuth, subscribe: auth.subscribeStaffAuth }),
  )
}
