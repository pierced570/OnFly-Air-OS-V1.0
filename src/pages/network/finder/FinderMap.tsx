/**
 * The fleet map — which companies we call, where they are, and where their
 * aircraft were last seen.
 *
 * Far out it shows companies: one pin at each home base, merged into count
 * bubbles that split as you zoom in. Aircraft come in as dots coloured by
 * class once the map is close enough to read them, or at any zoom when "Live
 * positions" is on (then only the ones really seen in the last 24 hours, so it
 * never turns into a cloud), or inside the 50-mile ring round a pinned spot.
 *
 * An aircraft seen in the last 24 hours is drawn where it was seen, with a
 * gold glow — larger, with a tick for its heading, when it was in the air.
 * Every other one sits at its company's base. Positions come from the shared
 * live fleet store (free open-data feed, refreshed at most every five
 * minutes); its credit line is shown under the map. A position says where an
 * aircraft was seen, never that it is available.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import maplibregl from 'maplibre-gl'
import '@/styles/finder-map-live.css'
import { FEED_ATTRIBUTION } from '@/domain/adsbFeed'
import { SAMPLE_LABEL } from '@/domain/adsbFeedSample'
import { nearestAirport } from '@/domain/airports'
import { filterMapCompanies, fleetMapLine, leftOffLine, tallyFleetMap, type MapCompany, type MapScope } from '@/domain/fleetMap'
import {
  AIRBORNE_FRESH_MIN,
  feedPausedText,
  liveStatusText,
  requestsLeftText,
  zuluClock,
} from '@/domain/liveFleet'
import { boundsAround, EMPTY_FEATURES, MAP_RING_MI, ringAround } from '@/domain/mapGeo'
import { CLASS_SHORT, FILTER_CLASSES, classOrder, type AircraftClass, type FinderIndex } from '@/domain/operatorDirectory'
import { dotsWithin, placeLiveDots, type FinderPlace, type MapDot } from '@/domain/operatorFinder'
import { useLiveFleet } from '@/lib/liveFleetStore'
import { getSession } from '@/lib/staffStore'
import { AircraftCard, CompanyCard, CompanyGroup } from '@/pages/network/finder/CompanyCard'
import { ClassSwatch } from '@/pages/network/finder/OperatorCard'
import { CLASS_COLOR, CLASS_FAMILY } from '@/pages/network/finder/finderUi'
import { useWatchedAircraft, WatchedAircraft } from '@/pages/network/finder/WatchedAircraft'
import {
  addClusteredSource,
  addClusterLayers,
  addPickedLayer,
  addRingLayer,
  CLUSTER_MAX_ZOOM,
  clusterSource,
  createDarkMap,
  featureAt,
  hoverLabel,
  MAP_CREAM,
  MAP_FONT,
  MAP_GOLD,
  MAP_INK,
  pinElement,
  setMapData,
  setPickedSpot,
  tapSlack,
} from '@/pages/network/map/darkMap'

const RADIUS_MI = MAP_RING_MI
const MAX_ROWS = 250
/** While the list follows the pointer it stays short, so the map stays smooth. */
const FOLLOW_ROWS = 30
/** From this zoom on every aircraft is drawn; further out only the picked-out ones. */
const AIRCRAFT_ZOOM = 7
type NearSort = 'distance' | 'seen' | 'class' | 'operator'
type Focus = { lat: number; lon: number; pinned: boolean }
/** What the person tapped. */
type Picked = { kind: 'company'; key: string } | { kind: 'aircraft'; id: string } | { kind: 'group'; keys: string[] }

const TICK_IMAGE = 'ac-heading-tick'
const COMPANY_IMAGE = 'co-pin'
const KNOWN_IMAGE = 'co-pin-known'
const COMPANY_LAYERS = ['co-pin', 'co-bubble']
const AIRCRAFT_LAYERS = ['ac-jet', 'ac-turboprop', 'ac-piston']

const dotId = (d: Pick<MapDot, 'tail' | 'operatorKey'>) => `${d.tail}|${d.operatorKey}`

type Picture = { width: number; height: number; data: Uint8ClampedArray }

