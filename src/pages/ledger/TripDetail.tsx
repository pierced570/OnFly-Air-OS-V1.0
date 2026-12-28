/**
 * One trip, opened from the Financials sheet: the money (with the tax line),
 * who has been invoiced and paid, where the trip stands and why, and each
 * operator with their invoice.
 *
 * The pay states are set here by hand. They are app-only records: nothing on
 * this panel is sent to QuickBooks or to a bank.
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  PAY_BASIS_LABELS,
  TRIP_TAX_PLACEMENT_NOTE,
  effectiveEvents,
  formatBps,
  formatCents,
  funderLabel,
  type FundingSource,
  type MoneyEvent,
  type MoneyEventKind,
  type OperatorAssignment,
  type OperatorPay,
  type PayBasis,
  type SheetTrip,
  type TripMark,
} from '@/domain/ledger'
import {
  chooseFunding,
  clearTripMark,
  inboxFileUrl,
  markClientInvoiced,
  markClientPaid,
  markOperatorPaid,
  setTypedTax,
  type LedgerState,
} from '@/lib/ledgerStore'
import {
  ClientStateChip,
  Line,
  MarkForm,
  Money,
  OperatorStateChip,
  ResultNote,
  StatusList,
  centsFromInput,
  centsToInput,
  formatDay,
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
  if (e.source === 'manual') return 'Marked by hand'
  if (e.source === 'sheet_import') return 'From the old sheet'
  return 'On the books'
}

/** "marked by hand · Jun 20, 2030 · by Desk · wire ref 12" */
function basisLine(basis: PayBasis | null, on: string | null, mark: TripMark | null): string {
  return [
    basis ? PAY_BASIS_LABELS[basis] : null,
    on ? formatDay(on) : null,
    mark?.marked_by ? `by ${mark.marked_by}` : null,
    mark?.note,
  ]
    .filter(Boolean)
    .join(' · ')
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
  const quiet = { marginTop: 0 }
  if (!path) {
    return (
      <div className="lgr-meta" style={quiet}>
        No invoice file stored
      </div>
    )
  }
  return (
    <div className="lgr-meta" style={quiet}>
      {tried ? 'File is stored; sign in to open it' : 'Finding the file…'}
    </div>
  )
}

