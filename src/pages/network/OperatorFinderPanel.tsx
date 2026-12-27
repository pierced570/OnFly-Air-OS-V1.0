/**
 * Network → Who to call.
 *
 * Type the trip, get a ranked call list. A second tab looks up any tail,
 * operator, model or city; a third shows the same aircraft on a map.
 * Internal only — none of this is shown to clients or sent to operators.
 */

import { Suspense, lazy, useMemo, useState, useSyncExternalStore } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import '@/styles/operator-finder.css'
import { AirportSelect } from '@/components/AirportSelect'
import { lookupAirport } from '@/domain/airports'
import {
  CLASS_SHORT,
  FILTER_CLASSES,
  isKnownToOnFly,
  statusTier,
  type AircraftClass,
  type FinderOperator,
} from '@/domain/operatorDirectory'
import {
  rankCallList,
  searchDirectory,
  tripNm,
  type FinderPlace,
  type FinderSort,
  type FinderTrip,
  type SearchHit,
} from '@/domain/operatorFinder'
import {
  getCallListInfo,
  getLaneHistory,
  getCallSummaries,
  getFinderIndex,
  getMapDots,
  getPriceHistory,
  operatorFinderVersion,
  subscribeOperatorFinder,
} from '@/lib/operatorFinderStore'
import { ClassSwatch, OperatorCard } from '@/pages/network/finder/OperatorCard'
import { baseState, formatDay, formatMoney } from '@/pages/network/finder/finderUi'

const FinderMap = lazy(() => import('@/pages/network/finder/FinderMap'))

/** Where most trips start — one tap sets the pickup. */
const QUICK_PICKUPS = ['KCAK', 'KDAY', 'KGSP', 'KCVG', 'KCLT', 'KORF', 'KCKB', 'KDFW', 'KBFI']
const WITHIN_CHOICES = [100, 200, 400, 600, 1000]
const PAGE = 25

type View = 'calls' | 'lookup' | 'map'
const VIEWS: { id: View; label: string }[] = [
  { id: 'calls', label: 'Call list' },
  { id: 'lookup', label: 'Look up' },
  { id: 'map', label: 'Map' },
]

function placeOf(code: string): FinderPlace | null {
  const a = code ? lookupAirport(code) : null
  return a ? { code: a.icao, lat: a.lat, lon: a.lon } : null
}

function positive(raw: string | null): number | null {
  const n = Number(raw)
  return raw && Number.isFinite(n) && n > 0 ? n : null
}

function HitRow({ hit, open, onToggle }: { hit: SearchHit; open: boolean; onToggle: () => void }) {
  const op = hit.operator
  return (
    <button type="button" className="opf-glass opf-hit" onClick={onToggle} aria-expanded={open}>
      {hit.kind === 'aircraft' ? <span className="tail">{hit.tail}</span> : null}
      <span className="body">
        <span className="t" style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
          {hit.kind === 'aircraft' && <ClassSwatch cls={hit.cls} />}
          <span>{hit.kind === 'aircraft' ? `${hit.model || 'Unknown type'} · ${hit.cls}` : op.displayName}</span>
        </span>
        <span className="s" style={{ display: 'block' }}>
          {hit.kind === 'aircraft'
            ? `${op.displayName}${op.displayName !== op.name ? ` (${op.name})` : ''}${hit.check ? ` · ${hit.check}` : ''}`
            : `${op.displayName !== op.name ? `on ${op.name} · ` : ''}${hit.matched || op.base || 'Base not on file'}`}
        </span>
      </span>
      <span className={`opf-chip ${statusTier(op.status) === 1 ? 'opf-chip--gold' : statusTier(op.status) === 9 ? 'opf-chip--red' : ''}`}>
        {statusTier(op.status) === 3 ? 'New lead' : op.status}
      </span>
    </button>
  )
}

