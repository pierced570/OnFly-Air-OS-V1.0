/**
 * Under the client price while a job is being priced: what OnFly keeps after
 * the operator and the federal excise tax. Dispatcher only, never the client.
 */

import { useMemo, useState, useSyncExternalStore } from 'react'
import { jobPrice, type JobPrice } from '@/domain/jobPrice'
import { formatCents, toCents } from '@/domain/ledger/money'
import type { TripTaxPayload } from '@/domain/ledger/tripTax'
import { watchTaxInputs, weightOfAssignment } from '@/lib/ledgerWeights'
import { getTaxRates } from '@/lib/taxRatesStore'

export type JobAircraft = { type: string; tail: string }

let version = 0
const subscribe = (fn: () => void) =>
  watchTaxInputs(() => {
    version++
    fn()
  })
const getVersion = () => version

/** The price worked out with the aircraft weights on file. Null until a price is typed. */
export function useJobPrice(input: {
  price: string
  cost: number
  aircraft: JobAircraft[]
  payload: TripTaxPayload
  route: string | null
  ground: boolean
}): JobPrice | null {
  const seen = useSyncExternalStore(subscribe, getVersion, getVersion)
  const { price, cost, payload, route, ground } = input
  const aircraftKey = JSON.stringify(input.aircraft)
  return useMemo(() => {
    const client = Number(price)
    if (!(client > 0)) return null
    return jobPrice({
      client_price_cents: toCents(client),
      operator_cost_cents: toCents(cost),
      aircraft_mtow_lbs: (JSON.parse(aircraftKey) as JobAircraft[]).map((a) =>
        weightOfAssignment({ tail: a.tail || null, aircraft_type: a.type || null }),
      ),
      payload_kind: payload,
      route,
      ground,
      rates: getTaxRates(),
    })
    // `seen` changes when the weights or the tax table arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [price, cost, aircraftKey, payload, route, ground, seen])
}

function whyLine(p: JobPrice): string {
  const t = p.tax
  if (!t) return ''
  if (t.kind === 'taxed') return `${formatCents(t.cents ?? 0)} of the price is FET.`
  if (t.kind === 'under_weight') return `No FET on this aircraft (6,000 lb or under).`
  if (t.kind === 'weight_unknown') return 'FET not counted: pick an aircraft whose weight is on file.'
  if (t.kind === 'mixed_weights') return 'FET not counted: only one of these aircraft is over 6,000 lb.'
  if (t.kind === 'international') return 'FET not counted: this trip leaves the US.'
  return ''
}

export function JobKeepLine(props: {
  job: JobPrice | null
  /** The price box as it stands. */
  price: string
  onPrice: (next: string) => void
}) {
  const { job } = props
  /** The price this button last set. The tax is already on it, so it is not offered again. */
  const [added, setAdded] = useState<string | null>(null)
  if (!job) return null
  const why = whyLine(job)
  const next = job.with_tax_added_cents
  return (
    <div
      className="space-y-1.5 rounded-md border border-border bg-surface-2 px-3 py-2.5"
      data-testid="job-keep"
      data-tax={job.tax?.kind ?? 'none'}
    >
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm text-muted">You keep</span>
        <span className={`avionic text-lg ${job.keep_cents < 0 ? 'text-late' : 'text-cream'}`}>
          {formatCents(job.keep_cents)}
        </span>
      </div>
      <p className={`text-xs ${job.tax_unknown ? 'text-gold' : 'text-muted'}`}>
        {why} Before the investor&apos;s fee.
      </p>
      {next != null && added !== props.price ? (
        <button
          type="button"
          className="min-h-11 w-full rounded-md border border-gold/50 px-3 text-sm font-medium text-gold hover:border-gold"
          onClick={() => {
            const value = String(next / 100)
            setAdded(value)
            props.onPrice(value)
          }}
          data-testid="job-add-fet"
        >
          Add FET on top: {formatCents(next)}
        </button>
      ) : null}
    </div>
  )
}
