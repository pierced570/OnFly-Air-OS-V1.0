/**
 * Shared pieces for the finder and the airport page: airport links, the
 * 30-day activity meter, tip rows, "Add a tip", and the ready-now list.
 *
 * Internal only. Nothing here calls, texts or emails anyone, and nothing here
 * reads a mailbox — an availability email is pasted in by hand.
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { Place } from '@/domain/finderPlaces'
import {
  TRACKING_CAVEAT,
  TRACKING_CREDIT,
  type ActivityLevel,
  type FinderOperator,
} from '@/domain/operatorDirectory'
import { searchDirectory } from '@/domain/operatorFinder'
import { parseTipLine, tipFromDraft, tipOriginLabel, type TipDraft, type TipView } from '@/domain/operatorTips'
import {
  formatSaidAt,
  parseAvailabilityEmail,
  readReadyTime,
  readyFromDrafts,
  readyLine,
  type ReadyAircraft,
  type ReadyDraft,
} from '@/domain/readyNow'
import {
  addReady,
  addTip,
  confirmTip,
  currentStaffName,
  getPlaceLookup,
  placeSearch,
  removeReady,
  zoneOfPlace,
} from '@/lib/finderIntelStore'
import { getFinderIndex } from '@/lib/operatorFinderStore'
import { ACTIVITY_BARS, TIP_TONE, airportHref, formatHours, shortCode } from '@/pages/network/finder/finderUi'

/** The time now as an ISO string, refreshed every minute. */
export function useNowIso(everyMs = 60_000): string {
  const [now, setNow] = useState(() => new Date().toISOString())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date().toISOString()), everyMs)
    return () => clearInterval(id)
  }, [everyMs])
  return now
}

/** An airport code that opens the airport page. */
export function AirportLink({ code, children }: { code: string; children?: ReactNode }) {
  const short = shortCode(code.trim().toUpperCase())
  if (!short) return null
  return (
    <Link className="opf-apt" to={airportHref(short)} title={`Open the ${short} airport page`}>
      {children ?? short}
    </Link>
  )
}

/** Three bars: how much an operator or a tail flew in the tracked 30 days. */
export function ActivityMeter({
  level,
  hours,
  seen,
  of,
}: {
  level: ActivityLevel
  hours?: number | null
  /** Tails seen in the 30 days. */
  seen?: number | null
  /** Tails on the certificate. */
  of?: number
}) {
  const lit = ACTIVITY_BARS[level]
  return (
    <span className="opf-act" data-level={lit}>
      <span className="bars" aria-hidden="true">
        {[1, 2, 3].map((n) => (
          <i key={n} className={n <= lit ? 'on' : ''} style={{ height: 4 + n * 3 }} />
        ))}
      </span>
      <span>
        <b>{level}</b>
        {level === 'Not seen' ? (
          <span className="opf-mute"> — not seen does not mean parked</span>
        ) : (
          <span className="opf-mute">
            {hours != null ? ` · ${formatHours(hours)}` : ''}
            {seen != null ? ` · ${seen}${of ? ` of ${of}` : ''} ${seen === 1 && !of ? 'plane' : 'planes'} seen` : ''}
            {/* The label goes by hours per plane seen, so say that for a big fleet. */}
            {hours != null && seen != null && seen > 1 ? ` · about ${formatHours(hours / seen)} each` : ''}
          </span>
        )}
      </span>
    </span>
  )
}

/** The caveat every tracking fact carries, with the data credit in small type. */
export function TrackingNote() {
  return (
    <p className="opf-caveat">
      {TRACKING_CAVEAT} <span className="credit">{TRACKING_CREDIT}</span>
    </p>
  )
}

