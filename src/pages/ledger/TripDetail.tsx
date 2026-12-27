/**
 * One trip, opened from the Trips list: where it stands and why, the money,
 * each operator and their invoice, who paid the operator, every payment, the
 * documents, and the QuickBooks entries the app would make — shown as a dry
 * run. Nothing on this sheet posts to QuickBooks.
 */

import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  POSTING_MODE_LABELS,
  effectiveEvents,
  formatBps,
  formatCents,
  funderLabel,
  planTripPostings,
  type FundingSource,
  type MoneyEvent,
  type MoneyEventKind,
  type OperatorAssignment,
  type PlannedPosting,
  type TripRow,
} from '@/domain/ledger'
import { chooseFunding, dryRunPostings, inboxFileUrl, type ActionResult, type LedgerState } from '@/lib/ledgerStore'
import {
  Line,
  MissingChips,
  Money,
  ResultNote,
  StatusList,
  W9Hold,
  formatDay,
  fundingHeld,
  useAction,
} from '@/pages/ledger/ledgerUi'

const EVENT_LABELS: Record<MoneyEventKind, string> = {
  client_payment: 'Client paid us',
  operator_payment: 'We paid the operator',
  funder_advance: 'Funder paid the operator',
  funder_repayment: 'We repaid the funder',
  processing_fee: 'Card or processing fee',
  referral_payout: 'Referral paid',
  operator_refund: 'Operator sent money back',
  owner_draw: 'Owner draw',
}

function eventSource(e: MoneyEvent): string {
  if (e.source === 'quickbooks') return `In QuickBooks${e.qb_txn_type ? ` (${e.qb_txn_type})` : ''}`
  if (e.source === 'sheet_import') return 'Typed on the old sheet — not confirmed'
  return 'Entered by hand'
}

function FileLink({ id, bucket, path }: { id: string; bucket: string | null; path: string | null }) {
  const [url, setUrl] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  useEffect(() => {
    let live = true
    setUrl(null)
    setTried(false)
    void inboxFileUrl({ id, storage_bucket: bucket, storage_path: path })
      .then((u) => {
        if (live) setUrl(u)
      })
      .catch(() => undefined)
      .finally(() => {
        if (live) setTried(true)
      })
    return () => {
      live = false
    }
  }, [id, bucket, path])
  if (url) {
    return (
      <a className="lgr-link lgr-link--tap" href={url} target="_blank" rel="noreferrer">
        Open the invoice file
      </a>
    )
  }
  if (!path) return <span className="lgr-mute">No file stored</span>
  return <span className="lgr-mute">{tried ? 'File is stored; sign in to open it' : 'Finding the file…'}</span>
}

