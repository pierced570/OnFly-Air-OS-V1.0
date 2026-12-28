import { describe, expect, it } from 'vitest'
import { FINDER_MAP_HREF, NETWORK_HUB_TABS, finderHref, finderViewForOldTab, parseNetworkHubTab } from './networkHub'

describe('networkHub', () => {
  it('opens on the finder; Add operator last', () => {
    expect(NETWORK_HUB_TABS.map((t) => t.id)).toEqual([
      'finder',
      'biglift',
      'operators',
      'fbos',
      'couriers',
      'invite',
    ])
    expect(NETWORK_HUB_TABS[0]?.label).toBe('Who to call')
    expect(NETWORK_HUB_TABS.at(-1)?.label).toBe('Add operator')
  })

  it('parses tab query; retired tabs land on the finder', () => {
    expect(parseNetworkHubTab('operators')).toBe('operators')
    expect(parseNetworkHubTab('invite')).toBe('invite')
    expect(parseNetworkHubTab('part135')).toBe('finder')
    expect(parseNetworkHubTab('matrix')).toBe('finder')
    expect(parseNetworkHubTab('recommend')).toBe('finder')
    expect(parseNetworkHubTab('nope')).toBe('finder')
    expect(parseNetworkHubTab(null)).toBe('finder')
  })

  it('an old Radar link opens Who to call on the map', () => {
    expect(parseNetworkHubTab('radar')).toBe('finder')
    expect(finderViewForOldTab(' Radar ')).toBe('map')
    expect(finderViewForOldTab('part135')).toBe('lookup')
    expect(finderViewForOldTab('finder')).toBeNull()
    expect(finderViewForOldTab(null)).toBeNull()
    expect(FINDER_MAP_HREF).toBe('/network?tab=finder&view=map')
  })

  it('builds a finder link with the trip filled in', () => {
    expect(finderHref({ from: 'kcak', to: 'KBGR', people: 2, weightLb: 150.4 })).toBe(
      '/network?tab=finder&from=KCAK&to=KBGR&pax=2&lb=150',
    )
    expect(finderHref({ from: 'KCAK', people: 0 })).toBe('/network?tab=finder&from=KCAK&pax=0')
    expect(finderHref({})).toBe('/network?tab=finder')
  })
})
