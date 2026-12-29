/**
 * Network → Map. Type two places and see the line, the miles and who is around
 * it: operators and their aircraft (Air) or vans and trucks (Trucks).
 *
 * The trip lives in the address, so a link or the Back button brings it back.
 * Internal only, and nothing here calls or texts anyone by itself.
 */

import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import '@/styles/trip-map.css'
import { SAMPLE_LABEL } from '@/domain/adsbFeedSample'
import { NOT_A_PROMISE } from '@/domain/liveFleet'
import { finderHref } from '@/domain/networkHub'
import {
  DEFAULT_RADIUS_MI,
  milesText,
  RADIUS_CHOICES,
  roughTimes,
  spotRow,
  straightMiles,
  tripPointFromCode,
  usableSide,
  whoIsNear,
  type MapMode,
  type TripSide,
} from '@/domain/tripMap'
import { getAppearance, subscribeAppearance } from '@/lib/appearanceStore'
import { NearList } from './tripmap/NearList'
import { PlaceBox } from './tripmap/PlaceBox'
import type { SpotFeed } from './tripmap/spotFeed'
import type { Covered } from './tripmap/TripMap'

const TripMap = lazy(() => import('./tripmap/TripMap'))
// The operator directory and the carrier file load only for the mode that is on.
const AirSpots = lazy(() => import('./tripmap/AirSpots'))
const TruckSpots = lazy(() => import('./tripmap/TruckSpots'))

const MODES: { id: MapMode; label: string }[] = [
  { id: 'air', label: 'Air' },
  { id: 'trucks', label: 'Trucks' },
]
const SIDES: { id: TripSide; label: string }[] = [
  { id: 'pickup', label: 'Pickup' },
  { id: 'way', label: 'Along the way' },
  { id: 'drop', label: 'Drop-off' },
]

/** From this width the list stands beside the map; under it, it is a sheet. */
const WIDE_PX = 720

type Snap = 'low' | 'half' | 'full'

/** A sheet that can be pulled up: drag its top, or tap it for the next size. */
function useSheet(root: React.RefObject<HTMLElement | null>, sheet: React.RefObject<HTMLElement | null>) {
  const [snap, setSnap] = useState<Snap>('half')
  const drag = useRef<{ y: number; height: number; moved: boolean } | null>(null)

  const toggle = () => setSnap((s) => (s === 'half' ? 'full' : 'half'))

  const handle = {
    onPointerDown(e: ReactPointerEvent<HTMLElement>) {
      if (!sheet.current || (root.current?.offsetWidth ?? 0) >= WIDE_PX) return
      drag.current = { y: e.clientY, height: sheet.current.offsetHeight, moved: false }
      e.currentTarget.setPointerCapture(e.pointerId)
    },
    onPointerMove(e: ReactPointerEvent<HTMLElement>) {
      const d = drag.current
      if (!d || !sheet.current) return
      if (Math.abs(e.clientY - d.y) > 4) d.moved = true
      if (!d.moved) return
      sheet.current.style.transition = 'none'
      sheet.current.style.height = `${d.height + d.y - e.clientY}px`
    },
    onPointerUp() {
      const d = drag.current
      drag.current = null
      const el = sheet.current
      if (!d || !el || !root.current) return
      const share = el.offsetHeight / root.current.offsetHeight
      const moved = d.moved
      el.style.transition = ''
      el.style.height = ''
      if (moved) setSnap(share < 0.27 ? 'low' : share < 0.62 ? 'half' : 'full')
      else toggle()
    },
    onPointerCancel() {
      drag.current = null
      if (sheet.current) sheet.current.style.height = ''
    },
  }
  return { snap, setSnap, toggle, handle }
}

