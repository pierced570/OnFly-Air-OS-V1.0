/**
 * Find a van or courier: type the pickup airport or city and the one list —
 * carriers from the federal file plus the couriers already on the Ground tab —
 * comes back nearest first, with approved couriers and good first calls on top.
 *
 * The same carriers can be seen on a map (List / Map switch), with the same
 * filters.
 *
 * The carrier file is loaded only when this screen opens. Internal only.
 */

import { Suspense, lazy, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  GROUND_CARRIER_TYPES,
  GROUND_SEARCH_RADIUS_MI,
  NO_GROUND_FILTERS,
  carrierTypeShort,
  rankGroundListings,
  type GroundFilters,
  type GroundOrigin,
} from '@/domain/groundCarriers'
import type { GroundVendor } from '@/domain/groundVendors'
import {
  getGroundCallSummaries,
  groundAirportPoint,
  groundCarrierPackState,
  listGroundListings,
  loadGroundCarriers,
  resolveGroundOrigin,
  subscribeGroundDirectory,
} from '@/lib/groundCarrierStore'
import { GroundCarrierCard } from './GroundCarrierCard'
import { GroundTypeDot } from './GroundTypeDot'
import { VanIcon } from './groundUi'
import '@/styles/ground.css'

const GroundMap = lazy(() => import('./GroundMap'))

const PAGE = 12
const WIDE_RADIUS_MI = 300

