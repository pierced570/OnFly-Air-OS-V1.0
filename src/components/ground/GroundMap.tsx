/**
 * Ground carriers on a map: vans, couriers, expedite and hot shot, each at its
 * base city, merged into count bubbles that split as you zoom in. Tap a dot
 * for its card, or type a pickup to see who is within 50 miles.
 *
 * Internal only. A carrier here is a lead until a person approves it, and
 * nothing on this screen calls or texts anyone by itself.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import maplibregl from 'maplibre-gl'
import '@/styles/operator-finder.css'
import '@/styles/finder-map-live.css'
import {
  carrierTypeShort,
  groundListingPhone,
  type GroundCallSummary,
  type GroundListing,
  type GroundOrigin,
  type RankedGroundListing,
} from '@/domain/groundCarriers'
import {
  buildGroundPins,
  groundMapLine,
  groundPinsWithin,
  groundPlaceLine,
  groundTypeColor,
  groundTypeLetter,
  groundVehicleLine,
  type GroundPin,
} from '@/domain/groundMap'
import type { GroundVendor } from '@/domain/groundVendors'
import { boundsAround, EMPTY_FEATURES, MAP_RING_MI, ringAround } from '@/domain/mapGeo'
import { groundAirportPoint } from '@/lib/groundCarrierStore'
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
  MAP_INK,
  pinElement,
  setMapData,
  setPickedSpot,
  tapSlack,
} from '@/pages/network/map/darkMap'
import { GroundCarrierCard } from './GroundCarrierCard'
import { GroundTypeDot } from './GroundTypeDot'
import { PhoneIcon, telHref } from './groundUi'

const MAX_ROWS = 100

function StatusChip({ listing: l }: { listing: GroundListing }) {
  if (l.status === 'approved') return <span className="gnd-chip gnd-chip--green">Approved</span>
  if (l.status === 'declined') return <span className="gnd-chip gnd-chip--red">Declined</span>
  if (l.status === 'want') return <span className="gnd-chip gnd-chip--gold">Wanted, not approved</span>
  return <span className="gnd-chip">Lead, not approved</span>
}

function PinCard({ pin, onOpen, onClose }: { pin: GroundPin; onOpen: (l: GroundListing) => void; onClose?: () => void }) {
  const l = pin.listing
  const { phone } = groundListingPhone(l)
  const href = phone ? telHref(phone) : null
  return (
    <section className="gnd-mapcard" aria-label={l.name} data-testid="ground-map-card">
      {onClose && (
        <button type="button" className="x" aria-label="Close" onClick={onClose}>
          ×
        </button>
      )}
      <h4>{l.name}</h4>
      <div className="gnd-sub">{groundPlaceLine(pin)}</div>
      <div className="gnd-row">
        <span className="gnd-typeline">
          <GroundTypeDot type={l.type} /> {carrierTypeShort(l.type)}
        </span>
        <StatusChip listing={l} />
      </div>
      <div className="gnd-body">{groundVehicleLine(l)}</div>
      {href ? (
        <a className="gnd-btn gnd-btn--gold" href={href} aria-label={`Call ${l.name}, ${phone}`}>
          <PhoneIcon size={16} /> Call {phone}
        </a>
      ) : (
        <div className="gnd-sub">{phone || 'No phone on file yet.'}</div>
      )}
      <button type="button" className="gnd-link" onClick={() => onOpen(l)}>
        Open full card
      </button>
    </section>
  )
}

function PinRow({ pin, miles, onPick }: { pin: GroundPin; miles?: number; onPick: (p: GroundPin) => void }) {
  const l = pin.listing
  return (
    <button type="button" className="gnd-maprow" onClick={() => onPick(pin)}>
      <GroundTypeDot type={l.type} />
      <span className="body">
        <b>{l.name}</b>
        <span className="gnd-sub">
          {carrierTypeShort(l.type)} · {[l.city, l.state].filter(Boolean).join(', ') || 'City not on file'}
        </span>
      </span>
      {miles != null && <span className="gnd-mono gnd-mute">{Math.round(miles)} mi</span>}
    </button>
  )
}

function addCarrierLayers(map: maplibregl.Map): void {
  addClusteredSource(map, 'g')
  // Hollow = drawn at the nearest airport because its town could not be placed.
  map.addLayer({
    id: 'g-dot',
    type: 'circle',
    source: 'g',
    filter: ['!', ['has', 'point_count']],
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 5.5, 7, 8, 11, 10],
      'circle-color': ['case', ['==', ['get', 'rough'], 1], MAP_INK, ['get', 'col']],
      'circle-stroke-color': ['case', ['==', ['get', 'rough'], 1], ['get', 'col'], 'rgba(244,242,236,.9)'],
      'circle-stroke-width': ['case', ['==', ['get', 'rough'], 1], 2.4, 1.3],
    },
  })
  map.addLayer({
    id: 'g-letter',
    type: 'symbol',
    source: 'g',
    minzoom: 6,
    filter: ['!', ['has', 'point_count']],
    layout: {
      'text-field': ['get', 'letter'],
      'text-font': MAP_FONT,
      'text-size': ['interpolate', ['linear'], ['zoom'], 6, 9, 11, 12],
      'text-allow-overlap': true,
      'text-ignore-placement': true,
    },
    paint: { 'text-color': '#fff', 'text-halo-color': 'rgba(12,12,14,.55)', 'text-halo-width': 0.8 },
  })
  map.addLayer({
    id: 'g-name',
    type: 'symbol',
    source: 'g',
    minzoom: 8,
    filter: ['!', ['has', 'point_count']],
    layout: {
      'text-field': ['get', 'name'],
      'text-font': MAP_FONT,
      'text-size': 12,
      'text-anchor': 'left',
      'text-offset': [1.15, 0],
      'text-justify': 'left',
      'text-max-width': 11,
    },
    paint: { 'text-color': MAP_CREAM, 'text-halo-color': 'rgba(12,12,14,.95)', 'text-halo-width': 1.6 },
  })
  addClusterLayers(map, 'g')
}

export default function GroundMap({
  rows,
  total,
  origin,
  calls,
  onEditVendor,
}: {
  /** Every carrier that passes the filters, wherever it is. */
  rows: RankedGroundListing[]
  /** How many are on file before any filter. */
  total: number
  origin: GroundOrigin | null
  calls: ReadonlyMap<string, GroundCallSummary>
  /** Open the courier row behind a card (where approval happens). */
  onEditVendor?: (vendor: GroundVendor) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const [ready, setReady] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const [group, setGroup] = useState<string[] | null>(null)
  /** The carrier whose full card (call log, facts) is open under the map. */
  const [fullKey, setFullKey] = useState<string | null>(null)
  const fullRef = useRef<HTMLDivElement>(null)
  const [hoverKey, setHoverKey] = useState<string | null>(null)

  const { pins, unplaced } = useMemo(() => buildGroundPins(rows, groundAirportPoint), [rows])
  const byKey = useMemo(() => new Map(pins.map((p) => [p.key, p])), [pins])
  const near = useMemo(
    () => (origin ? groundPinsWithin(pins, origin, MAP_RING_MI, groundAirportPoint) : []),
    [pins, origin],
  )

  // ---- map setup (once) ---------------------------------------------------
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    const map = createDarkMap(containerRef.current)
    mapRef.current = map
    let frame = 0
    let gone = false
    const label = hoverLabel(map)
    const layers = ['g-dot', 'g-bubble']

    map.on('load', () => {
      addRingLayer(map)
      addCarrierLayers(map)
      addPickedLayer(map)
      setReady(true)
    })
    const leave = () => {
      cancelAnimationFrame(frame)
      label.hide()
      setHoverKey(null)
      map.getCanvas().style.cursor = ''
    }
    map.on('mousemove', (e) => {
      cancelAnimationFrame(frame)
      const { point, lngLat } = e
      frame = requestAnimationFrame(() => {
        const hit = featureAt(map, point, layers)
        map.getCanvas().style.cursor = hit ? 'pointer' : ''
        setHoverKey(hit?.layer.id === 'g-dot' ? String(hit.properties.key) : null)
        if (!hit) label.hide()
        else if (hit.layer.id === 'g-dot') label.show(lngLat, [String(hit.properties.name), String(hit.properties.what)])
        else label.show(lngLat, [`${Number(hit.properties.point_count)} carriers`, 'Tap to see who'])
      })
    })
    map.on('mouseout', leave)
    map.on('click', (e) => {
      leave()
      const hit = featureAt(map, e.point, layers, tapSlack(e.originalEvent))
      if (hit?.layer.id === 'g-dot') {
        setPicked(String(hit.properties.key))
        return
      }
      setPicked(null)
      if (!hit) {
        setGroup(null)
        return
      }
      const id = Number(hit.properties.cluster_id)
      const src = clusterSource(map, 'g')
      const at = (hit.geometry as GeoJSON.Point).coordinates as [number, number]
      void Promise.all([src.getClusterExpansionZoom(id), src.getClusterLeaves(id, Number(hit.properties.point_count), 0)])
        .then(([zoom, leaves]) => {
          if (gone) return
          setGroup(leaves.map((l) => String(l.properties?.key)))
          map.easeTo({ center: at, zoom: zoom + 0.3, duration: 500 })
        })
        .catch(() => {})
    })
    return () => {
      gone = true
      cancelAnimationFrame(frame)
      map.remove()
      mapRef.current = null
      setReady(false)
    }
  }, [])

  // ---- carriers -----------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    setMapData(map, 'g', {
      type: 'FeatureCollection',
      features: pins.map((p) => ({
        type: 'Feature',
        properties: {
          key: p.key,
          name: p.listing.name,
          what: `${carrierTypeShort(p.listing.type)} · ${[p.listing.city, p.listing.state].filter(Boolean).join(', ')}`,
          letter: groundTypeLetter(p.listing.type),
          col: groundTypeColor(p.listing.type),
          rough: p.rough ? 1 : 0,
          known: p.listing.status === 'approved' || p.listing.status === 'want' ? 1 : 0,
        },
        geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
      })),
    })
  }, [pins, ready])

  // ---- the pickup and its ring --------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    setMapData(map, 'ring', origin ? ringAround(origin.lat, origin.lon, MAP_RING_MI) : EMPTY_FEATURES)
    if (!origin) return
    const marker = new maplibregl.Marker({ element: pinElement(origin.label, false), anchor: 'bottom', offset: [0, -11] })
      .setLngLat([origin.lon, origin.lat])
      .addTo(map)
    map.fitBounds(boundsAround(origin.lat, origin.lon, MAP_RING_MI), { padding: 24, duration: 500 })
    setGroup(null)
    setPicked(null)
    return () => {
      marker.remove()
    }
  }, [origin, ready])

  // ---- the pin whose card is open -----------------------------------------
  const pickedPin = picked ? (byKey.get(picked) ?? null) : null
  useEffect(() => {
    if (mapRef.current && ready) setPickedSpot(mapRef.current, pickedPin)
  }, [pickedPin, ready])
  // On a phone the card opens under the map: bring it into view.
  useEffect(() => {
    if ((picked || group) && window.innerWidth < 1000) cardRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [picked, group])

  function pickFromList(p: GroundPin) {
    setPicked(p.key)
    mapRef.current?.easeTo({ center: [p.lon, p.lat], zoom: Math.max(mapRef.current.getZoom(), CLUSTER_MAX_ZOOM + 1), duration: 600 })
  }

  useEffect(() => {
    if (fullKey) fullRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [fullKey])
  const full = fullKey ? (rows.find((r) => r.listing.key === fullKey) ?? null) : null
  const openFull = (l: GroundListing) => setFullKey(l.key)

  const hovered = hoverKey ? byKey.get(hoverKey) : null
  const groupPins = group?.flatMap((k) => byKey.get(k) ?? []) ?? null
  const shownRows = groupPins ? groupPins.map((pin) => ({ pin, miles: undefined })) : near.map((pin) => ({ pin, miles: pin.miles }))

  return (
    <div className="gnd-mapwrap" data-testid="ground-map">
      <div className="opf gnd-mapbox">
        <div className="opf-map" ref={containerRef} role="region" aria-label="Map of ground carriers" />
      </div>
      <aside className="gnd-glass gnd-mapside" aria-live="polite">
        <div ref={cardRef}>
          {pickedPin ? (
            <PinCard pin={pickedPin} onOpen={openFull} onClose={() => setPicked(null)} />
          ) : hovered ? (
            <PinCard pin={hovered} onOpen={openFull} />
          ) : null}
        </div>
        {groupPins || origin ? (
          <>
            <div className="gnd-row gnd-row--between">
              <span className="gnd-kicker">
                {groupPins ? `${groupPins.length} carriers here` : `${near.length} within ${MAP_RING_MI} miles of ${origin!.label}`}
              </span>
              {groupPins && origin && (
                <button type="button" className="gnd-link" onClick={() => setGroup(null)}>
                  Back to {origin.label}
                </button>
              )}
            </div>
            <div className="gnd-maplist">
              {shownRows.slice(0, MAX_ROWS).map(({ pin, miles }) => (
                <PinRow key={pin.key} pin={pin} miles={miles} onPick={pickFromList} />
              ))}
              {shownRows.length === 0 && <div className="gnd-sub">Nobody here with these filters.</div>}
              {shownRows.length > MAX_ROWS && <div className="gnd-sub">Showing the first {MAX_ROWS}. Zoom in to narrow it down.</div>}
            </div>
          </>
        ) : pickedPin || hovered ? null : (
          <div className="gnd-sub">Tap a dot or a number to see who it is. Type a pickup above to see who is within {MAP_RING_MI} miles.</div>
        )}
      </aside>
      <div className="gnd-mapfoot">
        <div className="gnd-sub" data-testid="ground-map-count">
          {groundMapLine(pins, total, unplaced.length)}
        </div>
      </div>
      {full && (
        <div className="gnd-mapfull" ref={fullRef}>
          <GroundCarrierCard
            key={full.listing.key}
            ranked={full}
            rank={1}
            originLabel={origin?.label ?? ''}
            calls={calls.get(full.listing.key)}
            onEditVendor={onEditVendor}
          />
          <button type="button" className="gnd-btn" onClick={() => setFullKey(null)}>
            Close
          </button>
        </div>
      )}
    </div>
  )
}
