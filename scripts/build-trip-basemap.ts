/**
 * Build the quiet basemap behind Network → Map: land, lakes, borders,
 * highways, built-up areas and city names, cut down from Natural Earth
 * (naturalearthdata.com, public domain) so the map needs no map service until
 * someone zooms to street level.
 *
 *   npx tsx scripts/build-trip-basemap.ts <folder with the downloads>
 *
 * The folder holds these files from github.com/nvkelso/natural-earth-vector
 * (v5.1.2, geojson/): ne_10m_land, ne_50m_land, ne_10m_lakes,
 * ne_10m_lakes_north_america, ne_10m_admin_0_boundary_lines_land,
 * ne_10m_admin_1_states_provinces_lines, ne_10m_roads, ne_10m_urban_areas,
 * ne_10m_populated_places_simple, ne_50m_admin_1_states_provinces (each .json).
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

type Pt = [number, number]
type Feature = {
  properties: Record<string, string | number | null>
  geometry: { type: string; coordinates: unknown } | null
}

const from = process.argv[2]
if (!from) throw new Error('Give the folder that holds the Natural Earth files.')
const out = resolve('src/data/basemap')
mkdirSync(out, { recursive: true })

const read = (name: string): Feature[] =>
  (JSON.parse(readFileSync(join(from, `${name}.json`), 'utf8')) as { features: Feature[] }).features

const inBox = ([x, y]: Pt, west: number, east: number, south: number, north: number) => x > west && x < east && y > south && y < north
/** Where the trips are: the lower 48, Hawaii, Puerto Rico. Full detail inside. */
const inHome = (p: Pt) => inBox(p, -130, -60, 22, 54) || inBox(p, -161, -154, 18, 23) || inBox(p, -68.5, -64, 17, 19)
const inAlaska = (p: Pt) => inBox(p, -170, -130, 53, 66)
/** How far a line may stray from the original, in degrees. */
const slack = (p: Pt, fine: number, coarse: number) => (inHome(p) ? fine : inAlaska(p) ? Math.min(coarse, fine * 3) : coarse)
const inAmericas = ([x, y]: Pt) => x > -172 && x < -50 && y > 5 && y < 72

const round = (n: number) => Math.round(n * 1000) / 1000

/** Douglas-Peucker with a tolerance that depends on where the point is. */
function simplify(line: Pt[], fine: number, coarse: number): Pt[] {
  const keep = new Uint8Array(line.length)
  keep[0] = 1
  keep[line.length - 1] = 1
  const stack: [number, number][] = [[0, line.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    const [ax, ay] = line[a]!
    const [bx, by] = line[b]!
    const dx = bx - ax
    const dy = by - ay
    const len2 = dx * dx + dy * dy
    let worst = 0
    let at = -1
    for (let i = a + 1; i < b; i++) {
      const p = line[i]!
      const t = len2 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2)) : 0
      const d = Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy) / slack(p, fine, coarse)
      if (d > worst) {
        worst = d
        at = i
      }
    }
    if (worst > 1) {
      keep[at] = 1
      stack.push([a, at], [at, b])
    }
  }
  const kept: Pt[] = []
  line.forEach((p, i) => {
    if (!keep[i]) return
    const q: Pt = [round(p[0]), round(p[1])]
    const last = kept.at(-1)
    if (!last || last[0] !== q[0] || last[1] !== q[1]) kept.push(q)
  })
  return kept
}

function polygons(f: Feature): Pt[][][] {
  if (f.geometry?.type === 'Polygon') return [f.geometry.coordinates as Pt[][]]
  if (f.geometry?.type === 'MultiPolygon') return f.geometry.coordinates as Pt[][][]
  return []
}

function lines(f: Feature): Pt[][] {
  if (f.geometry?.type === 'LineString') return [f.geometry.coordinates as Pt[]]
  if (f.geometry?.type === 'MultiLineString') return f.geometry.coordinates as Pt[][]
  return []
}

/** Too small to see at any zoom this map is used at. */
function speck(ring: Pt[], fine: number, coarse: number): boolean {
  const xs = ring.map((p) => p[0])
  const ys = ring.map((p) => p[1])
  const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
  return size < 5 * slack(ring[0]!, fine, coarse)
}

function shrink(polys: Pt[][][], fine: number, coarse: number): Pt[][][] {
  return polys.flatMap((rings) => {
    if (speck(rings[0]!, fine, coarse)) return []
    const small = rings
      .filter((r) => !speck(r, fine, coarse))
      .map((r) => simplify(r, fine, coarse))
      .filter((r) => r.length >= 4)
    return small.length && small[0] ? [small] : []
  })
}