export default function TripMapPanel() {
  const [params, setParams] = useSearchParams()
  const appearance = useSyncExternalStore(subscribeAppearance, getAppearance, getAppearance)
  const rootRef = useRef<HTMLDivElement>(null)
  const topRef = useRef<HTMLElement>(null)
  const nearRef = useRef<HTMLElement>(null)
  const { snap, setSnap, toggle, handle } = useSheet(rootRef, nearRef)

  const mode: MapMode = params.get('mode') === 'trucks' ? 'trucks' : 'air'
  const fromRaw = params.get('from')
  const toRaw = params.get('to')
  const from = useMemo(() => tripPointFromCode(fromRaw), [fromRaw])
  const to = useMemo(() => tripPointFromCode(toRaw), [toRaw])
  const trip = useMemo(() => ({ from, to }), [from, to])
  const sideRaw = params.get('side')
  const side: TripSide = sideRaw === 'way' || sideRaw === 'drop' ? sideRaw : 'pickup'
  const real = usableSide(trip, side)
  const radius = RADIUS_CHOICES.find((r) => String(r) === params.get('mi')) ?? DEFAULT_RADIUS_MI

  const [pickedKey, setPickedKey] = useState<string | null>(null)
  const [hoverKey, setHoverKey] = useState<string | null>(null)
  const [feeds, setFeeds] = useState<Partial<Record<MapMode, SpotFeed>>>({})
  const onFeed = useCallback((feed: SpotFeed) => setFeeds((f) => ({ ...f, [feed.mode]: feed })), [])

  const patch = useCallback(
    (next: Record<string, string | null>) => {
      setPickedKey(null)
      setHoverKey(null)
      setParams(
        (was) => {
          const p = new URLSearchParams(was)
          p.set('tab', 'map')
          for (const [k, v] of Object.entries(next)) {
            if (v) p.set(k, v)
            else p.delete(k)
          }
          return p
        },
        { replace: true },
      )
    },
    [setParams],
  )

  const feed = feeds[mode] ?? null
  const spots = useMemo(() => feed?.spots ?? [], [feed])
  const rows = useMemo(() => whoIsNear(spots, trip, side, radius), [spots, trip, side, radius])
  const used = useMemo(() => rows.reduce((n, r) => n + (r.spot.known ? 1 : 0), 0), [rows])
  const picked = pickedKey ? spots.find((s) => s.key === pickedKey) : undefined
  const outside = picked && !rows.some((r) => r.spot === picked) ? spotRow(picked, trip, side) : null

  const pick = useCallback(
    (key: string | null) => {
      setPickedKey(key)
      setHoverKey(null)
      // On a phone: the row and its dot both need room.
      if (key) setSnap('half')
    },
    [setSnap],
  )

  const covered = useCallback((): Covered => {
    const root = rootRef.current
    if (!root) return { top: 0, right: 0, bottom: 0, left: 0 }
    const top = topRef.current
    const topEnd = top ? top.offsetTop + top.offsetHeight : 0
    if (root.offsetWidth >= WIDE_PX && nearRef.current) return { top: 0, right: 0, bottom: 0, left: nearRef.current.offsetWidth + 16 }
    return { top: topEnd, right: 0, bottom: nearRef.current?.offsetHeight ?? 0, left: 0 }
  }, [])

  // The first time there is a trip on a phone, start with the map mostly clear.
  useEffect(() => {
    if (real) setSnap('half')
  }, [real, setSnap])

  const who = mode === 'air' ? ['operator', 'operators'] : ['carrier', 'carriers']
  const whereText = real === 'way' ? 'the line' : ((real === 'drop' ? to : from)?.code ?? '')
  const wider = RADIUS_CHOICES.find((r) => r > radius)
  const seenHere = rows.some((r) => r.seen) || (outside?.seen ?? null) != null
  const groundAt = real === 'drop' ? to : from

  return (
    <div ref={rootRef} className="tmap" data-testid="trip-map">
      <Suspense fallback={<div className="tmap-canvas" />}>
        <TripMap
          trip={trip}
          side={side}
          radiusMi={radius}
          spots={spots}
          rows={rows}
          pickedKey={pickedKey}
          hoverKey={hoverKey}
          onPick={pick}
          covered={covered}
          appearance={appearance}
        />
      </Suspense>
      <Suspense fallback={null}>{mode === 'air' ? <AirSpots near={from} onFeed={onFeed} /> : <TruckSpots onFeed={onFeed} />}</Suspense>

      <div className="tmap-panel">
        <section ref={topRef} className="tmap-card tmap-top" aria-label="Trip">
          <div className="tmap-places">
            <PlaceBox label="From" value={from} onChange={(p) => patch({ from: p?.icao ?? null })} />
            <PlaceBox label="To" to value={to} onChange={(p) => patch({ to: p?.icao ?? null })} />
            <button
              type="button"
              className="tmap-swap"
              aria-label="Swap From and To"
              disabled={!from && !to}
              onClick={() => patch({ from: to?.icao ?? null, to: from?.icao ?? null })}
            >
              <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M6.5 3v13M3.5 13l3 3 3-3M13.5 17V4M10.5 7l3-3 3 3" />
              </svg>
            </button>
          </div>
          <div className="tmap-toprow">
            <div className="tmap-seg" role="group" aria-label="Air or trucks">
              {MODES.map((m) => (
                <button key={m.id} type="button" aria-pressed={mode === m.id} className={mode === m.id ? 'is-on' : ''} onClick={() => patch({ mode: m.id === 'air' ? null : m.id })}>
                  {m.label}
                </button>
              ))}
            </div>
            {from && to && (
              <dl className="tmap-times" data-testid="trip-map-times">
                <div>
                  <dt>Straight</dt>
                  <dd>{milesText(straightMiles(from, to))}</dd>
                </div>
                {roughTimes(mode, from, to).map((t) => (
                  <div key={t.label}>
                    <dt>{t.label}</dt>
                    <dd>{t.value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </section>

        {(real || outside) && (
          <section ref={nearRef} className={`tmap-card tmap-near is-${snap}`} aria-label="Who is around">
            <div className="tmap-grip" {...handle}>
              <button type="button" aria-label="Show more or less of the list" onClick={(e) => e.detail === 0 && toggle()}>
                <i />
              </button>
              {real && (
                <p className="tmap-count" aria-live="polite" data-testid="trip-map-count">
                  {feed ? (
                    <>
                      <b>
                        {rows.length.toLocaleString('en-US')} {who[rows.length === 1 ? 0 : 1]}
                      </b>{' '}
                      within {radius} mi of {whereText}
                      {used > 0 && ` · ${used} ${mode === 'air' ? 'we use' : 'approved or wanted'}`}
                    </>
                  ) : (
                    `Loading ${who[1]}…`
                  )}
                </p>
              )}
            </div>
            {real && (
              <div className="tmap-nearhead">
                <div className="tmap-filter">
                  {from && to && (
                    <div className="tmap-seg is-small" role="group" aria-label="Where to look">
                      {SIDES.map((s) => (
                        <button key={s.id} type="button" aria-pressed={side === s.id} className={side === s.id ? 'is-on' : ''} onClick={() => patch({ side: s.id === 'pickup' ? null : s.id })}>
                          {s.label}
                        </button>
                      ))}
                    </div>
                  )}
                  <select className="tmap-radius" aria-label="How far to look" value={radius} onChange={(e) => patch({ mi: Number(e.target.value) === DEFAULT_RADIUS_MI ? null : e.target.value })}>
                    {RADIUS_CHOICES.map((r) => (
                      <option key={r} value={r}>
                        {r} mi
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
            <div className="tmap-scroll">
              {feed?.failed && <p className="tmap-note">The carrier list did not load. Your own couriers still show.</p>}
              {seenHere && (
                <p className="tmap-note">
                  {feed?.sample && <b>{SAMPLE_LABEL}. </b>}
                  {NOT_A_PROMISE} <span className="credit">{feed?.credit}</span>
                </p>
              )}
              {outside && <NearList rows={[outside]} pickedKey={pickedKey} onPick={pick} onHover={setHoverKey} />}
              {real && <NearList key={`${mode}|${fromRaw}|${toRaw}|${side}|${radius}`} rows={rows} pickedKey={pickedKey} onPick={pick} onHover={setHoverKey} />}
              {real && feed && rows.length === 0 && (
                <div className="tmap-empty">
                  <p>Nobody within {radius} mi.</p>
                  {wider && (
                    <button type="button" onClick={() => patch({ mi: String(wider) })}>
                      Look within {wider} mi
                    </button>
                  )}
                </div>
              )}
            </div>
            {real && (
              <Link className="tmap-go" to={mode === 'air' ? finderHref({ from: from?.icao, to: to?.icao }) : `/network?tab=couriers&at=${groundAt?.icao ?? ''}`}>
                {mode === 'air' ? 'Who to call for this trip' : `Ground at ${groundAt?.code ?? ''}`}
              </Link>
            )}
          </section>
        )}
      </div>

      <div className="tmap-key">
        <span>
          <i className="tmap-dot is-known" /> {mode === 'air' ? 'We use' : 'Approved or wanted'}
        </span>
        <span>
          <i className="tmap-dot" /> {mode === 'air' ? 'New lead' : 'Lead'}
        </span>
        {feed?.credit && (
          <span className="credit">
            <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
              <path fill="currentColor" d="M12 1.8c.9 0 1.5 1.2 1.5 2.9v4.2l8.3 4.9v2.1l-8.3-2.5v4.9l2.6 1.9v1.6L12 20.7l-4.1 1.1v-1.6l2.6-1.9v-4.9l-8.3 2.5v-2.1l8.3-4.9V4.7c0-1.7.6-2.9 1.5-2.9z" />
            </svg>{' '}
            Seen in the last 24 hours
            <small>{feed.credit}</small>
          </span>
        )}
      </div>
    </div>
  )
}
