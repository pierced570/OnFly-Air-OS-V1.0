/**
 * Financials → "To pay". The short list of operators who still need paying:
 * who, which trip, how much, and whether their invoice has arrived. "Mark
 * paid" records it in the app only; no money moves and nothing is sent to
 * QuickBooks or a bank.
 */

import { useMemo, useState } from 'react'
import { formatCents, sumCents, toPayList, type SheetTrip, type ToPayItem } from '@/domain/ledger'
import { markOperatorPaid, type LedgerState } from '@/lib/ledgerStore'
import { MarkForm, ResultNote, formatDay, useAction } from '@/pages/ledger/ledgerUi'

const FIRST = 5

function ToPayRow({
  item,
  canMark,
  onOpenTrip,
}: {
  item: ToPayItem
  canMark: boolean
  onOpenTrip: (id: string) => void
}) {
  const [asking, setAsking] = useState(false)
  const action = useAction()
  return (
    <li className="lgr-topay-item">
      <div className="lgr-topay-row">
        <button type="button" className="lgr-topay-who" onClick={() => onOpenTrip(item.ledger_trip_id)}>
          <span className="n">{item.operator_name || 'Operator'}</span>
          <span className="t">
            <span className="lgr-mono lgr-gold">{item.po_written || 'No PO'}</span>
            {[item.client_name, item.route, item.flight_date ? formatDay(item.flight_date) : null]
              .filter(Boolean)
              .map((part) => ` · ${part}`)
              .join('')}
          </span>
        </button>
        <div className="lgr-topay-amt">
          {item.amount_cents > 0 ? (
            <>
              <span className="lgr-mono">{formatCents(item.amount_cents)}</span>
              <span className={`lgr-chip ${item.invoice_in ? 'lgr-chip--green' : ''}`}>
                {item.invoice_in ? 'Invoice in' : 'No invoice yet'}
              </span>
            </>
          ) : (
            <span className="lgr-mute">No amount yet</span>
          )}
        </div>
        <button
          type="button"
          className={`lgr-btn ${asking ? 'is-on' : ''}`}
          disabled={!canMark}
          aria-expanded={asking}
          onClick={() => {
            action.clear()
            setAsking((v) => !v)
          }}
        >
          Mark paid
        </button>
      </div>
      {asking ? (
        <MarkForm
          title={`When was ${item.operator_name || 'the operator'} paid?`}
          notePlaceholder="Check number, wire…"
          hint="This is a note in this app only. No money moves and nothing goes to QuickBooks."
          busy={action.busy}
          onCancel={() => setAsking(false)}
          onSave={(on, note) =>
            void action.run(() =>
              markOperatorPaid({
                ledger_trip_id: item.ledger_trip_id,
                assignment_id: item.assignment_id,
                on,
                note,
              }),
            )
          }
        />
      ) : null}
      {action.result && !action.result.ok ? <ResultNote result={action.result} /> : null}
    </li>
  )
}

export function ToPay({
  state,
  rows,
  onOpenTrip,
}: {
  state: LedgerState
  /** Every trip on the sheet, not only the ones the filters show. */
  rows: SheetTrip[]
  onOpenTrip: (id: string) => void
}) {
  const items = useMemo(() => toPayList(rows), [rows])
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, FIRST)
  const total = sumCents(items.map((i) => i.amount_cents))
  const canMark = state.can_edit && state.marks_ready

  return (
    <section className="lgr-glass lgr-card" aria-label="To pay">
      <h3>
        To pay
        <small>
          {items.length === 0
            ? 'Nobody is waiting to be paid.'
            : `${items.length} ${items.length === 1 ? 'operator' : 'operators'} · ${formatCents(total)} · oldest flight first`}
        </small>
      </h3>
      {items.length ? (
        <ul className="lgr-topay">
          {shown.map((item) => (
            <ToPayRow key={item.assignment_id} item={item} canMark={canMark} onOpenTrip={onOpenTrip} />
          ))}
        </ul>
      ) : null}
      {items.length > FIRST ? (
        <button type="button" className="lgr-link lgr-link--tap" style={{ alignSelf: 'flex-start' }} onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      ) : null}
    </section>
  )
}
