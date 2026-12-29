/**
 * Small shared pieces for the Financials screens: the store hook, the sheet
 * rows, the status list, pay-state chips, and date and money helpers. Words here
 * are for dispatchers and an owner, not accountants.
 */

import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  CLIENT_PAY_LABELS,
  OPERATOR_PAY_LABELS,
  buildSheetRow,
  buildSheetRows,
  formatCents,
  parseCents,
  type Cents,
  type ClientPayState,
  type DerivedStatus,
  type IsoDate,
  type LedgerBundle,
  type OperatorPayState,
  type SheetInput,
  type SheetTrip,
  type StatusStep,
} from '@/domain/ledger'
import {
  ensureLedgerStarted,
  getLedgerState,
  subscribeLedger,
  todayUtc,
  type ActionResult,
  type LedgerState,
} from '@/lib/ledgerStore'
import {
  payloadOfLedgerTrip,
  referralTermsOfLedgerTrip,
  watchTaxInputs,
  weightOfAssignment,
  weightsLoaded,
} from '@/lib/ledgerWeights'
import { getTaxRates } from '@/lib/taxRatesStore'

/** The ledger, kept current. Starts loading the first time a screen asks. */
export function useLedger(): LedgerState {
  useEffect(() => {
    ensureLedgerStarted()
  }, [])
  return useSyncExternalStore(subscribeLedger, getLedgerState, getLedgerState)
}

function rowInput(state: LedgerState): Omit<SheetInput, 'bundles' | 'marks'> {
  return {
    settings: state.settings,
    as_of: todayUtc(),
    rates: getTaxRates(),
    weightOf: weightOfAssignment,
    payloadOf: payloadOfLedgerTrip,
    referralTermsOf: referralTermsOfLedgerTrip,
  }
}

/** One trip the way the sheet works it out. The edit boxes run on this as a person types. */
export function sheetRowOf(state: LedgerState, bundle: LedgerBundle): SheetTrip {
  return buildSheetRow(
    bundle,
    state.marks.filter((m) => m.ledger_trip_id === bundle.trip.id),
    rowInput(state),
  )
}

/**
 * One row per trip, newest first: the money, the tax line and the two pay
 * states. Rebuilt when the trips, the hand marks, the aircraft weights or the
 * tax table change. `weightsReady` is false until aircraft weights can be
 * looked up, so the tax column can say "working it out" instead of a guess.
 */
export function useSheetRows(state: LedgerState): { rows: SheetTrip[]; weightsReady: boolean } {
  const [inputs, setInputs] = useState(0)
  useEffect(() => watchTaxInputs(() => setInputs((n) => n + 1)), [])
  const rows = useMemo(
    () =>
      buildSheetRows({ bundles: state.bundles, marks: state.marks, ...rowInput(state) }),
    // `inputs` ticks when the weights or the tax table arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.bundles, state.marks, state.settings, inputs],
  )
  return { rows, weightsReady: weightsLoaded() }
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

/** The eight steps written out, each with the fact it rests on. */
export function StatusList({ status }: { status: DerivedStatus }) {
  return (
    <ol className="lgr-steplist">
      {status.steps.map((s) => (
        <li key={s.id} className={stepClass(s, s.id === status.next)}>
          <span className="dot" aria-hidden="true">
            {s.state === 'done' ? '✓' : ''}
          </span>
          <div>
            <div className="t">
              {s.label}
              {s.state === 'not_needed' ? <span className="lgr-mute"> — not needed</span> : null}
              {s.state === 'done' && s.basis === 'sheet' ? (
                <span className="lgr-mute"> — per the old sheet</span>
              ) : null}
            </div>
            <div className="b">{s.because}</div>
          </div>
        </li>
      ))}
    </ol>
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

/** "PO 1001 for Northwind Parts" — the trip in a few words. */
export function tripName(bundle: LedgerBundle): string {
  const { po_written, client_name, flight_date } = bundle.trip
  return [po_written || 'No PO', client_name, flight_date ? formatDay(flight_date) : null].filter(Boolean).join(' · ')
}

/** The investor by name when Settings has one. */
export function investorName(state: LedgerState, name?: string | null): string {
  return name?.trim() || state.settings.default_funder_name || state.settings.funder_names[0] || 'Investor'
}

/** Said plainly until the database update for hand changes is applied. */
export function EditsOff() {
  return (
    <div className="lgr-notice" role="note">
      <span>
        Editing, adding and deleting trips is not switched on yet. It starts once the database update is applied (0064).
      </span>
    </div>
  )
}

/** A small padlock for a trip in a closed period, with the reason on hover. */
export function LockMark({ reason }: { reason: string }) {
  return (
    <svg className="lgr-lock" viewBox="0 0 12 14" role="img" aria-label={`Locked. ${reason}`}>
      <title>{`Locked. ${reason}`}</title>
      <path d="M3 6V4a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="1.2" y="6" width="9.6" height="7" rx="1.6" fill="currentColor" />
    </svg>
  )
}

// ---------------------------------------------------------------------------
// The two pay states, and marking them by hand

/** "Not invoiced" plain, "Invoiced" gold, "Paid" green. */
export function ClientStateChip({ state }: { state: ClientPayState }) {
  const tone = state === 'paid' ? 'lgr-chip--green' : state === 'invoiced' ? 'lgr-chip--gold' : ''
  return <span className={`lgr-chip lgr-chip--state ${tone}`}>{CLIENT_PAY_LABELS[state]}</span>
}

/** "Needs paying" gold, "Paid" green. */
export function OperatorStateChip({ state }: { state: OperatorPayState }) {
  return (
    <span className={`lgr-chip lgr-chip--state ${state === 'paid' ? 'lgr-chip--green' : 'lgr-chip--gold'}`}>
      {OPERATOR_PAY_LABELS[state]}
    </span>
  )
}

/** The date (today unless changed) and an optional note for a mark, with Save. */
export function MarkForm({
  title,
  notePlaceholder,
  hint,
  busy,
  onSave,
  onCancel,
}: {
  title: string
  notePlaceholder: string
  /** One quiet line under the fields, for places that have not already said it. */
  hint?: string
  busy: boolean
  onSave: (on: IsoDate, note: string) => void
  onCancel: () => void
}) {
  const today = todayUtc()
  const [on, setOn] = useState(today)
  const [note, setNote] = useState('')
  return (
    <div className="lgr-markform">
      <div className="lgr-eyebrow">{title}</div>
      <div className="lgr-form">
        <label className="lgr-field">
          <span>Date</span>
          <input className="lgr-input" type="date" max={today} value={on} onChange={(e) => setOn(e.target.value)} />
        </label>
        <label className="lgr-field">
          <span>Note (optional)</span>
          <input
            className="lgr-input"
            placeholder={notePlaceholder}
            maxLength={200}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
      </div>
      {hint ? (
        <div className="lgr-meta" style={{ marginTop: 0 }}>
          {hint}
        </div>
      ) : null}
      <div className="lgr-row-btns">
        <button type="button" className="lgr-btn lgr-btn--solid" disabled={busy || !on} onClick={() => onSave(on, note)}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className="lgr-btn lgr-btn--quiet" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}
