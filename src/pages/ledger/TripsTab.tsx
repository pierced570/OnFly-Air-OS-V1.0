/**
 * Money → Trips. One row per trip: PO, client, route, date, operators, what
 * was invoiced, what the operators cost, the margin, where the trip stands,
 * and what is missing. Nothing here is typed — every status comes from facts.
 */

import { useMemo, useState } from 'react'
import {
  TRIP_FILTERS,
  filterTripRows,
  formatBps,
  formatCents,
  formatCentsShort,
  ledgerTotals,
  searchTripRows,
  tripFilterCounts,
  type TripFilter,
  type TripRow,
} from '@/domain/ledger'
import type { LedgerState } from '@/lib/ledgerStore'
import { MissingChips, StatusStepper, formatDay } from '@/pages/ledger/ledgerUi'

const PAGE = 30

function TripCard({ row, onOpen }: { row: TripRow; onOpen: (id: string) => void }) {
  const m = row.money
  return (
    <button type="button" className="lgr-glass lgr-trip" onClick={() => onOpen(row.id)}>
      <div className="lgr-trip-top">
        <div style={{ minWidth: 0 }}>
          <div className="lgr-po">{row.po_written || 'No PO'}</div>
          <div className="lgr-client">{row.client_name || 'No client name'}</div>
          <div className="lgr-meta">
            {[row.route, formatDay(row.flight_date)].filter(Boolean).join(' · ')}
          </div>
          <div className="lgr-meta">
            {row.operator_names.length ? row.operator_names.join(' + ') : 'No operator yet'}
            {row.tails.length ? <span className="lgr-mono"> · {row.tails.join(', ')}</span> : null}
          </div>
        </div>
        <div className="lgr-margin">
          <div className={`v ${m.margin_cents < 0 ? 'lgr-bad' : ''}`}>{formatCentsShort(m.margin_cents)}</div>
          <div className="k">
            margin{m.margin_bps != null ? ` · ${formatBps(m.margin_bps)}` : ''}
          </div>
        </div>
      </div>
      <div className="lgr-nums">
        <div>
          <span className="k">Invoiced</span>
          <span className="v">{formatCentsShort(m.invoiced_cents)}</span>
        </div>
        <div>
          <span className="k">Operator cost{m.operator_cost_is_final ? '' : ' (quote)'}</span>
          <span className="v">{formatCentsShort(m.operator_cost_cents)}</span>
        </div>
      </div>
      <StatusStepper status={row.status} />
      <MissingChips items={row.missing} />
    </button>
  )
}

export function TripsTab({ state, rows, onOpen }: { state: LedgerState; rows: TripRow[]; onOpen: (id: string) => void }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<TripFilter>('open')
  const [shown, setShown] = useState(PAGE)

  const found = useMemo(() => searchTripRows(rows, query), [rows, query])
  const counts = useMemo(() => tripFilterCounts(found), [found])
  const list = useMemo(() => filterTripRows(found, filter), [found, filter])
  const totals = useMemo(
    () => ledgerTotals(list.map((r) => r.bundle), state.settings),
    [list, state.settings],
  )

  return (
    <>
      <div className="lgr-tiles">
        <div className="lgr-glass lgr-tile">
          <div className="lgr-eyebrow">Invoiced</div>
          <div className="v">{formatCentsShort(totals.invoiced_cents)}</div>
          <div className="s">{totals.trips} trips shown</div>
        </div>
        <div className="lgr-glass lgr-tile">
          <div className="lgr-eyebrow">Margin</div>
          <div className="v">{formatCentsShort(totals.margin_cents)}</div>
          <div className="s">after operators, before fees</div>
        </div>
        <div className="lgr-glass lgr-tile">
          <div className="lgr-eyebrow">Clients owe us</div>
          <div className="v">{formatCentsShort(totals.receivable_cents)}</div>
          <div className="s">{totals.open_invoices} unpaid invoices</div>
        </div>
        <div className="lgr-glass lgr-tile">
          <div className="lgr-eyebrow">We owe operators</div>
          <div className="v">{formatCentsShort(totals.payable_cents)}</div>
          <div className="s">bills not yet paid</div>
        </div>
      </div>

      <input
        className="lgr-input"
        type="search"
        inputMode="search"
        placeholder="Search PO, client, operator or tail"
        aria-label="Search trips"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setShown(PAGE)
        }}
      />

      <div className="lgr-filters" role="tablist" aria-label="Which trips">
        {TRIP_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={filter === f.id}
            className={`lgr-chipbtn ${filter === f.id ? 'is-on' : ''}`}
            onClick={() => {
              setFilter(f.id)
              setShown(PAGE)
            }}
          >
            {f.label} <span className="n">{counts[f.id]}</span>
          </button>
        ))}
      </div>

      {list.length === 0 ? (
        <div className="lgr-glass lgr-empty">
          {rows.length === 0
            ? 'No trips yet. A trip appears here as soon as it is booked.'
            : query
              ? `Nothing matches "${query}". Try a PO, a client, an operator or a tail number.`
              : 'Nothing in this list.'}
        </div>
      ) : (
        <div className="lgr-list">
          {list.slice(0, shown).map((row) => (
            <TripCard key={row.id} row={row} onOpen={onOpen} />
          ))}
          {list.length > shown ? (
            <button type="button" className="lgr-btn" onClick={() => setShown((n) => n + PAGE)}>
              Show {Math.min(PAGE, list.length - shown)} more of {list.length - shown}
            </button>
          ) : null}
        </div>
      )}
      {list.length > 0 ? (
        <p className="lgr-meta" style={{ margin: 0 }}>
          Showing {Math.min(shown, list.length)} of {list.length}. Net profit on these trips after funder fees:{' '}
          <span className="lgr-mono">{formatCents(totals.net_profit_cents)}</span>.
        </p>
      ) : null}
    </>
  )
}
