/**
 * Loading plan for one job — how a heavy piece gets on at pickup and off at
 * drop-off. When any piece is over 150 lb the job cannot go out until both
 * ends have a plan; this card is where the plan is made.
 *
 * Staff only. The plan stays on the trip and is never shown to a client or an
 * operator. Nothing here contacts anyone.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { GeneratedPictureTile } from '@/components/GeneratedPictureTile'
import { LOADING_PALLET_JACK_PICTURE } from '@/domain/generatedPictures'
import type { AirportForkliftView } from '@/domain/airportForklifts'
import { FORKLIFT_STATUS_LABEL } from '@/domain/airportForklifts'
import {
  LOADING_ENDS,
  LOADING_END_LABEL,
  LOADING_METHODS,
  LOADING_PLAN_OVER_LB,
  loadingEndAirports,
  loadingPlanLine,
  normalizeLoadingPlan,
  type LoadingEnd,
  type LoadingMethod,
  type LoadingPlan,
} from '@/domain/loadingPlan'
import {
  getAirportForkliftRevision,
  listForkliftsAt,
  loadAirportForklifts,
  subscribeAirportForklifts,
} from '@/lib/airportForkliftStore'
import { getSession } from '@/lib/staffStore'
import { setTripLoadingPlan, tripLoadingGate, type TripStoreRow } from '@/lib/tripStore'
import { ForkliftRule, LoadingCallScript } from './LoadingCallScript'
import { AlertIcon, CheckIcon, ForkliftIcon, PhoneIcon, formatAgo, telHref } from './groundUi'
import '@/styles/ground.css'

type Draft = { method: LoadingMethod | ''; who: string; phone: string; fee: string; note: string }

function draftFrom(plan: LoadingPlan | null): Draft {
  return {
    method: plan?.method ?? '',
    who: plan?.who ?? '',
    phone: plan?.phone ?? '',
    fee: plan?.fee ?? '',
    note: plan?.note ?? '',
  }
}

function EndEditor(props: {
  tripId: string
  end: LoadingEnd
  airport: string
  plan: LoadingPlan | null
  forklifts: AirportForkliftView[]
  onClose: () => void
}) {
  const [d, setD] = useState<Draft>(() => draftFrom(props.plan))
  const [error, setError] = useState('')
  const method = LOADING_METHODS.find((m) => m.key === d.method)

  function save() {
    try {
      if (!d.method) throw new Error('Pick how it gets loaded.')
      if (!d.who.trim()) throw new Error('Say who is doing the lift.')
      setTripLoadingPlan(
        props.tripId,
        props.end,
        { method: d.method, who: d.who, phone: d.phone, fee: d.fee, note: d.note },
        getSession()?.name ?? 'Dispatch',
      )
      props.onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="gnd-section" style={{ padding: 0 }} data-testid={`loading-editor-${props.end}`}>
      <div className="gnd-kicker">
        {LOADING_END_LABEL[props.end]}
        {props.airport ? ` · ${props.airport}` : ''} — pick one, top of the list first
      </div>
      <div className="gnd-methods">
        {LOADING_METHODS.map((m, i) => (
          <button
            key={m.key}
            type="button"
            className={d.method === m.key ? 'gnd-method is-on' : 'gnd-method'}
            aria-pressed={d.method === m.key}
            onClick={() => setD((x) => ({ ...x, method: m.key }))}
            data-testid={`loading-method-${m.key}`}
          >
            <span className="num">{i + 1}</span>
            <span>{m.label}</span>
          </button>
        ))}
      </div>

      {props.forklifts.length ? (
        <div className="gnd-suggest">
          <div className="gnd-eyebrow">On file at {props.airport} — tap to fill in</div>
          {props.forklifts.slice(0, 4).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() =>
                setD((x) => ({
                  ...x,
                  method: x.method || 'fbo_forklift',
                  who: f.name,
                  phone: f.phone || x.phone,
                  fee: f.fee || x.fee,
                }))
              }
              data-testid="loading-suggest"
            >
              <span>{f.name}</span>
              <span className={f.status === 'called' ? 'gnd-chip gnd-chip--green' : f.status === 'listed' ? 'gnd-chip gnd-chip--gold' : 'gnd-chip'}>
                {f.status === 'listed' ? 'Listed' : FORKLIFT_STATUS_LABEL[f.status]}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="gnd-grid2">
        <label className="gnd-field full">
          <span>Who</span>
          <input
            className="gnd-input"
            value={d.who}
            onChange={(e) => setD((x) => ({ ...x, who: e.target.value }))}
            placeholder={method?.whoHint ?? 'Company or person doing the lift'}
            data-testid="loading-who"
          />
        </label>
        <label className="gnd-field">
          <span>Phone</span>
          <input
            className="gnd-input"
            value={d.phone}
            onChange={(e) => setD((x) => ({ ...x, phone: e.target.value }))}
            inputMode="tel"
            autoComplete="off"
            data-testid="loading-phone"
          />
        </label>
        <label className="gnd-field">
          <span>Fee</span>
          <input
            className="gnd-input"
            value={d.fee}
            onChange={(e) => setD((x) => ({ ...x, fee: e.target.value }))}
            placeholder="$"
            data-testid="loading-fee"
          />
        </label>
        <label className="gnd-field full">
          <span>Note</span>
          <textarea
            className="gnd-input"
            value={d.note}
            onChange={(e) => setD((x) => ({ ...x, note: e.target.value }))}
            placeholder="Who drives it, where to meet, how they want to be paid"
          />
        </label>
      </div>

      {error ? (
        <div className="gnd-banner gnd-banner--stop" role="alert">
          <AlertIcon />
          <span>{error}</span>
        </div>
      ) : null}

      <div className="gnd-row">
        <button type="button" className="gnd-btn gnd-btn--solid" onClick={save} data-testid="loading-save">
          Save {LOADING_END_LABEL[props.end].toLowerCase()} plan
        </button>
        <button type="button" className="gnd-btn" onClick={props.onClose}>
          Close
        </button>
        {props.plan ? (
          <button
            type="button"
            className="gnd-link"
            style={{ marginLeft: 'auto' }}
            onClick={() => {
              setTripLoadingPlan(props.tripId, props.end, null, getSession()?.name ?? 'Dispatch')
              props.onClose()
            }}
          >
            Clear this plan
          </button>
        ) : null}
      </div>
    </div>
  )
}

export function LoadingPlanCard(props: {
  trip: TripStoreRow
  /** Bump this number to open the first end that still needs a plan. */
  openRequest?: number
}) {
  const { trip } = props
  // Worked out on every render: the trip store edits a trip in place, so the
  // object stays the same when a plan is saved and a memo would go stale.
  const gate = tripLoadingGate(trip)
  const ends = useMemo(
    () =>
      loadingEndAirports({
        legs: trip.quick?.legs,
        roundtrip: trip.quick?.roundtrip,
        lane: trip.lane,
      }),
    [trip.quick?.legs, trip.quick?.roundtrip, trip.lane],
  )
  const [openEnd, setOpenEnd] = useState<LoadingEnd | null>(null)
  const rootRef = useRef<HTMLElement | null>(null)
  const revision = useSyncExternalStore(
    subscribeAirportForklifts,
    getAirportForkliftRevision,
    getAirportForkliftRevision,
  )

  useEffect(() => {
    if (openEnd) void loadAirportForklifts()
  }, [openEnd])

  const firstMissing = gate.missing[0] ?? null
  const request = props.openRequest ?? 0
  useEffect(() => {
    if (!request) return
    setOpenEnd(firstMissing ?? 'pickup')
    rootRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    // Only a new request should open the card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request])

  const forklifts = useMemo(() => {
    void revision
    return openEnd && ends[openEnd] ? listForkliftsAt(ends[openEnd]) : []
  }, [openEnd, ends, revision])

  const plans = {
    pickup: normalizeLoadingPlan(trip.loading_plans?.pickup),
    drop: normalizeLoadingPlan(trip.loading_plans?.drop),
  }
  const anyPlan = plans.pickup != null || plans.drop != null
  const lb = gate.heaviest.lb
  const lbText = lb != null ? `${Math.round(lb).toLocaleString('en-US')} lb` : ''

  return (
    <section
      ref={rootRef}
      className="gnd gnd-glass gnd-section"
      data-testid="loading-plan-card"
      data-required={gate.required ? 'yes' : 'no'}
      data-ok={gate.ok ? 'yes' : 'no'}
    >
      <div className="gnd-van-head">
        <GeneratedPictureTile
          name={LOADING_PALLET_JACK_PICTURE}
          size="thumb"
          fallback={
            <span className="gnd-van-ico">
              <ForkliftIcon size={22} />
            </span>
          }
        />
        <div className="gnd-van-title">
          <div className="gnd-eyebrow">Loading plan</div>
          <h3 className="gnd-h">
            {lb == null
              ? 'Piece weight not on the job'
              : gate.required
                ? `Heaviest piece ${lbText} — plan both ends`
                : `Heaviest piece ${lbText}`}
          </h3>
        </div>
        {gate.required ? (
          gate.ok ? (
            <span className="gnd-chip gnd-chip--green" data-testid="loading-status">
              <CheckIcon size={13} /> Both ends planned
            </span>
          ) : (
            <span className="gnd-chip gnd-chip--red" data-testid="loading-status">
              Needed before it goes out
            </span>
          )
        ) : (
          <span className="gnd-chip" data-testid="loading-status">
            Not required
          </span>
        )}
      </div>

      {gate.required && !gate.ok ? (
        <div className="gnd-banner gnd-banner--stop" role="status" data-testid="loading-reason">
          <AlertIcon />
          <span>{gate.reason}</span>
        </div>
      ) : lb == null ? (
        <div className="gnd-sub">
          Put the piece on the first line of the job notes, for example{' '}
          <span className="gnd-mono">48x40x48 @ 400ea</span>. Anything over {LOADING_PLAN_OVER_LB} lb needs a
          plan at both ends.
        </div>
      ) : !gate.required ? (
        <div className="gnd-sub">
          Nothing over {LOADING_PLAN_OVER_LB} lb, so a plan is optional. Add one if the piece is awkward.
        </div>
      ) : null}

      {gate.required || anyPlan || openEnd ? (
        <div className="gnd-ends">
          {LOADING_ENDS.map((end) => {
            const plan = plans[end]
            const missing = gate.required && !plan
            const href = plan ? telHref(plan.phone) : ''
            return (
              <div key={end} style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                <button
                  type="button"
                  className={[
                    'gnd-end',
                    missing ? 'is-missing' : plan ? 'is-set' : '',
                    openEnd === end ? 'is-open' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => setOpenEnd((v) => (v === end ? null : end))}
                  aria-expanded={openEnd === end}
                  data-testid={`loading-end-${end}`}
                >
                  <span className="top">
                    <span className="lbl">
                      {LOADING_END_LABEL[end]}
                      {ends[end] ? <span className="gnd-mono gnd-mute"> · {ends[end]}</span> : null}
                    </span>
                    <span className={missing ? 'gnd-chip gnd-chip--red' : plan ? 'gnd-chip gnd-chip--green' : 'gnd-chip'}>
                      {plan ? 'Planned' : missing ? 'Needs a plan' : 'No plan'}
                    </span>
                  </span>
                  <span className="gnd-sub">
                    {plan
                      ? `${loadingPlanLine(plan)}${plan.setBy ? ` · ${plan.setBy}` : ''}${plan.setAt ? ` · ${formatAgo(plan.setAt)}` : ''}`
                      : 'Tap to pick how it gets loaded'}
                  </span>
                </button>
                {plan && href ? (
                  <a className="gnd-call gnd-call--sm" href={href} style={{ alignSelf: 'flex-start' }}>
                    <PhoneIcon size={16} />
                    {plan.phone}
                  </a>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : (
        <button
          type="button"
          className="gnd-link"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => setOpenEnd('pickup')}
          data-testid="loading-add-optional"
        >
          Add a loading plan anyway
        </button>
      )}

      {openEnd ? (
        <EndEditor
          key={openEnd}
          tripId={trip.id}
          end={openEnd}
          airport={ends[openEnd]}
          plan={plans[openEnd]}
          forklifts={forklifts}
          onClose={() => setOpenEnd(null)}
        />
      ) : null}

      {gate.required || openEnd ? (
        <>
          <LoadingCallScript />
          <ForkliftRule />
        </>
      ) : null}
    </section>
  )
}

export default LoadingPlanCard
