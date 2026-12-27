/**
 * Small shared pieces for the ledger screens: the store hook, the status
 * stepper, chips, date and money helpers, and the W-9 hold on a funding
 * choice. Words here are for dispatchers and an owner, not accountants.
 */

import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  STATUS_LABELS,
  buildTripRows,
  formatCents,
  fundingHold,
  parseCents,
  statusHeadline,
  type Cents,
  type DerivedStatus,
  type FundingGate,
  type IsoDate,
  type LedgerBundle,
  type MissingItem,
  type StatusStep,
  type TripRow,
} from '@/domain/ledger'
import {
  ensureLedgerStarted,
  getLedgerState,
  markW9,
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

// ---------------------------------------------------------------------------
// W-9 before the first payment

/** A funding choice that is on hold, with the reason in plain words. */
export type FundingHeld = Extract<FundingGate, { ok: false }>

/** Why the funding choice for this bill is on hold, or null when it is open. */
export function fundingHeld(
  state: LedgerState,
  bundle: LedgerBundle | null | undefined,
  assignmentId: string,
): FundingHeld | null {
  if (!state.w9_ready || !bundle) return null
  const gate = fundingHold(bundle, assignmentId, state.vendor_tax)
  return gate.ok ? null : gate
}

/**
 * One tap to say an operator's W-9 is on file: it asks the date it came in
 * (today unless changed) and saves. `onSaved` hears the good news, because
 * the screen around this usually changes the moment it is saved.
 */
export function W9Action({
  state,
  operatorName,
  onSaved,
}: {
  state: LedgerState
  operatorName: string
  onSaved?: (result: ActionResult) => void
}) {
  const today = todayUtc()
  const [open, setOpen] = useState(false)
  const [date, setDate] = useState(today)
  const action = useAction()

  async function save() {
    const out = await action.run(() => markW9({ operatorName, onFile: true, receivedOn: date }))
    if (out.ok) {
      setOpen(false)
      onSaved?.(out)
    }
  }

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <div className="lgr-row-btns">
        <button
          type="button"
          className={`lgr-btn lgr-btn--solid ${open ? 'is-on' : ''}`}
          disabled={!state.can_edit}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          W-9 is on file
        </button>
      </div>
      {open ? (
        <div className="lgr-form">
          <label className="lgr-field">
            <span>Date received</span>
            <input
              className="lgr-input"
              type="date"
              max={today}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="lgr-btn lgr-btn--solid"
            style={{ alignSelf: 'end', minHeight: 46 }}
            disabled={action.busy || !date}
            onClick={() => void save()}
          >
            {action.busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      ) : null}
      {action.result && !action.result.ok ? <ResultNote result={action.result} /> : null}
    </div>
  )
}

/** Shown in place of the funding buttons while the choice is on hold. */
export function W9Hold({
  state,
  hold,
  onSaved,
}: {
  state: LedgerState
  hold: FundingHeld
  onSaved?: (result: ActionResult) => void
}) {
  return (
    <>
      <div className="lgr-notice" role="note">
        <span>
          <b>On hold.</b> {hold.reason}
        </span>
      </div>
      {hold.operator_name ? (
        <W9Action key={hold.operator_name} state={state} operatorName={hold.operator_name} onSaved={onSaved} />
      ) : null}
    </>
  )
}