function FundingChoice({
  state,
  row,
  assignment,
}: {
  state: LedgerState
  row: SheetTrip
  assignment: OperatorAssignment
}) {
  const action = useAction()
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
      <div className="lgr-eyebrow">Whose money pays this operator</div>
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
      <ResultNote result={action.result} />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Tax

function TaxLine({ state, row }: { state: LedgerState; row: SheetTrip }) {
  const { tax } = row
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const action = useAction()
  const canType = state.can_edit && state.marks_ready

  function start() {
    setText(centsToInput(tax.cents ?? tax.computed_cents))
    action.clear()
    setOpen(true)
  }

  async function save() {
    const cents = centsFromInput(text)
    if (cents == null || cents < 0) {
      await action.run(async () => ({ ok: false, message: 'Type the tax as an amount, like 412.50.' }))
      return
    }
    const out = await action.run(() => setTypedTax(row.id, cents))
    if (out.ok) setOpen(false)
  }

  const hasAmount = tax.cents != null && (tax.typed || tax.kind === 'taxed')
  const value = hasAmount ? (
    <Money cents={tax.cents} />
  ) : tax.kind === 'under_weight' ? (
    <span className="lgr-words">{tax.label}</span>
  ) : tax.kind === 'no_price' ? (
    '—'
  ) : (
    <span className="lgr-words lgr-gold">Not known</span>
  )

  return (
    <>
      <div className="lgr-taxblock">
      <Line
        label={
          <>
            Tax{' '}
            {tax.typed ? <span className="lgr-chip lgr-chip--gold lgr-chip--tiny">typed</span> : null}
            {tax.flagged ? <span className="lgr-chip lgr-chip--gold lgr-chip--tiny">needs a look</span> : null}
          </>
        }
        hint={
          tax.kind === 'under_weight' ? undefined : (
            <>
              {tax.flagged ? <b className="lgr-taxword">{tax.label}. </b> : null}
              {tax.detail}
              {/* Where the tax sits only matters once there is an amount. */}
              {hasAmount ? ` ${TRIP_TAX_PLACEMENT_NOTE}` : null}
            </>
          )
        }
        value={value}
      />
      {tax.kind !== 'no_price' ? (
        <div className="lgr-taxedit">
          {open ? (
            <>
              <label className="lgr-field">
                <span>Tax amount</span>
                <input
                  className="lgr-input lgr-input--money"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={text}
                  autoFocus
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void save()
                  }}
                />
              </label>
              <button type="button" className="lgr-btn lgr-btn--solid" disabled={action.busy} onClick={() => void save()}>
                {action.busy ? 'Saving…' : 'Save'}
              </button>
              <button type="button" className="lgr-btn lgr-btn--quiet" onClick={() => setOpen(false)}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <button type="button" className="lgr-link lgr-link--tap" disabled={!canType} onClick={start}>
                {tax.typed ? 'Change the typed amount' : 'Type the tax amount'}
              </button>
              {tax.typed ? (
                <button
                  type="button"
                  className="lgr-link lgr-link--tap"
                  disabled={!canType || action.busy}
                  onClick={() => void action.run(() => setTypedTax(row.id, null))}
                >
                  Go back to the worked-out amount
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}
      </div>
      {action.result && !action.result.ok ? <ResultNote result={action.result} /> : null}
    </>
  )
}

// ---------------------------------------------------------------------------
// Invoiced and paid

type MarkTarget =
  | { what: 'client_invoiced' }
  | { what: 'client_paid' }
  | { what: 'operator_paid'; assignment_id: string }

const MARK_TITLES: Record<MarkTarget['what'], string> = {
  client_invoiced: 'When was the client invoiced?',
  client_paid: 'When did the client pay?',
  operator_paid: 'When was the operator paid?',
}

const MARK_NOTE_HINTS: Record<MarkTarget['what'], string> = {
  client_invoiced: 'Invoice number…',
  client_paid: 'Check number, wire…',
  operator_paid: 'Check number, wire…',
}

function sameTarget(a: MarkTarget | null, b: MarkTarget): boolean {
  if (!a || a.what !== b.what) return false
  return a.what !== 'operator_paid' || (b.what === 'operator_paid' && a.assignment_id === b.assignment_id)
}

function PayStates({ state, row }: { state: LedgerState; row: SheetTrip }) {
  const { client, operators } = row
  const [target, setTarget] = useState<MarkTarget | null>(null)
  const action = useAction()
  const canMark = state.can_edit && state.marks_ready
  const noPrice = client.price_cents <= 0

  function ask(next: MarkTarget) {
    action.clear()
    setTarget((cur) => (sameTarget(cur, next) ? null : next))
  }

  async function save(on: string, note: string) {
    if (!target) return
    const out = await action.run(() =>
      target.what === 'client_invoiced'
        ? markClientInvoiced({ ledger_trip_id: row.id, on, note })
        : target.what === 'client_paid'
          ? markClientPaid({ ledger_trip_id: row.id, on, note })
          : markOperatorPaid({ ledger_trip_id: row.id, assignment_id: target.assignment_id, on, note }),
    )
    if (out.ok) setTarget(null)
  }

  function undo(mark: TripMark) {
    setTarget(null)
    void action.run(() => clearTripMark(mark.id))
  }

  const form = (t: MarkTarget) =>
    sameTarget(target, t) ? (
      <MarkForm
        title={MARK_TITLES[t.what]}
        notePlaceholder={MARK_NOTE_HINTS[t.what]}
        busy={action.busy}
        onSave={(on, note) => void save(on, note)}
        onCancel={() => setTarget(null)}
      />
    ) : null

  return (
    <section className="lgr-glass lgr-card">
      <h3>
        Invoiced and paid
        <small>Set by hand here. Kept in this app only: nothing is sent to QuickBooks or a bank.</small>
      </h3>

      {!state.marks_ready && state.mode === 'live' ? (
        <div className="lgr-notice" role="note">
          <span>Marking by hand is not switched on yet. It starts once the database update is applied (0060).</span>
        </div>
      ) : null}

      <div className="lgr-pay">
        <div className="lgr-pay-top">
          <div style={{ minWidth: 0 }}>
            <div className="lgr-pay-who">Client</div>
            <div className="lgr-meta" style={{ marginTop: 2 }}>
              {noPrice
                ? 'No client price on this trip yet'
                : client.state === 'paid'
                  ? basisLine(client.basis, client.paid_on, client.paid_mark)
                  : client.state === 'invoiced'
                    ? [
                        basisLine(client.basis, client.invoiced_on, client.invoiced_mark),
                        `${formatCents(client.open_cents)} still to come`,
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : `${formatCents(client.price_cents)} to invoice`}
            </div>
          </div>
          <ClientStateChip state={client.state} />
        </div>
        {!noPrice ? (
          <div className="lgr-row-btns">
            {client.state === 'not_invoiced' ? (
              <button
                type="button"
                className={`lgr-btn ${sameTarget(target, { what: 'client_invoiced' }) ? 'is-on' : ''}`}
                disabled={!canMark}
                onClick={() => ask({ what: 'client_invoiced' })}
              >
                Mark invoiced
              </button>
            ) : null}
            {client.state !== 'paid' ? (
              <button
                type="button"
                className={`lgr-btn ${sameTarget(target, { what: 'client_paid' }) ? 'is-on' : ''}`}
                disabled={!canMark}
                onClick={() => ask({ what: 'client_paid' })}
              >
                Mark client paid
              </button>
            ) : null}
            {client.paid_mark ? (
              <button type="button" className="lgr-btn lgr-btn--quiet" disabled={!canMark || action.busy} onClick={() => undo(client.paid_mark!)}>
                Undo paid
              </button>
            ) : client.invoiced_mark && client.state === 'invoiced' ? (
              <button type="button" className="lgr-btn lgr-btn--quiet" disabled={!canMark || action.busy} onClick={() => undo(client.invoiced_mark!)}>
                Undo invoiced
              </button>
            ) : null}
          </div>
        ) : null}
        {form({ what: 'client_invoiced' })}
        {form({ what: 'client_paid' })}
      </div>

      {operators.length === 0 ? <div className="lgr-meta">No operator on this trip yet.</div> : null}
      {operators.map((o) => (
        <OperatorPayRow
          key={o.assignment_id}
          o={o}
          canMark={canMark}
          busy={action.busy}
          on={sameTarget(target, { what: 'operator_paid', assignment_id: o.assignment_id })}
          onAsk={() => ask({ what: 'operator_paid', assignment_id: o.assignment_id })}
          onUndo={undo}
        >
          {form({ what: 'operator_paid', assignment_id: o.assignment_id })}
        </OperatorPayRow>
      ))}

      <ResultNote result={action.result} />
    </section>
  )
}

function OperatorPayRow({
  o,
  canMark,
  busy,
  on,
  onAsk,
  onUndo,
  children,
}: {
  o: OperatorPay
  canMark: boolean
  busy: boolean
  on: boolean
  onAsk: () => void
  onUndo: (mark: TripMark) => void
  children?: ReactNode
}) {
  const paid = o.state === 'paid'
  return (
    <div className="lgr-pay">
      <div className="lgr-pay-top">
        <div style={{ minWidth: 0 }}>
          <div className="lgr-pay-who">{o.operator_name || 'Operator'}</div>
          <div className="lgr-meta" style={{ marginTop: 2 }}>
            {paid
              ? basisLine(o.basis, o.paid_on, o.mark)
              : o.cost_cents <= 0
                ? 'No amount on this operator yet'
                : [
                    `${formatCents(o.open_cents)} to pay`,
                    o.invoice_in ? 'their invoice is in' : 'their invoice has not arrived (this is the quote)',
                  ].join(' · ')}
          </div>
        </div>
        <OperatorStateChip state={o.state} />
      </div>
      {!paid || o.mark ? (
        <div className="lgr-row-btns">
          {!paid ? (
            <button type="button" className={`lgr-btn ${on ? 'is-on' : ''}`} disabled={!canMark} onClick={onAsk}>
              Mark operator paid
            </button>
          ) : (
            <button type="button" className="lgr-btn lgr-btn--quiet" disabled={!canMark || busy} onClick={() => onUndo(o.mark!)}>
              Undo paid
            </button>
          )}
        </div>
      ) : null}
      {children}
    </div>
  )
}

// ---------------------------------------------------------------------------

export function TripDetail({ state, row, onClose }: { state: LedgerState; row: SheetTrip; onClose: () => void }) {
  const { bundle, money } = row
  const { trip, assignments, invoice } = bundle

  // Every payment on record, oldest first. The row's bundle already counts
  // the hand marks as payments.
  const events = useMemo(
    () => [...effectiveEvents(bundle.events)].sort((a, b) => (a.occurred_on ?? '').localeCompare(b.occurred_on ?? '')),
    [bundle.events],
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const flags = row.missing.filter((m) => m.code === 'po_needs_fixing' || m.code === 'negative_margin')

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

        {flags.length ? (
          <div className="lgr-chips">
            {flags.map((m) => (
              <span key={m.code} className="lgr-chip lgr-chip--red">
                {m.label}
              </span>
            ))}
          </div>
        ) : null}

        <section className="lgr-glass lgr-card">
          <h3>Money</h3>
          <div className="lgr-rows">
            <Line
              label="Client invoice"
              hint={
                [
                  invoice?.doc_number ? `No. ${invoice.doc_number}` : null,
                  invoice?.due_date ? `due ${formatDay(invoice.due_date)}` : trip.pay_terms,
                ]
                  .filter(Boolean)
                  .join(' · ') || undefined
              }
              value={<Money cents={money.invoiced_cents} />}
            />
            <TaxLine state={state} row={row} />
            <Line
              label="Operator cost"
              hint={
                assignments.length === 0
                  ? undefined
                  : money.operator_cost_is_final
                    ? 'From the operator’s invoice'
                    : 'Still the quote: the operator’s invoice has not arrived'
              }
              value={<Money cents={-money.operator_cost_cents} />}
            />
            <Line
              label="Margin"
              hint={money.margin_bps != null ? `${formatBps(money.margin_bps)} of the client invoice` : undefined}
              value={<Money cents={money.margin_cents} signed />}
              total
            />
            {money.funder_fee_cents ? (
              <Line label="Funder fee" value={<Money cents={-money.funder_fee_cents} />} />
            ) : null}
            {money.processing_fees_cents ? (
              <Line label="Card and processing fees" value={<Money cents={-money.processing_fees_cents} />} />
            ) : null}
            {money.referral_cents ? (
              <Line
                label="Referral"
                hint={bundle.referral?.name || undefined}
                value={<Money cents={-money.referral_cents} />}
              />
            ) : null}
            <Line label="Net profit" value={<Money cents={money.net_profit_cents} signed />} total />
          </div>
          {row.tax.cents ? (
            <div className="lgr-meta" style={{ marginTop: 0 }}>
              Margin and net profit do not take the tax off.
            </div>
          ) : null}
        </section>

        <PayStates state={state} row={row} />

        <section className="lgr-glass lgr-card">
          <h3>Where it stands</h3>
          <StatusList status={row.status} />
        </section>

        <section className="lgr-glass lgr-card">
          <h3>
            {assignments.length > 1 ? `Operators (${assignments.length})` : 'Operator'}
            {assignments.length > 1 ? <small>Each operator has their own invoice. Costs are added together.</small> : null}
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
                    label="Their invoice"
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

        {events.length ? (
          <details className="lgr-glass lgr-card lgr-details">
            <summary>Payments on record · {events.length}</summary>
            <div className="lgr-rows">
              {events.map((e) => (
                <Line
                  key={e.id}
                  label={EVENT_LABELS[e.kind]}
                  hint={[formatDay(e.occurred_on), eventSource(e), e.memo].filter(Boolean).join(' · ')}
                  value={<Money cents={e.amount_cents} />}
                />
              ))}
            </div>
          </details>
        ) : null}

        {trip.trip_id ? (
          <Link className="lgr-btn" to={`/trips/${trip.trip_id}`}>
            Open the trip page (documents, legs, messages)
          </Link>
        ) : null}
        {trip.notes ? <p className="lgr-meta" style={{ margin: 0 }}>Note: {trip.notes}</p> : null}
        <button type="button" className="lgr-btn lgr-btn--quiet" onClick={onClose}>
          Back to the sheet
        </button>
      </div>
    </div>
  )
}
