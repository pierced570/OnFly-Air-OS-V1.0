/**
 * Trip requests → the next step for a trip nobody has been asked about yet
 * (portal requests land here): Request quotes, or Award now.
 */

import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  AircraftTailFleetSelect,
  AircraftTypeFleetSelect,
} from '@/components/AircraftFleetSelects'
import { JobKeepLine, useJobPrice } from '@/components/JobKeepLine'
import { OperatorSelect } from '@/components/OperatorSelect'
import {
  isAssignableAircraftTail,
  normalizeAircraftTail,
} from '@/domain/aircraftTail'
import { finderHref } from '@/domain/networkHub'
import { tripRouteIcaos } from '@/domain/tripRouteIcaos'
import { unifyAircraftType } from '@/lib/aircraftTypeCatalog'
import type { DeskOperatorHit } from '@/lib/deskOperatorSearch'
import { awardTripNow, openQuotesForTrip } from '@/lib/newJobFlow'
import { flushPersistTrip, getTrip, payloadKindOf } from '@/lib/tripStore'

const input =
  'mt-1 w-full rounded-md border border-border bg-ink px-3 py-2.5 text-sm text-cream outline-none focus:border-gold placeholder:text-muted'
const label = 'block text-xs font-medium uppercase tracking-wider text-muted'

function moneyInput(v: string): string | null {
  const cleaned = v.replace(/,/g, '')
  return cleaned === '' || /^\d*\.?\d*$/.test(cleaned) ? cleaned : null
}

/**
 * Pickup and delivery airport of the trip. The lane label comes first: a
 * routed trip's first leg is the aircraft repositioning in, not the pickup.
 */
function tripEnds(tripId: string): { from: string; to: string } {
  const trip = getTrip(tripId)
  if (!trip) return { from: '', to: '' }
  const lane = trip.lane
    .split(/→|->|–|—|·/)
    .map((p) => p.trim().toUpperCase())
    .filter((p) => /^[A-Z0-9]{3,4}$/.test(p))
  if (lane.length) return { from: lane[0]!, to: lane[lane.length - 1]! }
  const route = tripRouteIcaos(trip)
  return { from: route[0] ?? '', to: route[route.length - 1] ?? '' }
}

