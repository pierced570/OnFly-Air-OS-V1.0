/**
 * Network hub — vertical tabs: the trip map, who to call, big lift, call lists, FBOs, ground.
 */

import { Suspense, lazy, useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  NETWORK_HUB_TABS,
  finderViewForOldTab,
  parseNetworkHubTab,
  type NetworkHubTabId,
} from '@/domain/networkHub'
import { OperatorInvitePanel } from '@/components/OperatorInvitePanel'
import { GroundCouriersPanel } from '@/pages/network/GroundCouriersPanel'
import { OperatorsSimplePanel } from '@/pages/network/OperatorsSimplePanel'

const FbosPage = lazy(() => import('@/pages/FbosPage'))
const TripMapPanel = lazy(() => import('@/pages/network/TripMapPanel'))
const BigLiftPanel = lazy(() => import('@/pages/network/BigLiftPanel'))
// Lazy: the operator directory is ~600 KB — only load it when the tab opens.
const OperatorFinderPanel = lazy(() =>
  import('@/pages/network/OperatorFinderPanel').then((m) => ({
    default: m.OperatorFinderPanel,
  })),
)

function TabBody({ tab }: { tab: NetworkHubTabId }) {
  switch (tab) {
    case 'map':
      return <TripMapPanel />
    case 'invite':
      return <OperatorInvitePanel />
    case 'finder':
      return <OperatorFinderPanel />
    case 'operators':
      return <OperatorsSimplePanel />
    case 'fbos':
      return <FbosPage embedded />
    case 'couriers':
      return <GroundCouriersPanel />
    case 'biglift': return <BigLiftPanel />
  }
}

export default function NetworkHubPage() {
  const [params, setParams] = useSearchParams()
  const tab = parseNetworkHubTab(params.get('tab'))

  useEffect(() => {
    // Normalize a missing or retired tab without dropping the rest of the
    // link (a finder link carries the trip in its query).
    const raw = params.get('tab')
    if (raw === tab) return
    const next = new URLSearchParams(params)
    next.set('tab', tab)
    const view = finderViewForOldTab(raw)
    if (view) next.set('view', view)
    setParams(next, { replace: true })
  }, [params, setParams, tab])

  function select(id: NetworkHubTabId) {
    setParams({ tab: id }, { replace: true })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <aside className="shrink-0 border-b border-border bg-surface md:w-52 md:border-b-0 md:border-r">
        {/* The map wants the room on a phone; the tabs already say where you are. */}
        <div className={`px-4 py-4 md:px-3 md:pt-6 ${tab === 'map' ? 'hidden md:block' : ''}`}>
          <h1 className="text-lg font-semibold text-cream md:text-xl">
            Network
          </h1>
          <p className="mt-1 text-xs text-muted">
            Map, who to call, cargo only, call lists, FBOs, ground
          </p>
        </div>
        <nav
          className={`flex gap-1 overflow-x-auto px-2 pb-2 ${tab === 'map' ? 'pt-2 md:pt-0' : ''} md:flex-col md:gap-0.5 md:overflow-visible md:px-2 md:pb-4`}
          aria-label="Network sections"
        >
          {NETWORK_HUB_TABS.map((t) => {
            const active = tab === t.id
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => select(t.id)}
                className={[
                  'min-h-11 shrink-0 rounded-md px-3 py-2.5 text-left transition-colors md:w-full',
                  active
                    ? 'bg-gold/15 text-gold'
                    : 'text-muted hover:bg-surface-2 hover:text-cream',
                ].join(' ')}
              >
                <span className="block text-sm font-medium">{t.label}</span>
                <span className="mt-0.5 hidden text-[11px] text-muted md:block">
                  {t.blurb}
                </span>
              </button>
            )
          })}
        </nav>
      </aside>

      <main className={tab === 'map' ? 'relative min-h-[420px] min-w-0 flex-1 overflow-hidden' : 'min-w-0 flex-1 overflow-auto p-4 md:p-6 lg:p-8'}>
        <Suspense
          fallback={<p className="text-sm text-muted">Loading…</p>}
        >
          <TabBody tab={tab} />
        </Suspense>
      </main>
    </div>
  )
}
