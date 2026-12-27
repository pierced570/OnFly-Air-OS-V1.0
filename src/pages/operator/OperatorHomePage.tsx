/**
 * Operator home (`/op/:token`) — one private link per operator, no password.
 *
 * Open trip offers, jobs with their step links, and a statement of flights
 * flown by month with an invoice upload per finished job. Everything on this
 * page is the operator's own: no other operator, no client contact, no client
 * price ever reaches this browser.
 */
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react'
import { Link, useParams } from 'react-router-dom'
import { BRAND_PHONE } from '@/domain/brand'
import {
  OPERATOR_INVOICE_FILE_TYPES,
  buildOperatorHome,
  defaultInvoiceDueDate,
  type OperatorInvoiceErrors,
  type OperatorJobCard,
  type OperatorStatementRow,
} from '@/domain/operatorStatement'
import { formatFlightTime, formatNm, formatUsd } from '@/domain/rateAsk'
import {
  loadOperatorHome,
  submitOperatorInvoice,
  type OperatorHomeData,
} from '@/lib/operatorHomeStore'
import { OpError, OperatorShell } from '@/pages/operator/OperatorShell'

const REFRESH_MS = 30000

type AirportLookup = (code: string) => { lat: number; lon: number } | null
const noAirports: AirportLookup = () => null

function formatDay(date: string): string {
  const ms = Date.parse(`${date}T00:00:00Z`)
  if (!Number.isFinite(ms)) return '—'
  return new Date(ms).toLocaleDateString('en-US', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })
}

function JobCard(props: { job: OperatorJobCard }) {
  const { job } = props
  return (
    <div className="op-card is-gold" data-testid="op-job">
      <div className="op-card-top">
        <div className="op-card-t">{job.lane}</div>
        <span
          className={`g-chip ${job.status === 'in_progress' ? 'g-chip--green' : 'g-chip--gold'}`}
        >
          {job.status === 'in_progress' ? 'In progress' : 'Upcoming'}
        </span>
      </div>
      <div className="op-card-s">
        {[job.trip_label, job.when_label, job.tail ? `Tail ${job.tail}` : null]
          .filter(Boolean)
          .join(' · ')}
      </div>
      <ol className="op-steps">
        {job.steps.map((s, i) => {
          const isNext = job.next_step?.id === s.id
          const cls = `op-step${s.status === 'done' ? ' is-done' : ''}${isNext ? ' is-next' : ''}`
          const inner = (
            <>
              <span className="op-step-dot">{s.status === 'done' ? '✓' : i + 1}</span>
              <span className="op-step-t">{s.label}</span>
              {s.status === 'done' ? (
                <span className="g-label">Done</span>
              ) : s.token ? (
                <span className="op-step-go">{isNext ? 'Check in →' : 'Open →'}</span>
              ) : null}
            </>
          )
          return (
            <li key={s.id}>
              {s.token && s.status !== 'done' ? (
                <Link className={cls} to={`/t/${s.token}`} data-testid="op-step-link">
                  {inner}
                </Link>
              ) : (
                <div className={cls}>{inner}</div>
              )}
            </li>
          )
        })}
      </ol>
    </div>
  )
}

