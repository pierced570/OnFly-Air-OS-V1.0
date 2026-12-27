/**
 * Network → Operators — worked-with priority lists, FlightList PRO find-new,
 * and the record the office holds on each operator.
 */

import { useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  OPERATORS_HUB_MODES,
  parseOperatorsHubMode,
  type OperatorsHubModeId,
} from '@/domain/operatorsHub'
import { BasePriorityPanel } from '@/pages/network/BasePriorityPanel'
import { FindNewOperatorsPanel } from '@/pages/network/FindNewOperatorsPanel'
import { OperatorRecordsPanel } from '@/pages/network/OperatorRecordsPanel'

export function OperatorsSimplePanel() {
  const [params, setParams] = useSearchParams()
  const mode = parseOperatorsHubMode(params.get('mode'))

  useEffect(() => {
    if (!params.get('mode')) {
      const next = new URLSearchParams(params)
      next.set('tab', 'operators')
      next.set('mode', 'worked_with')
      setParams(next, { replace: true })
    }
  }, [params, setParams])

  function select(id: OperatorsHubModeId) {
    const next = new URLSearchParams(params)
    next.set('tab', 'operators')
    next.set('mode', id)
    setParams(next, { replace: true })
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex w-full flex-wrap rounded-md border border-border bg-surface p-0.5 sm:w-auto sm:self-start">
        {OPERATORS_HUB_MODES.map((m) => {
          const active = mode === m.id
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => select(m.id)}
              className={[
                'min-h-11 flex-1 rounded px-3 py-2 text-left sm:flex-none sm:min-w-[12rem]',
                active ? 'bg-gold text-ink' : 'text-muted hover:text-cream',
              ].join(' ')}
            >
              <span className="block text-xs font-semibold sm:text-sm">
                {m.label}
              </span>
              <span
                className={[
                  'mt-0.5 block text-[11px]',
                  active ? 'text-ink/70' : 'text-muted',
                ].join(' ')}
              >
                {m.blurb}
              </span>
            </button>
          )
        })}
      </div>

      {mode === 'find_new' ? (
        <FindNewOperatorsPanel />
      ) : mode === 'records' ? (
        <OperatorRecordsPanel />
      ) : (
        <BasePriorityPanel />
      )}
    </div>
  )
}
