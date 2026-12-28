/**
 * All Time Info — the automatic log. One row per request or trip, filled from
 * what the app already records. A table and filters; nobody types anything.
 */

import { Fragment, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import {
  LOG_COLUMNS,
  OUTCOME_FILTERS,
  airborneFromLabel,
  distinctValues,
  filterLogRows,
  localDay,
  logRowsToCsv,
  monthRange,
  outcomeLabel,
  outcomeWords,
  sortLogRows,
  sourceLabel,
  utcStamp,
  type LogColumn,
  type LogOutcome,
  type LogOutcomeFilter,
  type LogRow,
  type LogSortKey,
} from '@/domain/allTimeInfo'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import {
  getAllTimeStatus,
  listAllTimeRows,
  refreshAllTime,
  subscribeAllTime,
} from '@/lib/allTimeInfoStore'

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
/** Rows drawn at a time. The CSV always holds every row the filters leave. */
const PAGE = 200

const INPUT =
  'min-h-11 w-full min-w-0 rounded-md border border-border bg-ink px-3 py-2 text-sm text-cream outline-none focus:border-gold'
const BUTTON =
  'min-h-11 rounded-md border border-border px-3 py-2 text-sm text-muted hover:text-cream'

function localTime(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  })
}

function usd(n: number | null): string {
  if (n == null) return ''
  return n.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })
}

function outcomeTone(outcome: LogOutcome): string {
  if (outcome === 'quoted') return 'border-gold/50 bg-gold/10 text-gold'
  if (outcome === 'booked' || outcome === 'flown' || outcome === 'delivered') {
    return 'border-onplan/40 bg-onplan/10 text-onplan'
  }
  if (outcome === 'lost' || outcome === 'cancelled' || outcome === 'deleted') {
    return 'border-late/40 bg-late/10 text-late'
  }
  return 'border-border text-muted'
}

function cellText(row: LogRow, col: LogColumn): string {
  if (col.key === 'outcome') return outcomeLabel(row.outcome)
  if (col.key === 'source') return sourceLabel(row.source)
  const v = row[col.key]
  if (col.kind === 'time') return localTime(String(v ?? ''))
  if (col.kind === 'money') return usd(v as number | null)
  if (v == null) return ''
  return String(v)
}

function downloadCsv(csv: string, name: string) {
  // The byte-order mark makes a spreadsheet read accented names correctly.
  const blob = new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] uppercase tracking-wider text-muted">{label}</dt>
      <dd className="mt-0.5 break-words text-sm text-cream">
        {children || <span className="text-muted">—</span>}
      </dd>
    </div>
  )
}

/** A time in local words with UTC under it; nothing when there is no time. */
function when(iso: string): React.ReactNode {
  if (!iso) return null
  return (
    <>
      {localTime(iso)}
      <span className="block text-xs text-muted">{utcStamp(iso)} UTC</span>
    </>
  )
}