export function OperatorFinderPanel() {
  const [params, setParams] = useSearchParams()
  const version = useSyncExternalStore(subscribeOperatorFinder, operatorFinderVersion, operatorFinderVersion)
  const index = getFinderIndex()

  const from = (params.get('from') ?? '').toUpperCase()
  const to = (params.get('to') ?? '').toUpperCase()
  const paxRaw = params.get('pax')
  const people = paxRaw == null ? 2 : Math.max(0, Math.min(12, Math.round(Number(paxRaw)) || 0))
  const weightLb = positive(params.get('lb'))
  const longestIn = positive(params.get('len'))
  const ready = params.get('ready') ?? ''
  const viewRaw = params.get('view')
  const view: View = viewRaw === 'lookup' || viewRaw === 'map' ? viewRaw : 'calls'
  const within = positive(params.get('within')) ?? 400
  const sortRaw = params.get('sort')
  const sort: FinderSort = sortRaw === 'closest' || sortRaw === 'price' ? sortRaw : 'recommended'
  const showHidden = params.get('hidden') === '1'
  const clsKey = params.get('cls') ?? ''
  const q = params.get('q') ?? ''
  const st = params.get('st') ?? ''

  const [shown, setShown] = useState(PAGE)
  const [openKey, setOpenKey] = useState<string | null>(null)
  // On a phone the trip form folds to one line once a pickup is set, so the
  // call list starts at the top of the screen.
  const [editingTrip, setEditingTrip] = useState(false)

  function patch(next: Record<string, string | null>) {
    const p = new URLSearchParams(params)
    p.set('tab', 'finder')
    for (const [k, v] of Object.entries(next)) {
      if (v == null || v === '') p.delete(k)
      else p.set(k, v)
    }
    setParams(p, { replace: true })
  }

  const pickup = useMemo(() => placeOf(from), [from])
  const dropoff = useMemo(() => placeOf(to), [to])
  const classes = useMemo(
    () => clsKey.split(',').filter((c): c is AircraftClass => (FILTER_CLASSES as string[]).includes(c)),
    [clsKey],
  )
  const trip: FinderTrip = useMemo(
    () => ({ pickup, dropoff, people, weightLb, longestIn }),
    [pickup, dropoff, people, weightLb, longestIn],
  )
  const legNm = tripNm(trip)

  const result = useMemo(
    () =>
      rankCallList(
        index,
        trip,
        { maxNm: within, showHidden, classes, sort },
        {
          callLists: getCallListInfo(pickup?.code ?? null),
          calls: getCallSummaries(),
          prices: getPriceHistory(),
        },
      ),
    // `version` changes when a call is logged or OnFly's fields are edited.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [index, trip, within, showHidden, classes, sort, version],
  )
  const rankedByKey = useMemo(() => new Map(result.ranked.map((r) => [r.operator.key, r])), [result])

  const states = useMemo(() => {
    const s = new Set<string>()
    for (const op of index.operators) {
      const code = baseState(op.base)
      if (code) s.add(code)
    }
    return [...s].sort()
  }, [index])

  const hits: SearchHit[] = useMemo(() => {
    if (view !== 'lookup') return []
    const inState = (op: FinderOperator) => !st || baseState(op.base) === st
    if (q.trim().length >= 2) return searchDirectory(index, q, 200).filter((h) => inState(h.operator)).slice(0, 60)
    if (!st) return []
    return index.operators
      .filter((op) => op.active && inState(op))
      .sort((a, b) => Number(isKnownToOnFly(b)) - Number(isKnownToOnFly(a)) || a.displayName.localeCompare(b.displayName))
      .slice(0, 150)
      .map((operator): SearchHit => ({ kind: 'operator', score: 0, operator, matched: operator.base }))
  }, [view, q, st, index])

  // The best match opens by itself, so "N784TW" or "Sonrise" lands on the operator.
  const firstKey = hits.length && (hits.length === 1 || hits[0]!.score >= 90) ? hits[0]!.operator.key : null
  const expandedKey = openKey ?? firstKey

  const closestKnown = result.ranked
    .filter((r) => statusTier(r.operator.status) <= 2 && !r.tooSmall)
    .reduce<(typeof result.ranked)[number] | null>((best, r) => (!best || r.nm < best.nm ? r : best), null)

  const cardTrip = { pickup: pickup?.code, dropoff: dropoff?.code, people }
  // What this lane cost before — pickup → drop-off, or every trip out of the pickup.
  const lane = useMemo(
    () => {
      void version
      return getLaneHistory(pickup?.code ?? null, dropoff?.code ?? null) ?? (dropoff ? getLaneHistory(pickup?.code ?? null) : null)
    },
    [pickup, dropoff, version],
  )

  const leftOut = [
    result.left.declined ? `${result.left.declined} declined` : '',
    result.left.hidden ? `${result.left.hidden} hidden as likely VIP` : '',
    result.left.wontCarryPeople ? `${result.left.wontCarryPeople} will not carry people` : '',
    result.left.noFittingAircraft ? `${result.left.noFittingAircraft} with nothing that fits` : '',
    result.left.tooFar ? `${result.left.tooFar} based farther than ${within} NM` : '',
    result.left.noBaseOnFile ? `${result.left.noBaseOnFile} with no base on file` : '',
  ].filter(Boolean)

  return (
    <div className="opf">
      <div className="opf-title-block">
        <h2 style={{ margin: 0, font: '600 22px/1.2 var(--ofa-font)', letterSpacing: '-.01em' }}>Who to call</h2>
        <p className="opf-sub" style={{ marginTop: 4 }}>
          {index.operators.length.toLocaleString('en-US')} operators · {index.byTail.size.toLocaleString('en-US')} tails · internal only
        </p>
      </div>

      {/* ---- Trip ---- */}
      <section className={`opf-glass opf-trip ${pickup && !editingTrip ? 'is-folded' : ''}`} aria-label="Trip">
        <div className="opf-wide">
          <AirportSelect
            label="Pickup"
            value={from}
            onChange={(icao) => {
              setShown(PAGE)
              patch({ from: icao })
            }}
            placeholder="Airport, city or code"
            inputClassName="opf-input mt-1"
            allowUnknown
          />
        </div>
        <div className="opf-wide">
          <AirportSelect
            label="Drop-off"
            value={to}
            onChange={(icao) => patch({ to: icao })}
            placeholder="Airport, city or code"
            inputClassName="opf-input mt-1"
            optional
            allowUnknown
          />
        </div>
        <label className="opf-field opf-wide">
          <span>Ready time</span>
          <input className="opf-input" type="datetime-local" value={ready} onChange={(e) => patch({ ready: e.target.value })} />
        </label>
        <div className="opf-field">
          <span>People flying</span>
          <div className="opf-stepper">
            <button type="button" aria-label="One fewer person" onClick={() => patch({ pax: String(Math.max(0, people - 1)) })}>
              −
            </button>
            <output aria-live="polite">{people}</output>
            <button type="button" aria-label="One more person" onClick={() => patch({ pax: String(Math.min(12, people + 1)) })}>
              +
            </button>
          </div>
        </div>
        <label className="opf-field">
          <span>Weight lb</span>
          <input
            className="opf-input"
            inputMode="numeric"
            value={params.get('lb') ?? ''}
            onChange={(e) => patch({ lb: e.target.value.replace(/[^0-9.]/g, '') })}
            placeholder="150"
          />
        </label>
        <label className="opf-field">
          <span>Longest in</span>
          <input
            className="opf-input"
            inputMode="numeric"
            value={params.get('len') ?? ''}
            onChange={(e) => patch({ len: e.target.value.replace(/[^0-9.]/g, '') })}
            placeholder="40"
          />
        </label>
        <div className="opf-row opf-quick" aria-label="Usual pickups">
          <span className="opf-eyebrow" style={{ marginRight: 2 }}>
            Usual pickups
          </span>
          {QUICK_PICKUPS.map((code) => (
            <button
              key={code}
              type="button"
              className={from === code ? 'is-on' : ''}
              onClick={() => {
                setShown(PAGE)
                patch({ from: code })
              }}
            >
              {code.replace(/^K/, '')}
            </button>
          ))}
        </div>
        {pickup && (
          <div className="opf-row opf-tripline">
            <span>
              <b>
                {pickup.code.replace(/^K/, '')}
                {dropoff ? ` → ${dropoff.code.replace(/^K/, '')}` : ''}
              </b>
              {legNm != null ? ` · ${Math.round(legNm)} NM` : ''} · {people === 0 ? 'cargo only' : `${people} ${people === 1 ? 'person' : 'people'}`}
              {weightLb ? ` + ${weightLb} lb` : ''}
            </span>
            <span className="opf-row" style={{ gap: 14 }}>
              <Link
                className="opf-link"
                to={`/network?tab=couriers&at=${pickup.code}${weightLb ? `&lb=${weightLb}` : ''}`}
              >
                Ground at {pickup.code.replace(/^K/, '')}
              </Link>
              <button type="button" className="opf-link opf-tripedit" onClick={() => setEditingTrip((v) => !v)}>
                {editingTrip ? 'Done' : 'Edit trip'}
              </button>
            </span>
          </div>
        )}
      </section>

      {/* ---- View switch ---- */}
      <div className="opf-controls">
        <div className="opf-seg" role="tablist" aria-label="Finder views">
          {VIEWS.map((v) => (
            <button key={v.id} type="button" role="tab" aria-selected={view === v.id} className={view === v.id ? 'is-on' : ''} onClick={() => patch({ view: v.id === 'calls' ? null : v.id })}>
              {v.label}
            </button>
          ))}
        </div>
        <label className="opf-switch">
          <input type="checkbox" checked={showHidden} onChange={(e) => patch({ hidden: e.target.checked ? '1' : null })} />
          Show hidden{view === 'calls' && result.left.hidden ? ` (${result.left.hidden})` : ''}
        </label>
      </div>

      {/* ---- Call list ---- */}
      {view === 'calls' && (
        <>
          <div className="opf-controls is-scroll">
            <select className="opf-select" value={sort} onChange={(e) => patch({ sort: e.target.value === 'recommended' ? null : e.target.value })} aria-label="Sort">
              <option value="recommended">Recommended order</option>
              <option value="closest">Closest first</option>
              <option value="price">Lowest past price first</option>
            </select>
            <select className="opf-select" value={String(within)} onChange={(e) => patch({ within: e.target.value === '400' ? null : e.target.value })} aria-label="How far to look">
              {WITHIN_CHOICES.map((n) => (
                <option key={n} value={n}>
                  Based within {n} NM
                </option>
              ))}
              <option value="9999">Any distance</option>
            </select>
            {FILTER_CLASSES.map((cls) => {
              const on = classes.includes(cls)
              return (
                <button
                  key={cls}
                  type="button"
                  className={`opf-chipbtn ${on ? 'is-on' : ''}`}
                  aria-pressed={on}
                  onClick={() => patch({ cls: (on ? classes.filter((c) => c !== cls) : [...classes, cls]).join(',') || null })}
                >
                  <ClassSwatch cls={cls} />
                  {CLASS_SHORT[cls]}
                </button>
              )
            })}
          </div>

          {!pickup ? (
            <div className="opf-glass" style={{ padding: 22 }}>
              <div style={{ font: '600 16px/1.3 var(--ofa-font)' }}>Start with the pickup airport.</div>
              <p className="opf-sub" style={{ marginTop: 6 }}>
                The list ranks who to call: your call list for that airport first, then operators you have used, then the closest, then the cheapest aircraft that fits.
              </p>
            </div>
          ) : (
            <>
              {closestKnown && closestKnown.nm > 100 && (
                <div className="opf-note" role="note">
                  Thin coverage at {pickup.code.replace(/^K/, '')}: nobody you use is based within 100 NM. Closest is {closestKnown.operator.displayName} at {Math.round(closestKnown.nm)} NM.
                </div>
              )}
              {lane && pickup && (
                <div className="opf-lane" role="note" aria-label="This lane before">
                  <div className="opf-lane-head">
                    <span className="opf-kicker">
                      {lane.exact && dropoff
                        ? `${pickup.code.replace(/^K/, '')} → ${dropoff.code.replace(/^K/, '')} before`
                        : `Out of ${pickup.code.replace(/^K/, '')} before`}
                    </span>
                    <span>
                      {lane.trips} {lane.trips === 1 ? 'trip' : 'trips'} · paid{' '}
                      <b className="opf-mono">
                        {lane.low === lane.high
                          ? formatMoney(lane.low)
                          : `${formatMoney(lane.low)}–${formatMoney(lane.high)}`}
                      </b>
                      {lane.trips >= 3 ? <> · usually <b className="opf-mono">{formatMoney(lane.typical)}</b></> : null}
                    </span>
                  </div>
                  <div className="opf-lane-sub">
                    Last: {lane.last.name} · {formatMoney(lane.last.amount)} · {formatDay(lane.last.date)}
                    {lane.last.aircraftType ? ` · ${lane.last.aircraftType}` : ''}
                    {lane.operators.length > 1
                      ? ` — also ${lane.operators
                          .filter((o) => o.name !== lane.last.name)
                          .slice(0, 3)
                          .map((o) => `${o.name} (${o.trips}× ~${formatMoney(o.typical)})`)
                          .join(', ')}`
                      : ''}
                  </div>
                </div>
              )}
              <div className="opf-sub">
                {result.ranked.length} to call{classes.length ? ` · ${classes.map((c) => CLASS_SHORT[c]).join(', ')} only` : ''}
              </div>
              <div className="opf-list">
                {result.ranked.slice(0, shown).map((r, i) => (
                  <OperatorCard key={r.operator.key} operator={r.operator} ranked={r} rank={i + 1} trip={cardTrip} />
                ))}
              </div>
              {result.ranked.length > shown && (
                <button type="button" className="opf-btn" onClick={() => setShown((n) => n + PAGE)} style={{ alignSelf: 'flex-start' }}>
                  Show {Math.min(PAGE, result.ranked.length - shown)} more
                </button>
              )}
              {result.ranked.length === 0 && (
                <div className="opf-glass" style={{ padding: 22 }}>
                  <div style={{ font: '600 16px/1.3 var(--ofa-font)' }}>Nobody fits yet.</div>
                  <p className="opf-sub" style={{ marginTop: 6 }}>Widen the distance, clear the class filter, or turn on Show hidden.</p>
                </div>
              )}
              {leftOut.length > 0 && <p className="opf-sub">Left off this list: {leftOut.join(' · ')}. Declined operators still come up in Look up.</p>}
            </>
          )}
        </>
      )}

      {/* ---- Look up ---- */}
      {view === 'lookup' && (
        <>
          <div className="opf-search">
            <input
              className="opf-input"
              autoFocus
              value={q}
              onChange={(e) => {
                setOpenKey(null)
                patch({ q: e.target.value })
              }}
              placeholder="Tail, operator, model or city — N784TW, Sonrise, King Air 200, Akron"
              aria-label="Look up a tail, operator, model or city"
            />
            <select
              className="opf-select"
              style={{ height: 52 }}
              value={st}
              onChange={(e) => {
                setOpenKey(null)
                patch({ st: e.target.value || null })
              }}
              aria-label="State"
            >
              <option value="">Any state</option>
              {states.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </div>
          {q.trim().length < 2 && !st ? (
            <p className="opf-sub">Every tail on every certificate is here, including the DC-9s and 727s. Pick a state to browse.</p>
          ) : hits.length === 0 ? (
            <p className="opf-sub">Nothing matches “{q}”{st ? ` in ${st}` : ''}.</p>
          ) : (
            <div className="opf-list">
              {hits.map((hit, i) => {
                const key = hit.operator.key
                const open = expandedKey === key && hits.findIndex((h) => h.operator.key === key) === i
                return (
                  <div key={`${hit.kind}:${hit.kind === 'aircraft' ? hit.tail : ''}:${key}`} style={{ display: 'grid', gap: 8 }}>
                    <HitRow hit={hit} open={open} onToggle={() => setOpenKey(open ? '' : key)} />
                    {open && (
                      <OperatorCard
                        operator={hit.operator}
                        ranked={rankedByKey.get(key) ?? null}
                        trip={cardTrip}
                        matched={hit.kind === 'operator' ? hit.matched : undefined}
                        defaultOpen
                      />
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      {/* ---- Map ---- */}
      {view === 'map' && (
        <Suspense fallback={<p className="opf-sub">Loading the map…</p>}>
          <FinderMap
            dots={getMapDots(showHidden)}
            pickup={pickup}
            dropoff={dropoff}
            onOpenTail={(tail) => {
              setOpenKey(null)
              patch({ view: 'lookup', q: tail, st: null })
            }}
          />
        </Suspense>
      )}

      <p className="opf-sub">
        A name here is a lead until its insurance and certificate are approved. Prices are OnFly's own history and are never shown to another operator. Nothing on this screen calls, texts or emails anyone.
      </p>
    </div>
  )
}