export function NewWorkActions({
  tripId,
  showFinder = true,
  flush = false,
  trailing,
}: {
  tripId: string
  /** Shown at the end of the button row (the card's "More" control). */
  trailing?: ReactNode
  /** The "Who to call" link. Off when the caller shows that link elsewhere. */
  showFinder?: boolean
  /** No gap above — the caller places the buttons in its own row. */
  flush?: boolean
}) {
  const nav = useNavigate()
  const [awarding, setAwarding] = useState(false)
  const [busy, setBusy] = useState<'quotes' | 'award' | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [operator, setOperator] = useState('')
  const [hit, setHit] = useState<DeskOperatorHit | null>(null)
  const [aircraftType, setAircraftType] = useState('')
  const [tail, setTail] = useState('')
  const [vendorCost, setVendorCost] = useState('')
  const [clientPrice, setClientPrice] = useState('')

  const ends = tripEnds(tripId)
  const whoToCall = finderHref({
    from: ends.from || undefined,
    to: ends.to || undefined,
  })

  async function requestQuotes() {
    setError(null)
    setBusy('quotes')
    try {
      await openQuotesForTrip(tripId)
      await flushPersistTrip(tripId)
      // Straight into "Send to operators" — the dispatcher picks who to ask.
      nav(`/dispatch?drawer=offers&focus=${encodeURIComponent(tripId)}&add=1`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open trip offers')
    } finally {
      setBusy(null)
    }
  }

  async function award() {
    setError(null)
    if (!hit) {
      setError('Pick the operator from the list (or add them)')
      return
    }
    setBusy('award')
    try {
      await awardTripNow(tripId, {
        operator: hit,
        tail,
        type_name: aircraftType,
        vendor_cost: Number(vendorCost) || 0,
        client_total: Number(clientPrice) || 0,
      })
      await flushPersistTrip(tripId)
      nav(`/dispatch?drawer=approved&focus=${encodeURIComponent(tripId)}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not award the trip')
    } finally {
      setBusy(null)
    }
  }

  const trip = getTrip(tripId)
  const job = useJobPrice({
    price: clientPrice,
    cost: Number(vendorCost) || 0,
    aircraft: [{ type: aircraftType, tail }],
    payload: trip ? payloadKindOf(trip) : 'cargo',
    route: ends.from && ends.to ? `${ends.from} → ${ends.to}` : null,
    ground: trip?.service_type === 'ground',
  })

  return (
    <div className={flush ? 'min-w-0 space-y-3' : 'mt-3 space-y-3'} data-testid={`new-work-${tripId}`}>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void requestQuotes()}
          disabled={busy != null}
          className="min-h-11 rounded-lg bg-gold px-4 text-sm font-semibold text-ink hover:bg-gold-lt disabled:opacity-60"
        >
          {busy === 'quotes' ? 'Opening…' : 'Request quotes'}
        </button>
        <button
          type="button"
          onClick={() => setAwarding((v) => !v)}
          disabled={busy != null}
          aria-expanded={awarding}
          className="min-h-11 rounded-lg border border-gold/50 px-4 text-sm font-medium text-gold hover:bg-gold/10 disabled:opacity-60"
        >
          Award now
        </button>
        {showFinder ? (
          <Link
            to={whoToCall}
            className="text-sm font-medium text-gold hover:text-gold-lt"
          >
            Who to call →
          </Link>
        ) : null}
        {trailing ? <div className="ml-auto shrink-0">{trailing}</div> : null}
      </div>

      {awarding ? (
        <div className="g-panel g-panel--dense space-y-2" style={{ padding: 14 }}>
          <div className="g-kicker">Award now</div>
          <p className="g-body">
            You already have the operator and the price. This books the trip and
            moves it to Approved — nothing is emailed to the client yet.
          </p>
          <OperatorSelect
            value={operator}
            required
            onChange={(name, picked) => {
              setOperator(name)
              setHit(picked ?? null)
              if (picked?.type_name && !aircraftType.trim()) {
                setAircraftType(
                  unifyAircraftType(picked.type_name) || picked.type_name,
                )
              }
              if (
                picked?.tail &&
                isAssignableAircraftTail(picked.tail) &&
                !tail.trim()
              ) {
                setTail(normalizeAircraftTail(picked.tail))
              }
            }}
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <AircraftTypeFleetSelect
              value={aircraftType}
              operatorName={operator}
              operatorId={hit?.operator_id ?? null}
              onChange={setAircraftType}
            />
            <AircraftTailFleetSelect
              value={tail}
              required
              operatorName={operator}
              operatorId={hit?.operator_id ?? null}
              typeName={aircraftType}
              onChange={(next) => setTail(normalizeAircraftTail(next))}
              onPickAircraft={(ac) => {
                setTail(ac.tail)
                if (ac.type_name) {
                  setAircraftType(unifyAircraftType(ac.type_name) || ac.type_name)
                }
              }}
            />
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className={label}>
              Operator cost ($)
              <input
                type="text"
                inputMode="decimal"
                className={input}
                value={vendorCost}
                placeholder="0.00"
                onChange={(e) => {
                  const v = moneyInput(e.target.value)
                  if (v != null) setVendorCost(v)
                }}
              />
            </label>
            <label className={label}>
              Client price ($)
              <input
                type="text"
                inputMode="decimal"
                className={input}
                value={clientPrice}
                placeholder="0.00"
                onChange={(e) => {
                  const v = moneyInput(e.target.value)
                  if (v != null) setClientPrice(v)
                }}
              />
            </label>
          </div>
          <JobKeepLine job={job} price={clientPrice} onPrice={setClientPrice} />
          <button
            type="button"
            onClick={() => void award()}
            disabled={busy != null}
            className="min-h-11 w-full rounded-lg bg-gold text-sm font-semibold text-ink hover:bg-gold-lt disabled:opacity-60"
          >
            {busy === 'award' ? 'Booking…' : 'Award and book'}
          </button>
        </div>
      ) : null}

      {error ? (
        <p className="rounded-md border border-late/40 bg-late/10 px-3 py-2 text-sm text-late">
          {error}
        </p>
      ) : null}
    </div>
  )
}