function draw(size: number, paint: (ctx: CanvasRenderingContext2D) => void): Picture | null {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  paint(ctx)
  const img = ctx.getImageData(0, 0, size, size)
  return { width: size, height: size, data: img.data }
}

/**
 * A short line pointing north; the map turns it to the aircraft's track. Drawn
 * at 2x so it stays crisp, starting just outside the dot.
 */
function headingTick(): Picture | null {
  return draw(48, (ctx) => {
    ctx.lineCap = 'round'
    for (const [color, width] of [
      ['rgba(12,12,14,.9)', 7],
      [MAP_CREAM, 3.5],
    ] as const) {
      ctx.strokeStyle = color
      ctx.lineWidth = width
      ctx.beginPath()
      ctx.moveTo(24, 16)
      ctx.lineTo(24, 5)
      ctx.stroke()
    }
  })
}

/** Companies are squares and aircraft are round, so the two never mix up. */
function companySquare(fill: string, edge: string): Picture | null {
  return draw(36, (ctx) => {
    ctx.beginPath()
    ctx.roundRect(5, 5, 26, 26, 7)
    ctx.fillStyle = fill
    ctx.fill()
    ctx.lineWidth = 4
    ctx.strokeStyle = edge
    ctx.stroke()
  })
}

function addAircraftLayers(map: maplibregl.Map): void {
  const radius: maplibregl.ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 3, 2.8, 6, 4.4, 9, 6.5, 12, 9]
  // `s` marks the ones drawn at every zoom: seen lately with Live positions on, or inside the pinned ring.
  const shown: maplibregl.ExpressionSpecification = ['any', ['>=', ['zoom'], AIRCRAFT_ZOOM], ['==', ['get', 's'], 1]]
  const only = (test: maplibregl.ExpressionSpecification): maplibregl.FilterSpecification => ['all', test, shown]
  map.addSource('ac', { type: 'geojson', data: EMPTY_FEATURES })
  // Seen in the last 24 hours: a soft gold glow under the dot, wider and
  // brighter for an aircraft in the air (`hs` = glow size, `ho` = strength).
  map.addLayer({
    id: 'ac-halo',
    type: 'circle',
    source: 'ac',
    filter: only(['==', ['get', 'live'], 1]),
    paint: {
      'circle-radius': [
        'interpolate',
        ['linear'],
        ['zoom'],
        3,
        ['*', 2.8, ['get', 'hs']],
        6,
        ['*', 4.4, ['get', 'hs']],
        9,
        ['*', 6.5, ['get', 'hs']],
        12,
        ['*', 9, ['get', 'hs']],
      ],
      'circle-color': MAP_GOLD,
      'circle-blur': 0.65,
      'circle-opacity': ['interpolate', ['linear'], ['zoom'], 3, ['*', 0.5, ['get', 'ho']], 6, ['get', 'ho']],
    },
  })
  // Shape carries the family, colour the class within it.
  map.addLayer({
    id: 'ac-piston',
    type: 'circle',
    source: 'ac',
    filter: only(['==', ['get', 'f'], 'piston']),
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
    filter: only(['==', ['get', 'f'], 'turboprop']),
    paint: {
      'circle-radius': radius,
      'circle-color': ['get', 'col'],
      'circle-stroke-color': MAP_INK,
      'circle-stroke-width': 1,
    },
  })
  map.addLayer({
    id: 'ac-jet',
    type: 'circle',
    source: 'ac',
    filter: only(['==', ['get', 'f'], 'jet']),
    paint: {
      'circle-radius': radius,
      'circle-color': ['get', 'col'],
      'circle-stroke-color': 'rgba(244,242,236,.9)',
      'circle-stroke-width': 1.4,
    },
  })
  // In the air with a known track: a tick pointing the way it was going.
  const tick = headingTick()
  if (tick) {
    map.addImage(TICK_IMAGE, tick, { pixelRatio: 2 })
    map.addLayer({
      id: 'ac-heading',
      type: 'symbol',
      source: 'ac',
      // Further out the ticks only add clutter.
      minzoom: 5,
      filter: ['all', ['==', ['get', 'air'], 1], ['has', 'trk'], shown],
      layout: {
        'icon-image': TICK_IMAGE,
        'icon-rotate': ['get', 'trk'],
        'icon-rotation-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 3, 0.75, 6, 1.1, 9, 1.6, 12, 2.2],
      },
    })
  }
}

