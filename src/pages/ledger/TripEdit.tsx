/**
 * Financials → a trip's facts as boxes, for changing a trip or adding one.
 * The numbers at the foot follow what is typed: they are worked out by the
 * same code as the sheet, on the trip as it would be saved.
 */

import { useMemo, useState, type ReactNode } from 'react'
import {
  applyTripEdit,
  formatCents,
  lockForDate,
  newTripBundle,
  operatorsWithPayments,
  tripEditOf,
  tripTakeHome,
  type FrontedBy,
  type LedgerBundle,
  type TripEdit,
  type TripTaxPayload,
} from '@/domain/ledger'
import { saveTripEdit, tripLock, type LedgerState } from '@/lib/ledgerStore'
import { payloadOfLedgerTrip } from '@/lib/ledgerWeights'
import {
  ResultNote,
  centsFromInput,
  centsToInput,
  investorName,
  sheetRowOf,
  useAction,
} from '@/pages/ledger/ledgerUi'

type OperatorDraft = { id: string; operator_name: string; cost: string; aircraft_type: string; tail: string }

type Draft = {
  flight_date: string
  po_written: string
  client_name: string
  route: string
  price: string
  payload_kind: TripTaxPayload | ''
  fronted_by: FrontedBy
  pay_terms: string
  notes: string
  operators: OperatorDraft[]
}

const newOperator = (): OperatorDraft => ({
  id: `assignment:${crypto.randomUUID()}`,
  operator_name: '',
  cost: '',
  aircraft_type: '',
  tail: '',
})

/** Blank is no amount yet; anything unreadable is refused on Save. */
const amount = (text: string) => (text.trim() ? (centsFromInput(text) ?? Number.NaN) : 0)

function draftOf(edit: TripEdit): Draft {
  return {
    flight_date: edit.flight_date ?? '',
    po_written: edit.po_written,
    client_name: edit.client_name,
    route: edit.route ?? '',
    price: edit.price_cents ? centsToInput(edit.price_cents) : '',
    payload_kind: edit.payload_kind ?? '',
    fronted_by: edit.fronted_by,
    pay_terms: edit.pay_terms ?? '',
    notes: edit.notes ?? '',
    operators: edit.operators.map((o) => ({
      id: o.id,
      operator_name: o.operator_name,
      cost: o.cost_cents ? centsToInput(o.cost_cents) : '',
      aircraft_type: o.aircraft_type ?? '',
      tail: o.tail ?? '',
    })),
  }
}

function editOf(d: Draft): TripEdit {
  return {
    flight_date: d.flight_date || null,
    po_written: d.po_written,
    client_name: d.client_name,
    route: d.route,
    price_cents: amount(d.price),
    payload_kind: d.payload_kind || null,
    fronted_by: d.fronted_by,
    pay_terms: d.pay_terms,
    notes: d.notes,
    operators: d.operators.map((o) => ({
      id: o.id,
      operator_name: o.operator_name,
      cost_cents: amount(o.cost),
      aircraft_type: o.aircraft_type,
      tail: o.tail,
    })),
  }
}

/** What has been typed so far, with half-typed amounts read as nothing. */
function soFar(edit: TripEdit): TripEdit {
  const n = (cents: number) => (Number.isFinite(cents) && cents > 0 ? cents : 0)
  return {
    ...edit,
    price_cents: n(edit.price_cents),
    operators: edit.operators.map((o) => ({ ...o, cost_cents: n(o.cost_cents) })),
  }
}

function names(values: Iterable<string | null | undefined>): string[] {
  return [...new Set([...values].map((v) => v?.trim() ?? '').filter(Boolean))].sort((a, b) => a.localeCompare(b))
}

function Box({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className={`lgr-field ${wide ? 'full' : ''}`}>
      <span>{label}</span>
      {children}
    </label>
  )
}

