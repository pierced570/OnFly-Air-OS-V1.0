/**
 * Lovable dispatch records → trips on the one trip spine.
 *
 * Each record becomes one trip in the state its own data shows, reached
 * only through the state machine's allowed steps. A trip shared by two
 * operators stays one trip. Money and carrier names stay off the trip row.
 */

import { normalizePo } from '../ledger/poKey'
import { TRANSITIONS, canTransition, type TripState } from '../stateMachine'
import {
  airportCodeOf,
  cellOf,
  isYes,
  nameKey,
  parseDateIso,
  parseMoney,
  stableUuid,
  type CsvRow,
} from './util'

export type TripDraft = {
  id: string
  /** What makes this trip the same trip on the next run: its PO, or date + client + route. */
  key: string
  state: TripState
  /** The allowed steps from a new trip to `state`. */
  state_path: TripState[]
  client_name: string
  po_number: string | null
  flight_date: string | null
  origin: string | null
  destination: string | null
  lane_label: string
  payload_kind: 'cargo' | 'pax' | 'both'
  payload_summary: string
  aircraft_type: string | null
  pay_terms: string | null
  /** Operator 1 first, then operator 2. Used to link the live operators; never written as text on the trip. */
  operator_names: string[]
}

export type DispatchParse = {
  trips: TripDraft[]
  rows: number
  skipped: Array<{ row: number; reason: string }>
  flags: string[]
  counts: {
    two_operators: number
    no_po: number
    bad_dates: number
    same_po_twice: number
    by_state: Partial<Record<TripState, number>>
  }
}

/** The shortest run of allowed steps from a new trip to `target`. */
export function statePathTo(target: TripState): TripState[] {
  const queue: TripState[][] = [['draft']]
  const seen = new Set<TripState>(['draft'])
  while (queue.length) {
    const path = queue.shift()!
    const last = path[path.length - 1]!
    if (last === target) return path
    for (const next of TRANSITIONS[last]) {
      if (seen.has(next) || !canTransition(last, next)) continue
      seen.add(next)
      queue.push([...path, next])
    }
  }
  throw new Error(`No allowed path to state ${target}`)
}

/**
 * Where a finished Lovable record sits in the new app.
 * Not flown yet → booked. Flown, no invoice → delivered. Invoiced → invoiced.
 * Invoiced, client paid in full and operator paid → closed.
 */
export function stateFromDispatch(input: {
  flight_date: string | null
  today: string
  invoice_amount: number | null
  payment_amount: number | null
  vendor_paid: boolean
}): TripState {
  if (input.flight_date && input.flight_date > input.today) return 'booked'
  const invoiced = (input.invoice_amount ?? 0) > 0
  if (!invoiced) return 'delivered'
  const clientPaid = (input.payment_amount ?? 0) >= (input.invoice_amount ?? 0)
  return clientPaid && input.vendor_paid ? 'closed' : 'invoiced'
}

function splitOperators(v: string): string[] {
  return v
    .split(/\s+\+\s+|\s*;\s*|\s+\/\s+/)
    .map((p) => p.trim())
    .filter(Boolean)
}

function payloadKind(text: string): TripDraft['payload_kind'] {
  const pax = /\bpax\b|passenger/i.test(text)
  const cargo = /cargo|freight|lbs?\b|pallet|part|aog|box/i.test(text)
  if (pax && cargo) return 'both'
  return pax ? 'pax' : 'cargo'
}

export function parseDispatchRecords(rows: CsvRow[], today: string): DispatchParse {
  const out: DispatchParse = {
    trips: [],
    rows: rows.length,
    skipped: [],
    flags: [],
    counts: { two_operators: 0, no_po: 0, bad_dates: 0, same_po_twice: 0, by_state: {} },
  }
  const byKey = new Map<string, TripDraft>()

  rows.forEach((row, i) => {
    const n = i + 2 // the header is line 1
    const client = cellOf(row, 'Client')
    const departure = cellOf(row, 'Departure')
    const arrival = cellOf(row, 'Arrival')
    const poText = cellOf(row, 'PO #', 'PO')
    if (!client && !poText && !departure && !arrival) {
      out.skipped.push({ row: n, reason: 'empty row' })
      return
    }
    const dateText = cellOf(row, 'Date')
    const flight_date = parseDateIso(dateText)
    if (dateText && !flight_date) {
      out.counts.bad_dates += 1
      out.flags.push(`Line ${n}: the date does not parse. The trip is kept without a date.`)
    }
    const po = normalizePo(poText)
    if (!po.key) out.counts.no_po += 1
    const origin = airportCodeOf(departure)
    const destination = airportCodeOf(arrival)
    const key = po.key
      ? `po:${po.key}`
      : `row:${flight_date ?? ''}|${nameKey(client)}|${nameKey(departure)}|${nameKey(arrival)}`
    const operators = splitOperators(cellOf(row, 'Vendor'))

    const existing = byKey.get(key)
    if (existing) {
      // Same trip again. A different operator on it is operator 2 — still one trip.
      const fresh = operators.filter((o) => !existing.operator_names.some((x) => nameKey(x) === nameKey(o)))
      if (fresh.length) {
        existing.operator_names.push(...fresh)
      } else {
        out.counts.same_po_twice += 1
        out.flags.push(`Line ${n}: the same trip is listed twice. Kept once.`)
      }
      return
    }

    const state = stateFromDispatch({
      flight_date,
      today,
      invoice_amount: parseMoney(cellOf(row, 'Invoice Amt')),
      payment_amount: parseMoney(cellOf(row, 'Payment Amt')),
      vendor_paid: isYes(cellOf(row, 'Vendor Paid?')),
    })
    const payload = cellOf(row, 'PAX+Cargo')
    const trip: TripDraft = {
      id: stableUuid('trip', key),
      key,
      state,
      state_path: statePathTo(state),
      client_name: client,
      po_number: po.written || null,
      flight_date,
      origin,
      destination,
      lane_label:
        origin && destination
          ? `${origin} → ${destination}`
          : [departure, arrival].filter(Boolean).join(' → '),
      payload_kind: payloadKind(payload),
      payload_summary: payload,
      aircraft_type: cellOf(row, 'Aircraft') || null,
      pay_terms: cellOf(row, 'Pay Terms') || null,
      operator_names: operators,
    }
    byKey.set(key, trip)
    out.trips.push(trip)
  })

  for (const t of out.trips) {
    if (t.operator_names.length > 1) out.counts.two_operators += 1
    if (t.operator_names.length > 2) {
      out.flags.push('A trip names more than two operators. Only the first two are linked.')
    }
    out.counts.by_state[t.state] = (out.counts.by_state[t.state] ?? 0) + 1
  }
  return out
}
