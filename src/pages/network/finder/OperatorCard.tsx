/**
 * One operator on the call list or in lookup results: who they are, how far
 * their planes really sit, what to dial, what OnFly paid last, and one tap to
 * log how the call went.
 *
 * Everything that comes from flight tracking — activity, where planes sleep,
 * repeated routes, tracked tips — shows where a plane has been, never that it
 * is available; the card says so.
 *
 * Internal only. Nothing here contacts an operator — the phone button opens the
 * dispatcher's own dialer.
 */

import { AircraftThumb } from '@/components/aircraft/AircraftThumb'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { TeamNotesChip, TeamNotesPanel, TeamNotesPinned } from '@/components/notes/TeamNotes'
import {
  AIRCRAFT_CLASSES,
  OPERATOR_STATUSES,
  WORK_TYPES,
  statusTier,
  type AircraftClass,
  type FinderOperator,
  type OperatorStatus,
  type OwnerFields,
  type YesNoUnknown,
} from '@/domain/operatorDirectory'
import { STATUS_LOCKED_LINE, statusStampLine } from '@/domain/operatorMarks'
import { OUR_LIST_CHIP } from '@/domain/ourOperators'
import {
  CALL_RESULTS,
  CALL_RESULT_LABEL,
  operatorContact,
  type CallLogEntry,
  type CallResult,
  type RankedOperator,
} from '@/domain/operatorFinder'
import { CONTRACT_RUN } from '@/domain/operatorIntelPack'
import { formatHourEt } from '@/domain/operatorRoutes'
import type { TipView } from '@/domain/operatorTips'
import { getRoutesByOperator } from '@/lib/finderIntelStore'
import {
  getCallListInfo,
  getCallSummaries,
  getPriceHistory,
  listOperatorCalls,
  logOperatorCall,
  removeOperatorCall,
  updateOperatorCall,
  updateOperatorOwner,
} from '@/lib/operatorFinderStore'
import {
  getOperatorMark,
  mayChangeOperatorStatus,
  operatorMarksStatus,
  pendingOperatorStatus,
} from '@/lib/operatorMarksStore'
import { ActivityMeter, AirportLink, TipRow, TrackingNote } from '@/pages/network/finder/FinderIntel'
import {
  CLASS_COLOR,
  CLASS_FAMILY,
  STATUS_TONE,
  classSummary,
  fleetSummary,
  formatAgo,
  formatDay,
  formatMoney,
  telHref,
} from '@/pages/network/finder/finderUi'
import { OurListLines, type ConfirmSame, type OurCardInfo } from '@/pages/network/finder/OurOperators'

export type CardTrip = { pickup?: string; dropoff?: string; people?: number }

/** Class marker: ring = piston, dot = turboprop, ringed dot = jet. */
/** The model most of a group's tails share — the one worth a picture. */
function commonModel(tails: readonly { model?: string | null }[]): string | null {
  const counts = new Map<string, number>()
  for (const t of tails) {
    const m = (t.model ?? '').trim()
    if (m) counts.set(m, (counts.get(m) ?? 0) + 1)
  }
  let best: string | null = null
  let n = 0
  for (const [m, c] of counts) {
    if (c > n) {
      best = m
      n = c
    }
  }
  return best
}

export function ClassSwatch({ cls }: { cls: AircraftClass }) {
  const color = CLASS_COLOR[cls]
  const family = CLASS_FAMILY[cls]
  const style =
    family === 'piston'
      ? { border: `2px solid ${color}`, background: 'transparent' }
      : family === 'jet'
        ? { background: color, boxShadow: '0 0 0 1.5px rgba(244,242,236,.85)' }
        : { background: color }
  return <span className="opf-swatch" style={style} aria-hidden="true" />
}

function PhoneIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M6.6 3.5h2.6l1.3 4-1.9 1.6a12.5 12.5 0 0 0 6.3 6.3l1.6-1.9 4 1.3v2.6a2 2 0 0 1-2.2 2A16.8 16.8 0 0 1 4.6 5.7a2 2 0 0 1 2-2.2Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  )
}

const YNU: YesNoUnknown[] = ['Yes', 'No', 'Unknown']

