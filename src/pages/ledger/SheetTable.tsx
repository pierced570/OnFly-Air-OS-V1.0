/**
 * Financials → the sheet. One line per trip, the way the old sheet read:
 *
 *   Date · PO / trip · Client · Route · Operator · Aircraft / tail ·
 *   Client price · Tax · Operator cost · Margin · Client · Operator
 *
 * A table on a desk, one card per trip on a phone. Search, a month, two
 * "what is still open" filters, sortable columns, a CSV of what is showing
 * and one quiet totals line. Tapping a trip opens its side panel. Ticking
 * trips brings up one bar: export those, or delete them.
 */

import { useCallback, useMemo, useState } from 'react'
import {
  DEFAULT_SHEET_SORT,
  NO_SHEET_FILTERS,
  clientHasNotPaid,
  filterSheetRows,
  firstSortDir,
  formatCents,
  lockForTrip,
  operatorNeedsPaying,
  sheetCsv,
  sheetCsvFileName,
  sheetMonths,
  sheetTotals,
  sheetTotalsLine,
  sortSheetRows,
  type SheetFilters,
  type SheetSort,
  type SheetSortKey,
  type SheetTrip,
  type TripTax,
} from '@/domain/ledger'
import { todayUtc, type LedgerState } from '@/lib/ledgerStore'
import { ConfirmDelete } from '@/pages/ledger/DeleteTrips'
import { ClientStateChip, LockMark, OperatorStateChip, formatDay, formatMonth } from '@/pages/ledger/ledgerUi'

const PAGE = 100

const COLUMNS: Array<{ key: SheetSortKey; label: string; num?: boolean; cls: string }> = [
  { key: 'date', label: 'Date', cls: 'c-date' },
  { key: 'po', label: 'PO / trip', cls: 'c-po' },
  { key: 'client', label: 'Client', cls: 'c-client' },
  { key: 'route', label: 'Route', cls: 'c-route' },
  { key: 'operator', label: 'Operator', cls: 'c-op' },
  { key: 'aircraft', label: 'Aircraft / tail', cls: 'c-ac' },
  { key: 'price', label: 'Client price', num: true, cls: 'c-num' },
  { key: 'tax', label: 'Tax', num: true, cls: 'c-tax' },
  { key: 'cost', label: 'Operator cost', num: true, cls: 'c-num' },
  { key: 'margin', label: 'Margin', num: true, cls: 'c-num' },
  { key: 'client_state', label: 'Client', cls: 'c-state' },
  { key: 'operator_state', label: 'Operator', cls: 'c-state' },
]

/** Sort choices for a phone, where there are no column headers to tap. */
const PHONE_SORTS: Array<{ id: string; label: string; sort: SheetSort }> = [
  { id: 'date-desc', label: 'Newest first', sort: { key: 'date', dir: 'desc' } },
  { id: 'date-asc', label: 'Oldest first', sort: { key: 'date', dir: 'asc' } },
  { id: 'client-asc', label: 'Client A to Z', sort: { key: 'client', dir: 'asc' } },
  { id: 'operator-asc', label: 'Operator A to Z', sort: { key: 'operator', dir: 'asc' } },
  { id: 'price-desc', label: 'Biggest client price', sort: { key: 'price', dir: 'desc' } },
  { id: 'margin-desc', label: 'Biggest margin', sort: { key: 'margin', dir: 'desc' } },
  { id: 'margin-asc', label: 'Smallest margin', sort: { key: 'margin', dir: 'asc' } },
]

