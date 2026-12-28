/**
 * Network → Who to call.
 *
 * Type the trip, get a ranked call list: ready-now aircraft first, then your
 * call list, then whoever's planes really sit closest. Tips ("what the old
 * hands know") and contract-run warnings ride on each card. A second tab looks
 * up any tail, operator, model or city; a third shows the aircraft on a map.
 *
 * Tracking shows where a plane has been, never that it is available.
 * Internal only — none of this is shown to clients or sent to operators, and
 * nothing here calls, texts or emails anyone.
 */

import { Suspense, lazy, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import '@/styles/operator-finder.css'
import { AirportSelect } from '@/components/AirportSelect'
import { TeamNotesChip, TeamNotesPanel } from '@/components/notes/TeamNotes'
import { VanOptions } from '@/components/ground/VanOptions'
import { SAMPLE_LABEL } from '@/domain/adsbFeedSample'
import { liveHintsForPickup } from '@/domain/liveFleet'
import { useLiveFleet } from '@/lib/liveFleetStore'
import { lookupAirport } from '@/domain/airports'
import { placeNm } from '@/domain/finderPlaces'
import { buildMapCompanies } from '@/domain/fleetMap'
import { groupTipsByOperator, TIP_RANGE_NM, viewTips } from '@/domain/operatorTips'
import { localInputToUtc } from '@/domain/timeFmt'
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
  updateOperatorOwner,
} from '@/lib/operatorFinderStore'
import { operatorMarksStatus } from '@/lib/operatorMarksStore'
import {
  getOurOperatorLinks,
  ourOperatorsLine,
  ourRecordMissingLine,
  ourOperatorsVersion,
  subscribeOurOperators,
} from '@/lib/ourOperatorsStore'
import { aliasesWithOurName, OUR_LIST_CHIP, ourOperatorsNear, searchOurOperators } from '@/domain/ourOperators'
import {
  finderIntelVersion,
  getLiveHints,
  setLiveHints,
  getPlaceLookup,
  getReadyNow,
  getRoutesByOperator,
  getTips,
  subscribeFinderIntel,
} from '@/lib/finderIntelStore'
import { AddTipBox, AirportLink, ReadyNowAdd, ReadyRow, TipRow, TrackingNote, useNowIso } from '@/pages/network/finder/FinderIntel'
import { ClassSwatch, OperatorCard } from '@/pages/network/finder/OperatorCard'
import { OurHitRow, OurOperatorRecord, OurOperatorsNear, type OurCardInfo } from '@/pages/network/finder/OurOperators'
import { baseState, formatDay, formatMoney, shortCode } from '@/pages/network/finder/finderUi'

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

type BigLiftHit = { title: string; subtitle: string; phone: string; href: string }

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
      {hit.kind === 'aircraft' ? <TeamNotesChip kind="aircraft" subjectKey={hit.tail} /> : <TeamNotesChip kind="operator" subjectKey={op.key} />}
      <span className={`opf-chip ${statusTier(op.status) === 1 ? 'opf-chip--gold' : statusTier(op.status) === 9 ? 'opf-chip--red' : ''}`}>
        {statusTier(op.status) === 3 ? 'New lead' : op.status}
      </span>
    </button>
  )
}

