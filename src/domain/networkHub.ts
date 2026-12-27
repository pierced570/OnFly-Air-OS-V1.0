/**
 * Network hub — vertical tabs: who to call (operator finder), call lists,
 * radar, FBOs, ground, add operator.
 * Pure TypeScript.
 */

export const NETWORK_HUB_TABS = [
  {
    id: 'finder',
    label: 'Who to call',
    blurb: 'Ranked call list · tail lookup · map',
  },
  { id: 'biglift', label: 'Big lift', blurb: 'Oversized freight · who to call' },
  {
    id: 'operators',
    label: 'Call lists',
    blurb: 'Your call order by airport',
  },
  {
    id: 'radar',
    label: 'Radar',
    blurb: 'Where the aircraft you watch are now',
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
    blurb: 'Email them a form for documents, tails and banking',
  },
] as const

export type NetworkHubTabId = (typeof NETWORK_HUB_TABS)[number]['id']

export function parseNetworkHubTab(
  raw: string | null | undefined,
): NetworkHubTabId {
  const id = (raw ?? '').trim().toLowerCase()
  // Old bookmarks: the Part 135 directory, Recommend and the matrix all
  // became the finder.
  if (id === 'part135' || id === 'matrix' || id === 'recommend') return 'finder'
  if (NETWORK_HUB_TABS.some((t) => t.id === id)) {
    return id as NetworkHubTabId
  }
  return 'finder'
}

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