function InvoiceForm(props: {
  token: string
  row: OperatorStatementRow
  onDone: () => void
  onCancel: () => void
}) {
  const ids = useId()
  const [file, setFile] = useState<File | null>(null)
  const [number, setNumber] = useState('')
  const [amount, setAmount] = useState(
    props.row.amount != null ? String(props.row.amount) : '',
  )
  const [due, setDue] = useState(() => defaultInvoiceDueDate(new Date()))
  const [errors, setErrors] = useState<OperatorInvoiceErrors>({})
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  /** A field's message goes away as soon as the operator starts fixing it. */
  function clearError(field: keyof OperatorInvoiceErrors) {
    setErrors((p) => (p[field] ? { ...p, [field]: undefined } : p))
  }

  function onPick(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0] ?? null
    e.target.value = ''
    if (!f) return
    setFile(f)
    setErrors((p) => ({ ...p, file: undefined }))
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setProblem(null)
    const res = await submitOperatorInvoice(props.token, {
      trip_id: props.row.trip_id,
      file,
      invoice_number: number,
      amount,
      due_date: due,
    })
    setBusy(false)
    if (!res.ok) {
      setErrors(res.errors ?? {})
      setProblem(res.errors ? null : res.reason)
      return
    }
    props.onDone()
  }

  return (
    <form
      onSubmit={onSubmit}
      noValidate
      style={{ display: 'grid', gap: 12 }}
      data-testid="op-invoice-form"
    >
      <div>
        <input
          id={`${ids}-cam`}
          className="op-file"
          type="file"
          accept="image/*"
          capture="environment"
          onChange={onPick}
          data-testid="op-invoice-camera"
        />
        <input
          id={`${ids}-file`}
          className="op-file"
          type="file"
          accept={OPERATOR_INVOICE_FILE_TYPES.join(',')}
          onChange={onPick}
          data-testid="op-invoice-file"
        />
        {file ? (
          <div className={`op-filebtn${errors.file ? ' is-bad' : ''}`} style={{ cursor: 'default' }}>
            <span data-testid="op-invoice-picked">{file.name}</span>
            <small>{Math.max(1, Math.round(file.size / 1024))} KB</small>
          </div>
        ) : null}
        <div className="op-two" style={{ marginTop: file ? 8 : 0 }}>
          <label htmlFor={`${ids}-cam`} className="g-ghost">
            Take a photo
          </label>
          <label htmlFor={`${ids}-file`} className="g-ghost">
            {file ? 'Change file' : 'Choose PDF'}
          </label>
        </div>
        <OpError text={errors.file} />
      </div>

      <div className={`op-lab${errors.invoice_number ? ' is-bad' : ''}`}>
        <label className="g-label" htmlFor={`${ids}-num`}>
          Your invoice number
        </label>
        <div className="g-field">
          <input
            id={`${ids}-num`}
            value={number}
            onChange={(e) => {
              setNumber(e.target.value)
              clearError('invoice_number')
            }}
            autoComplete="off"
            enterKeyHint="next"
            data-testid="op-invoice-number"
          />
        </div>
        <OpError text={errors.invoice_number} />
      </div>

      <div className="op-two">
        <div className={`op-lab${errors.amount ? ' is-bad' : ''}`}>
          <label className="g-label" htmlFor={`${ids}-amt`}>
            Amount (USD)
          </label>
          <div className="g-field">
            <input
              id={`${ids}-amt`}
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value)
                clearError('amount')
              }}
              inputMode="decimal"
              autoComplete="off"
              data-testid="op-invoice-amount"
            />
          </div>
          <OpError text={errors.amount} />
        </div>
        <div className={`op-lab${errors.due_date ? ' is-bad' : ''}`}>
          <label className="g-label" htmlFor={`${ids}-due`}>
            Due date
          </label>
          <div className="g-field">
            <input
              id={`${ids}-due`}
              type="date"
              value={due}
              onChange={(e) => {
                setDue(e.target.value)
                clearError('due_date')
              }}
              data-testid="op-invoice-due"
            />
          </div>
          <OpError text={errors.due_date} />
        </div>
      </div>

      {problem ? <div className="op-alert">{problem}</div> : null}
      <button type="submit" className="g-btn" disabled={busy} data-testid="op-invoice-submit">
        {busy ? 'Sending…' : 'Send invoice to OnFly'}
      </button>
      <button type="button" className="g-ghost" onClick={props.onCancel} disabled={busy}>
        Cancel
      </button>
    </form>
  )
}

function FlightRow(props: {
  token: string
  row: OperatorStatementRow
  onChanged: () => void
}) {
  const { row } = props
  const [open, setOpen] = useState(false)
  return (
    <div className="op-flight" data-testid="op-flight">
      <div className="op-flight-top">
        <div className="op-flight-route">{row.route}</div>
        <div className="op-flight-amt">{formatUsd(row.amount)}</div>
      </div>
      <dl className="op-flight-grid">
        <div>
          <dt>Date</dt>
          <dd>{formatDay(row.date)}</dd>
        </div>
        <div>
          <dt>Tail</dt>
          <dd>{row.tail ?? '—'}</dd>
        </div>
        <div>
          <dt>Distance</dt>
          <dd>{formatNm(row.distance_nm)}</dd>
        </div>
        <div>
          <dt>Time est. / actual</dt>
          <dd>
            {formatFlightTime(row.est_min)} / {formatFlightTime(row.actual_min)}
          </dd>
        </div>
      </dl>
      <div className="op-flight-foot">
        <span className="g-label">{row.trip_label}</span>
        {row.invoice_in ? (
          <span className="g-chip g-chip--green" data-testid="op-invoice-in">
            Invoice in{row.invoice_number ? ` · ${row.invoice_number}` : ''}
          </span>
        ) : (
          <span className="g-chip g-chip--attn">Invoice needed</span>
        )}
      </div>
      {open ? (
        <InvoiceForm
          token={props.token}
          row={row}
          onCancel={() => setOpen(false)}
          onDone={() => {
            setOpen(false)
            props.onChanged()
          }}
        />
      ) : (
        <button
          type="button"
          className="g-ghost"
          onClick={() => setOpen(true)}
          data-testid="op-invoice-open"
        >
          {row.invoice_in ? 'Send another invoice' : 'Upload invoice'}
        </button>
      )}
    </div>
  )
}