function downloadCsv(rows: SheetTrip[], fileName: string): void {
  // The mark at the front tells a spreadsheet the file is UTF-8 (the route arrows).
  const blob = new Blob(['\uFEFF', sheetCsv(rows)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** The tax as a table cell: the amount, "No tax (under 6,000 lb)", or a flag. Never a silent zero. */
function TaxCell({ tax, ready }: { tax: TripTax; ready: boolean }) {
  if (tax.typed) {
    return (
      <span className="lgr-taxcell" title={tax.detail}>
        <span className="lgr-mono">{formatCents(tax.cents)}</span>
        <small className="lgr-gold">typed</small>
      </span>
    )
  }
  if (tax.kind === 'taxed') {
    return (
      <span className="lgr-mono" title={tax.detail}>
        {formatCents(tax.cents)}
      </span>
    )
  }
  if (tax.kind === 'no_price') return <span className="lgr-mute">—</span>
  if (tax.kind === 'under_weight') {
    const [head, tail] = splitLabel(tax.label)
    return (
      <span className="lgr-taxcell lgr-mute" title={tax.detail}>
        {head}
        {tail ? <small>{tail}</small> : null}
      </span>
    )
  }
  // The weight comes from the aircraft list; until it has loaded, say so rather than guess.
  if (!ready && tax.kind === 'weight_unknown') return <span className="lgr-mute">Working it out…</span>
  return (
    <span className="lgr-taxcell lgr-taxflag" title={tax.detail}>
      {tax.label}
    </span>
  )
}

/** "No tax (under 6,000 lb)" → ["No tax", "(under 6,000 lb)"], so the cell breaks in a sensible place. */
function splitLabel(label: string): [string, string] {
  const at = label.indexOf(' (')
  return at < 0 ? [label, ''] : [label.slice(0, at), label.slice(at + 1)]
}

function OperatorStateCell({ row }: { row: SheetTrip }) {
  if (!row.operators.length || !row.operator_state) return <span className="lgr-mute">No operator</span>
  const paid = row.operators.filter((o) => o.state === 'paid').length
  return (
    <span className="lgr-statecell">
      <OperatorStateChip state={row.operator_state} />
      {row.operators.length > 1 ? (
        <small className="lgr-mute">
          {paid} of {row.operators.length} paid
        </small>
      ) : null}
    </span>
  )
}

function ClientStateCell({ row }: { row: SheetTrip }) {
  if (row.price_cents <= 0) return <span className="lgr-mute">No price</span>
  return <ClientStateChip state={row.client.state} />
}

function lines(items: string[], empty: string) {
  if (!items.length) return <span className="lgr-mute">{empty}</span>
  return items.map((text, i) => (
    <span key={`${text}-${i}`} className="lgr-cell-line">
      {text}
    </span>
  ))
}

function PickBox({ on, label, onToggle }: { on: boolean; label: string; onToggle: () => void }) {
  return (
    <label className="lgr-pick" onClick={(e) => e.stopPropagation()}>
      <input type="checkbox" checked={on} aria-label={label} onChange={onToggle} />
    </label>
  )
}

export function SheetTable({
  state,
  rows,
  weightsReady,
  loading,
  onOpen,
}: {
  state: LedgerState
  rows: SheetTrip[]
  /** False until aircraft weights can be looked up. */
  weightsReady: boolean
  loading: boolean
  onOpen: (id: string) => void
}) {
  const [filters, setFilters] = useState<SheetFilters>(NO_SHEET_FILTERS)
  const [sort, setSort] = useState<SheetSort>(DEFAULT_SHEET_SORT)
  const [shown, setShown] = useState(PAGE)
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
  const [deleting, setDeleting] = useState(false)
  const stopDeleting = useCallback(() => setDeleting(false), [])

  const months = useMemo(() => sheetMonths(rows), [rows])
  const filtered = useMemo(() => sortSheetRows(filterSheetRows(rows, filters), sort), [rows, filters, sort])
  const totals = useMemo(() => sheetTotals(filtered), [filtered])
  // What each filter would show on its own, given the search and the month.
  const counts = useMemo(() => {
    const base = filterSheetRows(rows, { ...filters, operator_needs_paying: false, client_not_paid: false })
    return {
      operator: base.filter(operatorNeedsPaying).length,
      client: base.filter(clientHasNotPaid).length,
    }
  }, [rows, filters])

  // A ticked trip the filters hide is not picked: nothing off screen is exported or deleted.
  const picked = useMemo(() => filtered.filter((r) => ticked.has(r.id)), [filtered, ticked])
  const lockOf = (r: SheetTrip) => lockForTrip(r.bundle.trip, state.settings)
  const canDelete = state.can_edit && state.edits_ready

  function tick(id: string) {
    setTicked((cur) => {
      const next = new Set(cur)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  const visible = filtered.slice(0, shown)
  const more = filtered.length - visible.length
  const filtering =
    filters.query.trim() !== '' || filters.month != null || filters.operator_needs_paying || filters.client_not_paid

  function patch(next: Partial<SheetFilters>) {
    setFilters((f) => ({ ...f, ...next }))
    setShown(PAGE)
  }

  function sortBy(key: SheetSortKey) {
    setSort((cur) =>
      cur.key === key ? { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: firstSortDir(key) },
    )
    setShown(PAGE)
  }

  const phoneSort = PHONE_SORTS.find((s) => s.sort.key === sort.key && s.sort.dir === sort.dir)?.id ?? ''

  return (
    <section className="lgr-sheetwrap" aria-label="Trips">
      <div className="lgr-tools">
        <input
          className="lgr-input lgr-tools-search"
          type="search"
          placeholder="Search PO, client, operator or tail"
          aria-label="Search trips"
          value={filters.query}
          onChange={(e) => patch({ query: e.target.value })}
        />
        <select
          className="lgr-input lgr-tools-month"
          aria-label="Month"
          value={filters.month ?? ''}
          onChange={(e) => patch({ month: e.target.value || null })}
        >
          <option value="">All months</option>
          {months.map((m) => (
            <option key={m.month} value={m.month}>
              {formatMonth(m.month)} ({m.trips})
            </option>
          ))}
        </select>
        <select
          className="lgr-input lgr-tools-sort"
          aria-label="Sort"
          value={phoneSort}
          onChange={(e) => {
            const pick = PHONE_SORTS.find((s) => s.id === e.target.value)
            if (pick) {
              setSort(pick.sort)
              setShown(PAGE)
            }
          }}
        >
          {phoneSort === '' ? <option value="">Sorted by a column</option> : null}
          {PHONE_SORTS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </div>

      <div className="lgr-tools lgr-tools--chips">
        <button
          type="button"
          className={`lgr-chipbtn ${filters.operator_needs_paying ? 'is-on' : ''}`}
          aria-pressed={filters.operator_needs_paying}
          onClick={() => patch({ operator_needs_paying: !filters.operator_needs_paying })}
        >
          Operator needs paying <span className="n">{counts.operator}</span>
        </button>
        <button
          type="button"
          className={`lgr-chipbtn ${filters.client_not_paid ? 'is-on' : ''}`}
          aria-pressed={filters.client_not_paid}
          onClick={() => patch({ client_not_paid: !filters.client_not_paid })}
        >
          Client has not paid <span className="n">{counts.client}</span>
        </button>
        {filtering ? (
          <button type="button" className="lgr-link lgr-link--tap" onClick={() => patch(NO_SHEET_FILTERS)}>
            Show everything
          </button>
        ) : null}
        <button
          type="button"
          className="lgr-btn lgr-tools-csv"
          disabled={!filtered.length}
          title="Downloads the trips showing below as a CSV file"
          onClick={() => downloadCsv(filtered, sheetCsvFileName(filters, todayUtc()))}
        >
          Download CSV
        </button>
      </div>

      {loading ? (
        <div className="lgr-glass lgr-empty">Loading the trips…</div>
      ) : filtered.length === 0 ? (
        <div className="lgr-glass lgr-empty">
          {rows.length === 0 ? 'No trips yet.' : 'No trip matches that.'}{' '}
          {filtering ? (
            <button type="button" className="lgr-link" onClick={() => patch(NO_SHEET_FILTERS)}>
              Show everything
            </button>
          ) : null}
        </div>
      ) : (
        <>
          {/* Desk: the sheet. */}
          <div className="lgr-glass lgr-tablebox">
            <table className="lgr-table">
              <thead>
                <tr>
                  <th scope="col" className="c-pick">
                    <PickBox
                      on={picked.length > 0 && picked.length === filtered.length}
                      label="Pick every trip showing"
                      onToggle={() =>
                        setTicked(new Set(picked.length === filtered.length ? [] : filtered.map((r) => r.id)))
                      }
                    />
                  </th>
                  {COLUMNS.map((c) => {
                    const on = sort.key === c.key
                    return (
                      <th
                        key={c.key}
                        scope="col"
                        className={`${c.cls} ${c.num ? 'is-num' : ''}`}
                        aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                      >
                        <button type="button" className={on ? 'is-on' : ''} onClick={() => sortBy(c.key)}>
                          {c.label}
                          <span className="arrow" aria-hidden="true">
                            {on ? (sort.dir === 'asc' ? '▲' : '▼') : ''}
                          </span>
                        </button>
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => {
                  const lock = lockOf(r)
                  return (
                    <tr key={r.id} className={ticked.has(r.id) ? 'is-picked' : undefined} onClick={() => onOpen(r.id)}>
                      <td className="c-pick">
                        <PickBox on={ticked.has(r.id)} label={`Pick ${r.po_written || 'this trip'}`} onToggle={() => tick(r.id)} />
                      </td>
                      <td className="c-date">
                        {r.flight_date ? formatDay(r.flight_date) : <span className="lgr-mute">No date</span>}
                        {lock ? <LockMark reason={lock.reason} /> : null}
                      </td>
                      <td className="c-po">
                        <button
                          type="button"
                          className="lgr-pobtn"
                          onClick={(e) => {
                            e.stopPropagation()
                            onOpen(r.id)
                          }}
                        >
                          {r.po_written || 'No PO'}
                        </button>
                      </td>
                      <td className="c-client">{r.client_name || <span className="lgr-mute">No client</span>}</td>
                      <td className="c-route">{r.route || <span className="lgr-mute">—</span>}</td>
                      <td className="c-op">
                        {lines(
                          r.operators.map((o) => o.operator_name || 'Unnamed operator'),
                          'No operator',
                        )}
                      </td>
                      <td className="c-ac">
                        {r.operators.some((o) => o.kind === 'aircraft' && (o.aircraft_type || o.tail)) ? (
                          r.operators
                            .filter((o) => o.kind === 'aircraft' && (o.aircraft_type || o.tail))
                            .map((o) => (
                              <span key={o.assignment_id} className="lgr-cell-line">
                                {o.aircraft_type || <span className="lgr-mute">Type not known</span>}
                                {o.tail ? <small className="lgr-mono">{o.tail}</small> : null}
                              </span>
                            ))
                        ) : (
                          <span className="lgr-mute">—</span>
                        )}
                      </td>
                      <td className="c-num is-num lgr-mono">{formatCents(r.price_cents)}</td>
                      <td className="c-tax is-num">
                        <TaxCell tax={r.tax} ready={weightsReady} />
                      </td>
                      <td className="c-num is-num lgr-mono">{formatCents(r.operator_cost_cents)}</td>
                      <td className={`c-num is-num lgr-mono ${r.margin_cents < 0 ? 'lgr-bad' : ''}`}>
                        {formatCents(r.margin_cents)}
                      </td>
                      <td className="c-state">
                        <ClientStateCell row={r} />
                      </td>
                      <td className="c-state">
                        <OperatorStateCell row={r} />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {/* Phone: one card per trip, the same facts. */}
          <ul className="lgr-cards">
            {visible.map((r) => {
              const lock = lockOf(r)
              return (
                <li key={r.id}>
                  <PickBox on={ticked.has(r.id)} label={`Pick ${r.po_written || 'this trip'}`} onToggle={() => tick(r.id)} />
                  <button
                    type="button"
                    className={`lgr-glass lgr-tripcard ${ticked.has(r.id) ? 'is-picked' : ''}`}
                    onClick={() => onOpen(r.id)}
                  >
                    <span className="top">
                      <span className="lgr-po">{r.po_written || 'No PO'}</span>
                      <span className="lgr-mute">
                        {r.flight_date ? formatDay(r.flight_date) : 'No date'}
                        {lock ? <LockMark reason={lock.reason} /> : null}
                      </span>
                    </span>
                    <span className="lgr-client">{r.client_name || 'No client'}</span>
                    <span className="lgr-meta">
                      {[r.route, ...r.operators.map((o) => o.operator_name), ...r.aircraft].filter(Boolean).join(' · ') ||
                        'No route or operator yet'}
                    </span>
                    <span className="nums">
                      <span>
                        <span className="k">Client price</span>
                        <span className="v">{formatCents(r.price_cents)}</span>
                      </span>
                      <span>
                        <span className="k">Tax</span>
                        <span className="v v--tax">
                          <TaxCell tax={r.tax} ready={weightsReady} />
                        </span>
                      </span>
                      <span>
                        <span className="k">Operator cost</span>
                        <span className="v">{formatCents(r.operator_cost_cents)}</span>
                      </span>
                      <span>
                        <span className="k">Margin</span>
                        <span className={`v ${r.margin_cents < 0 ? 'lgr-bad' : ''}`}>{formatCents(r.margin_cents)}</span>
                      </span>
                    </span>
                    <span className="states">
                      <span>
                        <span className="k">Client</span>
                        <ClientStateCell row={r} />
                      </span>
                      <span>
                        <span className="k">Operator</span>
                        <OperatorStateCell row={r} />
                      </span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>

          {more > 0 ? (
            <button type="button" className="lgr-btn" onClick={() => setShown((n) => n + PAGE)}>
              Show {Math.min(more, PAGE)} more of {more}
            </button>
          ) : null}

          <p className="lgr-totals">
            {sheetTotalsLine(totals)}
            {totals.tax_flagged ? ` · tax not known on ${totals.tax_flagged}` : ''}
          </p>

          {picked.length ? (
            <div className="lgr-pickbar" role="region" aria-label="Picked trips">
              <b>{picked.length} picked</b>
              <button
                type="button"
                className="lgr-btn"
                onClick={() => downloadCsv(picked, `financials-selected-${todayUtc()}.csv`)}
              >
                Export selected
              </button>
              {canDelete ? (
                <button type="button" className="lgr-btn" onClick={() => setDeleting(true)}>
                  Delete selected
                </button>
              ) : null}
              <button type="button" className="lgr-btn lgr-btn--quiet" onClick={() => setTicked(new Set())}>
                Clear
              </button>
            </div>
          ) : null}
          {deleting ? (
            <ConfirmDelete
              trips={picked.map((r) => r.bundle)}
              onDone={() => {
                setTicked(new Set())
                setDeleting(false)
              }}
              onClose={stopDeleting}
            />
          ) : null}
        </>
      )}
    </section>
  )
}
