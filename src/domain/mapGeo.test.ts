import type { LineString } from 'geojson'
import { describe, expect, it } from 'vitest'
import { haversineMiles } from '@/domain/geo'
import { boundsAround, fanOut, ringAround } from '@/domain/mapGeo'

describe('mapGeo', () => {
  it('draws the ring at the distance it says, and closes it', () => {
    const f = ringAround(40.9, -81.4, 50).features[0]!
    const pts = (f.geometry as LineString).coordinates as [number, number][]
    for (const [lon, lat] of pts) expect(Math.abs(haversineMiles(40.9, -81.4, lat, lon) - 50)).toBeLessThan(1)
    expect(pts[0]![0]).toBeCloseTo(pts.at(-1)![0], 6)
  })

  it('the box round a pickup holds the whole ring', () => {
    const [[w, s], [e, n]] = boundsAround(40.9, -81.4, 50)
    expect(haversineMiles(40.9, -81.4, n, -81.4)).toBeCloseTo(50, 0)
    expect(haversineMiles(40.9, -81.4, 40.9, e)).toBeCloseTo(50, 0)
    expect(w).toBeLessThan(e)
    expect(s).toBeLessThan(n)
  })

  it('fans out pins on the same spot and leaves the rest alone', () => {
    const here = { lat: 34.21, lon: -118.49 }
    const rows = fanOut([{ id: 1, ...here }, { id: 2, lat: 40, lon: -80 }, ...Array.from({ length: 40 }, (_, i) => ({ id: 3 + i, ...here }))])
    expect(rows[0]).toEqual({ id: 1, ...here })
    expect(rows[1]).toEqual({ id: 2, lat: 40, lon: -80 })
    expect(new Set(rows.map((r) => `${r.lat}|${r.lon}`)).size).toBe(rows.length)
    // Even forty companies at one field stay close to it.
    for (const r of rows.slice(2)) expect(haversineMiles(here.lat, here.lon, r.lat, r.lon)).toBeLessThan(7)
  })
})
