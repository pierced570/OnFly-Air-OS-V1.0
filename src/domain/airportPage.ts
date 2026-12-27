/**
 * Everything the operator finder knows about one airport: who sits there,
 * what is flown through it, the tips about it and what was said to be ready.
 *
 * Tracking shows where a plane has been, never that it is available.
 * Internal only — staff screens.
 */

import {
  isKnownToOnFly,
  statusTier,
  type FinderAircraft,
  type FinderIndex,
  type FinderOperator,
} from '@/domain/operatorDirectory'
import { samePlace, type Place, type PlaceLookup } from '@/domain/finderPlaces'
import { routesThrough, type OperatorRoute } from '@/domain/operatorRoutes'
import { viewTips, type OperatorTip, type TipView } from '@/domain/operatorTips'
import { liveReady, type ReadyAircraft } from '@/domain/readyNow'

export type AirportSitter = {
  operator: FinderOperator
  /** Tails that spend most nights here. */
  sleeps: FinderAircraft[]
  /** Tails that also sit here, with the share of their nights. */
  sits: { aircraft: FinderAircraft; pct: number }[]
  /** Plane-days the operator spent here in the 30 days, when the file says. */
  planeDays: number | null
  /** Most of the operator's tracked plane-time was here. */
  tracked: boolean
}

export type AirportRoute = {
  route: OperatorRoute
  operator: FinderOperator | null
  /** The other end. */
  otherCode: string
  other: Place | null
}

export type AirportPageModel = {
  /** The code as asked for, upper-cased. */
  code: string
  /** Null when neither the tracking files nor the airport catalog know it. */
  place: Place | null
  sitters: AirportSitter[]
  /** Operators left out because they are marked likely VIP and not known to OnFly. */
  hiddenSitters: number
  tips: TipView[]
  routes: AirportRoute[]
  ready: ReadyAircraft[]
  counts: { operators: number; sleeping: number; sitting: number }
}

export function buildAirportPage(
  rawCode: string,
  ctx: {
    index: FinderIndex
    lookup: PlaceLookup
    tips: readonly OperatorTip[]
    routes: readonly OperatorRoute[]
    ready: readonly ReadyAircraft[]
    /** ISO now. */
    now: string
    showHidden?: boolean
  },
): AirportPageModel {
  const code = rawCode.trim().toUpperCase()
  const place = ctx.lookup(code)
  const here = (other: string) => samePlace(ctx.lookup, other, code)

  const sitters: AirportSitter[] = []
  let hiddenSitters = 0
  for (const op of ctx.index.operators) {
    if (!op.active) continue
    const spot = op.spots.find((s) => here(s.spot.code))
    if (!spot) continue
    if (op.hidden && !ctx.showHidden && !isKnownToOnFly(op)) {
      hiddenSitters++
      continue
    }
    sitters.push({ operator: op, sleeps: spot.sleeps, sits: spot.sits, planeDays: spot.planeDays, tracked: spot.tracked })
  }
  // Operators OnFly can call first, then whoever has the most planes here.
  sitters.sort(
    (a, b) =>
      statusTier(a.operator.status) - statusTier(b.operator.status) ||
      b.sleeps.length - a.sleeps.length ||
      b.sits.length - a.sits.length ||
      (b.planeDays ?? 0) - (a.planeDays ?? 0) ||
      a.operator.displayName.localeCompare(b.operator.displayName),
  )

  const tips = viewTips(
    ctx.tips.filter((t) => here(t.airport)),
    { lookup: ctx.lookup, now: ctx.now, trackingTo: ctx.index.tracking?.to },
  )

  const routes: AirportRoute[] = routesThrough(ctx.routes, code, ctx.lookup).map(({ route, other }) => ({
    route,
    operator: ctx.index.byKey.get(route.operatorKey) ?? null,
    otherCode: other,
    other: ctx.lookup(other),
  }))

  const ready = liveReady(ctx.ready, ctx.now).filter((r) => here(r.airport))

  return {
    code,
    place,
    sitters,
    hiddenSitters,
    tips,
    routes,
    ready,
    counts: {
      operators: sitters.length,
      sleeping: sitters.reduce((n, s) => n + s.sleeps.length, 0),
      sitting: sitters.reduce((n, s) => n + s.sits.length, 0),
    },
  }
}