export function OperatorFinderPanel() {
  const [params, setParams] = useSearchParams()
  const version = useSyncExternalStore(subscribeOperatorFinder, operatorFinderVersion, operatorFinderVersion)
  const intelVersion = useSyncExternalStore(subscribeFinderIntel, finderIntelVersion, finderIntelVersion)
  const index = getFinderIndex()
  const now = useNowIso()
  const marksLine = operatorMarksStatus().line
  // OnFly's own operator list: read only for a signed-in dispatcher, empty otherwise.
  useSyncExternalStore(subscribeOurOperators, ourOperatorsVersion, ourOperatorsVersion)
  // The same object until our list or the directory changes, so it can key the work below.
  const ourLinks = getOurOperatorLinks(index)
  const ourLine = ourOperatorsLine()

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
  /** The operator on our list whose record is open in Look up. */
  const ourId = params.get('op') ?? ''

  const [shown, setShown] = useState(PAGE)
  const [openKey, setOpenKey] = useState<string | null>(null)
  /** The tail whose team notes are open in Look up. */
  const [noteTail, setNoteTail] = useState<string | null>(null)
  // On a phone the trip form folds to one line once a pickup is set, so the
  // call list starts at the top of the screen.
  const [editingTrip, setEditingTrip] = useState(false)
  const [tool, setTool] = useState<'tip' | 'ready' | null>(null)
  const [allNearTips, setAllNearTips] = useState(false)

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
  // The ready time is typed in the pickup airport's local time.
  const readyAt = useMemo(() => {
    const zone = from ? lookupAirport(from)?.tz : null
    if (!ready || !zone) return null
    try {
      return localInputToUtc(ready, zone)
    } catch {
      return null
    }
  }, [ready, from])
  const trip: FinderTrip = useMemo(
    () => ({ pickup, dropoff, people, weightLb, longestIn, readyAt }),
    [pickup, dropoff, people, weightLb, longestIn, readyAt],
  )
  const legNm = tripNm(trip)

  // Where the directory's aircraft were last seen, turned into one line per
  // operator ("N310KS landed at Addison about 1 h ago — 7 NM from your
  // pickup"). The list re-ranks itself when the hints change.
  const pickupLat = pickup?.lat ?? null
  const pickupLon = pickup?.lon ?? null
  const near = useMemo(
    () => (pickupLat != null && pickupLon != null ? { lat: pickupLat, lon: pickupLon } : null),
    [pickupLat, pickupLon],
  )
  const live = useLiveFleet({ near })
  const liveHints = useMemo(
    () => (pickup ? liveHintsForPickup(index, live.aircraft, pickup, Date.now()) : null),
    [pickup, index, live.aircraft],
  )
  useEffect(() => {
    setLiveHints(liveHints && liveHints.size ? liveHints : null)
    return () => setLiveHints(null)
  }, [liveHints])

  // Oversized-freight carriers answer the same search box. Their pack is
  // loaded only when someone types.
  const [bigLiftHits, setBigLiftHits] = useState<BigLiftHit[]>([])
  useEffect(() => {
    if (view !== 'lookup' || q.trim().length < 2) {
      setBigLiftHits([])
      return
    }
    let off = false
    void import('@/domain/bigLift').then((m) => {
      if (!off) setBigLiftHits(m.searchBigLift(q).slice(0, 4))
    })
    return () => {
      off = true
    }
  }, [view, q])

  const places = getPlaceLookup()
  // What people said and what tracking saw within 100 NM of the pickup.
  const nearTips = useMemo(
    () => {
      void intelVersion
      return pickup
        ? viewTips(getTips(), { lookup: places, now, trackingTo: index.tracking?.to, pickup, withinNm: TIP_RANGE_NM })
        : []
    },
    [pickup, places, now, index, intelVersion],
  )
  const readyNow = useMemo(
    () => {
      void intelVersion
      return getReadyNow(now).map((r) => ({
        ready: r,
        nm: pickup ? placeNm(places(r.airport), pickup.lat, pickup.lon) : null,
      }))
    },
    [now, pickup, places, intelVersion],
  )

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
          tips: groupTipsByOperator(nearTips),
          routes: getRoutesByOperator(),
          ready: readyNow.map((r) => r.ready),
          live: getLiveHints(),
          places,
          now,
        },
      ),
    // `version` changes when a call is logged or OnFly's fields are edited;
    // `intelVersion` when a tip, a ready-now line or a live sighting changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [index, trip, within, showHidden, classes, sort, version, intelVersion, nearTips, readyNow, places, now],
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

  // Our own operators that fit what was typed.
  const ourHits = useMemo(
    () => (view === 'lookup' && q.trim().length >= 2 ? searchOurOperators(ourLinks, q) : []),
    [view, q, ourLinks],
  )
  // The ones with no sure match on the FAA list come up as results of their own.
  const ourRows = useMemo(() => {
    if (view !== 'lookup') return []
    const inState = (code: string) => !st || places(code)?.state === st
    if (q.trim().length >= 2) {
      return ourHits.flatMap((h) => (h.match.kind !== 'matched' && inState(h.match.our.baseIcao) ? [h.match] : []))
    }
    return st ? ourLinks.apart.filter((m) => inState(m.our.baseIcao)) : []
  }, [view, q, st, ourHits, ourLinks, places])
  // Near the pickup, by distance from their base. Beside the ranked list, never in it.
  const ourNear = useMemo(() => ourOperatorsNear(ourLinks, pickup, within, places), [ourLinks, pickup, within, places])
  const ourCard = (key: string): OurCardInfo | null => {
    const matched = ourLinks.matchedByKey.get(key)
    const maybe = ourLinks.maybeByKey.get(key)
    return matched || maybe ? { matched: matched ?? [], maybe: maybe ?? [] } : null
  }
  /** A person says an operator on our list is this FAA-list operator: the name becomes one of its aliases. */
  function confirmSame(id: string, operatorKey: string) {
    const match = ourLinks.byId.get(id)
    const op = index.byKey.get(operatorKey)
    if (!match || !op) return
    updateOperatorOwner(operatorKey, { aliases: aliasesWithOurName(op, match.our) })
  }

  const hits: SearchHit[] = useMemo(() => {
    if (view !== 'lookup') return []
    const inState = (op: FinderOperator) => !st || baseState(op.base) === st
    if (q.trim().length >= 2) {
      const found = searchDirectory(index, q, 200)
      // A name our own list uses for an FAA-list operator finds that operator's card too.
      const have = new Set(found.map((h) => h.operator.key))
      let added = false
      for (const h of ourHits) {
        if (h.match.kind !== 'matched' || have.has(h.match.operatorKey)) continue
        const operator = index.byKey.get(h.match.operatorKey)
        if (!operator) continue
        have.add(operator.key)
        found.push({ kind: 'operator', score: h.score, operator, matched: `${OUR_LIST_CHIP} as ${h.match.our.name}` })
        added = true
      }
      // Only when one was added: otherwise the order is exactly what it was.
      if (added) found.sort((a, b) => b.score - a.score)
      return found.filter((h) => inState(h.operator)).slice(0, 60)
    }
    if (!st) return []
    return index.operators
      .filter((op) => op.active && inState(op))
      .sort((a, b) => Number(isKnownToOnFly(b)) - Number(isKnownToOnFly(a)) || a.displayName.localeCompare(b.displayName))
      .slice(0, 150)
      .map((operator): SearchHit => ({ kind: 'operator', score: 0, operator, matched: operator.base }))
  }, [view, q, st, index, ourHits])

  // The best match opens by itself, so "N784TW" or "Sonrise" lands on the operator.
  const firstKey = hits.length && (hits.length === 1 || hits[0]!.score >= 90) ? hits[0]!.operator.key : null
  const expandedKey = openKey ?? firstKey

  const closestKnown = result.ranked
    .filter((r) => statusTier(r.operator.status) <= 2 && !r.tooSmall)
    .reduce<(typeof result.ranked)[number] | null>((best, r) => (!best || r.nm < best.nm ? r : best), null)

  const cardTrip = { pickup: pickup?.code, dropoff: dropoff?.code, people }

  // Tips near the pickup that no card on the list carries — an operator left
  // off, or one that is not in the directory. Shown, never dropped.
  const offListTips = useMemo(() => nearTips.filter((t) => !t.tip.operatorKey || !rankedByKey.has(t.tip.operatorKey)), [nearTips, rankedByKey])
  // Ready-now: near the pickup first, then the rest.
  const readyNear = readyNow.filter((r) => r.nm != null && r.nm <= within).sort((a, b) => a.nm! - b.nm!)
  const readyElsewhere = readyNow.filter((r) => !(r.nm != null && r.nm <= within))
  // The map: one pin per company, with our own operators that are not on the FAA list.
  const mapCompanies = useMemo(
    () => {
      void version
      return view === 'map'
        ? buildMapCompanies(index, { showHidden, listPhones: getCallListInfo(null), apart: ourLinks.apart, places })
        : []
    },
    [view, index, showHidden, ourLinks, places, version],
  )
  // Lookup: tips about the operator that is open, wherever they are.
  const lookupTips = (key: string) => viewTips(getTips().filter((t) => t.operatorKey === key), { lookup: places, now, trackingTo: index.tracking?.to })
  const airportHit = view === 'lookup' && /^[A-Za-z0-9]{3,4}$/.test(q.trim()) ? places(q.trim().toUpperCase()) : null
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
    result.left.tooFar ? `${result.left.tooFar} with no plane sitting within ${within} NM` : '',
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
        {/* The map only needs the two airports. */}
        {view !== 'map' && (
          <>
            <label className="opf-field opf-wide">
              <span title="In the pickup airport's local time">Ready time</span>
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
          </>
        )}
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
                <AirportLink code={pickup.code} />
                {dropoff ? (
                  <>
                    {' → '}
                    <AirportLink code={dropoff.code} />
                  </>
                ) : null}
              </b>
              {legNm != null ? ` · ${Math.round(legNm)} NM` : ''} · {people === 0 ? 'cargo only' : `${people} ${people === 1 ? 'person' : 'people'}`}
              {weightLb ? ` + ${weightLb} lb` : ''}
              {readyAt ? ` · ready ${readyAt.slice(11, 16)}Z` : ''}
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
                  Within {n} NM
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
              {liveHints && liveHints.size > 0 && (
                <div className="opf-note" role="note" data-testid="finder-live-line">
                  {live.sample ? <b>{SAMPLE_LABEL} · </b> : null}
                  {liveHints.size} operator{liveHints.size === 1 ? '' : 's'} with an aircraft seen near {shortCode(pickup.code)}. Seen there, not a promise it is free.{' '}
                  <span className="opf-mute">{live.attribution}</span>
                </div>
              )}
              <VanOptions pickupCode={pickup.code} dropoffCode={dropoff?.code ?? null} nm={legNm} />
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
              {(readyNear.length > 0 || readyElsewhere.length > 0) && (
                <section className="opf-readystrip" aria-label="Ready now">
                  <div className="opf-kicker">
                    Ready now{readyNear.length ? ` · ${readyNear.length} within ${within} NM of ${shortCode(pickup.code)}` : ` · none within ${within} NM of ${shortCode(pickup.code)}`}
                  </div>
                  {readyNear.map((r) => (
                    <ReadyRow key={r.ready.id} ready={r.ready} now={now} nm={r.nm} onRemove />
                  ))}
                  {readyElsewhere.length > 0 && (
                    <details>
                      <summary className="opf-link">{readyElsewhere.length} ready farther away</summary>
                      {readyElsewhere.map((r) => (
                        <ReadyRow key={r.ready.id} ready={r.ready} now={now} nm={r.nm} onRemove />
                      ))}
                    </details>
                  )}
                </section>
              )}
              <div className="opf-tools">
                <span className="opf-sub">
                  {result.ranked.length} to call{classes.length ? ` · ${classes.map((c) => CLASS_SHORT[c]).join(', ')} only` : ''}
                </span>
                <span className="opf-toolbtns">
                  <button type="button" className={`opf-btn ${tool === 'tip' ? 'opf-btn--gold' : ''}`} aria-expanded={tool === 'tip'} onClick={() => setTool(tool === 'tip' ? null : 'tip')}>
                    Add a tip
                  </button>
                  <button type="button" className={`opf-btn ${tool === 'ready' ? 'opf-btn--gold' : ''}`} aria-expanded={tool === 'ready'} onClick={() => setTool(tool === 'ready' ? null : 'ready')}>
                    Add ready now
                  </button>
                </span>
              </div>
              {tool === 'tip' && <AddTipBox />}
              {tool === 'ready' && <ReadyNowAdd defaultAirport={shortCode(pickup.code)} />}
              <div className="opf-list">
                {result.ranked.slice(0, shown).map((r, i) => (
                  <OperatorCard
                    key={r.operator.key}
                    operator={r.operator}
                    ranked={r}
                    rank={i + 1}
                    trip={cardTrip}
                    now={now}
                    our={ourCard(r.operator.key)}
                    onConfirmOur={confirmSame}
                  />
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
              <OurOperatorsNear near={ourNear} index={index} pickupCode={shortCode(pickup.code)} within={within} />
              {offListTips.length > 0 && (
                <section className="opf-glass opf-box" aria-label="Other tips near the pickup">
                  <div className="opf-kicker">
                    Also near {shortCode(pickup.code)} · {offListTips.length} tip{offListTips.length === 1 ? '' : 's'} about operators not on this list
                  </div>
                  {(allNearTips ? offListTips : offListTips.slice(0, 3)).map((t) => (
                    <TipRow key={t.tip.id} view={t} now={now} showOperator />
                  ))}
                  {!allNearTips && offListTips.length > 3 && (
                    <button type="button" className="opf-link opf-more" onClick={() => setAllNearTips(true)}>
                      {offListTips.length - 3} more
                    </button>
                  )}
                  <TrackingNote />
                </section>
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
                setNoteTail(null)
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
                setNoteTail(null)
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
          {ourId && (
            <OurOperatorRecord
              match={ourLinks.byId.get(ourId) ?? null}
              missingLine={ourRecordMissingLine()}
              index={index}
              places={places}
              onConfirm={confirmSame}
              onOpenCard={(op) => {
                setNoteTail(null)
                setOpenKey(op.key)
                patch({ op: null, q: op.name, st: null })
              }}
              onClose={() => patch({ op: null })}
            />
          )}
          {q.trim().length < 2 && !st ? (
            <p className="opf-sub">Every tail on every certificate is here, including the DC-9s and 727s. Pick a state to browse.</p>
          ) : hits.length === 0 && !airportHit && bigLiftHits.length === 0 && ourRows.length === 0 ? (
            <p className="opf-sub">Nothing matches “{q}”{st ? ` in ${st}` : ''}.</p>
          ) : (
            <div className="opf-list">
              {airportHit && (
                <div className="opf-glass opf-hit" style={{ cursor: 'default' }}>
                  <span className="tail">
                    <AirportLink code={airportHit.code} />
                  </span>
                  <span className="body">
                    <span className="t">{airportHit.label}</span>
                    <span className="s" style={{ display: 'block' }}>Airport page — who sits there, routes through it, what is ready</span>
                  </span>
                  <AirportLink code={airportHit.code}>Open</AirportLink>
                </div>
              )}
              {bigLiftHits.map((b) => (
                <div key={b.href} className="opf-glass opf-hit" style={{ cursor: 'default' }} data-testid="finder-biglift-hit">
                  <span className="tail">Cargo only</span>
                  <span className="body">
                    <span className="t">{b.title}</span>
                    <span className="s" style={{ display: 'block' }}>{b.subtitle}</span>
                  </span>
                  {b.phone ? (
                    <a className="opf-mono" href={`tel:${b.phone.replace(/[^0-9+]/g, '')}`} style={{ whiteSpace: 'nowrap' }}>
                      {b.phone}
                    </a>
                  ) : null}
                  <Link to={b.href}>Open</Link>
                </div>
              ))}
              {ourRows.map((match) => (
                <OurHitRow key={match.our.id} match={match} index={index} places={places} onConfirm={confirmSame} />
              ))}
              {hits.map((hit, i) => {
                const key = hit.operator.key
                const open = expandedKey === key && hits.findIndex((h) => h.operator.key === key) === i
                // An aircraft row opens the notes on that tail, above its operator's card.
                const tailOpen = hit.kind === 'aircraft' && expandedKey === key && (noteTail ? noteTail === hit.tail : open)
                const toggle = () => {
                  if (hit.kind !== 'aircraft') {
                    setNoteTail(null)
                    setOpenKey(open ? '' : key)
                  } else if (tailOpen) {
                    setNoteTail(null)
                    setOpenKey('')
                  } else {
                    setNoteTail(hit.tail)
                    setOpenKey(key)
                  }
                }
                return (
                  // minmax(0, 1fr): the row, its notes and its card share one column that
                  // stays as wide as the list. Left to size itself, the column grew to the
                  // card's longest unbroken line and pushed all three past a phone's edge.
                  <div
                    key={`${hit.kind}:${hit.kind === 'aircraft' ? hit.tail : ''}:${key}`}
                    style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 8 }}
                  >
                    <HitRow hit={hit} open={open || tailOpen} onToggle={toggle} />
                    {tailOpen && hit.kind === 'aircraft' && (
                      <TeamNotesPanel kind="aircraft" subjectKey={hit.tail} about={hit.tail} title="Team notes on this aircraft" />
                    )}
                    {open && (
                      <OperatorCard
                        operator={hit.operator}
                        ranked={rankedByKey.get(key) ?? null}
                        trip={cardTrip}
                        matched={hit.kind === 'operator' ? hit.matched : undefined}
                        tips={rankedByKey.has(key) ? undefined : lookupTips(key)}
                        now={now}
                        our={ourCard(key)}
                        onConfirmOur={confirmSame}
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
            index={index}
            dots={getMapDots(showHidden)}
            companies={mapCompanies}
            showHidden={showHidden}
            pickup={pickup}
            dropoff={dropoff}
            onOpenTail={(tail) => {
              setOpenKey(null)
              setNoteTail(null)
              patch({ view: 'lookup', q: tail, st: null, op: null })
            }}
            onOpenCompany={(c) => {
              setOpenKey(c.ourId ? null : c.key)
              setNoteTail(null)
              patch({ view: 'lookup', q: c.name, st: null, op: c.ourId })
            }}
          />
        </Suspense>
      )}

      {marksLine && (
        <p className="opf-sub" role="note" data-testid="finder-share-line">
          Operator statuses, phones and notes. {marksLine}
        </p>
      )}
      {ourLine && (
        <p className="opf-sub" role="note" data-testid="finder-our-list-line">
          {ourLine}
        </p>
      )}
      <p className="opf-sub">
        A name here is a lead until its insurance and certificate are approved. Prices are OnFly's own history and are never shown to another operator. Nothing on this screen calls, texts or emails anyone.
      </p>
      <TrackingNote />
    </div>
  )
}
