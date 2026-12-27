/**
 * Routes operators repeat — from 30 days of flight tracking.
 *
 * A route flown on eight or more days is almost certainly someone else's
 * contract. If it touches the pickup, or it usually leaves around the time the
 * part is ready, the plane is probably busy: the call card says so.
 *
 * Tracking shows where a plane has been, never that it is available — and
 * nothing here is a reason to go around an operator OnFly works with.
 */

import { DateTime } from 'luxon'
import { samePlace, type PlaceLookup } from '@/domain/finderPlaces'
import { trackingDay } from '@/domain/operatorDirectory'
import { CONTRACT_RUN, ROUTE_PATTERNS, type RoutePack, type RoutePattern } from '@/domain/operatorIntelPack'

export type OperatorRoute = {
  operatorKey: string
  /** Airport codes as the tracking file has them. */
  a: string
  b: string
  nm: number
  flights: number
  daysFlown: number
  aToB: number
  bToA: number
  /** Usual first departure, hour of the day in US Eastern time; -1 when unknown. */
  startHourEt: number
  weekendFlights: number
  tails: string[]
  /** YYYY-MM-DD. */
  lastFlown: string
  pattern: RoutePattern
}

export function decodeRoutes(pack: RoutePack, trackingFrom?: string | null): OperatorRoute[] {
  return pack.routes.map((r) => ({
    operatorKey: r[0],
    a: r[1],
    b: r[2],
    nm: r[3],
    flights: r[4],
    daysFlown: r[5],
    aToB: r[6],
    bToA: r[7],
    startHourEt: r[8],
    weekendFlights: r[9],
    tails: r[10] ? r[10].split(',') : [],
    lastFlown: trackingDay(trackingFrom ?? undefined, r[11]),
    pattern: ROUTE_PATTERNS[r[12]] ?? 'A few times',
  }))
}

export function groupRoutesByOperator(routes: readonly OperatorRoute[]): Map<string, OperatorRoute[]> {
  const map = new Map<string, OperatorRoute[]>()
  for (const r of routes) {
    const list = map.get(r.operatorKey)
    if (list) list.push(r)
    else map.set(r.operatorKey, [r])
  }
  for (const list of map.values()) list.sort((x, y) => y.daysFlown - x.daysFlown || y.flights - x.flights)
  return map
}

/** "5 AM ET". */
export function formatHourEt(hour: number): string {
  if (hour < 0 || hour > 23) return ''
  const h = hour % 12 === 0 ? 12 : hour % 12
  return `${h} ${hour < 12 ? 'AM' : 'PM'} ET`
}

/** A start this close to the ready time counts as the same hour. */
export const BUSY_WINDOW_HOURS = 2

export type RouteWarning = {
  route: OperatorRoute
  /** The run starts or ends at the pickup. */
  touchesPickup: boolean
  /** The run usually leaves around the time the part is ready. */
  busyAtReadyTime: boolean
  /** Ready-made line for the card. */
  text: string
}

/** Hour of the day and weekend flag in US Eastern time for an ISO instant. */
export function easternHour(iso: string | null | undefined): { hour: number; weekend: boolean } | null {
  if (!iso) return null
  const t = DateTime.fromISO(iso, { zone: 'utc' }).setZone('America/New_York')
  if (!t.isValid) return null
  return { hour: t.hour, weekend: t.weekday >= 6 }
}

function hoursApart(a: number, b: number): number {
  const d = Math.abs(a - b) % 24
  return Math.min(d, 24 - d)
}

/**
 * Warnings for one operator on one trip: every contract run that touches the
 * pickup, or that usually starts within two hours of the ready time. A run
 * that never flies weekends does not warn about a weekend trip.
 */
export function routeWarnings(
  routes: readonly OperatorRoute[] | undefined,
  trip: { pickupCode: string | null; readyAt?: string | null },
  lookup: PlaceLookup,
): RouteWarning[] {
  if (!routes?.length) return []
  const ready = easternHour(trip.readyAt)
  const out: RouteWarning[] = []
  for (const route of routes) {
    if (route.pattern !== CONTRACT_RUN) continue
    const touchesPickup =
      trip.pickupCode != null &&
      (samePlace(lookup, route.a, trip.pickupCode) || samePlace(lookup, route.b, trip.pickupCode))
    const weekdayOnly = route.weekendFlights === 0
    const busyAtReadyTime =
      ready != null &&
      route.startHourEt >= 0 &&
      !(ready.weekend && weekdayOnly) &&
      hoursApart(ready.hour, route.startHourEt) <= BUSY_WINDOW_HOURS
    if (!touchesPickup && !busyAtReadyTime) continue
    const when = route.startHourEt >= 0 ? `, usually from ${formatHourEt(route.startHourEt)}` : ''
    const planes = route.tails.length === 1 ? '1 plane' : `${route.tails.length}${route.tails.length >= 8 ? '+' : ''} planes`
    const run = `Runs ${route.a}–${route.b} on ${route.daysFlown} of 30 days${when} (${planes})`
    const text = busyAtReadyTime
      ? `${run} — probably busy at that hour`
      : `${run} — a plane here may be on that run`
    out.push({ route, touchesPickup, busyAtReadyTime, text })
  }
  return out.sort(
    (x, y) =>
      Number(y.touchesPickup && y.busyAtReadyTime) - Number(x.touchesPickup && x.busyAtReadyTime) ||
      Number(y.touchesPickup) - Number(x.touchesPickup) ||
      y.route.daysFlown - x.route.daysFlown ||
      y.route.flights - x.route.flights,
  )
}

/** Routes that start or end at an airport, busiest first. */
export function routesThrough(
  routes: readonly OperatorRoute[],
  code: string,
  lookup: PlaceLookup,
): { route: OperatorRoute; other: string }[] {
  const out: { route: OperatorRoute; other: string }[] = []
  for (const route of routes) {
    if (samePlace(lookup, route.a, code)) out.push({ route, other: route.b })
    else if (samePlace(lookup, route.b, code)) out.push({ route, other: route.a })
  }
  return out.sort((x, y) => y.route.daysFlown - x.route.daysFlown || y.route.flights - x.route.flights)
}
