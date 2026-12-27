/**
 * Trip offer at a stated rate (`/ask/:token`) — the operator's one screen:
 * the facts, the rate, and two big buttons. No login.
 *
 * "Yes" opens two optional fields (tail, how soon at pickup). The page shows
 * only this operator's own offer — never another operator, never the client.
 */
import { useCallback, useEffect, useId, useState } from 'react'
import { useParams } from 'react-router-dom'
import {
  RATE_ASK_POSITION_CHOICES,
  formatFlightTime,
  formatNm,
  formatPositionMin,
  formatUsd,
  positionPhrase,
  type RateAskAnswerErrors,
  type RateAskOperatorView,
} from '@/domain/rateAsk'
import { BRAND_PHONE } from '@/domain/brand'
import { answerRateAsk, loadRateAskView } from '@/lib/rateAskOperator'
import { OpError, OperatorShell } from '@/pages/operator/OperatorShell'

const REFRESH_MS = 20000

function Facts(props: { view: RateAskOperatorView }) {
  const v = props.view
  return (
    <>
      <dl className="op-facts" data-testid="ask-facts">
        <div>
          <dt>Route</dt>
          <dd className="is-mono">{v.route}</dd>
        </div>
        <div>
          <dt>Distance</dt>
          <dd>{formatNm(v.distance_nm)}</dd>
        </div>
        <div>
          <dt>Flight time</dt>
          <dd>about {formatFlightTime(v.flight_min)}</dd>
        </div>
        <div>
          <dt>Aircraft</dt>
          <dd>{v.aircraft_class}</dd>
        </div>
        <div>
          <dt>When</dt>
          <dd>{v.when_label}</dd>
        </div>
      </dl>
      <div className="op-rate" data-testid="ask-rate">
        <b>{formatUsd(v.rate)}</b>
        <span>all-in, paid by OnFly</span>
      </div>
    </>
  )
}