/** One tip: where it came from, what it says, and one tap to say it still holds. */
export function TipRow({
  view,
  showOperator = false,
  showAirport = true,
  now,
}: {
  view: TipView
  showOperator?: boolean
  showAirport?: boolean
  now: string
}) {
  const { tip } = view
  const confirmedToday = tip.lastConfirmed === now.slice(0, 10)
  const code = view.place?.code ?? tip.airport
  return (
    <div className={`opf-tip ${view.old ? 'is-old' : ''}`} data-tip={tip.id}>
      <div className="opf-tip-body">
        <div className="opf-tip-tags">
          <span className={`opf-chip opf-chip--${TIP_TONE[tip.confidence]}`}>{tipOriginLabel(tip)}</span>
          {view.alsoTracked && <span className="opf-chip">+ tracked</span>}
          {view.old && (
            <span className="opf-chip opf-chip--attn" title="Nothing has backed this up for more than 60 days">
              Old{view.ageDays != null ? ` · ${view.ageDays} days` : ''}
            </span>
          )}
          {showAirport && code && <AirportLink code={code} />}
          {view.nm != null && <span className="opf-mono opf-mute">{Math.round(view.nm)} NM</span>}
        </div>
        <div className="opf-tip-text">
          {showOperator && !tip.text.startsWith(tip.operatorName) ? <b>{tip.operatorName}: </b> : null}
          {tip.text}
        </div>
        <div className="opf-tip-meta">
          {tip.confidence === 'Tracked'
            ? [
                tip.tails.length ? `${tip.tails.slice(0, 4).join(', ')}${tip.tails.length > 4 ? ` +${tip.tails.length - 4}` : ''}` : '',
                tip.planeDays != null ? `${tip.planeDays} plane-days in 30` : '',
              ]
                .filter(Boolean)
                .join(' · ')
            : [
                tip.saidBy ? `said by ${tip.saidBy}` : '',
                tip.source,
                view.alsoTracked?.planeDays != null ? `tracking agrees: ${view.alsoTracked.planeDays} plane-days` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
          {tip.lastConfirmed ? ` · confirmed ${tip.lastConfirmed}` : ''}
          {!tip.operatorKey && tip.phone ? ` · ${tip.phone}` : ''}
        </div>
      </div>
      <button
        type="button"
        className="opf-btn opf-still"
        disabled={confirmedToday}
        onClick={() => confirmTip(tip.id)}
        aria-label={`Still true: ${tip.text}`}
      >
        {confirmedToday ? 'Confirmed today' : 'Still true'}
      </button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Add a tip
// ---------------------------------------------------------------------------

function OperatorPick({ onPick }: { onPick: (op: FinderOperator) => void }) {
  const [q, setQ] = useState('')
  const index = getFinderIndex()
  const found = useMemo(() => {
    if (q.trim().length < 2) return []
    const seen = new Set<string>()
    const out: FinderOperator[] = []
    for (const h of searchDirectory(index, q, 30)) {
      if (seen.has(h.operator.key)) continue
      seen.add(h.operator.key)
      out.push(h.operator)
      if (out.length >= 5) break
    }
    return out
  }, [q, index])
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <input className="opf-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Operator name or a tail" aria-label="Find the operator" />
      {found.length > 0 && (
        <div className="opf-picks">
          {found.map((op) => (
            <button key={op.key} type="button" className="opf-chipbtn" onClick={() => onPick(op)}>
              {op.displayName}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * One plain line in ("GTA sometimes has a Bonanza in DC"); the app says what
 * it understood and asks before saving.
 */
export function AddTipBox({ onDone, hint }: { onDone?: () => void; hint?: string }) {
  const [line, setLine] = useState('')
  const [draft, setDraft] = useState<TipDraft | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const lookup = getPlaceLookup()

  function check() {
    const text = line.trim()
    if (!text) return
    setSaved(null)
    setDraft(parseTipLine(text, { index: getFinderIndex(), lookup, search: placeSearch }))
  }

  function setOperator(op: FinderOperator) {
    setDraft((d) =>
      d
        ? {
            ...d,
            operator: op,
            operatorChoices: [d.operator, ...d.operatorChoices].filter((o): o is FinderOperator => !!o && o.key !== op.key),
            missing: d.missing.filter((m) => m !== 'operator'),
          }
        : d,
    )
  }
  function setAirport(place: Place) {
    setDraft((d) =>
      d
        ? {
            ...d,
            airport: place,
            airportChoices: [d.airport, ...d.airportChoices].filter((p): p is Place => !!p && p.code !== place.code),
            missing: d.missing.filter((m) => m !== 'airport'),
          }
        : d,
    )
  }

  function save() {
    if (!draft) return
    const tip = tipFromDraft(draft, { at: new Date().toISOString(), saidBy: currentStaffName() })
    if (!tip) return
    addTip(tip)
    setSaved(`Saved: ${tip.operatorName} at ${tip.airport}. It shows as "told once" until someone confirms it.`)
    setDraft(null)
    setLine('')
    onDone?.()
  }

  return (
    <section className="opf-glass opf-box" aria-label="Add a tip">
      <div className="opf-kicker">Add a tip — what the old hands know</div>
      {!draft ? (
        <form
          className="opf-boxrow"
          onSubmit={(e) => {
            e.preventDefault()
            check()
          }}
        >
          <input
            className="opf-input"
            value={line}
            onChange={(e) => setLine(e.target.value)}
            placeholder={hint ?? 'GTA sometimes has a Bonanza in DC'}
            aria-label="The tip, in one plain line"
          />
          <button type="submit" className="opf-btn opf-btn--gold" disabled={!line.trim()}>
            Check it
          </button>
        </form>
      ) : (
        <div className="opf-review" role="group" aria-label="What I understood">
          <div className="opf-tip-text">“{draft.text}”</div>
          <dl className="opf-understood">
            <div>
              <dt>Operator</dt>
              <dd>
                {draft.operator ? (
                  <>
                    <b>{draft.operator.displayName}</b>
                    {draft.operator.displayName !== draft.operator.name ? <span className="opf-mute"> ({draft.operator.name})</span> : null}
                  </>
                ) : (
                  <span className="opf-attn">I could not tell which operator.</span>
                )}
                {draft.operatorChoices.length > 0 && (
                  <div className="opf-picks">
                    <span className="opf-mute">or</span>
                    {draft.operatorChoices.slice(0, 4).map((op) => (
                      <button key={op.key} type="button" className="opf-chipbtn" onClick={() => setOperator(op)}>
                        {op.displayName}
                      </button>
                    ))}
                  </div>
                )}
                {!draft.operator && <OperatorPick onPick={setOperator} />}
              </dd>
            </div>
            <div>
              <dt>Airport</dt>
              <dd>
                {draft.airport ? <b>{draft.airport.label}</b> : <span className="opf-attn">I could not tell which airport.</span>}
                {draft.airportChoices.length > 0 && (
                  <div className="opf-picks">
                    <span className="opf-mute">or</span>
                    {draft.airportChoices.slice(0, 5).map((p) => (
                      <button key={p.code} type="button" className="opf-chipbtn" onClick={() => setAirport(p)}>
                        {p.label}
                      </button>
                    ))}
                  </div>
                )}
                {!draft.airport && (
                  <input
                    className="opf-input opf-mono"
                    placeholder="Airport code — IAD"
                    aria-label="Airport code"
                    onChange={(e) => {
                      const p = lookup(e.target.value.trim().toUpperCase())
                      if (p) setAirport(p)
                    }}
                  />
                )}
              </dd>
            </div>
            <div>
              <dt>Aircraft</dt>
              <dd>
                {draft.aircraft || <span className="opf-mute">not said</span>}
                {draft.cls ? <span className="opf-mute"> · {draft.cls}</span> : null}
                <span className="opf-mute"> · {draft.howOften.toLowerCase()}</span>
              </dd>
            </div>
          </dl>
          <div className="opf-boxrow">
            <span className="opf-ask">Did I get that right?</span>
            <button type="button" className="opf-btn opf-btn--gold" onClick={save} disabled={draft.missing.length > 0}>
              Yes, save it
            </button>
            <button type="button" className="opf-btn" onClick={() => setDraft(null)}>
              No, change it
            </button>
          </div>
        </div>
      )}
      {saved && (
        <div className="opf-logged" role="status">
          {saved}
        </div>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Ready now
// ---------------------------------------------------------------------------

/** One ready-now aircraft, as a compact line. */
export function ReadyRow({ ready, now, nm, onRemove }: { ready: ReadyAircraft; now: string; nm?: number | null; onRemove?: boolean }) {
  return (
    <div className="opf-readyrow" data-ready={ready.id}>
      <AirportLink code={ready.airport} />
      <span className="body">
        <b>{ready.aircraft || 'Aircraft not said'}</b>
        {ready.tail ? <span className="opf-tail"> {ready.tail}</span> : null}
        <span className="opf-mute">
          {' '}
          · {ready.operatorName || 'operator not said'}
          {ready.maxWeightLb != null ? ` · ${ready.maxWeightLb.toLocaleString('en-US')} lb max` : ''}
          {ready.door ? ` · door ${ready.door}` : ''}
          {nm != null ? ` · ${Math.round(nm)} NM` : ''}
        </span>
        <span className="when">{readyLine(ready, now)}</span>
      </span>
      {onRemove && (
        <button type="button" className="opf-btn opf-x" onClick={() => removeReady(ready.id)} aria-label={`Take ${ready.aircraft} at ${ready.airport} off the ready list`}>
          Remove
        </button>
      )}
    </div>
  )
}

type Review = {
  operator: FinderOperator | null
  operatorName: string
  saidAt: string
  /** True when the time came out of the email. */
  saidFromEmail: boolean
  rows: ReadyDraft[]
  unread: string[]
  source: ReadyAircraft['source']
}

const EMPTY_HAND = { operator: '', airport: '', aircraft: '', ready: 'now', weight: '', door: '' }

/**
 * Add ready-now aircraft: by hand, or by pasting an availability email. Either
 * way the app shows what it understood before anything is saved. Nothing is
 * read from a mailbox and nothing is ever sent.
 */
export function ReadyNowAdd({ defaultAirport, onDone }: { defaultAirport?: string; onDone?: () => void }) {
  const [mode, setMode] = useState<'hand' | 'paste'>('hand')
  const [hand, setHand] = useState({ ...EMPTY_HAND, airport: defaultAirport ?? '' })
  const [pasted, setPasted] = useState('')
  const [review, setReview] = useState<Review | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const lookup = getPlaceLookup()
  const index = getFinderIndex()

  function reviewHand() {
    const now = new Date().toISOString()
    const airport = lookup(hand.airport.trim().toUpperCase())
    const op = hand.operator.trim().length >= 2 ? (searchDirectory(index, hand.operator.trim(), 10).find((h) => h.kind === 'operator')?.operator ?? searchDirectory(index, hand.operator.trim(), 1)[0]?.operator ?? null) : null
    const time = readReadyTime(hand.ready, { saidAt: now, zone: airport ? zoneOfPlace(airport) : null })
    const weight = Number(hand.weight.replace(/[^0-9.]/g, ''))
    const tail = hand.aircraft.match(/\bN\d{1,5}[A-Z]{0,2}\b/i)?.[0]?.toUpperCase() ?? ''
    setSaved(null)
    setReview({
      operator: op,
      operatorName: hand.operator.trim(),
      saidAt: now,
      saidFromEmail: false,
      unread: [],
      source: 'typed',
      rows: [
        {
          airport,
          airportText: hand.airport.trim(),
          aircraft: hand.aircraft.replace(/\bN\d{1,5}[A-Z]{0,2}\b/i, '').replace(/\s+/g, ' ').trim(),
          tail,
          readyText: time.readyText || 'now',
          readyAt: time.readyAt,
          maxWeightLb: hand.weight.trim() && Number.isFinite(weight) && weight > 0 ? weight : null,
          door: hand.door.trim(),
          raw: '',
        },
      ],
    })
  }

  function reviewPaste() {
    const now = new Date().toISOString()
    const p = parseAvailabilityEmail(pasted, { index, lookup, now, zoneOf: zoneOfPlace })
    setSaved(null)
    setReview({
      operator: p.operator,
      operatorName: p.operatorText,
      saidAt: p.sentAt ?? now,
      saidFromEmail: !!p.sentAt,
      rows: p.rows,
      unread: p.unread,
      source: 'email',
    })
  }

  function save() {
    if (!review) return
    const list = readyFromDrafts(review.rows, {
      operator: review.operator,
      operatorName: review.operatorName,
      saidAt: review.saidAt,
      source: review.source,
    })
    if (!list.length) return
    addReady(list)
    setSaved(`Saved ${list.length} ready-now aircraft. ${list.length === 1 ? 'It drops' : 'They drop'} off the list 24 hours after ${formatSaidAt(review.saidAt)}.`)
    setReview(null)
    setPasted('')
    setHand({ ...EMPTY_HAND, airport: defaultAirport ?? '' })
    onDone?.()
  }

  const savable = review ? review.rows.filter((r) => r.airport).length : 0

  return (
    <section className="opf-glass opf-box" aria-label="Add ready-now aircraft">
      <div className="opf-boxrow" style={{ justifyContent: 'space-between' }}>
        <div className="opf-kicker">Ready now — what an operator says is ready</div>
        {!review && (
          <div className="opf-seg" role="tablist" aria-label="How to add">
            <button type="button" role="tab" aria-selected={mode === 'hand'} className={mode === 'hand' ? 'is-on' : ''} onClick={() => setMode('hand')}>
              By hand
            </button>
            <button type="button" role="tab" aria-selected={mode === 'paste'} className={mode === 'paste' ? 'is-on' : ''} onClick={() => setMode('paste')}>
              Paste an email
            </button>
          </div>
        )}
      </div>

      {review ? (
        <div className="opf-review" role="group" aria-label="What I understood">
          <dl className="opf-understood">
            <div>
              <dt>Operator</dt>
              <dd>
                {review.operator ? (
                  <>
                    <b>{review.operator.displayName}</b>
                    {review.operator.displayName !== review.operator.name ? <span className="opf-mute"> ({review.operator.name})</span> : null}
                  </>
                ) : (
                  <>
                    <span className="opf-attn">{review.operatorName ? `“${review.operatorName}” is not in the directory.` : 'I could not tell which operator.'}</span>{' '}
                    <span className="opf-mute">Pick one, or save without — it will show on the ready list only.</span>
                    <OperatorPick onPick={(op) => setReview((r) => (r ? { ...r, operator: op } : r))} />
                  </>
                )}
              </dd>
            </div>
            <div>
              <dt>Said at</dt>
              <dd>
                <b className="opf-mono">{formatSaidAt(review.saidAt)}</b>
                <span className="opf-mute"> · {review.saidFromEmail ? 'from the date on the email' : review.source === 'email' ? 'no date found in the email — using now' : 'now'} · off the list 24 hours later</span>
              </dd>
            </div>
          </dl>
          {review.rows.length === 0 ? (
            <p className="opf-attn">I did not find any aircraft in that. One aircraft per line works best: airport, airplane, ready time, max weight, door size.</p>
          ) : (
            <div className="opf-understood-rows">
              {review.rows.map((r, i) => (
                <div key={i} className={`opf-readyrow ${r.airport ? '' : 'is-bad'}`}>
                  {r.airport ? (
                    <span className="opf-apt is-static">{r.airport.code}</span>
                  ) : (
                    <input
                      className="opf-input opf-mono"
                      style={{ width: 92 }}
                      placeholder={r.airportText || 'Airport'}
                      aria-label="Airport code for this aircraft"
                      onChange={(e) => {
                        const p = lookup(e.target.value.trim().toUpperCase())
                        if (p) setReview((rv) => (rv ? { ...rv, rows: rv.rows.map((x, j) => (j === i ? { ...x, airport: p } : x)) } : rv))
                      }}
                    />
                  )}
                  <span className="body">
                    <b>{r.aircraft || 'Aircraft not said'}</b>
                    {r.tail ? <span className="opf-tail"> {r.tail}</span> : null}
                    <span className="opf-mute">
                      {r.airport ? ` · ${r.airport.name}${r.airport.state ? `, ${r.airport.state}` : ''}` : ' · airport not understood — type the code or it will not be saved'}
                      {' · ready '}
                      {r.readyText || 'now'}
                      {r.readyAt ? ` (${formatSaidAt(r.readyAt)})` : ''}
                      {r.maxWeightLb != null ? ` · ${r.maxWeightLb.toLocaleString('en-US')} lb max` : ' · weight not said'}
                      {r.door ? ` · door ${r.door}` : ' · door not said'}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="opf-btn opf-x"
                    aria-label={`Leave out ${r.aircraft || 'this aircraft'}`}
                    onClick={() => setReview((rv) => (rv ? { ...rv, rows: rv.rows.filter((_, j) => j !== i) } : rv))}
                  >
                    Leave out
                  </button>
                </div>
              ))}
            </div>
          )}
          {review.unread.length > 0 && (
            <p className="opf-sub">
              Not understood, left out: {review.unread.slice(0, 4).map((u) => `“${u.length > 70 ? `${u.slice(0, 70)}…` : u}”`).join(' · ')}
              {review.unread.length > 4 ? ` · +${review.unread.length - 4} more` : ''}
            </p>
          )}
          <div className="opf-boxrow">
            <span className="opf-ask">Did I get that right?</span>
            <button type="button" className="opf-btn opf-btn--gold" onClick={save} disabled={!savable}>
              Yes, save {savable || ''} {savable === 1 ? 'aircraft' : savable ? 'aircraft' : ''}
            </button>
            <button type="button" className="opf-btn" onClick={() => setReview(null)}>
              No, change it
            </button>
          </div>
        </div>
      ) : mode === 'hand' ? (
        <form
          className="opf-handform"
          onSubmit={(e) => {
            e.preventDefault()
            reviewHand()
          }}
        >
          <label className="opf-field">
            <span>Operator</span>
            <input className="opf-input" value={hand.operator} onChange={(e) => setHand({ ...hand, operator: e.target.value })} placeholder="GTA" />
          </label>
          <label className="opf-field">
            <span>Airport</span>
            <input className="opf-input opf-mono" value={hand.airport} onChange={(e) => setHand({ ...hand, airport: e.target.value.toUpperCase() })} placeholder="IAD" />
          </label>
          <label className="opf-field">
            <span>Airplane</span>
            <input className="opf-input" value={hand.aircraft} onChange={(e) => setHand({ ...hand, aircraft: e.target.value })} placeholder="Bonanza A36 N1194A" />
          </label>
          <label className="opf-field">
            <span>Ready time</span>
            <input className="opf-input" value={hand.ready} onChange={(e) => setHand({ ...hand, ready: e.target.value })} placeholder="now, 0600L, 14:00Z" />
          </label>
          <label className="opf-field">
            <span>Max weight lb</span>
            <input className="opf-input" inputMode="numeric" value={hand.weight} onChange={(e) => setHand({ ...hand, weight: e.target.value })} placeholder="600" />
          </label>
          <label className="opf-field">
            <span>Door size</span>
            <input className="opf-input" value={hand.door} onChange={(e) => setHand({ ...hand, door: e.target.value })} placeholder="44 x 36 in" />
          </label>
          <button type="submit" className="opf-btn opf-btn--gold" disabled={!hand.airport.trim() || !(hand.aircraft.trim() || hand.operator.trim())}>
            Check it
          </button>
        </form>
      ) : (
        <form
          style={{ display: 'grid', gap: 8 }}
          onSubmit={(e) => {
            e.preventDefault()
            reviewPaste()
          }}
        >
          <textarea
            className="opf-input"
            style={{ minHeight: 132 }}
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            placeholder={'Paste the availability email here.\nIAD - Bonanza A36 N1194A - ready 0600L - max 600 lbs - door 44 x 36 in'}
            aria-label="Availability email"
          />
          <div className="opf-boxrow">
            <button type="submit" className="opf-btn opf-btn--gold" disabled={!pasted.trim()}>
              Read it
            </button>
            <span className="opf-sub">Pasted text only. This app does not open a mailbox and never sends or replies to anything.</span>
          </div>
        </form>
      )}
      {saved && (
        <div className="opf-logged" role="status">
          {saved}
        </div>
      )}
    </section>
  )
}
