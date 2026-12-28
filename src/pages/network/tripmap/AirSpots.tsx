/**
 * Operators for the trip map: every company the finder's own map draws, at its
 * home base, with the aircraft seen in the last 24 hours. Draws nothing itself.
 * Loaded only when Air is switched on: the directory file is large.
 */

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { FEED_ATTRIBUTION } from '@/domain/adsbFeed'
import { lookupAirport } from '@/domain/airports'
import { makePlaceLookup } from '@/domain/finderPlaces'
import { buildMapCompanies } from '@/domain/fleetMap'
import { liveStatusText } from '@/domain/liveFleet'
import { CLASS_SHORT } from '@/domain/operatorDirectory'
import { placeLiveDots } from '@/domain/operatorFinder'
import { OUR_LIST_ONLY } from '@/domain/ourOperators'
import type { MapSeen, MapSpot, TripPoint } from '@/domain/tripMap'
import { useLiveFleet } from '@/lib/liveFleetStore'
import { getCallListInfo, getFinderIndex, getMapDots, operatorFinderVersion, subscribeOperatorFinder } from '@/lib/operatorFinderStore'
import { getOurOperatorLinks, ourOperatorsVersion, subscribeOurOperators } from '@/lib/ourOperatorsStore'
import { classSummary } from '@/pages/network/finder/finderUi'
import type { SpotFeed } from './spotFeed'

export default function AirSpots({ near, onFeed }: { near: TripPoint | null; onFeed: (feed: SpotFeed) => void }) {
  const version = useSyncExternalStore(subscribeOperatorFinder, operatorFinderVersion, operatorFinderVersion)
  useSyncExternalStore(subscribeOurOperators, ourOperatorsVersion, ourOperatorsVersion)
  const index = getFinderIndex()
  const ourLinks = getOurOperatorLinks(index)
  const live = useLiveFleet({ near })

  // "3 min ago" should not sit still while the map is open.
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000)
    return () => window.clearInterval(id)
  }, [])

  const companies = useMemo(() => {
    void version
    const places = makePlaceLookup(index, lookupAirport)
    return buildMapCompanies(index, { listPhones: getCallListInfo(null), apart: ourLinks.apart, places }).map((company) => {
      const op = index.byKey.get(company.key)
      return { company, base: op?.lat != null && op.lon != null ? { lat: op.lat, lon: op.lon } : { lat: company.lat, lon: company.lon } }
    })
  }, [index, ourLinks, version])

  const seenByOperator = useMemo(() => {
    const out = new Map<string, MapSeen[]>()
    for (const d of placeLiveDots(getMapDots(false), live.aircraft, nowMs)) {
      if (!d.live) continue
      const row: MapSeen = {
        tail: d.tail,
        what: d.model || CLASS_SHORT[d.cls],
        lat: d.lat,
        lon: d.lon,
        airborne: d.live.phase === 'airborne',
        trackDeg: d.live.trackDeg,
        text: liveStatusText({ ...d.live, nearestAirport: d.live.airport }, nowMs),
      }
      const list = out.get(d.operatorKey)
      if (list) list.push(row)
      else out.set(d.operatorKey, [row])
    }
    return out
    // The index decides which dots there are; getMapDots reads it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, live.aircraft, nowMs])

  const spots = useMemo(
    () =>
      companies.map(({ company: c, base }): MapSpot => {
        const p = new URLSearchParams({ tab: 'finder', view: 'lookup', q: c.name })
        if (c.ourId) p.set('op', c.ourId)
        return {
          key: c.key,
          name: c.name,
          known: c.known,
          place: c.base,
          what: classSummary(c) || (c.ourId ? OUR_LIST_ONLY : 'No aircraft on file'),
          phone: c.phone,
          dot: { lat: c.lat, lon: c.lon },
          base,
          href: `/network?${p.toString()}`,
          seen: seenByOperator.get(c.key) ?? [],
        }
      }),
    [companies, seenByOperator],
  )

  const credit = seenByOperator.size ? (live.attribution ?? FEED_ATTRIBUTION) : ''
  const { sample } = live
  useEffect(() => {
    onFeed({ mode: 'air', spots, credit, sample: sample && credit !== '' })
  }, [onFeed, spots, credit, sample])
  return null
}