function OperatorDetail({ op, now }: { op: FinderOperator; now: string }) {
  // What the card shows now. A field the person has not touched keeps following
  // it, so a change another dispatcher makes meanwhile is never sent back as
  // this person's own.
  const shown = {
    status: op.status as OperatorStatus,
    weCallThem: op.weCallThem,
    carriesMechanics: op.carriesMechanics,
    cargoDoor: op.cargoDoor,
    phone: op.phone,
    phoneConfirmed: op.phoneConfirmed,
    workType: op.workType,
    notes: op.notes,
  }
  const [draft, setDraft] = useState<Partial<typeof shown>>({})
  const form = { ...shown, ...draft }
  const [saved, setSaved] = useState(false)
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => {
    setDraft((d) => ({ ...d, [k]: v }))
    setSaved(false)
  }
  const mayStatus = mayChangeOperatorStatus()
  const stamp = statusStampLine(getOperatorMark(op.key), pendingOperatorStatus(op.key), now)
  const shareLine = operatorMarksStatus().line
  const dirty =
    form.status !== op.status ||
    form.weCallThem.trim() !== op.weCallThem ||
    form.carriesMechanics !== op.carriesMechanics ||
    form.cargoDoor !== op.cargoDoor ||
    form.phone.trim() !== op.phone ||
    form.phoneConfirmed !== op.phoneConfirmed ||
    form.workType !== op.workType ||
    form.notes.trim() !== op.notes

  function save() {
    // Only what this person touched.
    const patch: OwnerFields = { ...draft }
    if (patch.weCallThem !== undefined) patch.weCallThem = patch.weCallThem.trim()
    if (patch.phone !== undefined) patch.phone = patch.phone.trim()
    if (patch.notes !== undefined) patch.notes = patch.notes.trim()
    updateOperatorOwner(op.key, patch)
    setDraft({})
    setSaved(true)
  }

  const history = listOperatorCalls(op.key).slice(0, 8)
  const price = getPriceHistory().get(op.key) ?? null
  const byClass = AIRCRAFT_CLASSES.map((cls) => ({
    cls,
    tails: op.aircraft.filter((a) => a.cls === cls),
  })).filter((g) => g.tails.length)
  const spots = [...op.spots].sort(
    (a, b) => Number(b.tracked) - Number(a.tracked) || b.sleeps.length - a.sleeps.length || b.sits.length - a.sits.length || (b.planeDays ?? 0) - (a.planeDays ?? 0),
  )
  const routes = (getRoutesByOperator().get(op.key) ?? []).slice(0, 6)

  return (
    <div className="opf-detail">
      <div style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
        <section>
          <h4>Where their planes sit · last 30 days</h4>
          {spots.length === 0 ? (
            <p className="opf-sub">Not seen by flight tracking in the 30 days. Not seen does not mean parked.</p>
          ) : (
            <div className="opf-spots">
              {spots.slice(0, 8).map((s) => (
                <div className="row" key={s.spot.code}>
                  <AirportLink code={s.spot.code} />
                  <span>
                    {s.spot.name}
                    {s.spot.state ? `, ${s.spot.state}` : ''}
                    <span className="opf-mute">
                      {s.tracked ? ` · most of their tracked time${op.trackedShare != null ? ` (${op.trackedShare}%)` : ''}` : ''}
                      {s.sleeps.length ? ` · ${s.sleeps.length} sleep${s.sleeps.length === 1 ? 's' : ''} here` : ''}
                      {s.sits.length ? ` · ${s.sits.length} also sit${s.sits.length === 1 ? 's' : ''}` : ''}
                      {s.planeDays != null ? ` · ${s.planeDays} plane-days` : ''}
                    </span>
                    {s.sleeps.length > 0 && (
                      <span className="opf-tail" style={{ display: 'block', fontSize: 11.5 }}>
                        {s.sleeps.slice(0, 6).map((a) => a.tail).join(' ')}
                        {s.sleeps.length > 6 ? ` +${s.sleeps.length - 6}` : ''}
                      </span>
                    )}
                  </span>
                </div>
              ))}
              {spots.length > 8 && <p className="opf-sub">+{spots.length - 8} more places</p>}
              {op.baseDisagrees && op.listedBase && (
                <p className="opf-sub">
                  Listed base: {op.listedBase}
                  {op.listedBasis ? ` (${op.listedBasis.toLowerCase()})` : ''}. Tracking puts most of their flying somewhere else.
                </p>
              )}
            </div>
          )}
        </section>

        {routes.length > 0 && (
          <section>
            <h4>Routes they repeat</h4>
            <div className="opf-spots">
              {routes.map((r) => (
                <div className="row" key={`${r.a}-${r.b}`}>
                  <span className="opf-mono" style={{ whiteSpace: 'nowrap' }}>
                    <AirportLink code={r.a} />–<AirportLink code={r.b} />
                  </span>
                  <span>
                    {r.daysFlown} of 30 days
                    <span className="opf-mute">
                      {r.startHourEt >= 0 ? ` · usually from ${formatHourEt(r.startHourEt)}` : ''} · {r.flights} flights
                      {r.pattern === CONTRACT_RUN ? ' · contract run' : ''}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}

        <section>
          <h4>Aircraft on their certificate · {op.aircraft.length}</h4>
          {byClass.length === 0 ? (
            <p className="opf-sub">No tails on file. Ask what they fly and add it to the notes.</p>
          ) : (
            <div className="opf-tails">
              {byClass.map((g) => (
                <div key={g.cls}>
                  <div className="cls">
                    <ClassSwatch cls={g.cls} />
                    {g.cls} · {g.tails.length}
                  </div>
                  <AircraftThumb model={commonModel(g.tails)} cls={g.cls} />
                  <div className="rows">
                    {g.tails.slice(0, 40).map((a, i) => (
                      <span key={a.tail} title={a.check || `${a.activity}${a.hours30d != null ? ` · ${a.hours30d} h in 30 days` : ''}${a.lastSeen ? ` · last seen ${a.lastSeen}${a.lastAirport ? ` at ${a.lastAirport}` : ''}` : ''}`}>
                        <span className={a.active ? 'opf-tail' : 'opf-tail is-off'}>{a.tail}</span>{' '}
                        {a.model}
                        {a.sleepsAt ? <span className="opf-mono opf-mute"> @{a.sleepsAt}</span> : null}
                        {!a.active ? ' (off the latest list)' : ''}
                        {a.check ? ' *' : ''}
                        {i < Math.min(g.tails.length, 40) - 1 ? ' · ' : ''}
                      </span>
                    ))}
                    {g.tails.length > 40 ? ` · +${g.tails.length - 40} more` : ''}
                  </div>
                </div>
              ))}
              {op.aircraft.some((a) => a.check) && (
                <p className="opf-sub">* {op.aircraft.find((a) => a.check)?.check}</p>
              )}
            </div>
          )}
        </section>

        <section>
          <h4>Past trips with OnFly{price ? ` · ${price.trips}` : ''}</h4>
          {!price ? (
            <p className="opf-sub">None in the ledger.</p>
          ) : (
            <div className="opf-hist">
              {price.recent.map((t, i) => (
                <div className="row" key={`${t.date}-${i}`}>
                  <span>
                    {formatDay(t.date)}
                    <span className="opf-mute"> · {t.route || 'route not recorded'}{t.aircraftType ? ` · ${t.aircraftType}` : ''}</span>
                  </span>
                  <span className="opf-mono">{formatMoney(t.amount)}</span>
                </div>
              ))}
              {price.typicalPerNm != null && (
                <p className="opf-sub">
                  Usual rate about ${price.typicalPerNm.toFixed(2)} per NM of the live leg (all-in, from {price.trips} trips).
                </p>
              )}
            </div>
          )}
        </section>

        <section>
          <h4>Call history</h4>
          {history.length === 0 ? (
            <p className="opf-sub">No calls logged yet.</p>
          ) : (
            <div className="opf-hist">
              {history.map((c) => (
                <div className="row" key={c.id}>
                  <span>
                    {CALL_RESULT_LABEL[c.result]}
                    {c.price != null ? ` ${formatMoney(c.price)}` : ''}
                    <span className="opf-mute">
                      {' '}
                      · {c.by} · {formatAgo(c.at)}
                      {c.pickup ? ` · ${c.pickup.replace(/^K/, '')}${c.dropoff ? `→${c.dropoff.replace(/^K/, '')}` : ''}` : ''}
                      {c.note ? ` · ${c.note}` : ''}
                    </span>
                  </span>
                  <button type="button" className="opf-link" onClick={() => removeOperatorCall(c.id)}>
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <TeamNotesPanel kind="operator" subjectKey={op.key} about={op.displayName} frame="plain" />
      </div>

      <section>
        <h4>What OnFly knows · kept when the FAA list is refreshed</h4>
        {shareLine && (
          <p className="opf-sub" role="note" data-testid="finder-marks-line" style={{ marginBottom: 8 }}>
            {shareLine}
          </p>
        )}
        <div className="opf-form">
          <label className="opf-field">
            <span>Status</span>
            <select
              className="opf-input"
              value={form.status}
              disabled={!mayStatus}
              style={mayStatus ? undefined : { opacity: 0.55, cursor: 'not-allowed' }}
              aria-describedby={`opf-status-about-${op.key}`}
              onChange={(e) => set('status', e.target.value as OperatorStatus)}
            >
              {OPERATOR_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label className="opf-field">
            <span>We call them</span>
            <input className="opf-input" value={form.weCallThem} onChange={(e) => set('weCallThem', e.target.value)} placeholder={op.name} />
          </label>
          {(stamp || !mayStatus) && (
            <p className="opf-sub full" id={`opf-status-about-${op.key}`} data-testid="finder-status-about">
              {stamp}
              {stamp && !mayStatus ? ' ' : ''}
              {!mayStatus ? STATUS_LOCKED_LINE : ''}
            </p>
          )}
          <label className="opf-field">
            <span>Carries mechanics</span>
            <select className="opf-input" value={form.carriesMechanics} onChange={(e) => set('carriesMechanics', e.target.value as YesNoUnknown)}>
              {YNU.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label className="opf-field">
            <span>Cargo door</span>
            <select className="opf-input" value={form.cargoDoor} onChange={(e) => set('cargoDoor', e.target.value as YesNoUnknown)}>
              {YNU.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label className="opf-field">
            <span>Phone</span>
            <input className="opf-input" inputMode="tel" value={form.phone} onChange={(e) => set('phone', e.target.value)} placeholder="Add a number" />
          </label>
          <label className="opf-field">
            <span>Kind of work</span>
            <select className="opf-input" value={form.workType} onChange={(e) => set('workType', e.target.value)}>
              {WORK_TYPES.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label className="opf-switch full">
            <input type="checkbox" checked={form.phoneConfirmed} onChange={(e) => set('phoneConfirmed', e.target.checked)} />
            Phone confirmed by a real call
          </label>
          <label className="opf-field full">
            <span>Notes</span>
            <textarea className="opf-input" value={form.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Who to ask for, what they are good at, what to watch for" />
          </label>
          <div className="full" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="opf-btn opf-btn--gold" onClick={save} disabled={!dirty} style={dirty ? undefined : { opacity: 0.45, cursor: 'default' }}>
              Save
            </button>
            {saved && !dirty && <span className="opf-sub" style={{ color: 'var(--opf-green-text)' }}>Saved</span>}
            {statusTier(op.status) === 3 && (
              <Link className="opf-link" to="/network?tab=invite">
                Start approval — insurance and certificate
              </Link>
            )}
          </div>
          <p className="opf-sub full">
            {op.certificate ? `FAA certificate ${op.certificate} · Part ${op.part}` : 'Not on an FAA list we hold'}
            {op.faaOffice ? ` · FAA office ${op.faaOffice}` : ''}
            {op.flights30d != null ? ` · ${op.flights30d} flights seen in 30 days` : ''}
            {op.contact ? ` · ask for ${op.contact}` : ''}
            {!op.active ? ' · dropped from the latest FAA list' : ''}
          </p>
          <div className="full">
            <TrackingNote />
          </div>
        </div>
      </section>
    </div>
  )
}

export function OperatorCard({
  operator: op,
  ranked,
  rank,
  trip,
  defaultOpen = false,
  matched,
  tips: tipsProp,
  now: nowProp,
  our,
  onConfirmOur,
}: {
  operator: FinderOperator
  ranked?: RankedOperator | null
  rank?: number
  trip?: CardTrip
  defaultOpen?: boolean
  /** Lookup only: why this operator matched. */
  matched?: string
  /** Tips to show when the card is not on a ranked list. */
  tips?: readonly TipView[]
  /** ISO now, so every card on a list agrees. */
  now?: string
  /** What OnFly's own operator list says about this operator, when it is on it. */
  our?: OurCardInfo | null
  /** A person says one of our operators is this one. */
  onConfirmOur?: ConfirmSame
}) {
  const [open, setOpen] = useState(defaultOpen)
  const [allTips, setAllTips] = useState(false)
  const [allWarnings, setAllWarnings] = useState(false)
  const [mountedAt] = useState(() => new Date().toISOString())
  const now = nowProp ?? mountedAt
  const [quoting, setQuoting] = useState(false)
  const [price, setPrice] = useState('')
  const [note, setNote] = useState('')
  const [logged, setLogged] = useState<CallLogEntry | null>(null)
  const [addingNote, setAddingNote] = useState(false)

  const callList = ranked?.callList ?? getCallListInfo(trip?.pickup ?? null).get(op.key) ?? null
  const calls = ranked?.calls ?? getCallSummaries().get(op.key) ?? null
  const paid = ranked?.price ?? getPriceHistory().get(op.key) ?? null
  const contact = ranked
    ? { phone: ranked.phone, phoneSource: ranked.phoneSource, callout: ranked.callout }
    : operatorContact(op, callList, calls)
  const href = contact.phone ? telHref(contact.phone) : null
  const tier = statusTier(op.status)
  const cold = (calls?.noAnswerStreak ?? 0) >= 2
  const flags = ranked?.flags ?? [
    ...(op.baseConfirmed ? [] : ['Base not confirmed']),
    ...(contact.phoneSource === 'web, not confirmed' ? ['Phone from the web — not confirmed'] : []),
    ...(tier === 3 ? ['Lead only — approve insurance and certificate before booking'] : []),
  ]

  function log(result: CallResult, extra?: { price?: number | null; note?: string }) {
    const entry = logOperatorCall({
      operatorKey: op.key,
      result,
      pickup: trip?.pickup,
      dropoff: trip?.dropoff,
      people: trip?.people,
      ...extra,
    })
    setLogged(entry)
    setQuoting(false)
    setAddingNote(false)
    setPrice('')
    setNote('')
  }

  function saveQuote() {
    const n = Number(price.replace(/[^0-9.]/g, ''))
    log('quoted', { price: price.trim() && Number.isFinite(n) && n > 0 ? n : null, note })
  }

  const tips = ranked?.tips ?? tipsProp ?? []
  const shownTips = allTips ? tips : tips.slice(0, 2)
  const warnings = ranked?.warnings ?? []
  const shownWarnings = allWarnings ? warnings : warnings.slice(0, 2)
  const from = ranked?.from ?? null
  const tracked = !!op.trackedCode || op.spots.length > 0
  // Reasons after the live line (it gets its own row with a marker).
  const reasons = ranked?.reasons.filter((r) => !ranked.live || r !== ranked.live.text) ?? []

  const fitLine = ranked?.fitClass
    ? `${ranked.fitClass}${ranked.fitCount ? ` — ${fleetSummary(op, ranked.fitClass)}` : ''}`
    : classSummary(op) || 'No aircraft on file'

  return (
    <article
      className={['opf-glass opf-card', rank != null && rank <= 3 ? 'is-top' : '', cold ? 'is-cold' : '', ranked?.ready.length ? 'is-ready' : ''].join(' ')}
      data-operator={op.key}
    >
      {ranked?.ready.map((r) => (
        <div className="opf-readybar" key={r.ready.id} role="note">
          <span className="dot" aria-hidden="true" />
          <span>
            <b>{r.line}</b>
            <span className="rest">
              {' '}
              · {r.ready.aircraft || 'aircraft not said'}
              {r.ready.tail ? ` ${r.ready.tail}` : ''} at <AirportLink code={r.ready.airport} />
              {r.ready.maxWeightLb != null ? ` · ${r.ready.maxWeightLb.toLocaleString('en-US')} lb max` : ''}
              {r.ready.door ? ` · door ${r.ready.door}` : ''} · {Math.round(r.nm)} NM
            </span>
          </span>
        </div>
      ))}
      <div className="opf-head">
        {rank != null && <div className="opf-rank">{rank}</div>}
        <div className="opf-title">
          <div className="opf-name">{op.displayName}</div>
          <div className="opf-cert">
            {op.displayName !== op.name ? `on ${op.name}` : op.part === '121' ? 'Part 121 cargo carrier' : 'Part 135 certificate'}
            {op.certificate ? ` · ${op.certificate}` : ''}
            {matched ? ` · ${matched}` : ''}
          </div>
        </div>
        <div className="opf-chips">
          <span className={`opf-chip opf-chip--${STATUS_TONE[op.status]}`}>{tier === 3 ? 'New lead' : op.status}</span>
          {our && our.matched.length > 0 && (
            <span className="opf-chip opf-chip--gold" data-testid="finder-our-chip">
              {OUR_LIST_CHIP}
            </span>
          )}
          {callList?.pickupRank != null && <span className="opf-chip opf-chip--gold">#{callList.pickupRank} {callList.pickupList}</span>}
          {(op.hrs24 || callList?.phone24) && <span className="opf-chip">24 hr</span>}
          <TeamNotesChip kind="operator" subjectKey={op.key} onOpen={() => setOpen(true)} />
        </div>
      </div>

      {our && <OurListLines op={op} info={our} onConfirm={onConfirmOur} />}

      {ranked?.live && (
        <div className="opf-liveline" role="note">
          <span className="opf-livetag">
            <i aria-hidden="true" />
            live
          </span>
          <span>{ranked.live.text}</span>
        </div>
      )}

      <div className="opf-facts">
        <div className="wide">
          <span className="k">Aircraft</span>
          <span className="v" style={{ display: 'flex', gap: 7, alignItems: 'baseline' }}>
            {ranked?.fitClass && <ClassSwatch cls={ranked.fitClass} />}
            <span>{fitLine}</span>
          </span>
        </div>
        <div>
          <span className="k">{ranked ? 'From pickup' : op.trackedCode ? 'Tracked base' : 'Base'}</span>
          <span className="v">
            {ranked && from ? (
              <>
                <b className="opf-mono">{Math.round(ranked.nm)} NM</b>
                {from.kind === 'live' ? (
                  ' · seen live'
                ) : (
                  <>
                    {' · '}
                    {from.code ? <AirportLink code={from.code} /> : null}
                    {from.code ? ' ' : ''}
                    {from.label.replace(/\s*\([A-Z0-9-]+\)$/, '') || 'base'}
                  </>
                )}
                <span className="opf-where">
                  {from.kind === 'live' ? '' : from.detail}
                  {from.kind !== 'base' && from.kind !== 'tracked' && op.base && op.trackedCode !== from.code ? (
                    <>
                      {from.kind === 'live' ? '' : ' · '}
                      {op.trackedCode ? 'tracked base ' : 'base '}
                      {op.trackedCode ? <AirportLink code={op.trackedCode} /> : op.base}
                      {ranked.baseNm != null ? ` ${Math.round(ranked.baseNm)} NM` : ''}
                    </>
                  ) : null}
                </span>
              </>
            ) : (
              <>
                {op.trackedCode ? <AirportLink code={op.trackedCode} /> : null}
                {op.trackedCode ? ' ' : ''}
                {op.base.replace(/\s*\([A-Z0-9-]+\)$/, '') || 'Base not on file'}
                {op.trackedShare != null ? <span className="opf-mute"> · {op.trackedShare}% of tracked time</span> : null}
              </>
            )}
            {op.baseDisagrees && op.listedBase ? <span className="opf-where">Listed base: {op.listedBase}</span> : null}
          </span>
        </div>
        <div>
          <span className="k">Carries mechanics</span>
          <span className="v" style={op.carriesMechanics === 'No' ? { color: '#E07A6B' } : op.carriesMechanics === 'Yes' ? { color: 'var(--opf-green-text)' } : undefined}>
            {op.carriesMechanics}
            {op.cargoDoor !== 'Unknown' ? ` · cargo door ${op.cargoDoor.toLowerCase()}` : ''}
          </span>
        </div>
        <div className="wide">
          <span className="k">Last 30 days</span>
          <span className="v">
            <ActivityMeter
              level={op.activity}
              hours={op.hours30d}
              seen={op.tailsSeen30d}
              of={op.aircraft.filter((a) => a.active).length || undefined}
            />
          </span>
        </div>
      </div>

      <div className="opf-callrow">
        {href ? (
          <a className="opf-call" href={href} aria-label={`Call ${op.displayName} at ${contact.phone}`}>
            <PhoneIcon />
            {contact.phone}
          </a>
        ) : (
          <button type="button" className="opf-call opf-call--none" onClick={() => setOpen(true)}>
            No phone on file — add one
          </button>
        )}
        <div className="opf-sub">
          {contact.phoneSource === 'call list' && 'From your call list'}
          {contact.phoneSource === 'confirmed' && 'Confirmed number'}
          {contact.phoneSource === 'web, not confirmed' && 'From the web — not confirmed yet'}
          {contact.callout ? `${contact.phoneSource ? ' · ' : ''}call-out ${contact.callout}` : ''}
          {callList?.phone24 && callList.phone24 !== contact.phone ? ` · 24 hr ${callList.phone24}` : ''}
        </div>
      </div>

      {tips.length > 0 && (
        <div className="opf-tips" aria-label={`Tips about ${op.displayName}`}>
          {shownTips.map((t) => (
            <TipRow key={t.tip.id} view={t} now={now} />
          ))}
          {tips.length > shownTips.length && (
            <button type="button" className="opf-link opf-more" onClick={() => setAllTips(true)}>
              {tips.length - shownTips.length} more tip{tips.length - shownTips.length === 1 ? '' : 's'}
            </button>
          )}
        </div>
      )}

      {warnings.length > 0 && (
        <div className="opf-warns" role="note" aria-label="Repeat routes">
          {shownWarnings.map((w) => (
            <div className={`opf-warn ${w.busyAtReadyTime ? 'is-busy' : ''}`} key={`${w.route.a}-${w.route.b}`}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M12 3.5 21.5 20h-19L12 3.5Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
                <path d="M12 10v4.5M12 17.2v.3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
              <span>
                <span className="opf-mono">
                  <AirportLink code={w.route.a} />–<AirportLink code={w.route.b} />
                </span>{' '}
                {w.text.replace(/^Runs \S+ /, '')}
              </span>
            </div>
          ))}
          {warnings.length > shownWarnings.length && (
            <button type="button" className="opf-link opf-more" onClick={() => setAllWarnings(true)}>
              {warnings.length - shownWarnings.length} more contract run{warnings.length - shownWarnings.length === 1 ? '' : 's'}
            </button>
          )}
        </div>
      )}

      {(paid || calls?.lastQuote) && (
        <div className="opf-money">
          {paid && (
            <div>
              Last paid <b>{formatMoney(paid.last.amount)}</b>
              <span className="opf-mute">
                {' '}
                · {formatDay(paid.last.date)}
                {paid.last.route ? ` · ${paid.last.route}` : ''} · {paid.trips} trip{paid.trips === 1 ? '' : 's'} total
              </span>
            </div>
          )}
          {ranked?.estimate != null && (
            <div className="opf-mute">About {formatMoney(ranked.estimate)} for this trip at their usual rate — a guide, not a quote.</div>
          )}
          {calls?.lastQuote?.price != null && (
            <div>
              Last quoted <b>{formatMoney(calls.lastQuote.price)}</b>
              <span className="opf-mute">
                {' '}
                · {formatAgo(calls.lastQuote.at)}
                {calls.lastQuote.pickup ? ` · ${calls.lastQuote.pickup.replace(/^K/, '')}${calls.lastQuote.dropoff ? `→${calls.lastQuote.dropoff.replace(/^K/, '')}` : ''}` : ''}
              </span>
            </div>
          )}
        </div>
      )}

      <TeamNotesPinned kind="operator" subjectKey={op.key} />

      {(op.notes || calls?.lastNote) && (
        <div className="opf-note">
          {op.notes}
          {calls?.lastNote ? `${op.notes ? '\n' : ''}Last call (${calls.last.by}, ${formatAgo(calls.last.at)}): ${calls.lastNote}` : ''}
        </div>
      )}

      {(flags.length > 0 || op.workType === 'Likely VIP') && (
        <div className="opf-flags">
          {flags.map((f) => (
            <span key={f} className="opf-chip opf-chip--attn">
              {f}
            </span>
          ))}
          {op.workType === 'Likely VIP' && (
            <button type="button" className="opf-link" onClick={() => updateOperatorOwner(op.key, { workType: 'Not sorted' })}>
              Marked likely VIP — tap if they will do our work
            </button>
          )}
        </div>
      )}

      {logged ? (
        <div className="opf-logged" role="status">
          <span>
            Logged: {CALL_RESULT_LABEL[logged.result]}
            {logged.price != null ? ` ${formatMoney(logged.price)}` : ''} · {logged.by} · {formatAgo(logged.at)}
          </span>
          <button
            type="button"
            className="opf-link"
            onClick={() => {
              removeOperatorCall(logged.id)
              setLogged(null)
            }}
          >
            Undo
          </button>
          {!logged.note && !addingNote && (
            <button type="button" className="opf-link" onClick={() => setAddingNote(true)}>
              Add a note
            </button>
          )}
          {logged.result === 'wont_do' &&
            op.status !== 'Declined' &&
            (mayChangeOperatorStatus() ? (
              <button type="button" className="opf-link" onClick={() => updateOperatorOwner(op.key, { status: 'Declined' })}>
                Mark declined — take them off the list
              </button>
            ) : (
              <span className="opf-sub">Only an admin can mark them declined.</span>
            ))}
          <button type="button" className="opf-link" onClick={() => setLogged(null)}>
            Log another
          </button>
          {addingNote && (
            <form
              style={{ display: 'flex', gap: 8, flexBasis: '100%' }}
              onSubmit={(e) => {
                e.preventDefault()
                updateOperatorCall(logged.id, { note })
                setLogged({ ...logged, note: note.trim() || undefined })
                setAddingNote(false)
                setNote('')
              }}
            >
              <input className="opf-input" autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="What did they say?" />
              <button type="submit" className="opf-btn">
                Save
              </button>
            </form>
          )}
        </div>
      ) : quoting ? (
        <form
          className="opf-quote"
          onSubmit={(e) => {
            e.preventDefault()
            saveQuote()
          }}
        >
          <input
            className="opf-input opf-mono"
            autoFocus
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder="Their price $"
            aria-label="Quoted price"
          />
          <input className="opf-input note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note — aircraft, wheels-up time" aria-label="Note" />
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="submit" className="opf-btn opf-btn--gold">
              Save quote
            </button>
            <button type="button" className="opf-btn" onClick={() => setQuoting(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="opf-results" role="group" aria-label={`Log the call to ${op.displayName}`}>
          {CALL_RESULTS.map((r) => (
            <button key={r} type="button" onClick={() => (r === 'quoted' ? setQuoting(true) : log(r))}>
              {CALL_RESULT_LABEL[r]}
            </button>
          ))}
        </div>
      )}

      <div className="opf-foot">
        <span className="opf-sub">
          {reasons.length ? reasons.join(' · ') : classSummary(op)}
          {calls ? ` · ${calls.total} call${calls.total === 1 ? '' : 's'} logged` : ''}
        </span>
        <button type="button" className="opf-link" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? 'Hide details' : 'Details'}
        </button>
      </div>

      {(tracked || tips.length > 0 || warnings.length > 0) && !open && <TrackingNote />}

      {open && <OperatorDetail key={op.key} op={op} now={now} />}
    </article>
  )
}