function addCompanyLayers(map: maplibregl.Map): void {
  addClusteredSource(map, 'co')
  const known = companySquare(MAP_GOLD, MAP_INK)
  const lead = companySquare(MAP_INK, 'rgba(244,242,236,.85)')
  if (known) map.addImage(KNOWN_IMAGE, known, { pixelRatio: 2 })
  if (lead) map.addImage(COMPANY_IMAGE, lead, { pixelRatio: 2 })
  map.addLayer({
    id: 'co-pin',
    type: 'symbol',
    source: 'co',
    filter: ['!', ['has', 'point_count']],
    layout: {
      'icon-image': ['case', ['==', ['get', 'known'], 1], KNOWN_IMAGE, COMPANY_IMAGE],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      // The name shows wherever there is room, the ones we use first; the pin always shows.
      'text-field': ['step', ['zoom'], ['case', ['==', ['get', 'known'], 1], ['get', 'name'], ''], 7, ['get', 'name']],
      'text-font': MAP_FONT,
      'text-size': 12,
      'text-anchor': 'left',
      'text-offset': [0.95, 0],
      'text-justify': 'left',
      'text-max-width': 11,
      'text-optional': true,
      'symbol-sort-key': ['-', 0, ['get', 'known']],
    },
    paint: { 'text-color': MAP_CREAM, 'text-halo-color': 'rgba(12,12,14,.95)', 'text-halo-width': 1.6 },
  })
  addClusterLayers(map, 'co')
}

function addWatchedLayers(map: maplibregl.Map): void {
  map.addSource('watch', { type: 'geojson', data: EMPTY_FEATURES })
  map.addLayer({
    id: 'watch-ring',
    type: 'circle',
    source: 'watch',
    paint: { 'circle-radius': 9, 'circle-opacity': 0, 'circle-stroke-color': MAP_GOLD, 'circle-stroke-width': 2.4 },
  })
  map.addLayer({
    id: 'watch-label',
    type: 'symbol',
    source: 'watch',
    layout: {
      'text-field': ['get', 'tail'],
      'text-font': MAP_FONT,
      'text-size': 12,
      'text-anchor': 'bottom',
      'text-offset': [0, -0.95],
      'text-allow-overlap': true,
    },
    paint: { 'text-color': MAP_GOLD, 'text-halo-color': 'rgba(12,12,14,.95)', 'text-halo-width': 1.8 },
  })
}

