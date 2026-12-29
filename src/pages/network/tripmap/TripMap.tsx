/**
 * The map on Network → Map. It draws what it is given: the two ends, the line
 * and its miles, the area being looked at, and the dots. Which dots are "near"
 * is worked out by the panel, so the map and the list always agree.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import maplibregl from 'maplibre-gl'
import { boundsAround, EMPTY_FEATURES, US_BOUNDS } from '@/domain/mapGeo'
import {
  lineMiddle,
  milesText,
  reachArea,
  straightMiles,
  usableSide,
  type LatLon,
  type MapSpot,
  type NearRow,
  type TripEnds,
  type TripSide,
} from '@/domain/tripMap'
import type { Appearance } from '@/lib/appearanceStore'
import { clusterSource, featureAt, hoverLabel, setMapData, tapSlack } from '@/pages/network/map/darkMap'
import { basemapLayers, createQuietMap, DARK_TONE, LIGHT_TONE, repaint } from '@/pages/network/map/quietMap'
import { addTripLayers, BUBBLE_LAYERS, DOT_LAYERS, growRoute, hideNames, setPlanes, tripLayers } from './tripLayers'

/** How much of the map the panel covers on each side, in pixels. */
export type Covered = { top: number; right: number; bottom: number; left: number }

const MOVE_MS = 800
const EDGE = 64

const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

type Point = GeoJSON.Feature<GeoJSON.Point>
const point = (at: LatLon, properties: Record<string, unknown>): Point => ({
  type: 'Feature',
  properties,
  geometry: { type: 'Point', coordinates: [at.lon, at.lat] },
})
const collect = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features })
const lineOf = (a: LatLon, b: LatLon): GeoJSON.Feature => ({
  type: 'Feature',
  properties: {},
  geometry: {
    type: 'LineString',
    coordinates: [
      [a.lon, a.lat],
      [b.lon, b.lat],
    ],
  },
})

function boundsOf(points: readonly LatLon[]): maplibregl.LngLatBounds {
  const b = new maplibregl.LngLatBounds()
  for (const p of points) b.extend([p.lon, p.lat])
  return b
}

/** The code at one end of the trip, standing on its dot. */
function flag(code: string, to: boolean): HTMLElement {
  const el = document.createElement('div')
  el.className = to ? 'tmap-flag is-to' : 'tmap-flag'
  el.appendChild(document.createElement('b')).textContent = code
  return el
}

