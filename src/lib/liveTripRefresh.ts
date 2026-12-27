/**
 * Keep dispatcher trip/offer views fresh without a manual browser refresh.
 * Polls hydrateTrips + ADS-B actuals for live tails while a page is mounted.
 */

import { canPersist } from '@/lib/db/client'

const DEFAULT_MS = 4000
/**
 * Aircraft tracking is asked far less often than trips are re-read: the server
 * asks the feed at most once a minute per tail, so a faster beat here only
 * spends requests for the same answer.
 */
const ADSB_MIN_INTERVAL_MS = 60_000

/**
 * Start a background trip hydrate loop. Returns a disposer.
 * No-ops when Supabase is not configured.
 */
export function startLiveTripRefresh(intervalMs = DEFAULT_MS): () => void {
  if (!canPersist() || typeof window === 'undefined') {
    return () => {}
  }
  let stopped = false
  let inFlight = false
  let lastAdsbAt = 0

  const tick = () => {
    if (stopped || inFlight) return
    inFlight = true
    const now = Date.now()
    // First beat asks straight away; after that, about once a minute.
    const runAdsb = now - lastAdsbAt >= ADSB_MIN_INTERVAL_MS
    if (runAdsb) lastAdsbAt = now
    void import('@/lib/db/hydrateTrips')
      .then(async (m) => {
        await m.hydrateTrips()
        if (!runAdsb || stopped) return
        const { listTripsStable } = await import('@/lib/tripStore')
        const { refreshAdsbActualsForLiveTrips } = await import(
          '@/lib/applyAdsbActuals'
        )
        await refreshAdsbActualsForLiveTrips(listTripsStable())
      })
      .catch((e) => console.warn('[liveTripRefresh]', e))
      .finally(() => {
        inFlight = false
      })
  }

  tick()
  const id = window.setInterval(tick, Math.max(2000, intervalMs))
  return () => {
    stopped = true
    window.clearInterval(id)
  }
}