export function TripEditForm({
  state,
  bundle,
  weightsReady,
  onSaved,
  onCancel,
}: {
  state: LedgerState
  /** The trip being changed. Null adds a new one. */
  bundle: LedgerBundle | null
  weightsReady: boolean
  onSaved: (id: string) => void
  onCancel: () => void
}) {
  const [base] = useState(() => bundle ?? newTripBundle('new'))
  const payload = payloadOfLedgerTrip(base.trip)
  const [opened] = useState(() => tripEditOf(base, payload))
  const [d, setD] = useState<Draft>(() => {
    const start = draftOf(opened)
    return start.operators.length || bundle ? start : { ...start, operators: [newOperator()] }
  })
  const [reason, setReason] = useState('')
  const action = useAction()

  const set = (key: keyof Omit<Draft, 'operators'>) => (e: { target: { value: string } }) =>
    setD((cur) => ({ ...cur, [key]: e.target.value }))
  const setOperator = (id: string, key: keyof OperatorDraft) => (e: { target: { value: string } }) =>
    setD((cur) => ({
      ...cur,
      operators: cur.operators.map((o) => (o.id === id ? { ...o, [key]: e.target.value } : o)),
    }))

  const known = useMemo(
    () => ({
      clients: names(state.bundles.map((b) => b.trip.client_name)),
      operators: names(state.bundles.flatMap((b) => b.assignments.map((a) => a.operator_name))),
      aircraft: names(state.bundles.flatMap((b) => b.assignments.map((a) => a.aircraft_type))),
    }),
    [state.bundles],
  )
  const paid = useMemo(
    () => operatorsWithPayments(base, state.marks.filter((m) => m.ledger_trip_id === base.trip.id)),
    [base, state.marks],
  )

  const investor = investorName(state)
  const edit = editOf(d)
  const row = sheetRowOf(
    state,
    applyTripEdit(base, soFar(edit), { by: '', at: '', settings: state.settings, payload }),
  )
  const home = tripTakeHome(row)
  const unlocked = bundle != null && lockForDate(base.trip.flight_date, state.settings) != null && !tripLock(base)
  const closed = unlocked ? null : lockForDate(d.flight_date || null, state.settings)

  function save() {
    return action.run(async () => {
      const r = await saveTripEdit({
        ledger_trip_id: bundle?.trip.id ?? null,
        edit,
        opened: bundle ? opened : undefined,
        reason,
      })
      if (r.ok && r.ledger_trip_id) onSaved(r.ledger_trip_id)
      return r
    })
  }

  return (
    <form
      className="lgr-editform"
      onChange={() => {
        if (action.result) action.clear()
      }}
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <section className="lgr-glass lgr-card">
        <h3>Trip</h3>
        <div className="lgr-form">
          <Box label="Flight date">
            <input className="lgr-input" type="date" value={d.flight_date} onChange={set('flight_date')} />
          </Box>
          <Box label="PO">
            <input
              className="lgr-input lgr-mono"
              value={d.po_written}
              autoCapitalize="characters"
              autoComplete="off"
              onChange={set('po_written')}
            />
          </Box>
          <Box label="Client" wide>
            <input
              className="lgr-input"
              list="lgr-clients"
              autoComplete="off"
              value={d.client_name}
              onChange={set('client_name')}
            />
          </Box>
          <Box label="Route">
            <input
              className="lgr-input"
              placeholder="KAAA to KBBB"
              autoComplete="off"
              value={d.route}
              onChange={set('route')}
            />
          </Box>
          <Box label="Cargo or passengers">
            <select className="lgr-input" value={d.payload_kind} onChange={set('payload_kind')}>
              {d.payload_kind === '' || !payload ? <option value="">Not said</option> : null}
              <option value="cargo">Cargo</option>
              <option value="pax">Passengers</option>
              {d.payload_kind === 'both' ? <option value="both">Both</option> : null}
            </select>
          </Box>
          <Box label="Client price">
            <input
              className="lgr-input lgr-input--money"
              inputMode="decimal"
              placeholder="0.00"
              autoComplete="off"
              value={d.price}
              onChange={set('price')}
            />
          </Box>
          <Box label="Pay terms">
            <input
              className="lgr-input"
              placeholder="Net 30"
              autoComplete="off"
              value={d.pay_terms}
              onChange={set('pay_terms')}
            />
          </Box>
          <Box label="Who fronted the money" wide>
            <select className="lgr-input" value={d.fronted_by} onChange={set('fronted_by')}>
              {d.fronted_by === 'mixed' ? <option value="mixed">Different for each operator</option> : null}
              <option value="undecided">Not decided</option>
              <option value="own_cash">OnFly</option>
              <option value="funder">{investor === 'Investor' ? investor : `Investor (${investor})`}</option>
              <option value="card">Card</option>
            </select>
          </Box>
          <Box label="Notes" wide>
            <textarea className="lgr-input lgr-input--area" rows={2} value={d.notes} onChange={set('notes')} />
          </Box>
          {closed ? (
            <Box label="Why add to a closed period?" wide>
              <input className="lgr-input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
              <small className="lgr-meta">{closed.reason}</small>
            </Box>
          ) : null}
        </div>
      </section>

      <section className="lgr-glass lgr-card">
        <h3>{d.operators.length > 1 ? 'Operators' : 'Operator'}</h3>
        {d.operators.map((o) => (
          <div key={o.id} className="lgr-form lgr-opbox" role="group" aria-label={o.operator_name || 'Operator'}>
            <Box label="Name" wide>
              <input
                className="lgr-input"
                list="lgr-operators"
                autoComplete="off"
                value={o.operator_name}
                onChange={setOperator(o.id, 'operator_name')}
              />
            </Box>
            <Box label="Cost" wide>
              <input
                className="lgr-input lgr-input--money"
                inputMode="decimal"
                placeholder="0.00"
                autoComplete="off"
                value={o.cost}
                onChange={setOperator(o.id, 'cost')}
              />
            </Box>
            <Box label="Aircraft type">
              <input
                className="lgr-input"
                list="lgr-aircraft"
                autoComplete="off"
                value={o.aircraft_type}
                onChange={setOperator(o.id, 'aircraft_type')}
              />
            </Box>
            <Box label="Tail">
              <input
                className="lgr-input lgr-mono"
                autoCapitalize="characters"
                autoComplete="off"
                value={o.tail}
                onChange={setOperator(o.id, 'tail')}
              />
            </Box>
            {paid.has(o.id) ? null : (
              <button
                type="button"
                className="lgr-link lgr-link--tap full"
                onClick={() => setD((cur) => ({ ...cur, operators: cur.operators.filter((x) => x.id !== o.id) }))}
              >
                Remove {o.operator_name.trim() || 'this operator'}
              </button>
            )}
          </div>
        ))}
        <button
          type="button"
          className="lgr-btn"
          onClick={() => setD((cur) => ({ ...cur, operators: [...cur.operators, newOperator()] }))}
        >
          {d.operators.length ? 'Add another operator' : 'Add an operator'}
        </button>
      </section>

      <datalist id="lgr-clients">
        {known.clients.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      <datalist id="lgr-operators">
        {known.operators.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      <datalist id="lgr-aircraft">
        {known.aircraft.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>

      <div className="lgr-editfoot">
        <dl className="lgr-sums" aria-live="polite">
          <div>
            <dt>Margin</dt>
            <dd className={row.margin_cents < 0 ? 'lgr-bad' : ''}>{formatCents(row.margin_cents)}</dd>
          </div>
          <div>
            <dt>Tax</dt>
            <dd>{row.tax.cents != null ? formatCents(row.tax.cents) : weightsReady && row.price_cents ? 'Not known' : '—'}</dd>
          </div>
          <div>
            <dt>Take-home{home.final ? '' : ' so far'}</dt>
            <dd className={home.cents < 0 ? 'lgr-bad' : ''}>{formatCents(home.cents)}</dd>
          </div>
        </dl>
        <ResultNote result={action.result && !action.result.ok ? action.result : null} />
        <div className="lgr-editbtns">
          <button type="submit" className="lgr-btn lgr-btn--solid" disabled={action.busy}>
            {action.busy ? 'Saving…' : bundle ? 'Save' : 'Add trip'}
          </button>
          <button type="button" className="lgr-btn lgr-btn--quiet" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </form>
  )
}
