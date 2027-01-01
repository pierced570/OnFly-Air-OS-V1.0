/** In the iPhone app, until alerts are on: one line that turns them on. */

import { isTeamApp, turnAlertsOn, usePhone } from '@/lib/teamApp'

export function PhoneAlertsAsk() {
  const { permission } = usePhone()
  if (!isTeamApp || (permission !== 'prompt' && permission !== 'prompt-with-rationale')) return null
  return (
    <div className="flex shrink-0 items-center justify-between gap-4 border-b border-gold/40 bg-gold/10 px-4 py-1 text-sm text-cream" data-testid="alerts-ask">
      <span className="min-w-0 py-2">Ring this phone when a request comes in?</span>
      <button type="button" className="min-h-11 shrink-0 font-semibold text-gold underline underline-offset-2" onClick={() => void turnAlertsOn()}>
        Turn on
      </button>
    </div>
  )
}
