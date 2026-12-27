/**
 * The forklift call — six questions as a tap-to-expand checklist, and the
 * rule about who may run a forklift. Used on the loading plan and on the
 * forklifts-by-airport panel. Ticks are a memory aid for the call in
 * progress; nothing is saved or sent.
 */

import { useState } from 'react'
import { FORKLIFT_OPERATOR_RULE, LOADING_CALL_SCRIPT } from '@/domain/loadingPlan'
import { AlertIcon, ChevronIcon } from './groundUi'

export function LoadingCallScript(props: { defaultOpen?: boolean }) {
  const [done, setDone] = useState<boolean[]>(() => LOADING_CALL_SCRIPT.map(() => false))
  const asked = done.filter(Boolean).length
  return (
    <details className="gnd-script" open={props.defaultOpen} data-testid="loading-call-script">
      <summary>
        <span>Ask on the call</span>
        <span className="gnd-row" style={{ gap: 8 }}>
          <span className={asked === done.length ? 'gnd-chip gnd-chip--green' : 'gnd-chip'}>
            {asked} of {done.length} asked
          </span>
          <span className="chev">
            <ChevronIcon size={16} />
          </span>
        </span>
      </summary>
      <ol>
        {LOADING_CALL_SCRIPT.map((q, i) => (
          <li key={q} className={done[i] ? 'is-done' : ''}>
            <label>
              <input
                type="checkbox"
                checked={done[i] ?? false}
                onChange={(e) =>
                  setDone((d) => d.map((v, j) => (j === i ? e.target.checked : v)))
                }
              />
              <span>{q}</span>
            </label>
          </li>
        ))}
      </ol>
    </details>
  )
}

export function ForkliftRule() {
  return (
    <div className="gnd-rule" role="note" data-testid="forklift-rule">
      <AlertIcon />
      <span>{FORKLIFT_OPERATOR_RULE}</span>
    </div>
  )
}
