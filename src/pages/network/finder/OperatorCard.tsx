/**
 * One operator on the call list or in lookup results: who they are, how far,
 * what to dial, what OnFly paid last, and one tap to log how the call went.
 *
 * Internal only. Nothing here contacts an operator — the phone button opens the
 * dispatcher's own dialer.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import {
  AIRCRAFT_CLASSES,
  OPERATOR_STATUSES,
  WORK_TYPES,
  statusTier,
  type AircraftClass,
  type FinderOperator,
  type OperatorStatus,
  type YesNoUnknown,
} from '@/domain/operatorDirectory'
import {
  CALL_RESULTS,
  CALL_RESULT_LABEL,
  operatorContact,
  type CallLogEntry,
  type CallResult,
  type RankedOperator,
} from '@/domain/operatorFinder'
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

export type CardTrip = { pickup?: string; dropoff?: string; people?: number }

/** Class marker: ring = piston, dot = turboprop, ringed dot = jet. */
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

function OperatorDetail({ op }: { op: FinderOperator }) {
  const [form, setForm] = useState(() => ({
    status: op.status as OperatorStatus,
    weCallThem: op.weCallThem,
    carriesMechanics: op.carriesMechanics,
    cargoDoor: op.cargoDoor,
    phone: op.phone,
    phoneConfirmed: op.phoneConfirmed,
    workType: op.workType,
    notes: op.notes,
  }))
  const [saved, setSaved] = useState(false)
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => {
    setForm((f) => ({ ...f, [k]: v }))
    setSaved(false)
  }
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
    updateOperatorOwner(op.key, {
      status: form.status,
      weCallThem: form.weCallThem.trim(),
      carriesMechanics: form.carriesMechanics,
      cargoDoor: form.cargoDoor,
      phone: form.phone.trim(),
      phoneConfirmed: form.phoneConfirmed,
      workType: form.workType,
      notes: form.notes.trim(),
    })
    setSaved(true)
  }

  const history = listOperatorCalls(op.key).slice(0, 8)
  const price = getPriceHistory().get(op.key) ?? null
  const byClass = AIRCRAFT_CLASSES.map((cls) => ({
    cls,
    tails: op.aircraft.filter((a) => a.cls === cls),
  })).filter((g) => g.tails.length)

  return (
    <div className="opf-detail">
      <div style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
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
                  <div className="rows">
                    {g.tails.slice(0, 40).map((a, i) => (
                      <span key={a.tail} title={a.check || undefined}>
                        <span className={a.active ? 'opf-tail' : 'opf-tail is-off'}>{a.tail}</span>{' '}
                        {a.model}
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
      </div>

      <section>
        <h4>What OnFly knows · kept when the FAA list is refreshed</h4>
        <div className="opf-form">
          <label className="opf-field">
            <span>Status</span>
            <select className="opf-input" value={form.status} onChange={(e) => set('status', e.target.value as OperatorStatus)}>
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
            {!op.active ? ' · dropped from the latest FAA list' : ''}
          </p>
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
}: {
  operator: FinderOperator
  ranked?: RankedOperator | null
  rank?: number
  trip?: CardTrip
  defaultOpen?: boolean
  /** Lookup only: why this operator matched. */
  matched?: string
}) {
  const [open, setOpen] = useState(defaultOpen)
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

  const fitLine = ranked?.fitClass
    ? `${ranked.fitClass}${ranked.fitCount ? ` — ${fleetSummary(op, ranked.fitClass)}` : ''}`
    : classSummary(op) || 'No aircraft on file'

  return (
    <article
      className={['opf-glass opf-card', rank != null && rank <= 3 ? 'is-top' : '', cold ? 'is-cold' : ''].join(' ')}
      data-operator={op.key}
    >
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
          {callList?.pickupRank != null && <span className="opf-chip opf-chip--gold">#{callList.pickupRank} {callList.pickupList}</span>}
          {(op.hrs24 || callList?.phone24) && <span className="opf-chip">24 hr</span>}
        </div>
      </div>

      <div className="opf-facts">
        <div className="wide">
          <span className="k">Aircraft</span>
          <span className="v" style={{ display: 'flex', gap: 7, alignItems: 'baseline' }}>
            {ranked?.fitClass && <ClassSwatch cls={ranked.fitClass} />}
            <span>{fitLine}</span>
          </span>
        </div>
        <div>
          <span className="k">{ranked ? 'From pickup' : 'Base'}</span>
          <span className="v">
            {ranked ? <b className="opf-mono">{Math.round(ranked.nm)} NM</b> : null}
            {ranked ? ' · ' : ''}
            {op.base || 'Base not on file'}
          </span>
        </div>
        <div>
          <span className="k">Carries mechanics</span>
          <span className="v" style={op.carriesMechanics === 'No' ? { color: '#E07A6B' } : op.carriesMechanics === 'Yes' ? { color: 'var(--opf-green-text)' } : undefined}>
            {op.carriesMechanics}
            {op.cargoDoor !== 'Unknown' ? ` · cargo door ${op.cargoDoor.toLowerCase()}` : ''}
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
          {logged.result === 'wont_do' && op.status !== 'Declined' && (
            <button type="button" className="opf-link" onClick={() => updateOperatorOwner(op.key, { status: 'Declined' })}>
              Mark declined — take them off the list
            </button>
          )}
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
          {ranked?.reasons.length ? ranked.reasons.join(' · ') : classSummary(op)}
          {calls ? ` · ${calls.total} call${calls.total === 1 ? '' : 's'} logged` : ''}
        </span>
        <button type="button" className="opf-link" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? 'Hide details' : 'Details'}
        </button>
      </div>

      {open && <OperatorDetail key={`${op.key}:${op.status}:${op.workType}`} op={op} />}
    </article>
  )
}
