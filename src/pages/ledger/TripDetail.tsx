/**
 * One trip, opened from the Financials sheet: the money down to the
 * take-home, who has been invoiced and paid, where the trip stands and why,
 * each operator with their invoice, and what has been changed. "Edit" turns
 * the facts into boxes; a trip in a closed period is locked until a person
 * unlocks it with a reason.
 *
 * The pay states are set here by hand. They are app-only records: nothing on
 * this panel is sent to QuickBooks or to a bank.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  PAY_BASIS_LABELS,
  TRIP_TAX_PLACEMENT_NOTE,
  bookingDifferences,
  effectiveEvents,
  formatBps,
  formatCents,
  lockForTrip,
  tripTakeHome,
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
  bookingFor,
  chooseFunding,
  clearTripMark,
  inboxFileUrl,
  markClientInvoiced,
  markClientPaid,
  markOperatorPaid,
  relockTrips,
  setTypedTax,
  tripLock,
  unlockTrip,
  type LedgerState,
} from '@/lib/ledgerStore'
import { ConfirmDelete } from '@/pages/ledger/DeleteTrips'
import { TripChanges } from '@/pages/ledger/TripChanges'
import { TripEditForm } from '@/pages/ledger/TripEdit'
import {
  ClientStateChip,
  EditsOff,
  Line,
  MarkForm,
  Money,
  OperatorStateChip,
  ResultNote,
  StatusList,
  centsFromInput,
  centsToInput,
  formatDay,
  investorName,
  useAction,
} from '@/pages/ledger/ledgerUi'

const EVENT_LABELS: Record<MoneyEventKind, string> = {
  client_payment: 'Client paid us',
  operator_payment: 'We paid the operator',
  funder_advance: 'Investor paid the operator',
  funder_repayment: 'We repaid the investor',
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
  const options: Array<{ id: FundingSource; label: string }> = [
    { id: 'own_cash', label: 'OnFly' },
    { id: 'funder', label: investorName(state, own?.funder_name) },
    { id: 'card', label: 'Card' },
  ]
  const locked = tripLock(row.bundle) != null
  // Once it is chosen, or while the trip is locked, it reads as a fact. Without Edit, the buttons stay.
  if (locked || (state.edits_ready && chosen !== 'undecided')) {
    return (
      <Line
        label="Who fronted the money"
        value={
          <span className="lgr-words">{options.find((o) => o.id === chosen)?.label ?? 'Not decided'}</span>
        }
      />
    )
  }
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <div className="lgr-eyebrow">Who fronted the money</div>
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
                  funder_name: o.id === 'funder' ? own?.funder_name : null,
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
  const locked = tripLock(row.bundle) != null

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
    <Money cents={-tax.cents!} />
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
      {tax.kind !== 'no_price' && !locked ? (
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

/** Price, cost, margin, tax, fees, take-home: read down, each line comes off the one above. */
function MoneyCard({ state, row, weightsReady }: { state: LedgerState; row: SheetTrip; weightsReady: boolean }) {
  const { money, bundle } = row
  const { trip, assignments, invoice } = bundle
  const home = tripTakeHome(row)
  return (
    <section className="lgr-glass lgr-card">
      <h3>Money</h3>
      <div className="lgr-rows">
        <Line
          label="Client price"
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
          hint={money.margin_bps != null ? `Before tax · ${formatBps(money.margin_bps)} of the client price` : 'Before tax'}
          value={<Money cents={money.margin_cents} signed />}
          total
        />
        <TaxLine state={state} row={row} />
        {money.funder_fee_cents ? (
          <Line label="Investor fee" value={<Money cents={-money.funder_fee_cents} />} />
        ) : null}
        {money.processing_fees_cents ? (
          <Line label="Card and processing fees" value={<Money cents={-money.processing_fees_cents} />} />
        ) : null}
        <Line
          label={home.final ? 'Take-home' : 'Take-home so far'}
          hint={
            home.final ? undefined : weightsReady ? (
              <span className="lgr-gold">Missing: {home.missing_words.join(', ')}</span>
            ) : (
              'Working it out…'
            )
          }
          value={<Money cents={home.cents} signed />}
          total
        />
        {money.referral_cents ? (
          <>
            <Line
              label={home.final ? 'Referral' : 'Referral so far'}
              hint={bundle.referral?.name || undefined}
              value={<Money cents={-money.referral_cents} />}
            />
            <Line label="After the referral" value={<Money cents={home.after_referral_cents} signed />} />
          </>
        ) : null}
      </div>
    </section>
  )
}

