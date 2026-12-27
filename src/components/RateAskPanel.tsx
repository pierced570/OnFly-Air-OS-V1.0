/**
 * Rate ask panel — the dispatcher's side of a trip offer at a stated number.
 *
 * Pick operators, set the facts and one all-in rate, and prepare the offers.
 * Nothing goes out until the dispatcher taps Send on a message. Answers show
 * here as they arrive; a "yes" is awarded with the normal accept flow.
 *
 * Self-contained: give it a trip id and mount it anywhere on a staff page.
 */
import {
  useEffect,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import { Link } from 'react-router-dom'
import { AIRCRAFT_CLASSES } from '@/domain/operatorDirectory'
import {
  RATE_ASK_STATUS_LABEL,
  askFactsFromTrip,
  canPrepareRateAsk,
  estimateFlightMin,
  formatFlightTime,
  formatNm,
  formatUsd,
  operatorNameKey,
  positionPhrase,
  rateAskDeskRows,
  suggestRate,
  type RateAskDeskRow,
  type RateAskTermErrors,
} from '@/domain/rateAsk'
import { lookupAirport } from '@/domain/airports'
import {
  addDeskOperator,
  ensureDeskOperatorsLoaded,
  searchDeskOperators,
  type DeskOperatorHit,
} from '@/lib/deskOperatorSearch'
import { createOperatorHomeLink } from '@/lib/operatorHomeStore'
import {
  RateAskTermsError,
  awardRateAsk,
  canTextOperators,
  markRateAskCopied,
  prepareRateAsks,
  rateAskMessage,
  sendRateAsk,
  setRateAskContact,
  syncRateAskAnswers,
} from '@/lib/rateAskFlow'
import { operatorPastPrice, type OperatorPastPrice } from '@/lib/rateAskPricing'
import {
  listRateAsksForTrip,
  rateAskVersion,
  subscribeRateAsks,
} from '@/lib/rateAskStore'
import { getTrip, listTripsStable, subscribeTrips } from '@/lib/tripStore'
import '@/styles/operator-app.css'

const SYNC_MS = 5000
const DEFAULT_CLASS = 'Twin turboprop'

const airportLookup = (code: string) => {
  const a = lookupAirport(code)
  return a ? { lat: a.lat, lon: a.lon } : null
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

const CHIP_CLASS: Record<RateAskDeskRow['status'], string> = {
  open: 'g-chip g-chip--attn',
  yes: 'g-chip g-chip--gold',
  no: 'g-chip g-chip--red',
  won: 'g-chip g-chip--green',
  covered: 'g-chip',
  closed: 'g-chip',
}

function AskRow(props: {
  tripId: string
  row: RateAskDeskRow
  onNote: (text: string) => void
}) {
  const { row, tripId } = props
  const ids = useId()
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [cell, setCell] = useState(row.contact_cell)
  const [email, setEmail] = useState(row.contact_email)
  const [homeLink, setHomeLink] = useState<string | null>(null)
  const msg = useMemo(() => rateAskMessage(row.record, row.token), [row.record, row.token])

  async function run(key: string, fn: () => Promise<void>) {
    if (busy) return
    setBusy(key)
    setProblem(null)
    try {
      await fn()
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'Something went wrong')
    } finally {
      setBusy(null)
    }
  }

  function saveContact() {
    if (cell.trim() !== row.contact_cell || email.trim() !== row.contact_email) {
      setRateAskContact(tripId, row.offer_id, {
        contact_cell: cell,
        contact_email: email,
      })
    }
  }

  const sent = row.record.sent_via
  const answerLine =
    row.status === 'yes' || row.status === 'won'
      ? [
          row.tail ? `Tail ${row.tail}` : 'Tail not given',
          positionPhrase(row.position_min) || 'time to pickup not given',
        ].join(' · ')
      : null

  return (
    <div
      className={`ra-row${row.status === 'yes' ? ' is-yes' : ''}`}
      data-testid="ra-row"
      data-status={row.status}
    >
      <div className="ra-row-top">
        <div className="ra-row-t">{row.operator_name}</div>
        <span className={CHIP_CLASS[row.status]} data-testid="ra-status">
          {RATE_ASK_STATUS_LABEL[row.status]}
        </span>
      </div>
      <div className="ra-row-s">
        {formatUsd(row.record.rate)} all-in · {row.record.route} ·{' '}
        {formatNm(row.record.distance_nm)} · about{' '}
        {formatFlightTime(row.record.flight_min)} · {row.record.aircraft_class} ·{' '}
        {row.record.when_label}
      </div>
      {answerLine ? (
        <div className="g-detail" data-testid="ra-answer">
          {answerLine}
        </div>
      ) : null}
      {row.status === 'open' ? (
        <div className="ra-row-s" data-testid="ra-sent">
          {sent.length
            ? `Sent: ${sent.map((v) => (v === 'sms' ? 'text' : v === 'email' ? 'email' : 'copied')).join(', ')}`
            : 'Not sent yet'}
        </div>
      ) : null}

      {row.can_send ? (
        <>
          <details>
            <summary className="g-label" style={{ cursor: 'pointer', padding: '6px 0' }}>
              Message that will be sent
            </summary>
            <pre className="ra-msg" data-testid="ra-message">
              {msg.sms}
            </pre>
          </details>
          <div className="ra-grid">
            <div className="op-lab">
              <label className="g-label" htmlFor={`${ids}-cell`}>
                Mobile
              </label>
              <div className="g-field">
                <input
                  id={`${ids}-cell`}
                  type="tel"
                  inputMode="tel"
                  value={cell}
                  onChange={(e) => setCell(e.target.value)}
                  onBlur={saveContact}
                  placeholder="Mobile number"
                  autoComplete="off"
                />
              </div>
            </div>
            <div className="op-lab">
              <label className="g-label" htmlFor={`${ids}-email`}>
                Email
              </label>
              <div className="g-field">
                <input
                  id={`${ids}-email`}
                  type="email"
                  inputMode="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onBlur={saveContact}
                  placeholder="Email address"
                  autoComplete="off"
                />
              </div>
            </div>
          </div>
          <div className="ra-actions">
            <button
              type="button"
              className="g-ghost"
              disabled={Boolean(busy) || !cell.trim() || !canTextOperators()}
              onClick={() =>
                void run('sms', async () => {
                  saveContact()
                  const res = await sendRateAsk(tripId, row.offer_id, 'sms')
                  if (!res.ok) throw new Error(res.reason)
                  props.onNote(`Text sent to ${row.operator_name}`)
                })
              }
              data-testid="ra-send-sms"
            >
              {busy === 'sms' ? 'Sending…' : 'Send text'}
            </button>
            <button
              type="button"
              className="g-ghost"
              disabled={Boolean(busy) || !email.includes('@')}
              onClick={() =>
                void run('email', async () => {
                  saveContact()
                  const res = await sendRateAsk(tripId, row.offer_id, 'email')
                  if (!res.ok) throw new Error(res.reason)
                  props.onNote(`Email sent to ${row.operator_name}`)
                })
              }
              data-testid="ra-send-email"
            >
              {busy === 'email' ? 'Sending…' : 'Send email'}
            </button>
            <button
              type="button"
              className="g-ghost"
              disabled={Boolean(busy)}
              onClick={() =>
                void run('copy', async () => {
                  const ok = await copyText(msg.sms)
                  if (!ok) throw new Error('Could not copy — select the message above')
                  await markRateAskCopied(tripId, row.offer_id)
                  props.onNote('Message copied')
                })
              }
              data-testid="ra-copy-message"
            >
              Copy message
            </button>
          </div>
        </>
      ) : null}

      {row.can_award ? (
        <div className="ra-actions">
          <button
            type="button"
            className="ra-award"
            disabled={Boolean(busy)}
            onClick={() =>
              void run('award', async () => {
                await awardRateAsk(tripId, row.offer_id)
                props.onNote(`Awarded to ${row.operator_name}`)
              })
            }
            data-testid="ra-award"
          >
            {busy === 'award' ? 'Booking…' : `Award to ${row.operator_name}`}
          </button>
          <span className="ra-row-s">
            Books the trip, tells {row.operator_name} it is a go, and tells
            the operators still waiting that it is covered.
          </span>
        </div>
      ) : null}

      <div className="ra-actions">
        <button
          type="button"
          className="g-ghost"
          disabled={Boolean(busy)}
          onClick={() =>
            void run('home', async () => {
              const res = await createOperatorHomeLink(row.operator_name)
              if (!res.ok) throw new Error(res.reason)
              setHomeLink(res.url)
              const ok = await copyText(res.url)
              props.onNote(ok ? 'Operator link copied' : 'Operator link ready below')
            })
          }
          data-testid="ra-copy-operator-link"
        >
          Copy operator link
        </button>
        {homeLink ? (
          <input
            readOnly
            value={homeLink}
            onFocus={(e) => e.currentTarget.select()}
            aria-label="Operator link"
            data-testid="ra-operator-link"
            style={{
              flex: '1 1 220px',
              minWidth: 0,
              height: 44,
              padding: '0 12px',
              borderRadius: 11,
              border: '1px solid rgba(255,255,255,.14)',
              background: 'rgba(0,0,0,.35)',
              color: 'var(--ofa-ink)',
              font: '400 12.5px/1 var(--ofa-mono)',
            }}
          />
        ) : null}
      </div>
      {problem ? (
        <div className="op-alert">
          {problem}
          {/sign in with a code/i.test(problem) ? (
            <>
              {' '}
              <Link
                to={`/staff/sign-in?next=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`}
                data-testid="ra-sign-in"
              >
                Sign in
              </Link>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export function RateAskPanel(props: { tripId: string }) {
  const { tripId } = props
  const ids = useId()
  useSyncExternalStore(subscribeTrips, listTripsStable, listTripsStable)
  useSyncExternalStore(subscribeRateAsks, rateAskVersion, rateAskVersion)
  const trip = getTrip(tripId)
  const records = listRateAsksForTrip(tripId)

  const [cls, setCls] = useState<string>(DEFAULT_CLASS)
  const [route, setRoute] = useState('')
  const [distance, setDistance] = useState('')
  const [flight, setFlight] = useState('')
  const [when, setWhen] = useState('')
  const [rate, setRate] = useState('')
  const [prefilledFor, setPrefilledFor] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<DeskOperatorHit[]>([])
  const [past, setPast] = useState<Record<string, OperatorPastPrice | null>>({})
  const [errors, setErrors] = useState<RateAskTermErrors>({})
  const [problem, setProblem] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [opsReady, setOpsReady] = useState(0)

  // Prefill once per trip from its live legs.
  if (trip && prefilledFor !== trip.id) {
    const facts = askFactsFromTrip(trip, airportLookup, cls)
    setPrefilledFor(trip.id)
    setRoute(facts.route)
    setDistance(facts.distance_nm != null ? String(facts.distance_nm) : '')
    setFlight(facts.flight_min != null ? String(facts.flight_min) : '')
    setWhen(facts.when_label)
  }

  useEffect(() => {
    let off = false
    void ensureDeskOperatorsLoaded().finally(() => {
      if (!off) setOpsReady((n) => n + 1)
    })
    return () => {
      off = true
    }
  }, [])

  // Answers arrive from operators' phones — keep checking while this is open.
  useEffect(() => {
    void syncRateAskAnswers(tripId)
    const id = window.setInterval(() => void syncRateAskAnswers(tripId), SYNC_MS)
    return () => window.clearInterval(id)
  }, [tripId])

  const hits = useMemo(() => {
    void opsReady
    const taken = new Set(picked.map((p) => operatorNameKey(p.name)))
    return searchDeskOperators(query, 12)
      .filter((h) => !taken.has(operatorNameKey(h.name)))
      .slice(0, 6)
  }, [query, picked, opsReady])

  if (!trip) {
    return (
      <section className="ofa-glass ra" data-theme="dispatcher">
        <div className="g-panel g-panel--dense op-sec">
          <p className="g-detail">Trip not found.</p>
        </div>
      </section>
    )
  }

  const rows = rateAskDeskRows(trip, records)
  const canAsk = canPrepareRateAsk(trip.state)
  const distanceNum = Number(distance)

  function pick(hit: DeskOperatorHit) {
    setPicked((p) => [...p, hit])
    setQuery('')
    void operatorPastPrice(hit.name).then((info) =>
      setPast((prev) => ({ ...prev, [hit.operator_id]: info })),
    )
  }

  function addTyped() {
    const name = query.trim()
    if (!name) return
    try {
      pick(addDeskOperator({ name }))
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'Could not add that operator')
    }
  }

  async function onPrepare() {
    if (busy) return
    setBusy(true)
    setProblem(null)
    setNote(null)
    setErrors({})
    try {
      const made = await prepareRateAsks(tripId, picked, {
        route,
        distance_nm: distance,
        flight_min: flight,
        aircraft_class: cls,
        when_label: when,
        rate,
      })
      setPicked([])
      setNote(
        `${made.length} trip ${made.length === 1 ? 'offer' : 'offers'} ready. Nothing is sent until you tap Send.`,
      )
    } catch (e) {
      if (e instanceof RateAskTermsError) setErrors(e.errors)
      setProblem(e instanceof Error ? e.message : 'Could not prepare the trip offers')
    } finally {
      setBusy(false)
    }
  }

  const field = (
    key: keyof RateAskTermErrors,
    label: string,
    value: string,
    onChange: (v: string) => void,
    extra?: { inputMode?: 'decimal' | 'numeric'; unit?: string; placeholder?: string },
  ) => (
    <div className={`op-lab${errors[key] ? ' is-bad' : ''}`}>
      <label className="g-label" htmlFor={`${ids}-${key}`}>
        {label}
      </label>
      <div className="g-field">
        <input
          id={`${ids}-${key}`}
          value={value}
          onChange={(e) => {
            onChange(e.target.value)
            if (errors[key]) setErrors((p) => ({ ...p, [key]: undefined }))
          }}
          inputMode={extra?.inputMode}
          placeholder={extra?.placeholder}
          autoComplete="off"
          data-testid={`ra-${key}`}
        />
        {extra?.unit ? <span className="g-label">{extra.unit}</span> : null}
      </div>
      {errors[key] ? <p className="op-err">{errors[key]}</p> : null}
    </div>
  )

  return (
    <section className="ofa-glass ra" data-theme="dispatcher" data-testid="rate-ask-panel">
      <div className="g-panel g-panel--dense op-sec">
        <h2>
          Ask operators at a set rate
          <small>
            Send the route, distance, flight time and one all-in number.
            Operators answer yes or no on their phone. They see a trip offer —
            never each other, never the client.
          </small>
        </h2>

        {canAsk ? (
          <>
            <div className="ra-grid">
              {field('route', 'Route', route, setRoute, { placeholder: 'KCAK → KHPN' })}
              {field('when_label', 'When', when, setWhen, { placeholder: 'ASAP' })}
              {field('distance_nm', 'Distance', distance, setDistance, {
                inputMode: 'numeric',
                unit: 'NM',
              })}
              {field('flight_min', 'Flight time', flight, setFlight, {
                inputMode: 'numeric',
                unit: 'min',
              })}
              <div className={`op-lab${errors.aircraft_class ? ' is-bad' : ''}`}>
                <label className="g-label" htmlFor={`${ids}-cls`}>
                  Aircraft class
                </label>
                <div className="g-field">
                  <select
                    id={`${ids}-cls`}
                    value={cls}
                    onChange={(e) => {
                      const next = e.target.value
                      setCls(next)
                      // Flight time follows the class unless the trip already gave one.
                      const est = estimateFlightMin(distanceNum, next)
                      if (est != null && !trip.eta_chain.length) setFlight(String(est))
                    }}
                    data-testid="ra-aircraft_class"
                  >
                    {AIRCRAFT_CLASSES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {field('rate', 'Rate, all-in', rate, setRate, {
                inputMode: 'decimal',
                unit: 'USD',
                placeholder: '0',
              })}
            </div>

            <div className="op-lab">
              <label className="g-label" htmlFor={`${ids}-q`}>
                Operators to ask
              </label>
              <div className="g-field">
                <input
                  id={`${ids}-q`}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search operators by name or base"
                  autoComplete="off"
                  data-testid="ra-search"
                />
              </div>
            </div>
            {query.trim() ? (
              <div className="ra-hits" data-testid="ra-hits">
                {hits.map((h) => (
                  <button
                    key={h.operator_id}
                    type="button"
                    className="ra-hit"
                    onClick={() => pick(h)}
                    data-testid="ra-hit"
                  >
                    <span>{h.name}</span>
                    <small>{h.base_icao ?? ''}</small>
                  </button>
                ))}
                <button type="button" className="ra-hit" onClick={addTyped} data-testid="ra-add-typed">
                  <span>Add “{query.trim()}” as a new operator</span>
                  <small>New</small>
                </button>
              </div>
            ) : null}

            {picked.length ? (
              <div className="ra-ops" data-testid="ra-picked">
                {picked.map((p) => {
                  const info = past[p.operator_id]
                  const suggestion = suggestRate(distanceNum, info?.perNm)
                  return (
                    <div key={p.operator_id} className="ra-op">
                      <div className="ra-op-name">
                        {p.name}
                        <span className="ra-op-sub">
                          {info?.perNm
                            ? `Paid about $${info.perNm.toFixed(2)} per NM before (${info.trips} trips)`
                            : info?.lastAmount
                              ? `Last paid ${formatUsd(info.lastAmount)}${info.lastRoute ? ` on ${info.lastRoute}` : ''}`
                              : 'No past price on file'}
                        </span>
                      </div>
                      {suggestion ? (
                        <button
                          type="button"
                          className="g-ghost"
                          onClick={() => setRate(String(suggestion))}
                          data-testid="ra-use-suggestion"
                        >
                          Use {formatUsd(suggestion)}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="ra-x"
                        aria-label={`Remove ${p.name}`}
                        onClick={() =>
                          setPicked((list) => list.filter((x) => x.operator_id !== p.operator_id))
                        }
                      >
                        ×
                      </button>
                    </div>
                  )
                })}
              </div>
            ) : null}

            <button
              type="button"
              className="g-btn"
              style={{ height: 54 }}
              disabled={busy || !picked.length}
              onClick={() => void onPrepare()}
              data-testid="ra-prepare"
            >
              {busy
                ? 'Preparing…'
                : picked.length
                  ? `Prepare trip offer for ${picked.length} ${picked.length === 1 ? 'operator' : 'operators'}`
                  : 'Pick operators to ask'}
            </button>
            <p className="op-note">
              Preparing sends nothing. Each operator gets their own link, and
              you choose when to text or email it.
            </p>
          </>
        ) : (
          <p className="g-detail" data-testid="ra-closed">
            This trip is {trip.state.replace(/_/g, ' ')} — no new trip offers
            can go out.{' '}
            <Link to={`/trips/${trip.id}`} style={{ color: 'var(--ofa-gold-2)' }}>
              Open the trip
            </Link>
          </p>
        )}
        {problem ? <div className="op-alert" data-testid="ra-problem">{problem}</div> : null}
        {note ? (
          <p className="g-detail" role="status" data-testid="ra-note">
            {note}
          </p>
        ) : null}
      </div>

      {rows.length ? (
        <div className="g-panel g-panel--dense op-sec" data-testid="ra-rows">
          <h2>
            Operators asked
            <small data-testid="ra-summary">
              {rows.some((r) => r.status === 'won')
                ? `Awarded to ${rows.find((r) => r.status === 'won')!.operator_name}`
                : `${rows.filter((r) => r.status === 'yes').length} said yes · ${
                    rows.filter((r) => r.status === 'open').length
                  } waiting · ${rows.filter((r) => r.status === 'no').length} said no`}
            </small>
          </h2>
          {rows.map((r) => (
            <AskRow key={r.offer_id} tripId={tripId} row={r} onNote={setNote} />
          ))}
        </div>
      ) : null}
    </section>
  )
}

export default RateAskPanel
