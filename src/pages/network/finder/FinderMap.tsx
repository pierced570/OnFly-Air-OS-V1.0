/**
 * Trip map — pickup and drop-off plotted, with every aircraft in the directory
 * as a dot coloured by class. Move the pointer (or tap) to list what sits
 * within 50 miles; click to pin the spot so the list can be filtered and sorted.
 *
 * Dots sit at each operator's home base. Nothing here polls a tracking service.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { FeatureCollection } from 'geojson'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { nearestAirport } from '@/domain/airports'
import { CLASS_SHORT, FILTER_CLASSES, classOrder, type AircraftClass } from '@/domain/operatorDirectory'
import { dotsWithin, type FinderPlace, type MapDot } from '@/domain/operatorFinder'
import { ClassSwatch } from '@/pages/network/finder/OperatorCard'
import { CLASS_COLOR, CLASS_FAMILY } from '@/pages/network/finder/finderUi'

const RADIUS_MI = 50
const MAX_ROWS = 250
type NearSort = 'distance' | 'class' | 'operator'
type Focus = { lat: number; lon: number; pinned: boolean }

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] }

function ringAround(lat: number, lon: number, miles: number): FeatureCollection {
  const pts: [number, number][] = []
  const dLat = miles / 69.05
  const dLon = dLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180))
  for (let i = 0; i <= 72; i++) {
    const a = (i / 72) * 2 * Math.PI
    pts.push([lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)])
  }
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: pts } }],
  }
}

function pinElement(label: string, drop: boolean): HTMLElement {
  const el = document.createElement('div')
  el.className = drop ? 'opf-pin is-drop' : 'opf-pin'
  const dot = document.createElement('i')
  el.appendChild(dot)
  el.appendChild(document.createTextNode(label))
  return el
}

export default function FinderMap({
  dots,
  pickup,
  dropoff,
  onOpenTail,
}: {
  dots: MapDot[]
  pickup: FinderPlace | null
  dropoff: FinderPlace | null
  onOpenTail: (tail: string) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const readyRef = useRef(false)
  const pinnedRef = useRef(false)
  const frameRef = useRef(0)
  const [ready, setReady] = useState(false)
  const [scope, setScope] = useState<'used' | 'all'>('used')
  const [enabled, setEnabled] = useState<Set<AircraftClass>>(() => new Set(FILTER_CLASSES))
  const [focus, setFocus] = useState<Focus | null>(
    pickup ? { lat: pickup.lat, lon: pickup.lon, pinned: true } : null,
  )
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<NearSort>('distance')

  // ---- what is on the map -------------------------------------------------
  const scoped = useMemo(
    () => dots.filter((d) => d.cls !== 'Other prop' && (scope === 'all' || d.known)),
    [dots, scope],
  )
  const counts = useMemo(() => {
    const c = new Map<AircraftClass, number>()
    for (const d of scoped) c.set(d.cls, (c.get(d.cls) ?? 0) + 1)
    return c
  }, [scoped])
  const visible = useMemo(() => scoped.filter((d) => enabled.has(d.cls)), [scoped, enabled])

  const near = useMemo(() => {
    if (!focus) return []
    const q = query.trim().toLowerCase()
    const rows = dotsWithin(visible, focus.lat, focus.lon, RADIUS_MI).filter(
      (d) =>
        !q ||
        d.tail.toLowerCase().includes(q) ||
        d.model.toLowerCase().includes(q) ||
        d.operatorName.toLowerCase().includes(q) ||
        d.cls.toLowerCase().includes(q),
    )
    if (sort === 'class') rows.sort((a, b) => classOrder(a.cls) - classOrder(b.cls) || a.miles - b.miles)
    if (sort === 'operator') rows.sort((a, b) => a.operatorName.localeCompare(b.operatorName) || a.miles - b.miles)
    return rows
  }, [visible, focus, query, sort])

  const focusLabel = useMemo(() => {
    if (!focus) return ''
    if (pickup && Math.abs(pickup.lat - focus.lat) < 1e-6 && Math.abs(pickup.lon - focus.lon) < 1e-6) {
      return pickup.code.replace(/^K/, '')
    }
    const apt = nearestAirport(focus.lat, focus.lon, { maxNm: 25 })
    return apt ? `${apt.icao.replace(/^K/, '')} (${apt.city}${apt.state ? `, ${apt.state}` : ''})` : `${focus.lat.toFixed(2)}, ${focus.lon.toFixed(2)}`
  }, [focus, pickup])

  // ---- map setup (once) ---------------------------------------------------
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: {
        version: 8,
        sources: {
          osm: {
            type: 'raster',
            tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
            tileSize: 256,
            attribution: '© OpenStreetMap',
          },
        },
        layers: [
          { id: 'bg', type: 'background', paint: { 'background-color': '#131317' } },
          {
            id: 'osm',
            type: 'raster',
            source: 'osm',
            paint: {
              'raster-saturation': -0.85,
              'raster-brightness-max': 0.42,
              'raster-contrast': 0.12,
            },
          },
        ],
      },
      center: pickup ? [pickup.lon, pickup.lat] : [-81.5, 39.5],
      zoom: pickup ? 6.4 : 4.6,
      attributionControl: { compact: true },
    })
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
    mapRef.current = map

    const radius: maplibregl.ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 3, 2.4, 6, 4.2, 9, 6.5, 12, 9]
    map.on('load', () => {
      map.addSource('route', { type: 'geojson', data: EMPTY })
      map.addSource('ring', { type: 'geojson', data: EMPTY })
      map.addSource('ac', { type: 'geojson', data: EMPTY })
      map.addLayer({
        id: 'route',
        type: 'line',
        source: 'route',
        paint: { 'line-color': '#E3B341', 'line-width': 2, 'line-dasharray': [2, 2], 'line-opacity': 0.85 },
      })
      map.addLayer({
        id: 'ring',
        type: 'line',
        source: 'ring',
        paint: { 'line-color': '#F4F2EC', 'line-width': 1.2, 'line-opacity': 0.55 },
      })
      // Shape carries the family, colour the class within it.
      map.addLayer({
        id: 'ac-piston',
        type: 'circle',
        source: 'ac',
        filter: ['==', ['get', 'f'], 'piston'],
        paint: {
          'circle-radius': radius,
          'circle-color': ['get', 'col'],
          'circle-opacity': 0.14,
          'circle-stroke-color': ['get', 'col'],
          'circle-stroke-width': 1.9,
        },
      })
      map.addLayer({
        id: 'ac-turboprop',
        type: 'circle',
        source: 'ac',
        filter: ['==', ['get', 'f'], 'turboprop'],
        paint: {
          'circle-radius': radius,
          'circle-color': ['get', 'col'],
          'circle-stroke-color': '#131317',
          'circle-stroke-width': 1,
        },
      })
      map.addLayer({
        id: 'ac-jet',
        type: 'circle',
        source: 'ac',
        filter: ['==', ['get', 'f'], 'jet'],
        paint: {
          'circle-radius': radius,
          'circle-color': ['get', 'col'],
          'circle-stroke-color': 'rgba(244,242,236,.9)',
          'circle-stroke-width': 1.4,
        },
      })
      readyRef.current = true
      setReady(true)
    })

    const moveFocus = (lngLat: maplibregl.LngLat, pinned: boolean) => {
      cancelAnimationFrame(frameRef.current)
      frameRef.current = requestAnimationFrame(() => setFocus({ lat: lngLat.lat, lon: lngLat.lng, pinned }))
    }
    map.on('mousemove', (e) => {
      if (!pinnedRef.current) moveFocus(e.lngLat, false)
    })
    map.on('click', (e) => {
      pinnedRef.current = true
      moveFocus(e.lngLat, true)
    })

    return () => {
      cancelAnimationFrame(frameRef.current)
      readyRef.current = false
      map.remove()
      mapRef.current = null
    }
    // Created once; trip changes are handled by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    pinnedRef.current = focus?.pinned ?? false
  }, [focus])

  // ---- aircraft dots ------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    const src = map.getSource('ac') as maplibregl.GeoJSONSource | undefined
    src?.setData({
      type: 'FeatureCollection',
      features: visible.map((d) => ({
        type: 'Feature',
        properties: { f: CLASS_FAMILY[d.cls], col: CLASS_COLOR[d.cls] },
        geometry: { type: 'Point', coordinates: [d.lon, d.lat] },
      })),
    })
  }, [visible, ready])

  // ---- 50-mile ring -------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    const src = map.getSource('ring') as maplibregl.GeoJSONSource | undefined
    src?.setData(focus ? ringAround(focus.lat, focus.lon, RADIUS_MI) : EMPTY)
  }, [focus, ready])

  // ---- trip endpoints -----------------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    const markers: maplibregl.Marker[] = []
    if (pickup) {
      markers.push(
        new maplibregl.Marker({ element: pinElement(pickup.code.replace(/^K/, ''), false), anchor: 'left' })
          .setLngLat([pickup.lon, pickup.lat])
          .addTo(map),
      )
    }
    if (dropoff) {
      markers.push(
        new maplibregl.Marker({ element: pinElement(dropoff.code.replace(/^K/, ''), true), anchor: 'left' })
          .setLngLat([dropoff.lon, dropoff.lat])
          .addTo(map),
      )
    }
    const route = map.getSource('route') as maplibregl.GeoJSONSource | undefined
    route?.setData(
      pickup && dropoff
        ? {
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                properties: {},
                geometry: {
                  type: 'LineString',
                  coordinates: [
                    [pickup.lon, pickup.lat],
                    [dropoff.lon, dropoff.lat],
                  ],
                },
              },
            ],
          }
        : EMPTY,
    )
    if (pickup && dropoff) {
      const b = new maplibregl.LngLatBounds([pickup.lon, pickup.lat], [pickup.lon, pickup.lat]).extend([dropoff.lon, dropoff.lat])
      map.fitBounds(b, { padding: 90, maxZoom: 7, duration: 500 })
    } else if (pickup) {
      map.easeTo({ center: [pickup.lon, pickup.lat], zoom: 6.4, duration: 500 })
    }
    if (pickup) setFocus({ lat: pickup.lat, lon: pickup.lon, pinned: true })
    return () => {
      for (const m of markers) m.remove()
    }
  }, [pickup, dropoff, ready])

  function toggle(cls: AircraftClass) {
    setEnabled((prev) => {
      const next = new Set(prev)
      if (next.has(cls)) next.delete(cls)
      else next.add(cls)
      return next
    })
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div className="opf-controls">
        <div className="opf-seg" role="group" aria-label="Which aircraft to show">
          <button type="button" className={scope === 'used' ? 'is-on' : ''} onClick={() => setScope('used')}>
            Operators we use
          </button>
          <button type="button" className={scope === 'all' ? 'is-on' : ''} onClick={() => setScope('all')}>
            All aircraft
          </button>
        </div>
        <div className="opf-legend" role="group" aria-label="Aircraft classes">
          {FILTER_CLASSES.map((cls) => (
            <button
              key={cls}
              type="button"
              className={`opf-chipbtn ${enabled.has(cls) ? 'is-on' : ''}`}
              aria-pressed={enabled.has(cls)}
              onClick={() => toggle(cls)}
            >
              <ClassSwatch cls={cls} />
              {CLASS_SHORT[cls]}
              <span className="n">{counts.get(cls) ?? 0}</span>
            </button>
          ))}
          <button
            type="button"
            className="opf-link"
            onClick={() => setEnabled(enabled.size === FILTER_CLASSES.length ? new Set() : new Set(FILTER_CLASSES))}
          >
            {enabled.size === FILTER_CLASSES.length ? 'Clear all' : 'Show all'}
          </button>
        </div>
      </div>

      <div className="opf-mapwrap">
        <div className="opf-map" ref={containerRef} aria-label="Map of aircraft near the trip" />

        <aside className="opf-glass opf-near" aria-live="polite">
          {!focus ? (
            <p className="opf-sub">Move over the map, or tap it, to list the aircraft within {RADIUS_MI} miles.</p>
          ) : (
            <>
              <div>
                <div className="opf-eyebrow">Within {RADIUS_MI} miles of {focusLabel}</div>
                <div style={{ marginTop: 6, font: '600 20px/1.1 var(--ofa-font)' }}>
                  {near.length} aircraft
                  <span className="opf-sub"> · {new Set(near.map((d) => d.operatorKey)).size} operators</span>
                </div>
                <div className="opf-sub" style={{ marginTop: 4 }}>
                  {focus.pinned ? (
                    <>
                      Pinned — click the map to move it.{' '}
                      <button type="button" className="opf-link" onClick={() => setFocus({ ...focus, pinned: false })}>
                        Follow the pointer
                      </button>
                    </>
                  ) : (
                    'Following the pointer — click to pin.'
                  )}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="opf-input"
                  style={{ height: 36, fontSize: 13 }}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter — tail, type, operator"
                  aria-label="Filter the nearby list"
                />
                <select className="opf-select" value={sort} onChange={(e) => setSort(e.target.value as NearSort)} aria-label="Sort the nearby list">
                  <option value="distance">Nearest</option>
                  <option value="class">By class</option>
                  <option value="operator">By operator</option>
                </select>
              </div>
              <div className="opf-near-list">
                {near.slice(0, MAX_ROWS).map((d) => (
                  <button key={`${d.tail}|${d.operatorKey}`} type="button" className="opf-near-row" onClick={() => onOpenTail(d.tail)}>
                    <ClassSwatch cls={d.cls} />
                    <span className="tail">
                      {d.tail} <span className="opf-mute" style={{ fontFamily: 'var(--ofa-font)', fontWeight: 400 }}>{CLASS_SHORT[d.cls]}</span>
                    </span>
                    <span className="mi">{Math.round(d.miles)} mi</span>
                    <span className="meta">
                      {d.model} · {d.operatorName}
                      {d.known ? '' : ' · new lead'}
                    </span>
                  </button>
                ))}
                {near.length === 0 && <p className="opf-sub" style={{ padding: '8px 4px' }}>Nothing here with these filters.</p>}
                {near.length > MAX_ROWS && (
                  <p className="opf-sub" style={{ padding: '8px 4px' }}>Showing the first {MAX_ROWS}. Filter to narrow it down.</p>
                )}
              </div>
            </>
          )}
        </aside>
      </div>
      <p className="opf-sub">
        Each dot is one aircraft, shown at its operator's home base — not where it is right now. Ring = piston, dot = turboprop, ringed dot = jet.
      </p>
    </div>
  )
}