function write(name: string, features: unknown[]): void {
  const text = JSON.stringify({ type: 'FeatureCollection', features })
  writeFileSync(join(out, `${name}.json`), text)
  console.log(name, features.length, `${Math.round(text.length / 1024)} KB`)
}

const multiPolygon = (coordinates: Pt[][][], properties = {}) => ({
  type: 'Feature',
  properties,
  geometry: { type: 'MultiPolygon', coordinates },
})
const multiLine = (coordinates: Pt[][], properties = {}) => ({
  type: 'Feature',
  properties,
  geometry: { type: 'MultiLineString', coordinates },
})

// Land: the Americas in detail, the rest of the world coarse.
const near = read('ne_10m_land').flatMap(polygons).filter((p) => p[0]!.some(inAmericas))
const far = read('ne_50m_land').flatMap(polygons).filter((p) => !p[0]!.some(inAmericas))
write('land', [...shrink(near, 0.006, 0.08), ...shrink(far, 0.15, 0.15)].map((p) => multiPolygon([p])))

const lakes = [...read('ne_10m_lakes'), ...read('ne_10m_lakes_north_america')]
  .flatMap((f) => polygons(f).map((p) => ({ p, z: Number(f.properties.min_zoom ?? 7) })))
  .filter(({ p }) => p[0]!.some(inAmericas))
const lakeBuckets = [4, 6]
write(
  'lakes',
  lakeBuckets.map((z, i) =>
    multiPolygon(
      shrink(lakes.filter((l) => l.z <= z && l.z > (lakeBuckets[i - 1] ?? -1)).map((l) => l.p), 0.006, 0.05),
      { z: i === 0 ? 0 : lakeBuckets[i - 1] },
    ),
  ),
)

const home = ['USA', 'CAN', 'MEX']
write('borders', [
  multiLine(
    read('ne_10m_admin_1_states_provinces_lines')
      .filter((f) => home.includes(String(f.properties.ADM0_A3)))
      .flatMap(lines)
      .map((l) => simplify(l, 0.007, 0.08)),
    { k: 'state' },
  ),
  multiLine(
    read('ne_10m_admin_0_boundary_lines_land').flatMap(lines).filter((l) => l.some(inAmericas)).map((l) => simplify(l, 0.004, 0.06)),
    { k: 'country' },
  ),
])

const roads = read('ne_10m_roads').filter((f) => home.includes(String(f.properties.sov_a3)))
const roadLines = (z: number, pick: (f: Feature) => boolean, fine = 0.006) =>
  multiLine(roads.filter(pick).flatMap(lines).map((l) => simplify(l, fine, 0.05)), { z })
const rank = (f: Feature) => Number(f.properties.min_zoom)
const big = (f: Feature) => /Major Highway|Beltway/.test(String(f.properties.type))
write('roads', [
  roadLines(3, (f) => big(f) && rank(f) <= 4),
  roadLines(5, (f) => big(f) && rank(f) > 4 && rank(f) <= 6),
  roadLines(7, (f) => big(f) && rank(f) > 6),
  roadLines(
    8,
    (f) => f.properties.type === 'Secondary Highway' && f.properties.sov_a3 === 'USA' && f.properties.level === 'Federal',
    0.01,
  ),
])

write('urban', [
  multiPolygon(
    shrink(
      read('ne_10m_urban_areas')
        .filter((f) => Number(f.properties.area_sqkm) >= 30)
        .flatMap(polygons)
        .filter((p) => inHome(p[0]![0]!)),
      0.01,
      0.05,
    ),
  ),
])

const point = (lon: number, lat: number, properties: Record<string, unknown>) => ({
  type: 'Feature',
  properties,
  geometry: { type: 'Point', coordinates: [round(lon), round(lat)] },
})
write(
  'cities',
  read('ne_10m_populated_places_simple')
    .filter((f) => [...home, 'CUB', 'BHS', 'PRI', 'DOM', 'JAM', 'GTM'].includes(String(f.properties.adm0_a3)))
    .sort((a, b) => Number(b.properties.pop_max) - Number(a.properties.pop_max))
    .map((f, i) =>
      point(Number(f.properties.longitude), Number(f.properties.latitude), {
        n: String(f.properties.name).replace(/\s+/g, ' ').replace(/^Ft\. /, 'Fort '),
        z: Number(f.properties.min_zoom),
        r: i,
      }),
    ),
)
write(
  'states',
  read('ne_50m_admin_1_states_provinces')
    .filter((f) => ['USA', 'CAN'].includes(String(f.properties.adm0_a3)))
    .map((f) => point(Number(f.properties.longitude), Number(f.properties.latitude), { n: String(f.properties.name) })),
)