export function GroundFinder(props: {
  /** Start with this pickup (airport code or city). */
  initialPickup?: string | null
  /** Open the courier row behind a card (where approval happens). */
  onEditVendor?: (vendor: GroundVendor) => void
  /** Extra buttons for the header: add a courier, copy the sign-up link. */
  actions?: ReactNode
  /** Tells the page which airport is being searched, so it can show forklifts there. */
  onOriginChange?: (origin: GroundOrigin | null) => void
  /** Shown between the search and the list (drive time, forklifts at the pickup). */
  children?: ReactNode
}) {
  const [params, setParams] = useSearchParams()
  const onMap = params.get('view') === 'map'
  const [pickup, setPickup] = useState(() => (props.initialPickup ?? params.get('at') ?? '').trim())
  const [filters, setFilters] = useState<GroundFilters>(NO_GROUND_FILTERS)
  const [wide, setWide] = useState(false)
  const [shown, setShown] = useState(PAGE)

  useEffect(() => {
    void loadGroundCarriers()
  }, [])

  const listings = useSyncExternalStore(subscribeGroundDirectory, listGroundListings, listGroundListings)
  const calls = useSyncExternalStore(subscribeGroundDirectory, getGroundCallSummaries, getGroundCallSummaries)
  const packState = groundCarrierPackState()

  const origin = useMemo(() => (pickup.trim().length >= 3 ? resolveGroundOrigin(pickup) : null), [pickup])
  const { onOriginChange } = props
  useEffect(() => {
    onOriginChange?.(origin)
  }, [origin, onOriginChange])

  function setView(map: boolean) {
    const p = new URLSearchParams(params)
    if (map) p.set('view', 'map')
    else p.delete('view')
    setParams(p, { replace: true })
  }

  const radius = wide ? WIDE_RADIUS_MI : GROUND_SEARCH_RADIUS_MI
  const base = useMemo(
    () =>
      rankGroundListings(listings, origin, { ...filters, type: 'all' }, {
        airportPoint: groundAirportPoint,
        radiusMi: radius,
      }),
    [listings, origin, filters, radius],
  )
  // The map shows the whole country, so distance does not cut anyone.
  const everywhere = useMemo(
    () => (onMap ? rankGroundListings(listings, null, { ...filters, type: 'all' }, { airportPoint: groundAirportPoint }) : []),
    [onMap, listings, filters],
  )
  const typeCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of onMap ? everywhere : base) m.set(r.listing.type, (m.get(r.listing.type) ?? 0) + 1)
    return m
  }, [base, onMap, everywhere])
  const ranked = useMemo(
    () => (filters.type === 'all' ? base : base.filter((r) => r.listing.type === filters.type)),
    [base, filters.type],
  )
  const mapRows = useMemo(
    () => (filters.type === 'all' ? everywhere : everywhere.filter((r) => r.listing.type === filters.type)),
    [everywhere, filters.type],
  )
  const onFile = useMemo(() => listings.filter((l) => l.active || l.source !== 'file').length, [listings])
  const goodFirst = ranked.filter((r) => r.listing.goodFirstCall).length
  const visible = ranked.slice(0, shown)
  const typed = pickup.trim().length >= 3

  function patch(p: Partial<GroundFilters>) {
    setFilters((f) => ({ ...f, ...p }))
    setShown(PAGE)
  }

  return (
    <section className="gnd" data-testid="ground-finder">
      <div className="gnd-glass gnd-section">
        <div className="gnd-van-head">
          <span className="gnd-van-ico">
            <VanIcon size={22} />
          </span>
          <div className="gnd-van-title">
            <div className="gnd-eyebrow">Vans and couriers</div>
            <h3 className="gnd-h">Who is near the pickup?</h3>
          </div>
          {props.actions ? <div className="gnd-row">{props.actions}</div> : null}
        </div>

        <div className="gnd-grid2">
          <label className="gnd-field full">
            <span>Pickup airport or city</span>
            <input
              className="gnd-input gnd-input--big"
              value={pickup}
              onChange={(e) => {
                setPickup(e.target.value)
                setShown(PAGE)
              }}
              placeholder="CAK or Akron, OH"
              autoComplete="off"
              autoCapitalize="characters"
              data-testid="ground-finder-pickup"
            />
          </label>
          <label className="gnd-field full">
            <span>Name, MC or DOT number, phone</span>
            <input
              className="gnd-input"
              value={filters.query}
              onChange={(e) => patch({ query: e.target.value })}
              placeholder="Optional"
              autoComplete="off"
              data-testid="ground-finder-query"
            />
          </label>
        </div>

        <div className={onMap ? 'gnd-row' : 'gnd-scroll gnd-scroll--wrap'} role="group" aria-label="Type of carrier">
          <button
            type="button"
            className={filters.type === 'all' ? 'gnd-chipbtn is-on' : 'gnd-chipbtn'}
            aria-pressed={filters.type === 'all'}
            onClick={() => patch({ type: 'all' })}
            data-testid="ground-type-all"
          >
            All <span className="n">{onMap ? everywhere.length : base.length}</span>
          </button>
          {GROUND_CARRIER_TYPES.map((t) => (
            <button
              key={t}
              type="button"
              className={filters.type === t ? 'gnd-chipbtn is-on' : 'gnd-chipbtn'}
              aria-pressed={filters.type === t}
              onClick={() => patch({ type: filters.type === t ? 'all' : t })}
              data-testid="ground-type"
            >
              <GroundTypeDot type={t} />
              {carrierTypeShort(t)} <span className="n">{typeCounts.get(t) ?? 0}</span>
            </button>
          ))}
        </div>

        <div className="gnd-scroll" role="group" aria-label="Must have">
          <button
            type="button"
            className={filters.hazmat ? 'gnd-chipbtn is-on' : 'gnd-chipbtn'}
            aria-pressed={filters.hazmat}
            onClick={() => patch({ hazmat: !filters.hazmat })}
            data-testid="ground-filter-hazmat"
          >
            Hazmat
          </button>
          <button
            type="button"
            className={filters.liftgate ? 'gnd-chipbtn is-on' : 'gnd-chipbtn'}
            aria-pressed={filters.liftgate}
            onClick={() => patch({ liftgate: !filters.liftgate })}
            data-testid="ground-filter-liftgate"
          >
            Has liftgate
          </button>
          <button
            type="button"
            className={filters.night ? 'gnd-chipbtn is-on' : 'gnd-chipbtn'}
            aria-pressed={filters.night}
            onClick={() => patch({ night: !filters.night })}
            data-testid="ground-filter-night"
          >
            Answers at night
          </button>
        </div>

        <div className="gnd-row gnd-row--between">
          <span className="gnd-body" data-testid="ground-finder-summary">
            {packState === 'loading' || packState === 'idle'
              ? 'Loading the carrier list…'
              : onMap && (origin || !typed)
                ? `${mapRows.length.toLocaleString('en-US')} on the map${origin ? `, ring is 50 miles round ${origin.label}` : ''}`
              : origin
                ? `${ranked.length} within ${radius} mi of ${origin.label}${goodFirst ? ` · ${goodFirst} good first calls` : ''}`
                : typed
                  ? `Cannot place "${pickup.trim()}" — try an airport code, or City, ST`
                  : `${ranked.length.toLocaleString('en-US')} on the list — type a pickup to sort by distance`}
          </span>
          {origin && !onMap ? (
            <button type="button" className="gnd-link" onClick={() => setWide((v) => !v)} data-testid="ground-finder-wide">
              {wide ? `Back to ${GROUND_SEARCH_RADIUS_MI} mi` : `Look wider (${WIDE_RADIUS_MI} mi)`}
            </button>
          ) : null}
        </div>
        {filters.liftgate || filters.night ? (
          <div className="gnd-sub">
            Nobody has been asked yet for most of these, so they stay on the list and are flagged. A known
            "No" is left out.
          </div>
        ) : null}
        {packState === 'failed' ? (
          <div className="gnd-banner gnd-banner--stop" role="alert">
            The carrier list did not load. Your own couriers still show.
          </div>
        ) : null}
      </div>

      <div className="gnd-seg gnd-viewseg" role="group" aria-label="List or map">
        <button type="button" className={onMap ? '' : 'is-on'} aria-pressed={!onMap} onClick={() => setView(false)}>
          List
        </button>
        <button type="button" className={onMap ? 'is-on' : ''} aria-pressed={onMap} onClick={() => setView(true)} data-testid="ground-view-map">
          Map
        </button>
      </div>

      {onMap ? null : props.children}

      {onMap ? (
        <Suspense fallback={<div className="gnd-sub">Loading the map…</div>}>
          <GroundMap
            rows={mapRows}
            total={onFile}
            origin={origin}
            calls={calls}
            onEditVendor={props.onEditVendor}
          />
        </Suspense>
      ) : visible.length === 0 && packState === 'ready' ? (
        <div className="gnd-glass gnd-section" data-testid="ground-finder-empty">
          <div className="gnd-body">
            {origin
              ? `Nobody on file within ${radius} mi of ${origin.label} with those filters. Look wider, or add a courier you know.`
              : 'Nobody matches that search.'}
          </div>
        </div>
      ) : (
        <div className="gnd-list">
          {visible.map((r, i) => (
            <GroundCarrierCard
              key={r.listing.key}
              ranked={r}
              rank={i + 1}
              originLabel={origin?.label ?? ''}
              calls={calls.get(r.listing.key)}
              onEditVendor={props.onEditVendor}
            />
          ))}
        </div>
      )}

      {!onMap && ranked.length > shown ? (
        <button
          type="button"
          className="gnd-btn"
          onClick={() => setShown((n) => n + PAGE)}
          data-testid="ground-finder-more"
        >
          Show {Math.min(PAGE, ranked.length - shown)} more · {ranked.length - shown} left
        </button>
      ) : null}
    </section>
  )
}

export default GroundFinder
