/**
 * Money → Check vs QuickBooks. Reads the books, compares them with the
 * ledger, and lists where the two disagree — each with both numbers.
 * Report only: there is no fix button, and the check never changes QuickBooks.
 */

import { useMemo, useState } from 'react'
import { formatCents, groupFindings, type SyncFinding } from '@/domain/ledger'
import {
  booksAreSample,
  checkRangeDefault,
  runLedgerCheck,
  type LedgerState,
} from '@/lib/ledgerStore'
import { ResultNote, formatDay, useAction } from '@/pages/ledger/ledgerUi'

const PAGE = 12

function Finding({ f, onOpenTrip }: { f: SyncFinding; onOpenTrip: (id: string) => void }) {
  const both = f.ledger_cents != null || f.books_cents != null
  const gap = f.ledger_cents != null && f.books_cents != null ? f.ledger_cents - f.books_cents : null
  return (
    <div className="lgr-finding">
      <div className="t">
        {f.title}
        {f.severity === 'high' ? <span className="lgr-chip lgr-chip--red" style={{ marginLeft: 8 }}>Fix first</span> : null}
      </div>
      <div className="d">{f.detail}</div>
      {both ? (
        <div className="lgr-pair">
          <div>
            <div className="k">{f.ledger_label || 'Ledger'}</div>
            <div className="v">{formatCents(f.ledger_cents)}</div>
          </div>
          <div>
            <div className="k">{f.books_label || 'QuickBooks'}</div>
            <div className="v">{formatCents(f.books_cents)}</div>
          </div>
        </div>
      ) : null}
      {gap != null && gap !== 0 ? (
        <div className="d">
          Apart by <span className="lgr-mono lgr-gold">{formatCents(Math.abs(gap))}</span>.
        </div>
      ) : null}
      {f.ledger_trip_id ? (
        <button type="button" className="lgr-link lgr-link--tap" style={{ alignSelf: 'flex-start' }} onClick={() => onOpenTrip(f.ledger_trip_id!)}>
          Open the trip{f.po_written ? ` ${f.po_written}` : ''}
        </button>
      ) : null}
    </div>
  )
}

function Group({
  title,
  hint,
  findings,
  onOpenTrip,
}: {
  title: string
  hint: string
  findings: SyncFinding[]
  onOpenTrip: (id: string) => void
}) {
  const [shown, setShown] = useState(PAGE)
  return (
    <details className="lgr-glass lgr-card lgr-details" open={findings.some((f) => f.severity === 'high')}>
      <summary>
        <span>
          {title} <span className="lgr-mono lgr-gold">· {findings.length}</span>
        </span>
      </summary>
      <div className="lgr-meta" style={{ marginTop: 0 }}>
        {hint}
      </div>
      <div>
        {findings.slice(0, shown).map((f) => (
          <Finding key={f.key} f={f} onOpenTrip={onOpenTrip} />
        ))}
      </div>
      {findings.length > shown ? (
        <button type="button" className="lgr-btn" onClick={() => setShown((n) => n + PAGE)}>
          Show {Math.min(PAGE, findings.length - shown)} more
        </button>
      ) : null}
    </details>
  )
}

export function CheckTab({ state, onOpenTrip }: { state: LedgerState; onOpenTrip: (id: string) => void }) {
  const fallback = useMemo(() => checkRangeDefault(), [state.settings])
  const [from, setFrom] = useState(fallback.from)
  const [to, setTo] = useState(fallback.to)
  const action = useAction()
  const sample = booksAreSample()
  const groups = useMemo(() => groupFindings(state.findings), [state.findings])
  const last = state.last_check
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to

  return (
    <>
      <section className="lgr-glass lgr-card">
        <h3>
          Check the ledger against QuickBooks
          <small>
            Reads invoices, bills and payments for these dates and lists every place the two disagree. It only reports:
            nothing in QuickBooks is changed, and nothing is fixed for you.
          </small>
        </h3>
        {sample ? (
          <div className="lgr-notice">
            <span>
              <b>Practice mode.</b> QuickBooks is not connected here, so this runs against made-up books with a few
              planted mistakes. Nothing from it is saved.
            </span>
          </div>
        ) : null}
        <div className="lgr-form">
          <label className="lgr-field">
            <span>From</span>
            <input className="lgr-input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="lgr-field">
            <span>To</span>
            <input className="lgr-input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
        <button
          type="button"
          className="lgr-btn lgr-btn--solid"
          disabled={!valid || action.busy || state.busy}
          onClick={() => void action.run(() => runLedgerCheck({ from, to }))}
        >
          {action.busy ? 'Reading the books…' : 'Run the check'}
        </button>
        <ResultNote result={action.result} />
        {last ? (
          <div className="lgr-meta" style={{ marginTop: 0 }}>
            Last run {formatDay(last.ran_at_date)} for {formatDay(last.from)} to {formatDay(last.to)}:{' '}
            {last.trips_checked} trips checked, {last.findings.length} findings
            {last.source === 'sample' ? ' (practice books)' : ''}.
          </div>
        ) : null}
        {last?.skipped.map((s) => (
          <div className="lgr-meta" style={{ marginTop: 0 }} key={s}>
            Not checked: {s}
          </div>
        ))}
        {state.books?.warnings.map((w) => (
          <div className="lgr-notice" key={w}>
            <span>{w}</span>
          </div>
        ))}
      </section>

      {groups.length === 0 ? (
        <div className="lgr-glass lgr-empty">
          {last
            ? 'The ledger and QuickBooks agree for these dates.'
            : 'Run the check to see where the ledger and QuickBooks disagree.'}
        </div>
      ) : (
        <div className="lgr-list">
          {groups.map((g) => (
            <Group key={g.kind} title={g.title} hint={g.hint} findings={g.findings} onOpenTrip={onOpenTrip} />
          ))}
        </div>
      )}
    </>
  )
}