function Detail({ row }: { row: LogRow }) {
  const moved = [
    row.people ? `${row.people} ${row.people === 1 ? 'person' : 'people'}` : '',
    row.pieces ? `${row.pieces} ${row.pieces === 1 ? 'piece' : 'pieces'}` : '',
    row.weight_lb ? `${row.weight_lb.toLocaleString('en-US')} lb` : '',
  ].filter(Boolean)
  return (
    <div className="space-y-4 px-3 py-4 sm:px-4" data-testid="log-detail">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-4">
        <Fact label="Request received">{when(row.received_at)}</Fact>
        <Fact label="Came from">{sourceLabel(row.source)}</Fact>
        <Fact label="Client">{row.client}</Fact>
        <Fact label="Route">{row.route || [row.from, row.to].filter(Boolean).join(' to ')}</Fact>
        <Fact label="What moved">
          {moved.length || row.cargo ? (
            <>
              {moved.join(', ')}
              {row.cargo ? <span className="block text-xs text-muted">{row.cargo}</span> : null}
            </>
          ) : null}
        </Fact>
        <Fact label="Outcome">{outcomeWords(row)}</Fact>
        <Fact label="Booked">{when(row.booked_at)}</Fact>
        <Fact label="Operator and aircraft">
          {[row.operator, row.aircraft_type, row.tail].filter(Boolean).join(', ')}
        </Fact>
        <Fact label="Airborne">
          {row.airborne_at ? (
            <>
              {when(row.airborne_at)}
              {row.airborne_from ? (
                <span className="block text-xs text-muted">{airborneFromLabel(row.airborne_from)}</span>
              ) : null}
            </>
          ) : null}
        </Fact>
        <Fact label="Landed">{when(row.landed_at)}</Fact>
        <Fact label="Delivered">{when(row.delivered_at)}</Fact>
        <Fact label="Referral">{row.referral}</Fact>
        <Fact label="Client price">{usd(row.client_price)}</Fact>
        <Fact label="Operator cost">{usd(row.operator_cost)}</Fact>
        <Fact label="Margin">{usd(row.margin)}</Fact>
      </dl>

      <div>
        <div className="text-[11px] uppercase tracking-wider text-muted">
          Quotes sent ({row.quotes.length})
        </div>
        {row.quotes.length === 0 ? (
          <p className="mt-1 text-sm text-muted">No quote was sent from the app for this one.</p>
        ) : (
          <ul className="mt-1 space-y-2">
            {row.quotes.map((q, i) => (
              <li key={q.at + i} className="rounded-md border border-border bg-ink px-3 py-2 text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span className="text-cream">
                    {localTime(q.at)}{' '}
                    <span className="text-xs text-muted">({utcStamp(q.at)} UTC)</span>
                  </span>
                  <span className="font-medium text-gold">
                    {q.price != null ? usd(q.price) : 'Price not recorded'}
                  </span>
                </div>
                {q.options.length > 0 && (
                  <ul className="mt-1 space-y-0.5 text-xs text-muted">
                    {q.options.map((o, j) => (
                      <li key={o.label + j}>
                        {[o.label, o.aircraft_type, o.price != null ? usd(o.price) : '']
                          .filter(Boolean)
                          .join(' · ')}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {row.outcome !== 'deleted' && (
        <Link
          to={`/trips/${row.trip_id}`}
          className="inline-flex min-h-11 items-center text-sm text-gold hover:underline"
        >
          Open the trip
        </Link>
      )}
    </div>
  )
}

export default function AllTimeInfoPage() {
  const rows = useSyncExternalStore(subscribeAllTime, listAllTimeRows, listAllTimeRows)
  const status = useSyncExternalStore(subscribeAllTime, getAllTimeStatus, getAllTimeStatus)

  const thisMonth = useMemo(() => monthRange(localDay(new Date().toISOString(), TIME_ZONE)), [])
  const [from, setFrom] = useState(thisMonth.from)
  const [to, setTo] = useState(thisMonth.to)
  const [outcome, setOutcome] = useState<LogOutcomeFilter>('all')
  const [client, setClient] = useState('')
  const [operator, setOperator] = useState('')
  const [search, setSearch] = useState('')
  const [sortKey, setSortKey] = useState<LogSortKey>('received_at')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const [openId, setOpenId] = useState<string | null>(null)
  const [limit, setLimit] = useState(PAGE)
  // A table on a wide screen, cards on a phone or tablet — only one is drawn.
  const wide = useMediaQuery('(min-width: 1024px)')

  useEffect(() => {
    void refreshAllTime()
  }, [])

  const clients = useMemo(() => distinctValues(rows, 'client'), [rows])
  const operators = useMemo(() => distinctValues(rows, 'operator'), [rows])

  const shown = useMemo(
    () =>
      sortLogRows(
        filterLogRows(rows, { from, to, outcome, client, operator, search, timeZone: TIME_ZONE }),
        sortKey,
        sortDir,
      ),
    [rows, from, to, outcome, client, operator, search, sortKey, sortDir],
  )

  // Back to the first page whenever the filters or the sort change.
  useEffect(() => {
    setLimit(PAGE)
  }, [from, to, outcome, client, operator, search, sortKey, sortDir])
  const drawn = shown.length > limit ? shown.slice(0, limit) : shown

  const isThisMonth = from === thisMonth.from && to === thisMonth.to
  const isAllTime = !from && !to

  function sortBy(key: LogSortKey) {
    if (key === sortKey) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
      return
    }
    setSortKey(key)
    const col = LOG_COLUMNS.find((c) => c.key === key)
    setSortDir(col?.kind === 'text' ? 'asc' : 'desc')
  }

  function download() {
    const span = isAllTime ? 'all-time' : `${from || 'start'}_to_${to || 'today'}`
    downloadCsv(logRowsToCsv(shown, TIME_ZONE), `onfly-all-time-info_${span}.csv`)
  }

  const sourceLine = status.loading
    ? 'Reading every trip from the live database…'
    : status.failed
      ? 'Could not read the live database just now. Showing the trips on this device.'
      : status.source === 'database'
        ? 'Every trip in the live database, including finished, lost and deleted ones.'
        : 'Not connected to the live database. Showing the trips on this device.'

  return (
    <div className="flex min-h-full min-w-0 flex-col bg-ink text-cream">
      <header className="border-b border-border bg-surface px-4 py-4 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold text-cream">All Time Info</h1>
            <p className="mt-1 max-w-2xl text-sm text-muted">
              The automatic log: every request and trip, filled in as the work happens. Nobody
              types anything here. A blank means it has not happened yet, or that moment was never
              recorded.
            </p>
            <p
              className={['mt-1 text-xs', status.failed ? 'text-late' : 'text-muted'].join(' ')}
              data-testid="log-source"
            >
              {sourceLine}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={BUTTON}
              disabled={status.loading}
              onClick={() => void refreshAllTime()}
            >
              {status.loading ? 'Refreshing…' : 'Refresh'}
            </button>
            <button
              type="button"
              data-testid="log-download"
              className="min-h-11 rounded-md bg-gold px-3 py-2 text-sm font-medium text-ink hover:bg-gold/90"
              onClick={download}
            >
              Download CSV ({shown.length})
            </button>
          </div>
        </div>
      </header>

      <section className="space-y-3 border-b border-border px-4 py-3 sm:px-6" aria-label="Filters">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
          <label className="block min-w-0 text-xs text-muted">
            From
            <input
              type="date"
              value={from}
              max={to || undefined}
              onChange={(e) => setFrom(e.target.value)}
              className={`mt-1 ${INPUT}`}
              data-testid="log-from"
            />
          </label>
          <label className="block min-w-0 text-xs text-muted">
            To
            <input
              type="date"
              value={to}
              min={from || undefined}
              onChange={(e) => setTo(e.target.value)}
              className={`mt-1 ${INPUT}`}
              data-testid="log-to"
            />
          </label>
          <label className="block min-w-0 text-xs text-muted">
            Outcome
            <select
              value={outcome}
              onChange={(e) => setOutcome(e.target.value as LogOutcomeFilter)}
              className={`mt-1 ${INPUT}`}
              data-testid="log-outcome"
            >
              {OUTCOME_FILTERS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block min-w-0 text-xs text-muted">
            Client
            <select
              value={client}
              onChange={(e) => setClient(e.target.value)}
              className={`mt-1 ${INPUT}`}
              data-testid="log-client"
            >
              <option value="">All clients</option>
              {clients.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <label className="block min-w-0 text-xs text-muted">
            Operator
            <select
              value={operator}
              onChange={(e) => setOperator(e.target.value)}
              className={`mt-1 ${INPUT}`}
              data-testid="log-operator"
            >
              <option value="">All operators</option>
              {operators.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </label>
          <label className="block min-w-0 text-xs text-muted">
            Search
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Client, airport, tail, referral…"
              className={`mt-1 ${INPUT}`}
              data-testid="log-search"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="log-quoted-only"
            aria-pressed={outcome === 'quoted'}
            className={[
              'min-h-11 rounded-md border px-3 py-2 text-sm',
              outcome === 'quoted'
                ? 'border-gold bg-gold font-medium text-ink'
                : 'border-gold/50 text-gold hover:bg-gold/10',
            ].join(' ')}
            onClick={() => setOutcome((o) => (o === 'quoted' ? 'all' : 'quoted'))}
          >
            Quoted, not booked
          </button>
          <button
            type="button"
            aria-pressed={isThisMonth}
            className={[BUTTON, isThisMonth ? 'border-cream/40 bg-surface-2 text-cream' : ''].join(' ')}
            onClick={() => {
              setFrom(thisMonth.from)
              setTo(thisMonth.to)
            }}
          >
            This month
          </button>
          <button
            type="button"
            aria-pressed={isAllTime}
            data-testid="log-all-time"
            className={[BUTTON, isAllTime ? 'border-cream/40 bg-surface-2 text-cream' : ''].join(' ')}
            onClick={() => {
              setFrom('')
              setTo('')
            }}
          >
            All time
          </button>
          {outcome === 'quoted' ? (
            <span className="text-xs text-muted">
              Every quote that went out and did not book, including ones later marked lost or
              deleted.
            </span>
          ) : null}
          <span className="ml-auto text-xs text-muted" data-testid="log-count">
            {shown.length} of {rows.length} {rows.length === 1 ? 'row' : 'rows'} · times shown in{' '}
            {TIME_ZONE}
          </span>
        </div>

        {/* Phones have no column headers to tap, so sorting is a picker there. */}
        <div className="flex items-end gap-2 lg:hidden">
          <label className="block min-w-0 flex-1 text-xs text-muted">
            Sort by
            <select
              value={sortKey}
              onChange={(e) => sortBy(e.target.value as LogSortKey)}
              className={`mt-1 ${INPUT}`}
            >
              {LOG_COLUMNS.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={BUTTON}
            onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
          >
            {sortDir === 'asc' ? 'Lowest first' : 'Highest first'}
          </button>
        </div>
      </section>

      {shown.length === 0 ? (
        <p className="px-4 py-10 text-center text-sm text-muted sm:px-6" data-testid="log-empty">
          {rows.length === 0
            ? 'Nothing logged yet. A row appears here on its own as soon as a request comes in or a job is created.'
            : 'No rows match these filters. Try "All time" or clear the outcome, client and operator.'}
        </p>
      ) : (
        <>
          {wide ? (
          // Desktop: the table. It scrolls sideways inside its own box only.
          <div className="min-h-0 min-w-0 flex-1 overflow-auto">
            <table className="w-full border-collapse text-left text-xs" data-testid="log-table">
              <thead className="sticky top-0 z-10 bg-surface-2">
                <tr>
                  {LOG_COLUMNS.map((c) => {
                    const active = c.key === sortKey
                    return (
                      <th
                        key={c.key}
                        scope="col"
                        aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
                        className="whitespace-nowrap border-b border-border p-0 font-medium text-muted"
                      >
                        <button
                          type="button"
                          onClick={() => sortBy(c.key)}
                          className={[
                            'flex min-h-11 w-full items-center gap-1 px-2 py-2 text-left uppercase tracking-wider hover:text-cream',
                            c.kind === 'money' || c.kind === 'number' ? 'justify-end' : '',
                            active ? 'text-gold' : '',
                          ].join(' ')}
                        >
                          {c.label}
                          <span aria-hidden="true" className="w-2 text-[10px]">
                            {active ? (sortDir === 'asc' ? '▲' : '▼') : ''}
                          </span>
                        </button>
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {drawn.map((r) => {
                  const open = openId === r.trip_id
                  return (
                    <Fragment key={r.trip_id}>
                      <tr
                        data-testid="log-row"
                        className={[
                          'cursor-pointer border-b border-border/60 hover:bg-surface/80',
                          open ? 'bg-surface' : '',
                        ].join(' ')}
                        onClick={() => setOpenId(open ? null : r.trip_id)}
                      >
                        {LOG_COLUMNS.map((c) => {
                          const value = cellText(r, c)
                          if (c.key === 'outcome') {
                            return (
                              <td key={c.key} className="whitespace-nowrap px-2 py-2">
                                <span
                                  title={r.outcome_reason || undefined}
                                  className={[
                                    'inline-block rounded border px-1.5 py-0.5',
                                    outcomeTone(r.outcome),
                                  ].join(' ')}
                                >
                                  {value}
                                </span>
                              </td>
                            )
                          }
                          return (
                            <td
                              key={c.key}
                              title={c.kind === 'time' && value ? `${utcStamp(String(r[c.key]))} UTC` : undefined}
                              className={[
                                'max-w-[11rem] truncate whitespace-nowrap px-2 py-2',
                                c.kind === 'money' || c.kind === 'number' ? 'text-right tabular-nums' : '',
                                c.key === 'client' ? 'text-cream' : 'text-cream/90',
                              ].join(' ')}
                            >
                              {c.key === 'quote_price' && value && r.quote_count > 1
                                ? `${value} (${r.quote_count} quotes)`
                                : value}
                            </td>
                          )
                        })}
                      </tr>
                      {open && (
                        <tr className="border-b border-border bg-surface">
                          <td colSpan={LOG_COLUMNS.length} className="p-0">
                            {/* Stays in view while the wide table scrolls sideways. */}
                            <div className="sticky left-0 max-w-[min(calc(100vw_-_16rem),72rem)]">
                              <Detail row={r} />
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>

          ) : (
          // Phone and tablet: one card per row, nothing scrolls sideways.
          <ul className="divide-y divide-border" data-testid="log-cards">
            {drawn.map((r) => {
              const open = openId === r.trip_id
              const money = [
                r.quote_price != null
                  ? `Quote ${usd(r.quote_price)}${r.quote_count > 1 ? ` (${r.quote_count} quotes)` : ''}`
                  : '',
                r.client_price != null ? `Price ${usd(r.client_price)}` : '',
                r.margin != null ? `Margin ${usd(r.margin)}` : '',
              ].filter(Boolean)
              return (
                <li key={r.trip_id}>
                  <button
                    type="button"
                    data-testid="log-card"
                    aria-expanded={open}
                    className="block w-full min-w-0 px-4 py-3 text-left hover:bg-surface/80"
                    onClick={() => setOpenId(open ? null : r.trip_id)}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <span
                        className={[
                          'inline-block rounded border px-1.5 py-0.5 text-xs',
                          outcomeTone(r.outcome),
                        ].join(' ')}
                      >
                        {outcomeLabel(r.outcome)}
                      </span>
                      <span className="shrink-0 text-xs text-muted">{localTime(r.received_at)}</span>
                    </div>
                    <div className="mt-1.5 break-words text-sm font-medium text-cream">
                      {r.client || 'Client not recorded'}
                      {r.trip ? <span className="font-normal text-muted"> · {r.trip}</span> : null}
                    </div>
                    <div className="mt-0.5 break-words text-sm text-cream/90">
                      {[r.from, r.to].filter(Boolean).join(' to ') || r.route || 'Route not recorded'}
                    </div>
                    {money.length > 0 && (
                      <div className="mt-0.5 break-words text-xs text-muted">{money.join(' · ')}</div>
                    )}
                    {(r.operator || r.tail) && (
                      <div className="mt-0.5 break-words text-xs text-muted">
                        {[r.operator, r.aircraft_type, r.tail].filter(Boolean).join(' · ')}
                      </div>
                    )}
                  </button>
                  {open && (
                    <div className="border-t border-border bg-surface">
                      <Detail row={r} />
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
          )}
          {shown.length > drawn.length ? (
            <div className="flex flex-wrap items-center justify-center gap-3 border-t border-border px-4 py-3">
              <span className="text-xs text-muted">
                Showing the first {drawn.length} of {shown.length}. The CSV holds all {shown.length}.
              </span>
              <button type="button" className={BUTTON} onClick={() => setLimit((n) => n + PAGE)}>
                Show {Math.min(PAGE, shown.length - drawn.length)} more
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}
