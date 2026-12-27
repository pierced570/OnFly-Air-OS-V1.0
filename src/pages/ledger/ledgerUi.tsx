/**
 * Small shared pieces for the ledger screens: the store hook, the status
 * stepper, chips, date and money helpers. Words here are for dispatchers and
 * an owner, not accountants.
 */

import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  STATUS_LABELS,
  buildTripRows,
  formatCents,
  parseCents,
  statusHeadline,
  type Cents,
  type DerivedStatus,
  type IsoDate,
  type MissingItem,
  type StatusStep,
  type TripRow,
} from '@/domain/ledger'
import {
  ensureLedgerStarted,
  getLedgerState,
  subscribeLedger,
  todayUtc,
  type ActionResult,
  type LedgerState,
} from '@/lib/ledgerStore'

/** The ledger, kept current. Starts loading the first time a screen asks. */
export function useLedger(): LedgerState {
  useEffect(() => {
    ensureLedgerStarted()
  }, [])
  return useSyncExternalStore(subscribeLedger, getLedgerState, getLedgerState)
}

/** One row per trip, newest first, rebuilt only when the ledger changes. */
export function useTripRows(state: LedgerState): TripRow[] {
  return useMemo(() => {
    const rows = buildTripRows(state.bundles, state.settings, todayUtc())
    return rows.sort((a, b) => (b.flight_date ?? '').localeCompare(a.flight_date ?? ''))
  }, [state.bundles, state.settings])
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2026-03-09" → "Mar 9, 2026". Dates are calendar days; no time zone. */
export function formatDay(date: IsoDate | string | null | undefined): string {
  if (!date) return 'No date'
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date)
  if (!m) return date
  return `${MONTHS[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}, ${m[1]}`
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

/** "2026-03" → "March 2026". */
export function formatMonth(month: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})/.exec(month ?? '')
  return m ? `${MONTH_NAMES[Number(m[2]) - 1] ?? m[2]} ${m[1]}` : (month ?? '')
}

/** Money typed by a person → cents, or null when it is not a number. */
export function centsFromInput(text: string): Cents | null {
  return text.trim() ? parseCents(text) : null
}

export function centsToInput(cents: Cents | null | undefined): string {
  return cents == null ? '' : (cents / 100).toFixed(2)
}

function stepClass(step: StatusStep, next: boolean): string {
  if (step.state === 'not_needed') return 'is-skip'
  if (step.state === 'done') return step.basis === 'sheet' ? 'is-sheet' : 'is-done'
  return next ? 'is-next' : ''
}

/** Eight bars in a row, with one line under them saying what happens next. */
export function StatusStepper({ status }: { status: DerivedStatus }) {
  return (
    <div>
      <div className="lgr-steps" role="img" aria-label={`Status: ${STATUS_LABELS[status.stage]}`}>
        {status.steps.map((s) => (
          <span
            key={s.id}
            className={`lgr-step ${stepClass(s, s.id === status.next)}`}
            title={`${s.label}: ${s.because}`}
          />
        ))}
      </div>
      <div className="lgr-steps-cap">
        {STATUS_LABELS[status.stage]}
        {!status.closed && status.next ? <span> · {statusHeadline(status).toLowerCase()}</span> : null}
      </div>
    </div>
  )
}

/** The same eight steps written out, each with the fact it rests on. */
export function StatusList({ status }: { status: DerivedStatus }) {
  return (
    <ol className="lgr-steplist">
      {status.steps.map((s) => (
        <li key={s.id} className={stepClass(s, s.id === status.next)}>
          <span className="dot" aria-hidden="true">
            {s.state === 'done' ? (s.basis === 'sheet' ? '?' : '✓') : ''}
          </span>
          <div>
            <div className="t">
              {s.label}
              {s.state === 'not_needed' ? <span className="lgr-mute"> — not needed</span> : null}
              {s.state === 'done' && s.basis === 'sheet' ? (
                <span className="lgr-gold"> — not confirmed</span>
              ) : null}
            </div>
            <div className="b">{s.because}</div>
          </div>
        </li>
      ))}
    </ol>
  )
}

export function MissingChips({ items }: { items: MissingItem[] }) {
  if (!items.length) return null
  return (
    <div className="lgr-chips">
      {items.map((m) => (
        <span
          key={m.code + m.label}
          className={`lgr-chip ${m.severity === 'high' ? 'lgr-chip--red' : m.severity === 'medium' ? 'lgr-chip--gold' : ''}`}
        >
          {m.label}
        </span>
      ))}
    </div>
  )
}

export function Money({ cents, signed }: { cents: Cents | null | undefined; signed?: boolean }) {
  const tone = signed && cents != null ? (cents < 0 ? 'lgr-bad' : cents > 0 ? 'lgr-good' : '') : ''
  return <span className={`lgr-mono ${tone}`}>{formatCents(cents)}</span>
}

export function Line({
  label,
  hint,
  value,
  total,
}: {
  label: ReactNode
  hint?: ReactNode
  value: ReactNode
  total?: boolean
}) {
  return (
    <div className={`lgr-line ${total ? 'is-total' : ''}`}>
      <div className="l">
        {label}
        {hint ? <small>{hint}</small> : null}
      </div>
      <div className="r">{value}</div>
    </div>
  )
}

/** Runs a store action and shows what it said, good or bad. */
export function useAction(): {
  busy: boolean
  result: ActionResult | null
  run: (fn: () => Promise<ActionResult>) => Promise<ActionResult>
  clear: () => void
} {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ActionResult | null>(null)
  async function run(fn: () => Promise<ActionResult>): Promise<ActionResult> {
    setBusy(true)
    let out: ActionResult
    try {
      out = await fn()
    } catch (e) {
      out = { ok: false, message: e instanceof Error ? e.message : 'Something went wrong.' }
    }
    setBusy(false)
    setResult(out)
    return out
  }
  return { busy, result, run, clear: () => setResult(null) }
}

export function ResultNote({ result }: { result: ActionResult | null }) {
  if (!result || (result.ok && !result.message)) return null
  return (
    <div className={`lgr-notice ${result.ok ? 'lgr-notice--good' : 'lgr-notice--bad'}`} role="status">
      {result.message}
    </div>
  )
}
