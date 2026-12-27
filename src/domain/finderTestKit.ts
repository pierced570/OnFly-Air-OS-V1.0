/**
 * Test helper: the real operator packs joined the way the finder store joins
 * them. Imported only by tests.
 */

import packJson from '@/fixtures/operator_directory.json'
import seedJson from '@/fixtures/operator_owner_seed.json'
import routesJson from '@/fixtures/operator_routes.json'
import tipsJson from '@/fixtures/operator_tips.json'
import basePriority from '@/fixtures/basePriority.json'
import { lookupAirport, searchAirports } from '@/domain/airports'
import { makePlaceLookup, type Place } from '@/domain/finderPlaces'
import { buildFinderIndex, type DirectoryPack, type OwnerSeed } from '@/domain/operatorDirectory'
import {
  buildCallListInfo,
  rankCallList,
  type CallListLike,
  type FinderPlace,
  type FinderTrip,
  type RankContext,
  type RankOptions,
} from '@/domain/operatorFinder'
import type { RoutePack, TipPack } from '@/domain/operatorIntelPack'
import { decodeRoutes, groupRoutesByOperator } from '@/domain/operatorRoutes'
import { buildTips, EMPTY_TIP_BOOK, groupTipsByOperator, viewTips, TIP_RANGE_NM, type OperatorTip, type TipBook } from '@/domain/operatorTips'
import type { ReadyAircraft } from '@/domain/readyNow'

export const pack = packJson as unknown as DirectoryPack
export const seed = seedJson as OwnerSeed
export const tipPack = tipsJson as unknown as TipPack
export const routePack = routesJson as unknown as RoutePack
export const index = buildFinderIndex(pack, seed)
export const lists = (basePriority as unknown as { lists: CallListLike[] }).lists

export const lookup = makePlaceLookup(index, (code) => {
  const a = lookupAirport(code)
  return a ? { icao: a.icao, iata: a.iata, name: a.name, city: a.city, state: a.state, lat: a.lat, lon: a.lon } : null
})

export const search = (text: string): Place[] => {
  const out: Place[] = []
  for (const a of searchAirports(text, 12)) {
    if (a.city.toLowerCase() !== text.toLowerCase()) continue
    const p = lookup(a.icao)
    if (p && !out.some((x) => x.code === p.code)) out.push(p)
  }
  return out
}

export const zoneOf = (place: Place): string | null => lookupAirport(place.icao || place.code)?.tz ?? null

export const routes = decodeRoutes(routePack, index.tracking?.from)
export const routesByOperator = groupRoutesByOperator(routes)

/** The day after the tracking files were made. */
export const NOW = '2026-12-27T08:00:00Z'

export function tipsFor(book: TipBook = EMPTY_TIP_BOOK): OperatorTip[] {
  return buildTips(tipPack, book, index)
}

export function place(code: string): FinderPlace {
  const a = lookupAirport(code)!
  return { code: a.icao, lat: a.lat, lon: a.lon }
}

export function trip(from: string, to: string, people: number, extra: Partial<FinderTrip> = {}): FinderTrip {
  return { pickup: place(from), dropoff: place(to), people, weightLb: 150, longestIn: 40, ...extra }
}

/** Rank the way the finder screen does: call lists, tips near the pickup, routes. */
export function rankWith(
  t: FinderTrip,
  extra: {
    tips?: OperatorTip[]
    live?: RankContext['live']
    ready?: ReadyAircraft[]
    now?: string
    opts?: Partial<RankOptions>
  } = {},
) {
  const now = extra.now ?? NOW
  const near = viewTips(extra.tips ?? tipsFor(), {
    lookup,
    now,
    trackingTo: index.tracking?.to,
    pickup: t.pickup,
    withinNm: TIP_RANGE_NM,
  })
  return rankCallList(
    index,
    t,
    { maxNm: 400, showHidden: false, ...extra.opts },
    {
      callLists: buildCallListInfo(index, lists, t.pickup?.code ?? null),
      tips: groupTipsByOperator(near),
      routes: routesByOperator,
      live: extra.live,
      ready: extra.ready,
      places: lookup,
      now,
    },
  )
}