export default function TripMap({
  trip,
  side,
  radiusMi,
  spots,
  rows,
  pickedKey,
  hoverKey,
  onPick,
  covered,
  appearance,
}: {
  trip: TripEnds
  side: TripSide
  radiusMi: number
  spots: readonly MapSpot[]
  rows: readonly NearRow[]
  pickedKey: string | null
  /** The row the pointer is on in the list. */
  hoverKey: string | null
  onPick: (key: string | null) => void
  /** Read when the map is about to move. */
  covered: () => Covered
  appearance: Appearance
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const [ready, setReady] = useState(false)
  const { from, to } = trip
  const real = usableSide(trip, side)
  const tone = appearance === 'light' ? LIGHT_TONE : DARK_TONE

  // The map's own listeners are set once and read the latest of these.
  const latest = useRef({ onPick, covered, tone, trip, side: real, radiusMi })
  latest.current = { onPick, covered, tone, trip, side: real, radiusMi }

  /** Room for the panel, never more than the map has. */
  function padding(): maplibregl.PaddingOptions {
    const c = latest.current.covered()
    const { clientWidth: w = 800, clientHeight: h = 600 } = boxRef.current ?? {}
    const fit = (a: number, b: number, size: number, extra = 0) => {
      const edge = Math.max(8, Math.min(EDGE, size * 0.1, (size - a - b - extra - 110) / 2))
      const scale = Math.min(1, (size - 40) / (a + b + extra + 2 * edge))
      return [(a + extra + edge) * scale, (b + edge) * scale] as const
    }
    const [left, right] = fit(c.left, c.right, w)
    // The flags stand above their points.
    const [top, bottom] = fit(c.top, c.bottom, h, 24)
    return { left, right, top, bottom }
  }

  /** What the trip needs on screen; the whole country with no trip. */
  function frame(ends: 'both' | 'side'): maplibregl.LngLatBounds {
    const { trip: t, side: s, radiusMi: r } = latest.current
    if (!s) return new maplibregl.LngLatBounds(...US_BOUNDS)
    const b = ends === 'both' || s === 'way' ? boundsOf([t.from, t.to].filter((p) => p != null)) : new maplibregl.LngLatBounds()
    if (s !== 'drop' && t.from) b.extend(boundsAround(t.from.lat, t.from.lon, r))
    if (s !== 'pickup' && t.to) b.extend(boundsAround(t.to.lat, t.to.lon, r))
    return b
  }

  function moveTo(bounds: maplibregl.LngLatBounds, maxZoom = 8): void {
    mapRef.current?.fitBounds(bounds, { padding: padding(), maxZoom, duration: calm() ? 0 : MOVE_MS, essential: false })
  }

  // ---- set up once ----------------------------------------------------------
  useEffect(() => {
    if (!boxRef.current) return
    let gone = false
    let map: maplibregl.Map | null = null
    let frameId = 0

    const start = () => {
      if (gone || !boxRef.current) return
      map = createQuietMap(boxRef.current, latest.current.tone, frame('both'), padding())
      const m = map
      mapRef.current = m
      const label = hoverLabel(m)

      m.on('load', () => {
        if (gone) return
        addTripLayers(m, latest.current.tone)
        repaint(m, basemapLayers(latest.current.tone))
        setReady(true)
      })

      const leave = () => {
        cancelAnimationFrame(frameId)
        label.hide()
        m.getCanvas().style.cursor = ''
      }
      m.on('mousemove', (e) => {
        cancelAnimationFrame(frameId)
        frameId = requestAnimationFrame(() => {
          const hit = featureAt(m, e.point, [...DOT_LAYERS, ...BUBBLE_LAYERS])
          m.getCanvas().style.cursor = hit ? 'pointer' : ''
          if (!hit) return label.hide()
          const p = hit.properties
          const at = maplibregl.LngLat.convert((hit.geometry as GeoJSON.Point).coordinates as [number, number])
          label.show(at, p.cluster_id != null ? [`${Number(p.point_count)} here`, 'Click to zoom in'] : [String(p.name), String(p.sub)])
        })
      })
      m.on('mouseout', leave)
      // What the label pointed at has moved on.
      m.on('movestart', leave)
      m.on('click', (e) => {
        leave()
        const hit = featureAt(m, e.point, [...DOT_LAYERS, ...BUBBLE_LAYERS], tapSlack(e.originalEvent))
        if (!hit) return latest.current.onPick(null)
        if (hit.properties.cluster_id == null) return latest.current.onPick(String(hit.properties.key))
        const at = (hit.geometry as GeoJSON.Point).coordinates as [number, number]
        void clusterSource(m, hit.layer.source)
          .getClusterExpansionZoom(Number(hit.properties.cluster_id))
          .then((zoom) => {
            if (!gone) m.easeTo({ center: at, zoom: zoom + 0.4, padding: { top: 0, right: 0, bottom: 0, left: 0 }, offset: middle(), duration: calm() ? 0 : 600 })
          })
          .catch(() => {})
      })
    }

    /** From the middle of the map to the middle of the part that shows. */
    const middle = (): [number, number] => {
      const c = latest.current.covered()
      return [(c.left - c.right) / 2, (c.top - c.bottom) / 2]
    }

    // Map text is drawn from the page's own font, so wait a moment for it.
    const fonts = Promise.all([document.fonts?.load('400 16px Inter'), document.fonts?.load('600 16px Inter')]).catch(() => {})
    void Promise.race([fonts, new Promise((done) => setTimeout(done, 400))]).then(start)

    return () => {
      gone = true
      cancelAnimationFrame(frameId)
      map?.remove()
      mapRef.current = null
      setReady(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ---- dark or light --------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    repaint(map, [...basemapLayers(tone), ...tripLayers(tone)])
    setPlanes(map, tone)
  }, [tone, ready])

  // ---- dots -----------------------------------------------------------------
  const nearKeys = useMemo(() => new Set(rows.map((r) => r.spot.key)), [rows])
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    const feature = (s: MapSpot, order: number) => point(s.dot, { key: s.key, name: s.name, sub: s.place, known: s.known ? 1 : 0, order })
    const nearest = rows.map((r, i) => feature(r.spot, r.spot.known ? i - 10_000 : i))
    const rest = spots.filter((s) => !nearKeys.has(s.key)).map((s, i) => feature(s, s.known ? i - 10_000 : i))
    setMapData(map, 'near', collect(nearest))
    setMapData(map, 'far', real ? collect(rest) : EMPTY_FEATURES)
    setMapData(map, 'fleet', real ? EMPTY_FEATURES : collect(rest))
    const seenNear = new Set(rows.flatMap((r) => (r.seen ? [`${r.seen.tail}|${r.spot.key}`] : [])))
    setMapData(
      map,
      'seen',
      collect(
        spots.flatMap((s) =>
          s.seen.map((a) =>
            point(a, {
              key: s.key,
              name: `${a.tail} · ${s.name}`,
              sub: a.text,
              air: a.airborne ? 1 : 0,
              turn: a.airborne && a.trackDeg != null ? a.trackDeg : 0,
              near: seenNear.has(`${a.tail}|${s.key}`) ? 1 : 0,
            }),
          ),
        ),
      ),
    )
  }, [spots, rows, nearKeys, real, ready])

  // ---- the area -------------------------------------------------------------
  useEffect(() => {
    if (mapRef.current && ready) setMapData(mapRef.current, 'area', reachArea({ from, to }, side, radiusMi))
  }, [from, to, side, radiusMi, ready])

  // ---- the two ends and the line --------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    const markers = [
      ...(from ? [{ at: from, to: false }] : []),
      ...(to ? [{ at: to, to: true }] : []),
    ].map((m) => new maplibregl.Marker({ element: flag(m.at.code, m.to), anchor: 'bottom', offset: [0, -19] }).setLngLat([m.at.lon, m.at.lat]).addTo(map))
    setMapData(map, 'ends', collect([...(from ? [point(from, { to: 0 })] : []), ...(to ? [point(to, { to: 1 })] : [])]))

    const blocks = [from, to].flatMap((p) => (p ? [point(p, { k: 'flag' }), point(p, { k: 'dot' })] : []))
    let growing = 0
    let offMove = () => {}
    if (from && to) {
      const mid = lineMiddle(from, to)
      const chip = document.createElement('div')
      const miles = chip.appendChild(document.createElement('b'))
      miles.className = 'tmap-miles'
      miles.textContent = milesText(straightMiles(from, to))
      const chipMarker = new maplibregl.Marker({ element: chip, anchor: 'center' }).setLngLat([mid.lon, mid.lat]).addTo(map)
      markers.push(chipMarker)
      blocks.push(point(mid, { k: 'miles' }))
      // On a short line the miles stand beside it, clear of both flags; on a
      // very short one they are left to the card.
      const place = () => {
        const a = map.project([from.lon, from.lat])
        const b = map.project([to.lon, to.lat])
        const [dx, dy] = [Math.abs(a.x - b.x), Math.abs(a.y - b.y)]
        const length = Math.hypot(dx, dy)
        // Away from the lower end, whose flag stands beside the middle.
        const low = a.y > b.y ? a.x - b.x : b.x - a.x
        chipMarker.setOffset(length > 170 ? [0, 0] : dx > dy ? [0, 26] : [low > 0 ? -44 : 44, 0])
        miles.classList.toggle('is-tight', length < 56)
      }
      map.on('move', place)
      offMove = () => void map.off('move', place)
      place()

      setMapData(map, 'route', collect([lineOf(from, to)]))
      const began = performance.now()
      const grow = (now: number) => {
        const share = calm() ? 1 : Math.min(1, (now - began) / 750)
        growRoute(map, 1 - (1 - share) ** 3, latest.current.tone)
        if (share < 1) growing = requestAnimationFrame(grow)
        else miles.classList.add('is-in')
      }
      growing = requestAnimationFrame(grow)
    }
    setMapData(map, 'labels', collect(blocks))
    return () => {
      cancelAnimationFrame(growing)
      offMove()
      for (const m of markers) m.remove()
      if (mapRef.current) setMapData(map, 'route', EMPTY_FEATURES)
    }
  }, [from, to, ready])

  // ---- where to look --------------------------------------------------------
  // New points frame the whole trip. A new side or radius frames that area.
  const framed = useRef<{ from: string; to: string } | null>(null)
  const fromCode = from?.icao ?? ''
  const toCode = to?.icao ?? ''
  useEffect(() => {
    if (!ready) return
    const was = framed.current
    framed.current = { from: fromCode, to: toCode }
    // The map was made looking at the right place.
    if (!was) return
    const sameTrip = was.from === fromCode && was.to === toCode
    if (sameTrip && !real) return
    moveTo(frame(sameTrip ? 'side' : 'both'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromCode, toCode, real, radiusMi, ready])

  // ---- the one that is open, or under the pointer in the list ---------------
  const byKey = useMemo(() => new Map(spots.map((s) => [s.key, s])), [spots])
  const picked = pickedKey ? byKey.get(pickedKey) : undefined
  const hovered = hoverKey && hoverKey !== pickedKey ? byKey.get(hoverKey) : undefined
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    const lit = [picked, hovered].filter((s) => s !== undefined)
    setMapData(map, 'picked', collect(lit.map((s) => point(s.dot, { key: s.key, name: s.name, sub: s.place, known: s.known ? 1 : 0 }))))
    hideNames(map, lit.map((s) => s.key))
    // Their aircraft, tied to their base.
    setMapData(map, 'tether', collect(lit.flatMap((s) => s.seen.map((a) => lineOf(s.dot, a)))))
  }, [picked, hovered, ready])

  // Bring it into view, but leave the map alone when it can already be seen
  // clear of the panel and of both ends.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready || !picked) return
    const at = map.project([picked.dot.lon, picked.dot.lat])
    const pad = padding() as Required<Covered>
    const { clientWidth: w, clientHeight: h } = map.getContainer()
    const inView = at.x > pad.left && at.x < w - pad.right && at.y > pad.top && at.y < h - pad.bottom
    const { from: a, to: b } = latest.current.trip
    const ends = [a, b].filter((p) => p != null)
    const clear = ends.every((p) => {
      const e = map.project([p.lon, p.lat])
      return Math.hypot(e.x - at.x, e.y - at.y) > 44
    })
    if (inView && clear) return
    const closest = ends.sort((x, y) => straightMiles(x, picked.dot) - straightMiles(y, picked.dot))[0]
    const near = closest && straightMiles(closest, picked.dot) < 500 ? [closest] : []
    moveTo(boundsOf([picked.dot, ...near]), Math.max(map.getZoom(), 7.6))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked?.key, ready])

  return <div ref={boxRef} className="tmap-canvas" role="region" aria-label="Map of the trip and who is around it" />
}