export default function FinderMap({
  index,
  dots,
  companies,
  showHidden,
  pickup,
  dropoff,
  onOpenTail,
  onOpenCompany,
}: {
  index: FinderIndex
  dots: MapDot[]
  companies: MapCompany[]
  showHidden: boolean
  pickup: FinderPlace | null
  dropoff: FinderPlace | null
  onOpenTail: (tail: string) => void
  onOpenCompany: (company: MapCompany) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const pinnedRef = useRef(false)
  const [ready, setReady] = useState(false)
  const [scope, setScope] = useState<MapScope>('used')
  const [enabled, setEnabled] = useState<Set<AircraftClass>>(() => new Set(FILTER_CLASSES))
  const [companiesOn, setCompaniesOn] = useState(true)
  const [liveOn, setLiveOn] = useState(false)
  const [closeIn, setCloseIn] = useState(false)
  const [focus, setFocus] = useState<Focus | null>(
    pickup ? { lat: pickup.lat, lon: pickup.lon, pinned: true } : null,
  )
  const [picked, setPicked] = useState<Picked | null>(null)
  /** The company under the pointer, shown until the pointer leaves it. */
  const [hoverKey, setHoverKey] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<NearSort>('distance')
  const [nowMs, setNowMs] = useState(() => Date.now())

  // ---- where aircraft were last seen --------------------------------------
  // Shared with every other screen that uses it: one fetch, five minutes apart.
  const live = useLiveFleet({ near: pickup })
  const staff = getSession() != null

  // "3 min ago" should not sit still while the map is open.
  useEffect(() => {
    setNowMs(Date.now())
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => window.clearInterval(id)
  }, [live.asOf])

  // ---- what is on the map -------------------------------------------------
  const placed = useMemo(() => placeLiveDots(dots, live.aircraft, Date.now()), [dots, live.aircraft])
  const scoped = useMemo(
    () => placed.filter((d) => d.cls !== 'Other prop' && (scope === 'all' || d.known)),
    [placed, scope],
  )
  const counts = useMemo(() => {
    const c = new Map<AircraftClass, number>()
    for (const d of scoped) c.set(d.cls, (c.get(d.cls) ?? 0) + 1)
    return c
  }, [scoped])
  const visible = useMemo(() => scoped.filter((d) => enabled.has(d.cls)), [scoped, enabled])
  const visibleCompanies = useMemo(() => filterMapCompanies(companies, scope, enabled), [companies, scope, enabled])
  const tally = useMemo(
    () => tallyFleetMap(index, visibleCompanies, visible, showHidden),
    [index, visibleCompanies, visible, showHidden],
  )
  const companyByKey = useMemo(() => new Map(companies.map((c) => [c.key, c])), [companies])
  const watched = useWatchedAircraft(placed, live.aircraft)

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
    // Aircraft really seen here ahead of those only based here.
    if (sort === 'seen') rows.sort((a, b) => Number(Boolean(b.live)) - Number(Boolean(a.live)) || a.miles - b.miles)
    if (sort === 'class') rows.sort((a, b) => classOrder(a.cls) - classOrder(b.cls) || a.miles - b.miles)
    if (sort === 'operator') rows.sort((a, b) => a.operatorName.localeCompare(b.operatorName) || a.miles - b.miles)
    return rows
  }, [visible, focus, query, sort])
  const maxRows = focus?.pinned ? MAX_ROWS : FOLLOW_ROWS
  const nearSeen = useMemo(() => near.reduce((n, d) => n + (d.live ? 1 : 0), 0), [near])

  const atPickup =
    focus != null && pickup != null && Math.abs(pickup.lat - focus.lat) < 1e-6 && Math.abs(pickup.lon - focus.lon) < 1e-6
  const focusLabel = useMemo(() => {
    if (!focus) return ''
    if (atPickup) return pickup!.code.replace(/^K/, '')
    const apt = nearestAirport(focus.lat, focus.lon, { maxNm: 25 })
    return apt ? `${apt.icao.replace(/^K/, '')} (${apt.city}${apt.state ? `, ${apt.state}` : ''})` : `${focus.lat.toFixed(2)}, ${focus.lon.toFixed(2)}`
  }, [focus, atPickup, pickup])

  // ---- map setup (once) ---------------------------------------------------
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    const map = createDarkMap(containerRef.current)
    mapRef.current = map
    let frame = 0
    let gone = false
    /** Goes up with every move, so a late answer about a bubble is dropped. */
    let turn = 0
    const label = hoverLabel(map)

    map.on('load', () => {
      map.addSource('route', { type: 'geojson', data: EMPTY_FEATURES })
      map.addLayer({
        id: 'route',
        type: 'line',
        source: 'route',
        paint: { 'line-color': MAP_GOLD, 'line-width': 2, 'line-dasharray': [2, 2], 'line-opacity': 0.85 },
      })
      addRingLayer(map)
      addAircraftLayers(map)
      addCompanyLayers(map)
      addWatchedLayers(map)
      addPickedLayer(map)
      setReady(true)
    })

    const noteZoom = () => setCloseIn(map.getZoom() >= AIRCRAFT_ZOOM)
    map.on('zoomend', noteZoom)

    const leave = () => {
      turn++
      label.hide()
      setHoverKey(null)
      map.getCanvas().style.cursor = ''
    }

    map.on('mousemove', (e) => {
      cancelAnimationFrame(frame)
      const { point, lngLat } = e
      frame = requestAnimationFrame(() => {
        const mine = ++turn
        if (!pinnedRef.current) setFocus({ lat: lngLat.lat, lon: lngLat.lng, pinned: false })
        const hit = featureAt(map, point, [...COMPANY_LAYERS, ...AIRCRAFT_LAYERS])
        map.getCanvas().style.cursor = hit ? 'pointer' : ''
        if (!hit) {
          label.hide()
          setHoverKey(null)
          return
        }
        const p = hit.properties
        if (hit.layer.id === 'co-pin') {
          setHoverKey(String(p.key))
          label.show(lngLat, [String(p.name), String(p.base)])
        } else if (hit.layer.id === 'co-bubble') {
          setHoverKey(null)
          const n = Number(p.point_count)
          void clusterSource(map, 'co')
            .getClusterLeaves(Number(p.cluster_id), 6, 0)
            .then((leaves) => {
              if (gone || mine !== turn) return
              const names = leaves.map((l) => String(l.properties?.name ?? ''))
              label.show(lngLat, [`${n} companies`, ...names, ...(n > names.length ? [`and ${n - names.length} more`] : [])])
            })
            .catch(() => {})
        } else {
          setHoverKey(null)
          label.show(lngLat, [String(p.tail), String(p.what)])
        }
      })
    })
    map.on('mouseout', () => {
      cancelAnimationFrame(frame)
      leave()
    })

    map.on('click', (e) => {
      cancelAnimationFrame(frame)
      leave()
      const hit = featureAt(map, e.point, [...COMPANY_LAYERS, ...AIRCRAFT_LAYERS], tapSlack(e.originalEvent))
      if (!hit) {
        pinnedRef.current = true
        setPicked(null)
        setFocus({ lat: e.lngLat.lat, lon: e.lngLat.lng, pinned: true })
        return
      }
      const p = hit.properties
      if (hit.layer.id === 'co-pin') {
        setPicked({ kind: 'company', key: String(p.key) })
      } else if (hit.layer.id === 'co-bubble') {
        const id = Number(p.cluster_id)
        const src = clusterSource(map, 'co')
        const at = (hit.geometry as GeoJSON.Point).coordinates as [number, number]
        void Promise.all([src.getClusterExpansionZoom(id), src.getClusterLeaves(id, Number(p.point_count), 0)])
          .then(([zoom, leaves]) => {
            if (gone) return
            setPicked({ kind: 'group', keys: leaves.map((l) => String(l.properties?.key)) })
            map.easeTo({ center: at, zoom: zoom + 0.3, duration: 500 })
          })
          .catch(() => {})
      } else {
        setPicked({ kind: 'aircraft', id: String(p.id) })
      }
    })

    return () => {
      gone = true
      cancelAnimationFrame(frame)
      map.remove()
      mapRef.current = null
      setReady(false)
    }
  }, [])

  useEffect(() => {
    pinnedRef.current = focus?.pinned ?? false
  }, [focus])

  // On a phone the card opens under the map: bring it into view.
  useEffect(() => {
    if (picked && window.innerWidth < 1000) cardRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [picked])

  // ---- companies ----------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    setMapData(map, 'co', {
      type: 'FeatureCollection',
      features: (companiesOn ? visibleCompanies : []).map((c) => ({
        type: 'Feature',
        properties: { key: c.key, name: c.name, base: c.base, known: c.known ? 1 : 0 },
        geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
      })),
    })
  }, [visibleCompanies, companiesOn, ready])

  // ---- aircraft dots ------------------------------------------------------
  const pinLat = focus?.pinned ? focus.lat : null
  const pinLon = focus?.pinned ? focus.lon : null
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    const now = Date.now()
    const inRing = new Set(pinLat != null && pinLon != null ? dotsWithin(visible, pinLat, pinLon, RADIUS_MI).map(dotId) : [])
    // Aircraft that were really seen are drawn last, on top of the base dots.
    const ordered = [...visible.filter((d) => !d.live), ...visible.filter((d) => d.live)]
    setMapData(map, 'ac', {
      type: 'FeatureCollection',
      features: ordered.map((d) => {
        const id = dotId(d)
        const props: Record<string, string | number> = {
          id,
          tail: d.tail,
          what: `${CLASS_SHORT[d.cls]} · ${d.operatorName}`,
          f: CLASS_FAMILY[d.cls],
          col: CLASS_COLOR[d.cls],
          live: d.live ? 1 : 0,
          air: 0,
          s: (liveOn && d.live) || inRing.has(id) ? 1 : 0,
        }
        if (d.live) {
          const inAir = d.live.phase === 'airborne'
          const fresh = now - Date.parse(d.live.seenAt) <= AIRBORNE_FRESH_MIN * 60_000
          props.air = inAir ? 1 : 0
          props.hs = inAir ? 2.7 : 1.9
          props.ho = inAir ? (fresh ? 0.6 : 0.34) : 0.3
          if (inAir && d.live.trackDeg != null) props.trk = d.live.trackDeg
        }
        return { type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: [d.lon, d.lat] } }
      }),
    })
  }, [visible, liveOn, pinLat, pinLon, ready])

  // ---- watched aircraft ---------------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    setMapData(map, 'watch', {
      type: 'FeatureCollection',
      features: watched.spots.flatMap((w) =>
        w.at
          ? [{ type: 'Feature' as const, properties: { tail: w.tail }, geometry: { type: 'Point' as const, coordinates: [w.at.lon, w.at.lat] } }]
          : [],
      ),
    })
  }, [watched.spots, ready])

  // ---- the pin whose card is open -------------------------------------------
  const pickedAt = useMemo(() => {
    if (picked?.kind === 'company') return companyByKey.get(picked.key) ?? null
    if (picked?.kind === 'aircraft') return visible.find((d) => dotId(d) === picked.id) ?? null
    return null
  }, [picked, companyByKey, visible])
  useEffect(() => {
    if (mapRef.current && ready) setPickedSpot(mapRef.current, pickedAt)
  }, [pickedAt, ready])

  // ---- 50-mile ring -------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    setMapData(map, 'ring', focus ? ringAround(focus.lat, focus.lon, RADIUS_MI) : EMPTY_FEATURES)
  }, [focus, ready])

  // ---- trip endpoints -----------------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    const markers = [pickup, dropoff].flatMap((place) =>
      place
        ? [
            new maplibregl.Marker({ element: pinElement(place.code.replace(/^K/, ''), place === dropoff), anchor: 'bottom', offset: [0, -11] })
              .setLngLat([place.lon, place.lat])
              .addTo(map),
          ]
        : [],
    )
    setMapData(
      map,
      'route',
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
        : EMPTY_FEATURES,
    )
    if (pickup) {
      // The whole ring round the pickup, and the drop-off when there is one.
      const b = new maplibregl.LngLatBounds(...boundsAround(pickup.lat, pickup.lon, RADIUS_MI))
      if (dropoff) b.extend([dropoff.lon, dropoff.lat])
      map.fitBounds(b, { padding: map.getContainer().clientWidth < 600 ? 28 : 56, duration: 500 })
      setPicked(null)
      setFocus({ lat: pickup.lat, lon: pickup.lon, pinned: true })
    }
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

  function goTo(lat: number, lon: number) {
    setPicked(null)
    setFocus({ lat, lon, pinned: true })
    mapRef.current?.easeTo({ center: [lon, lat], zoom: Math.max(mapRef.current.getZoom(), AIRCRAFT_ZOOM + 0.5), duration: 600 })
    containerRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }

  /** Picked from the list of a bubble: take the map to it as well. */
  function pickCompany(c: MapCompany) {
    setPicked({ kind: 'company', key: c.key })
    mapRef.current?.easeTo({ center: [c.lon, c.lat], zoom: Math.max(mapRef.current.getZoom(), CLUSTER_MAX_ZOOM + 1), duration: 600 })
  }

  // ---- what the panel shows on top ----------------------------------------
  const card = (() => {
    const close = () => setPicked(null)
    if (picked?.kind === 'company') {
      const c = companyByKey.get(picked.key)
      return c ? <CompanyCard company={c} onOpen={onOpenCompany} onClose={close} /> : null
    }
    if (picked?.kind === 'aircraft') {
      const d = visible.find((x) => dotId(x) === picked.id)
      return d ? (
        <AircraftCard
          dot={d}
          phone={companyByKey.get(d.operatorKey)?.phone ?? ''}
          nowMs={nowMs}
          watched={watched.spots.some((w) => w.tail === d.tail)}
          onWatch={(x) => void watched.watch([{ tail: x.tail, model: x.model, operatorName: x.operatorName }])}
          onOpen={onOpenTail}
          onClose={close}
        />
      ) : null
    }
    const hovered = hoverKey ? companyByKey.get(hoverKey) : null
    if (hovered) return <CompanyCard company={hovered} onOpen={onOpenCompany} />
    if (picked?.kind === 'group') {
      const rows = picked.keys.flatMap((k) => companyByKey.get(k) ?? [])
      return <CompanyGroup companies={rows} onPick={pickCompany} onClose={close} />
    }
    return null
  })()

  // ---- the lines under the map ----------------------------------------------
  const usageText = staff ? requestsLeftText(live.usage) : ''
  const pausedText = staff ? feedPausedText(live.usage, nowMs) : ''
  const leftOff = leftOffLine(tally.leftOff)

  return (
    <div className="opf-fleetmap">
      <div className="opf-controls opf-fleetmap-top">
        <div className="opf-seg" role="group" aria-label="Whose aircraft to show">
          <button type="button" aria-pressed={scope === 'used'} className={scope === 'used' ? 'is-on' : ''} onClick={() => setScope('used')}>
            Operators we use
          </button>
          <button type="button" aria-pressed={scope === 'all'} className={scope === 'all' ? 'is-on' : ''} onClick={() => setScope('all')}>
            All aircraft
          </button>
        </div>
        <button
          type="button"
          className={`opf-chipbtn opf-livebtn ${companiesOn ? 'is-on' : ''}`}
          aria-pressed={companiesOn}
          title="A square at each company's home base"
          onClick={() => setCompaniesOn((v) => !v)}
        >
          <span className="opf-mapsq is-known" aria-hidden="true" />
          Companies
        </button>
        <button
          type="button"
          className={`opf-chipbtn opf-livebtn ${liveOn ? 'is-on' : ''}`}
          aria-pressed={liveOn}
          title="Where aircraft were last seen, at every zoom"
          onClick={() => setLiveOn((v) => !v)}
        >
          <span className="opf-livedot" aria-hidden="true" />
          Live positions
        </button>
      </div>

      <div className="opf-legend opf-fleetmap-legend" role="group" aria-label="Aircraft classes: colours, and tap to switch on or off">
        {FILTER_CLASSES.map((cls) => (
          <button
            key={cls}
            type="button"
            className={`opf-chipbtn ${enabled.has(cls) ? 'is-on' : 'is-off'}`}
            aria-pressed={enabled.has(cls)}
            onClick={() => toggle(cls)}
          >
            <ClassSwatch cls={cls} />
            {CLASS_SHORT[cls]}
            <span className="n">{(counts.get(cls) ?? 0).toLocaleString('en-US')}</span>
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

      <div className="opf-mapwrap">
        <div className="opf-mapbox">
          <div className="opf-map" ref={containerRef} role="region" aria-label="Map of charter companies and their aircraft" />
          {!closeIn && !liveOn && <div className="opf-maphint">Zoom in to see each aircraft</div>}
        </div>

        <aside className="opf-glass opf-near" aria-live="polite">
          {card && (
            <div className="opf-nearcard" ref={cardRef}>
              {card}
            </div>
          )}
          {!focus ? (
            card ? null : (
              <p className="opf-sub opf-nearbody">
                Tap a square or a number to see who it is. Tap anywhere else to list the aircraft within {RADIUS_MI} miles.
              </p>
            )
          ) : (
            <div className="opf-nearbody">
              <div>
                <div className="opf-eyebrow">Within {RADIUS_MI} miles of {focusLabel}</div>
                <div style={{ marginTop: 6, font: '600 20px/1.1 var(--ofa-font)' }}>
                  {near.length} aircraft
                  <span className="opf-sub"> · {new Set(near.map((d) => d.operatorKey)).size} companies</span>
                  {nearSeen > 0 && <span className="opf-seen"> · {nearSeen} seen here</span>}
                </div>
                <div className="opf-sub" style={{ marginTop: 4 }}>
                  {!focus.pinned ? (
                    'Following the pointer. Click to pin.'
                  ) : pickup && !atPickup ? (
                    <button type="button" className="opf-link" onClick={() => setFocus({ lat: pickup.lat, lon: pickup.lon, pinned: true })}>
                      Back to {pickup.code.replace(/^K/, '')}
                    </button>
                  ) : (
                    <button type="button" className="opf-link opf-follow" onClick={() => setFocus({ ...focus, pinned: false })}>
                      Follow the pointer
                    </button>
                  )}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="opf-input"
                  style={{ height: 40, fontSize: 13 }}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Tail, type or company"
                  aria-label="Filter the nearby list"
                />
                <select className="opf-select" value={sort} onChange={(e) => setSort(e.target.value as NearSort)} aria-label="Sort the nearby list">
                  <option value="distance">Nearest</option>
                  {tally.seen > 0 && <option value="seen">Seen here first</option>}
                  <option value="class">By class</option>
                  <option value="operator">By company</option>
                </select>
              </div>
              <div className="opf-near-list">
                {near.slice(0, maxRows).map((d) => (
                  <button key={dotId(d)} type="button" className="opf-near-row" onClick={() => onOpenTail(d.tail)}>
                    <ClassSwatch cls={d.cls} />
                    <span className="tail">
                      {d.tail} <span className="opf-mute" style={{ fontFamily: 'var(--ofa-font)', fontWeight: 400 }}>{CLASS_SHORT[d.cls]}</span>
                    </span>
                    <span className="mi">{Math.round(d.miles)} mi</span>
                    <span className="meta">
                      {d.model} · {d.operatorName}
                      {d.known ? '' : ' · new lead'}
                    </span>
                    {d.live && (
                      <span className="live">
                        {liveStatusText({ ...d.live, nearestAirport: d.live.airport }, nowMs)}
                      </span>
                    )}
                  </button>
                ))}
                {near.length === 0 && <p className="opf-sub" style={{ padding: '8px 4px' }}>No aircraft here with these filters.</p>}
                {near.length > maxRows && (
                  <p className="opf-sub" style={{ padding: '8px 4px' }}>Showing the first {maxRows}. {focus.pinned ? 'Filter to narrow it down.' : 'Click the map to pin the spot and see the rest.'}</p>
                )}
              </div>
            </div>
          )}
        </aside>
      </div>

      <div className="opf-fleetmap-foot">
        <p className="opf-mapcount" data-testid="map-count">{fleetMapLine(tally)}</p>
        <p className="opf-sub">
          <span className="opf-mapkey"><i className="opf-mapsq is-known" /> a company we use</span>
          <span className="opf-mapkey"><i className="opf-mapsq" /> a new lead</span>
          <span className="opf-mapkey"><i className="opf-livekey" /> an aircraft seen there in the last 24 hours</span>
          Last seen there does not mean it is free. Call to find out.
        </p>
        <p className="opf-livefoot" aria-live="polite">
          {live.sample && tally.seen > 0 && <span className="opf-samplebadge">{SAMPLE_LABEL}</span>}
          {!live.aircraft.length && live.loading && <span>Looking for last known positions…</span>}
          {live.error && <span className="warn">{live.error}</span>}
          {tally.seen > 0 && (
            <>
              <span>{live.attribution ?? FEED_ATTRIBUTION}</span>
              {live.asOf && (
                <span>
                  as of <span className="mono">{zuluClock(live.asOf)}</span>
                </span>
              )}
            </>
          )}
          {usageText && <span className="mono">{usageText}</span>}
          {pausedText && <span className="warn">{pausedText}</span>}
        </p>
        <details className="opf-mapmore">
          <summary>Is that every airplane?</summary>
          <p className="opf-sub">
            No. It is the US charter companies on the FAA list, plus the big cargo airlines. Passenger airlines and private
            owners are not on it. {leftOff}
          </p>
        </details>
      </div>

      <WatchedAircraft watched={watched} dots={placed} nowMs={nowMs} onGoTo={goTo} />
    </div>
  )
}
