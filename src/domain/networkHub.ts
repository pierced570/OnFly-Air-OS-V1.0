/**
 * Network hub — vertical tabs: the trip map, who to call (operator finder, with the map),
 * cargo-only operators, call lists, FBOs, ground, add operator.
 * Pure TypeScript.
 */

export const NETWORK_HUB_TABS = [
  {
    id: 'map',
    label: 'Map',
    blurb: 'Two places, and who is around',
  },
  {
    id: 'finder',
    label: 'Who to call',
    blurb: 'Ranked call list · tail lookup · map',
  },
  { id: 'biglift', label: 'Cargo only', blurb: 'Freight operators by size: big, medium, small' },
  {
    id: 'operators',
    label: 'Call lists',
    blurb: 'Your call order by airport',
  },
  {
    id: 'fbos',
    label: 'FBOs',
    blurb: 'Who handles cargo at each airport',
  },
  {
    id: 'couriers',
    label: 'Ground',
    blurb: 'Vans, trucks, forklifts near an airport',
  },
  {
    id: 'invite',
    label: 'Add operator',
    blurb: 'Send them a short form for insurance, D085 and phone numbers',
  },
] as const

export type NetworkHubTabId = (typeof NETWORK_HUB_TABS)[number]['id']

export function parseNetworkHubTab(
  raw: string | null | undefined,
): NetworkHubTabId {
  const id = (raw ?? '').trim().toLowerCase()
  if (!id) return 'map'
  // Old bookmarks: the Part 135 directory, Recommend and the matrix all
  // became the finder, and Radar became the finder's map.
  if (id === 'part135' || id === 'matrix' || id === 'recommend' || id === 'radar') return 'finder'
  if (NETWORK_HUB_TABS.some((t) => t.id === id)) {
    return id as NetworkHubTabId
  }
  return 'finder'
}

/** Which finder view an old tab link should open on; null = the usual one. */
export function finderViewForOldTab(raw: string | null | undefined): 'lookup' | 'map' | null {
  const id = (raw ?? '').trim().toLowerCase()
  if (id === 'part135') return 'lookup'
  if (id === 'radar') return 'map'
  return null
}

/** Where /radar lands now that the map covers it. */
export const FINDER_MAP_HREF = '/network?tab=finder&view=map'

/**
 * Link to the finder with a trip filled in — for "Who to call" buttons on
 * trip and dispatch screens.
 */
export function finderHref(trip: {
  from?: string | null
  to?: string | null
  people?: number | null
  weightLb?: number | null
}): string {
  const p = new URLSearchParams({ tab: 'finder' })
  if (trip.from) p.set('from', trip.from.toUpperCase())
  if (trip.to) p.set('to', trip.to.toUpperCase())
  if (trip.people != null && Number.isFinite(trip.people)) p.set('pax', String(Math.max(0, Math.round(trip.people))))
  if (trip.weightLb != null && trip.weightLb > 0) p.set('lb', String(Math.round(trip.weightLb)))
  return `/network?${p.toString()}`
}