export default function OperatorHomePage() {
  const { token = '' } = useParams()
  const [data, setData] = useState<OperatorHomeData | null>(null)

  const refresh = useCallback(async () => {
    setData(await loadOperatorHome(token))
  }, [token])

  useEffect(() => {
    let off = false
    const run = () =>
      void loadOperatorHome(token).then((next) => {
        if (!off) setData(next)
      })
    run()
    const id = window.setInterval(run, REFRESH_MS)
    return () => {
      off = true
      window.clearInterval(id)
    }
  }, [token])

  // Distances need the airport list. It is big, so it loads after the page
  // is up; the statement fills in its NM column when it arrives.
  const [airports, setAirports] = useState<{ lookup: AirportLookup }>({
    lookup: noAirports,
  })
  useEffect(() => {
    let off = false
    void import('@/domain/airports')
      .then((m) => {
        if (off) return
        setAirports({
          lookup: (code) => {
            const a = m.lookupAirport(code)
            return a ? { lat: a.lat, lon: a.lon } : null
          },
        })
      })
      .catch(() => {
        /* no distances — everything else still works */
      })
    return () => {
      off = true
    }
  }, [])

  const home = useMemo(
    () => (data?.ok ? buildOperatorHome(data.trips, airports.lookup) : null),
    [data, airports],
  )

  if (!data) {
    return (
      <OperatorShell kicker="OnFly operator">
        <div className="g-panel g-panel--dense op-sec">
          <p className="g-detail" data-testid="op-loading">
            Opening your page…
          </p>
        </div>
      </OperatorShell>
    )
  }

  if (!data.ok || !home) {
    return (
      <OperatorShell kicker="OnFly operator">
        <div className="g-panel g-panel--dense op-sec" data-testid="op-invalid">
          <p className="g-title">
            {data.ok === false && data.reason === 'error'
              ? 'We could not open your page just now.'
              : 'This link is not valid or has expired.'}
          </p>
          <p className="g-body">
            Call OnFly dispatch on {BRAND_PHONE} and we will send you a new one.
          </p>
        </div>
      </OperatorShell>
    )
  }

  const openCount = home.asks.length + home.offers.length
  return (
    <OperatorShell kicker="OnFly operator" title={data.operator_name} testId="op-home">
      <h2 className="op-h">Trip offers</h2>
      {openCount === 0 ? (
        <div className="g-panel g-panel--dense op-sec">
          <p className="op-empty" data-testid="op-no-offers">
            No open trip offers right now. New ones show up here.
          </p>
        </div>
      ) : (
        <>
          {home.asks.map((a) => (
            <Link
              key={a.token}
              to={`/ask/${a.token}`}
              className={`op-card${a.status === 'open' ? ' is-gold' : ''}`}
              data-testid="op-ask"
            >
              <div className="op-card-top">
                <div className="op-card-t">{a.route}</div>
                <div className="op-card-amt">{formatUsd(a.rate)}</div>
              </div>
              <div className="op-card-s">
                {[
                  formatNm(a.distance_nm),
                  `about ${formatFlightTime(a.flight_min)}`,
                  a.aircraft_class,
                  a.when_label,
                ].join(' · ')}
              </div>
              <div className="op-card-top">
                <span className={`g-chip ${a.status === 'open' ? 'g-chip--gold' : ''}`}>
                  {a.status === 'open' ? 'Answer needed' : 'You said yes — waiting on dispatch'}
                </span>
                {a.status === 'open' ? <span className="op-step-go">Answer →</span> : null}
              </div>
            </Link>
          ))}
          {home.offers.map((o) => (
            <Link
              key={o.token}
              to={`/offer/${o.token}`}
              className="op-card"
              data-testid="op-offer"
            >
              <div className="op-card-top">
                <div className="op-card-t">{o.lane}</div>
                <span className="g-chip g-chip--gold">{o.status_label}</span>
              </div>
              <div className="op-card-s">
                {[o.trip_label, o.when_label].filter(Boolean).join(' · ')}
              </div>
            </Link>
          ))}
        </>
      )}

      <h2 className="op-h">Your jobs</h2>
      {home.jobs.length === 0 ? (
        <div className="g-panel g-panel--dense op-sec">
          <p className="op-empty" data-testid="op-no-jobs">
            No jobs on the board. When OnFly awards you a trip it shows up here
            with its check-in steps.
          </p>
        </div>
      ) : (
        home.jobs.map((j) => <JobCard key={j.trip_id} job={j} />)
      )}

      <h2 className="op-h">Statement</h2>
      {home.statement.length === 0 ? (
        <div className="g-panel g-panel--dense op-sec">
          <p className="op-empty" data-testid="op-no-statement">
            Flights you finish for OnFly are listed here by month.
          </p>
        </div>
      ) : (
        home.statement.map((m) => (
          <div key={m.key} className="g-panel g-panel--dense op-sec" data-testid="op-month">
            <div className="op-month-head">
              <b>{m.label}</b>
              <span>
                {m.flights} {m.flights === 1 ? 'flight' : 'flights'} ·{' '}
                {formatUsd(m.total_amount)}
                {m.total_nm ? ` · ${formatNm(m.total_nm)}` : ''}
                {m.invoices_missing
                  ? ` · ${m.invoices_missing} invoice${m.invoices_missing === 1 ? '' : 's'} needed`
                  : ''}
              </span>
            </div>
            {m.rows.map((r) => (
              <FlightRow
                key={r.trip_id}
                token={token}
                row={r}
                onChanged={() => void refresh()}
              />
            ))}
          </div>
        ))
      )}
    </OperatorShell>
  )
}