/** Why a trip is locked, and the one way to open it: a typed reason. */
function LockNotice({ state, row }: { state: LedgerState; row: SheetTrip }) {
  const [asking, setAsking] = useState(false)
  const [why, setWhy] = useState('')
  const action = useAction()
  const closed = lockForTrip(row.bundle.trip, state.settings)
  if (!closed) return null
  if (!tripLock(row.bundle)) {
    return (
      <div className="lgr-notice">
        <span>Unlocked until you leave this page.</span>
        <button type="button" className="lgr-link lgr-link--tap" onClick={relockTrips}>
          Lock it again
        </button>
      </div>
    )
  }
  return (
    <div className="lgr-notice lgr-notice--quiet">
      <span>
        <b>Locked.</b> {closed.reason}
      </span>
      {asking ? (
        <form
          className="lgr-unlock"
          onSubmit={(e) => {
            e.preventDefault()
            void action.run(() => unlockTrip(row.id, why))
          }}
        >
          <label className="lgr-field">
            <span>Why change it?</span>
            <input className="lgr-input" autoFocus maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} />
          </label>
          <div className="lgr-editbtns">
            <button type="submit" className="lgr-btn lgr-btn--solid" disabled={action.busy || !why.trim()}>
              Unlock
            </button>
            <button type="button" className="lgr-btn lgr-btn--quiet" onClick={() => setAsking(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="lgr-btn" disabled={!state.can_edit} onClick={() => setAsking(true)}>
          Unlock
        </button>
      )}
      <ResultNote result={action.result && !action.result.ok ? action.result : null} />
    </div>
  )
}

/** The panel itself: full screen on a phone, at the side on a desk. */
function Panel({
  label,
  title,
  meta,
  action,
  holds,
  onClose,
  children,
}: {
  label: string
  title: ReactNode
  meta?: ReactNode
  action?: ReactNode
  /** True while boxes are open: a stray tap or Escape does not throw away what was typed. */
  holds?: boolean
  onClose: () => void
  children: ReactNode
}) {
  useEffect(() => {
    if (holds) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [holds, onClose])
  return (
    <div className="lgr-scrim" onClick={holds ? undefined : onClose}>
      <div
        className="lgr-sheet lgr-rise"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="lgr-sheet-head">
          <div style={{ minWidth: 0, flex: '1 1 auto' }}>
            <div className="lgr-po">{title}</div>
            {meta ? (
              <div className="lgr-meta" style={{ marginTop: 2 }}>
                {meta}
              </div>
            ) : null}
          </div>
          {action}
          <button type="button" className="lgr-x" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

/** A trip added by hand: the same boxes, empty. */
export function NewTrip({
  state,
  weightsReady,
  onSaved,
  onClose,
}: {
  state: LedgerState
  weightsReady: boolean
  onSaved: (id: string) => void
  onClose: () => void
}) {
  return (
    <Panel label="Add a trip" title="New trip" holds onClose={onClose}>
      <TripEditForm state={state} bundle={null} weightsReady={weightsReady} onSaved={onSaved} onCancel={onClose} />
    </Panel>
  )
}

const LOADS = { cargo: 'Cargo', pax: 'Passengers', both: 'Cargo and passengers' } as const

export function TripDetail({
  state,
  row,
  weightsReady,
  onClose,
}: {
  state: LedgerState
  row: SheetTrip
  weightsReady: boolean
  onClose: () => void
}) {
  const { bundle } = row
  const { trip, assignments } = bundle
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const stopDeleting = useCallback(() => setDeleting(false), [])
  const locked = tripLock(bundle) != null
  const canEdit = state.can_edit && state.edits_ready && !locked

  // Every payment on record, oldest first. The row's bundle already counts
  // the hand marks as payments.
  const events = useMemo(
    () => [...effectiveEvents(bundle.events)].sort((a, b) => (a.occurred_on ?? '').localeCompare(b.occurred_on ?? '')),
    [bundle.events],
  )
  const booking = trip.trip_id ? bookingFor(bundle) : null
  const differs = booking ? bookingDifferences(bundle, booking) : []
  const flags = row.missing.filter((m) => m.code === 'po_needs_fixing' || m.code === 'negative_margin')
  const label = `Trip ${row.po_written || ''}`

  if (editing) {
    // The boxes hold the trip as it was stored, without the hand marks counted in.
    const stored = state.bundles.find((b) => b.trip.id === row.id) ?? bundle
    return (
      <Panel label={label} title={row.po_written || 'No PO'} holds onClose={onClose}>
        <TripEditForm
          state={state}
          bundle={stored}
          weightsReady={weightsReady}
          onSaved={() => setEditing(false)}
          onCancel={() => setEditing(false)}
        />
      </Panel>
    )
  }

  return (
    <>
      <Panel
        label={label}
        title={row.po_written || 'No PO'}
        meta={[row.client_name, row.route, formatDay(row.flight_date), trip.payload_kind ? LOADS[trip.payload_kind] : null]
          .filter(Boolean)
          .join(' · ')}
        action={
          canEdit ? (
            <button type="button" className="lgr-btn" onClick={() => setEditing(true)}>
              Edit
            </button>
          ) : null
        }
        onClose={onClose}
      >
        <LockNotice state={state} row={row} />
        {state.can_edit && !state.edits_ready ? <EditsOff /> : null}

        {flags.length ? (
          <div className="lgr-chips">
            {flags.map((m) => (
              <span key={m.code} className="lgr-chip lgr-chip--red">
                {m.label}
              </span>
            ))}
          </div>
        ) : null}

        <MoneyCard state={state} row={row} weightsReady={weightsReady} />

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

        <TripChanges id={row.id} version={bundle} />

        {trip.notes ? <p className="lgr-meta" style={{ margin: 0 }}>Note: {trip.notes}</p> : null}
        {differs.length ? (
          <p className="lgr-meta" style={{ margin: 0 }}>
            <b className="lgr-gold">The trip page says something else:</b> {differs.join(' · ')}
          </p>
        ) : null}
        {trip.trip_id ? (
          <Link className="lgr-btn" to={`/trips/${trip.trip_id}`}>
            Open the trip page (documents, legs, messages)
          </Link>
        ) : null}
        <button type="button" className="lgr-btn lgr-btn--quiet" onClick={onClose}>
          Back to the sheet
        </button>
        {canEdit ? (
          <button type="button" className="lgr-link lgr-link--tap lgr-link--bad" onClick={() => setDeleting(true)}>
            Delete this trip
          </button>
        ) : null}
      </Panel>
      {/* Beside the panel, not in it: the panel scrolls, the question must not. */}
      {deleting ? <ConfirmDelete trips={[bundle]} onDone={onClose} onClose={stopDeleting} /> : null}
    </>
  )
}