export default function RateAskAnswerPage() {
  const { token = '' } = useParams()
  const ids = useId()
  const [view, setView] = useState<RateAskOperatorView | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [step, setStep] = useState<'choose' | 'details'>('choose')
  const [tail, setTail] = useState('')
  const [position, setPosition] = useState<number | null>(null)
  const [errors, setErrors] = useState<RateAskAnswerErrors>({})
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    const next = await loadRateAskView(token)
    setView(next)
    setLoaded(true)
  }, [token])

  useEffect(() => {
    let off = false
    void loadRateAskView(token).then((next) => {
      if (off) return
      setView(next)
      setLoaded(true)
    })
    return () => {
      off = true
    }
  }, [token])

  // After a "yes", keep checking whether dispatch awarded or covered the trip.
  const waiting = view?.status === 'yes'
  useEffect(() => {
    if (!waiting) return
    const id = window.setInterval(() => void refresh(), REFRESH_MS)
    return () => window.clearInterval(id)
  }, [waiting, refresh])

  async function send(available: boolean) {
    if (busy) return
    setBusy(true)
    setProblem(null)
    const res = await answerRateAsk(token, {
      available,
      tail,
      position_min: position,
    })
    setBusy(false)
    if (!res.ok) {
      setErrors(res.errors ?? {})
      setProblem(res.errors ? null : res.reason)
      return
    }
    setErrors({})
    setView(res.view)
  }

  if (!loaded) {
    return (
      <OperatorShell kicker="Trip offer">
        <div className="g-panel g-panel--dense op-sec">
          <p className="g-detail" data-testid="ask-loading">
            Opening your trip offer…
          </p>
        </div>
      </OperatorShell>
    )
  }

  if (!view) {
    return (
      <OperatorShell kicker="Trip offer">
        <div className="g-panel g-panel--dense op-sec" data-testid="ask-invalid">
          <p className="g-title">This link is not valid or has expired.</p>
          <p className="g-body">
            Call OnFly dispatch on {BRAND_PHONE} and we will sort it out.
          </p>
        </div>
      </OperatorShell>
    )
  }

  const title = `Trip offer ${view.trip_label}`

  if (view.status !== 'open') {
    const message: Record<Exclude<RateAskOperatorView['status'], 'open'>, [string, string]> = {
      yes: [
        'Thanks — dispatch has your yes.',
        'We will confirm shortly. Nothing is booked until you hear from us.',
      ],
      no: ['Thanks for the quick answer.', 'We will keep you in mind for the next one.'],
      won: [
        'This trip is yours.',
        'Dispatch is sending the details now. Call us if anything changes.',
      ],
      covered: [
        'Thanks — this trip is covered.',
        'Thank you for the fast response. You are first in line on the next one.',
      ],
      closed: ['This trip offer is closed.', 'Call dispatch if you have a question.'],
    }
    const [head, body] = message[view.status]
    const chip =
      view.status === 'won'
        ? 'g-chip g-chip--green'
        : view.status === 'yes'
          ? 'g-chip g-chip--gold'
          : 'g-chip'
    const chipText = {
      yes: 'You said yes',
      no: 'You said no',
      won: 'Awarded to you',
      covered: 'Covered',
      closed: 'Closed',
    }[view.status]
    return (
      <OperatorShell kicker="Trip offer" title={title}>
        <div
          className="g-panel g-panel--dense op-sec"
          data-testid="ask-result"
          data-status={view.status}
        >
          <span className={chip} style={{ justifySelf: 'start' }}>
            {chipText}
          </span>
          <p className="g-title">{head}</p>
          <p className="g-body">{body}</p>
          {view.status === 'yes' || view.status === 'won' ? (
            <>
              <Facts view={view} />
              {view.answer_tail || view.answer_position_min != null ? (
                <p className="op-note" data-testid="ask-given">
                  {[
                    view.answer_tail ? `Tail ${view.answer_tail}` : null,
                    positionPhrase(view.answer_position_min) || null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      </OperatorShell>
    )
  }

  return (
    <OperatorShell kicker="Trip offer" title={title}>
      <div className="g-panel g-panel--dense op-sec" data-testid="ask-open">
        <Facts view={view} />

        {step === 'choose' ? (
          <div className="op-yn">
            <button
              type="button"
              className="op-yes"
              onClick={() => setStep('details')}
              disabled={busy}
              data-testid="ask-yes"
            >
              Yes, available
            </button>
            <button
              type="button"
              className="op-no"
              onClick={() => void send(false)}
              disabled={busy}
              data-testid="ask-no"
            >
              {busy ? 'Saving…' : 'No'}
            </button>
          </div>
        ) : (
          <div style={{ display: 'grid', gap: 14 }} data-testid="ask-details">
            <div className={`op-lab${errors.tail ? ' is-bad' : ''}`}>
              <label className="g-label" htmlFor={`${ids}-tail`}>
                Tail number (optional)
              </label>
              <div className="g-field">
                <input
                  id={`${ids}-tail`}
                  value={tail}
                  onChange={(e) => {
                    setTail(e.target.value.toUpperCase())
                    if (errors.tail) setErrors((p) => ({ ...p, tail: undefined }))
                  }}
                  placeholder="N123AB"
                  autoCapitalize="characters"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="done"
                  aria-invalid={Boolean(errors.tail)}
                  data-testid="ask-tail"
                />
              </div>
              <OpError text={errors.tail} />
            </div>

            <div>
              <div className="g-label" style={{ fontSize: 13 }}>
                How soon can you be at pickup? (optional)
              </div>
              <div className="op-chips" style={{ marginTop: 8 }}>
                {RATE_ASK_POSITION_CHOICES.map((min) => (
                  <button
                    key={min}
                    type="button"
                    className={`op-chipbtn${position === min ? ' is-on' : ''}`}
                    aria-pressed={position === min}
                    onClick={() => setPosition(position === min ? null : min)}
                    data-testid={`ask-pos-${min}`}
                  >
                    {formatPositionMin(min)}
                  </button>
                ))}
              </div>
              <OpError text={errors.position_min} />
            </div>

            <div className="op-yn">
              <button
                type="button"
                className="op-yes"
                onClick={() => void send(true)}
                disabled={busy}
                data-testid="ask-confirm-yes"
              >
                {busy ? 'Sending…' : `Send my yes at ${formatUsd(view.rate)}`}
              </button>
              <button
                type="button"
                className="op-no"
                onClick={() => setStep('choose')}
                disabled={busy}
              >
                Back
              </button>
            </div>
          </div>
        )}
        {problem ? <div className="op-alert">{problem}</div> : null}
        <p className="op-note">
          Saying yes holds nothing until OnFly dispatch confirms the trip with
          you.
        </p>
      </div>
    </OperatorShell>
  )
}