function FundingChoice({
  state,
  row,
  assignment,
}: {
  state: LedgerState
  row: TripRow
  assignment: OperatorAssignment
}) {
  const action = useAction()
  const [w9Saved, setW9Saved] = useState<ActionResult | null>(null)
  const hold = fundingHeld(state, row.bundle, assignment.id)
  const own =
    row.bundle.fundings.find((f) => f.assignment_id === assignment.id) ??
    row.bundle.fundings.find((f) => f.assignment_id == null) ??
    null
  const chosen: FundingSource = own?.source ?? 'undecided'
  const funder = funderLabel(state.settings, own?.funder_name)
  const options: Array<{ id: FundingSource; label: string }> = [
    { id: 'own_cash', label: 'Our cash' },
    { id: 'funder', label: funder },
    { id: 'card', label: 'Card' },
  ]
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <div className="lgr-eyebrow">Who pays this operator</div>
      {hold ? (
        <>
          {chosen !== 'undecided' ? (
            <div className="lgr-meta" style={{ marginTop: 0 }}>
              Chosen: <b>{chosen === 'own_cash' ? 'our cash' : chosen === 'funder' ? funder : 'card'}</b>.
            </div>
          ) : null}
          <W9Hold state={state} hold={hold} onSaved={setW9Saved} />
        </>
      ) : (
        <div className="lgr-row-btns">
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              className={`lgr-btn ${chosen === o.id ? 'is-on' : ''}`}
              disabled={!state.can_edit || action.busy}
              aria-pressed={chosen === o.id}
              onClick={() =>
                void action.run(() =>
                  chooseFunding({
                    ledger_trip_id: row.id,
                    assignment_id: assignment.id,
                    source: o.id,
                    funder_name: o.id === 'funder' ? funder : null,
                  }),
                )
              }
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
      {chosen === 'undecided' && !hold ? (
        <div className="lgr-meta">Not chosen yet. The Cash screen suggests one.</div>
      ) : null}
      <ResultNote result={action.result ?? w9Saved} />
    </div>
  )
}

function PostingCard({ p }: { p: PlannedPosting }) {
  const tone =
    p.mode === 'blocked' ? 'lgr-chip--red' : p.mode === 'would_post' ? 'lgr-chip--gold' : p.mode === 'in_quickbooks' ? 'lgr-chip--green' : ''
  return (
    <div className="lgr-post">
      <div className="t">
        <span>{p.summary}</span>
        <b>{formatCents(p.amount_cents)}</b>
      </div>
      <div className="lgr-chips">
        <span className={`lgr-chip ${tone}`}>{POSTING_MODE_LABELS[p.mode]}</span>
        {p.doc_number ? <span className="lgr-chip lgr-mono">No. {p.doc_number}</span> : null}
        {p.txn_date ? <span className="lgr-chip">{formatDay(p.txn_date)}</span> : null}
      </div>
      {p.lines.map((l, i) => (
        <div className="ln" key={`${l.account}-${i}`}>
          <span>
            {l.account || 'Account not set'} — {l.description}
          </span>
          <span>{formatCents(l.amount_cents)}</span>
        </div>
      ))}
      {p.blocked_by.map((g) => (
        <div className="d lgr-bad" key={g.code}>
          {g.message}
        </div>
      ))}
    </div>
  )
}

export function TripDetail({ state, row, onClose }: { state: LedgerState; row: TripRow; onClose: () => void }) {
  const { bundle, money } = row
  const { trip, assignments, invoice } = bundle
  const dry = useAction()

  const postings = useMemo(() => planTripPostings(bundle, state.settings), [bundle, state.settings])
  const wouldPost = postings.filter((p) => p.mode === 'would_post').length
  const events = useMemo(() => {
    const live = new Set(effectiveEvents(bundle.events).map((e) => e.id))
    return bundle.events
      .filter((e) => live.has(e.id))
      .sort((a, b) => (a.occurred_on ?? '').localeCompare(b.occurred_on ?? ''))
  }, [bundle.events])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="lgr-scrim" onClick={onClose}>
      <div
        className="lgr-sheet lgr-rise"
        role="dialog"
        aria-modal="true"
        aria-label={`Trip ${row.po_written || ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="lgr-sheet-head">
          <div style={{ minWidth: 0 }}>
            <div className="lgr-po">{row.po_written || 'No PO'}</div>
            <div className="lgr-meta" style={{ marginTop: 2 }}>
              {[row.client_name, row.route, formatDay(row.flight_date)].filter(Boolean).join(' · ')}
            </div>
          </div>
          <button type="button" className="lgr-x" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <MissingChips items={row.missing} />

        <section className="lgr-glass lgr-card">
          <h3>
            Money
            <small>Worked out from the invoice and the operator bills. Nothing here is typed.</small>
          </h3>
          <div className="lgr-rows">
            <Line label="Client invoiced" value={<Money cents={money.invoiced_cents} />} />
            <Line
              label="Operator cost"
              hint={money.operator_cost_is_final ? 'From the operators’ final invoices' : 'Still a quote for at least one operator'}
              value={<Money cents={-money.operator_cost_cents} />}
            />
            <Line
              label="Margin"
              hint={money.margin_bps != null ? `${formatBps(money.margin_bps)} of the invoice` : undefined}
              value={<Money cents={money.margin_cents} signed />}
              total
            />
            {money.funder_fee_cents ? (
              <Line label="Funder fee" value={<Money cents={-money.funder_fee_cents} />} />
            ) : null}
            {money.processing_fees_cents ? (
              <Line label="Card and processing fees" value={<Money cents={-money.processing_fees_cents} />} />
            ) : null}
            {money.referral_cents ? <Line label="Referral" value={<Money cents={-money.referral_cents} />} /> : null}
            <Line label="Net profit" value={<Money cents={money.net_profit_cents} signed />} total />
          </div>
          <div className="lgr-pair">
            <div>
              <div className="k">Client still owes</div>
              <div className="v">{formatCents(money.receivable_cents)}</div>
            </div>
            <div>
              <div className="k">We still owe operators</div>
              <div className="v">{formatCents(money.payable_cents)}</div>
            </div>
          </div>
          {money.funder_owed_cents ? (
            <div className="lgr-pair">
              <div>
                <div className="k">Owed to funder (advance + fee)</div>
                <div className="v">{formatCents(money.funder_owed_cents)}</div>
              </div>
              <div>
                <div className="k">Still to repay</div>
                <div className="v">{formatCents(money.funder_balance_cents)}</div>
              </div>
            </div>
          ) : null}
        </section>

        <section className="lgr-glass lgr-card">
          <h3>
            Where it stands
            <small>Each step is ticked by a fact: a document, a QuickBooks entry or the trip itself.</small>
          </h3>
          <StatusList status={row.status} />
        </section>

        <section className="lgr-glass lgr-card">
          <h3>
            {assignments.length > 1 ? `Operators (${assignments.length})` : 'Operator'}
            {assignments.length > 1 ? <small>Each operator has their own bill. Costs are added together.</small> : null}
          </h3>
          {assignments.length === 0 ? <div className="lgr-meta">No operator on this trip yet.</div> : null}
          {assignments.map((a) => {
            const accepted = state.inbox.find((i) => i.status === 'accepted' && i.matched_assignment_id === a.id)
            return (
              <div key={a.id} style={{ display: 'grid', gap: 10 }}>
                <div className="lgr-rows">
                  <Line
                    label={<b>{a.operator_name || 'Unnamed operator'}</b>}
                    hint={[a.aircraft_type, a.tail].filter(Boolean).join(' · ') || undefined}
                    value={<Money cents={a.final_cost_cents ?? a.quoted_cost_cents} />}
                  />
                  <Line label="Quoted" value={<Money cents={a.quoted_cost_cents} />} />
                  <Line
                    label="Final invoice"
                    hint={
                      a.final_cost_cents != null
                        ? [
                            a.operator_invoice_number ? `No. ${a.operator_invoice_number}` : null,
                            a.invoice_due_date ? `due ${formatDay(a.invoice_due_date)}` : null,
                          ]
                            .filter(Boolean)
                            .join(' · ') || undefined
                        : 'Not received yet'
                    }
                    value={a.final_cost_cents != null ? <Money cents={a.final_cost_cents} /> : '—'}
                  />
                  <Line
                    label="Bill in QuickBooks"
                    hint={a.qb_bill_doc_number ? `No. ${a.qb_bill_doc_number}` : 'Not found by the last check'}
                    value={a.qb_bill_amount_cents != null ? <Money cents={a.qb_bill_amount_cents} /> : '—'}
                  />
                </div>
                <FileLink
                  id={accepted?.id ?? a.id}
                  bucket={accepted?.storage_bucket ?? a.document_bucket}
                  path={accepted?.storage_path ?? a.document_path}
                />
                <FundingChoice state={state} row={row} assignment={a} />
              </div>
            )
          })}
        </section>

        <section className="lgr-glass lgr-card">
          <h3>Client invoice</h3>
          {invoice ? (
            <div className="lgr-rows">
              <Line
                label={invoice.doc_number ? `Invoice ${invoice.doc_number}` : 'Invoice'}
                hint={
                  [
                    invoice.issued_on ? `sent ${formatDay(invoice.issued_on)}` : null,
                    invoice.due_date ? `due ${formatDay(invoice.due_date)}` : trip.pay_terms,
                    invoice.qb_invoice_id ? 'in QuickBooks' : 'not found in QuickBooks yet',
                  ]
                    .filter(Boolean)
                    .join(' · ') || undefined
                }
                value={<Money cents={invoice.amount_cents} />}
              />
              <Line label="Paid so far" value={<Money cents={money.client_paid_cents} />} />
            </div>
          ) : (
            <div className="lgr-meta">No client invoice on this trip yet.</div>
          )}
        </section>

        <section className="lgr-glass lgr-card">
          <h3>
            Payments
            <small>A payment counts once it exists in QuickBooks and is linked to the invoice or bill.</small>
          </h3>
          {events.length === 0 ? (
            <div className="lgr-meta">No payments recorded.</div>
          ) : (
            <div className="lgr-rows">
              {events.map((e) => (
                <Line
                  key={e.id}
                  label={EVENT_LABELS[e.kind]}
                  hint={[formatDay(e.occurred_on), e.party, eventSource(e)].filter(Boolean).join(' · ')}
                  value={<Money cents={e.amount_cents} />}
                />
              ))}
            </div>
          )}
        </section>

        <section className="lgr-glass lgr-card">
          <h3>
            QuickBooks entries for this trip
            <small>
              A dry run: this is what would be entered. Payments are never entered by hand — they are matched to the
              bank line inside QuickBooks.
            </small>
          </h3>
          {postings.length === 0 ? <div className="lgr-meta">Nothing to enter for this trip.</div> : null}
          {postings.map((p) => (
            <PostingCard key={p.idempotency_key} p={p} />
          ))}
          {postings.length > 0 ? (
            <button
              type="button"
              className="lgr-btn lgr-btn--gold"
              disabled={dry.busy}
              onClick={() => void dry.run(() => dryRunPostings(row.id, postings))}
            >
              {dry.busy ? 'Checking…' : `Send as a dry run (${wouldPost} to enter)`}
            </button>
          ) : null}
          <ResultNote result={dry.result} />
        </section>

        {trip.trip_id ? (
          <Link className="lgr-btn" to={`/trips/${trip.trip_id}`}>
            Open the trip page (documents, legs, messages)
          </Link>
        ) : null}
        {trip.notes ? <p className="lgr-meta" style={{ margin: 0 }}>Note: {trip.notes}</p> : null}
      </div>
    </div>
  )
}
