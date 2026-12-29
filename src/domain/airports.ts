/**
 * Bundled ICAO catalog with city/state for picker UX + geo/tz lookups.
 * Generated from OurAirports via `npm run generate:airports`.
 */

import catalog from '../data/airports_catalog.json'
import { haversineNm } from './geo'

export type AirportInfo = {
  icao: string
  name: string
  city: string
  state: string
  /** 3-letter IATA when known (e.g. HPN for KHPN). */
  iata: string
  lat: number
  lon: number
  tz: string
}

/** Compact generated row. */
type CatalogRow = [
  icao: string,
  name: string,
  city: string,
  state: string,
  iata: string,
  lat: number,
  lon: number,
  tz: string,
]

/** Label for dropdowns: "KHPN (HPN) — White Plains, NY · Westchester County Airport" */
export function formatAirportLabel(a: AirportInfo): string {
  const place = a.state ? `${a.city}, ${a.state}` : a.city || a.name
  const code = a.iata ? `${a.icao} (${a.iata})` : a.icao
  return `${code} — ${place} · ${a.name}`
}

export function formatAirportShort(a: AirportInfo): string {
  const place = a.state ? `${a.city}, ${a.state}` : a.city || a.name
  const code = a.iata ? `${a.icao} (${a.iata})` : a.icao
  return `${code} — ${place}`
}

function toInfo(r: CatalogRow): AirportInfo {
  return {
    icao: r[0],
    name: r[1],
    city: r[2],
    state: r[3],
    iata: r[4] || '',
    lat: r[5],
    lon: r[6],
    tz: r[7],
  }
}

const ROWS = catalog as CatalogRow[]

export const AIRPORTS: Record<string, AirportInfo> = Object.fromEntries(
  ROWS.map((r) => [r[0], toInfo(r)]),
)

/** IATA → ICAO (HPN → KHPN). */
const IATA_INDEX: Record<string, string> = {}
for (const r of ROWS) {
  if (r[4]) IATA_INDEX[r[4]] = r[0]
}

const SORTED: AirportInfo[] = ROWS.map(toInfo).sort((a, b) =>
  a.icao.localeCompare(b.icao),
)

export function listAirports(): AirportInfo[] {
  return SORTED
}

/** Old codes still on past trips. Palm Beach (KPBI) became KDJT on July 9, 2026. */
const RENAMED: Record<string, string> = { KPBI: 'KDJT', PBI: 'KDJT' }

/**
 * Resolve ICAO, IATA, or bare US 3-letter (HPN → KHPN).
 * For 3-letter tokens, prefer IATA / K-prefix over obscure 3-letter ICAOs
 * (e.g. CVG → KCVG Cincinnati, not Campo Verde "CVG").
 */
export function lookupAirport(code: string): AirportInfo | null {
  const typed = code.trim().toUpperCase()
  if (!typed) return null
  const key = RENAMED[typed] ?? typed

  if (key.length === 3) {
    const viaIata = IATA_INDEX[key]
    if (viaIata && AIRPORTS[viaIata]) return AIRPORTS[viaIata]
    if (AIRPORTS[`K${key}`]) return AIRPORTS[`K${key}`]
    if (AIRPORTS[`C${key}`]) return AIRPORTS[`C${key}`]
  }

  if (AIRPORTS[key]) return AIRPORTS[key]
  const viaIata = IATA_INDEX[key]
  if (viaIata && AIRPORTS[viaIata]) return AIRPORTS[viaIata]
  return null
}

export function lookupTz(icao: string): string | null {
  return lookupAirport(icao)?.tz ?? null
}

const MILITARY_OR_STRIP =
  /Naval|NAS\b|Air Force|AFB\b|Army|Marine Corps|Coast Guard|Heliport|Seaplane|Gliderport|Outlying Field|Auxiliary/i

function softQuoteAirportScore(a: AirportInfo, nm: number, preferIata: boolean): number {
  // Distance-first, then nudge toward civil fields clients mean by "local airport".
  let score = nm
  if (MILITARY_OR_STRIP.test(a.name)) score += 40
  if (preferIata && a.iata) score -= 5
  if (preferIata && a.iata && a.icao === `K${a.iata}`) score -= 5
  if (/International/i.test(a.name)) score -= 15
  else if (/Regional|Municipal/i.test(a.name)) score -= 8
  return score
}

/**
 * Nearest catalog airport to a lat/lon (soft-quote map clicks).
 * Prefers civil / IATA fields near the click over tiny strips and military bases
 * (e.g. KSAN over KNZY for a San Diego waterfront click).
 */
export type NearbyAirport = AirportInfo & {
  /** Great-circle distance from the click, nm. */
  nm: number
  /** Soft-quote ranking score (lower is better). */
  score: number
}

/**
 * Soft-quote map click: nearest catalog airport.
 * Prefers civil / IATA fields near the click over tiny strips and military bases
 * (e.g. KSAN over KNZY for a San Diego waterfront click).
 */
export function nearestAirport(
  lat: number,
  lon: number,
  opts?: { maxNm?: number; preferIata?: boolean },
): AirportInfo | null {
  return nearbyAirports(lat, lon, { ...opts, limit: 1 })[0] ?? null
}

/**
 * Popular / civil airports near a map click for soft-quote pickers.
 * Ranked by soft-quote score (distance + civil/IATA preference).
 */
export function nearbyAirports(
  lat: number,
  lon: number,
  opts?: { maxNm?: number; preferIata?: boolean; limit?: number },
): NearbyAirport[] {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return []
  const maxNm = opts?.maxNm ?? 200
  const preferIata = opts?.preferIata !== false
  const limit = Math.max(1, opts?.limit ?? 5)
  // Coarse lat band (~60 nm per degree) to skip far rows quickly.
  const maxDegLat = maxNm / 55
  const cos = Math.max(0.2, Math.cos((lat * Math.PI) / 180))
  const maxDegLon = maxNm / (55 * cos)

  const scored: NearbyAirport[] = []
  for (const a of SORTED) {
    if (Math.abs(a.lat - lat) > maxDegLat) continue
    if (Math.abs(a.lon - lon) > maxDegLon) continue
    const nm = haversineNm(lat, lon, a.lat, a.lon)
    if (nm > maxNm) continue
    const score = softQuoteAirportScore(a, nm, preferIata)
    scored.push({ ...a, nm, score })
  }

  return scored
    .sort(
      (x, y) =>
        x.score - y.score ||
        x.nm - y.nm ||
        x.icao.localeCompare(y.icao),
    )
    .slice(0, limit)
}

/** Search ICAO, IATA, city, state, or airport name. */
export function searchAirports(query: string, limit = 12): AirportInfo[] {
  const q = query.trim().toLowerCase()
  if (!q) return SORTED.slice(0, limit)
  const scored: Array<{ a: AirportInfo; score: number }> = []
  for (const a of SORTED) {
    const icao = a.icao.toLowerCase()
    const iata = a.iata.toLowerCase()
    const city = a.city.toLowerCase()
    const state = a.state.toLowerCase()
    const name = a.name.toLowerCase()
    let score = -1
    if (icao === q || iata === q) score = 100
    else if (icao.startsWith(q) || (iata && iata.startsWith(q))) score = 90
    else if (city === q || `${city}, ${state}` === q) score = 80
    else if (city.startsWith(q)) score = 70
    else if (state === q) score = 50
    else if (name.includes(q)) score = 40
    else if (city.includes(q) || `${city} ${state}`.includes(q)) score = 30
    else if (icao.includes(q) || (iata && iata.includes(q))) score = 20
    if (score >= 0) scored.push({ a, score })
  }
  return scored
    .sort(
      (x, y) =>
        y.score - x.score ||
        // Prefer airline/regional fields when scores tie (Akron → CAK not AKR).
        (y.a.iata ? 1 : 0) - (x.a.iata ? 1 : 0) ||
        (/regional/i.test(y.a.name) ? 1 : 0) - (/regional/i.test(x.a.name) ? 1 : 0) ||
        x.a.icao.localeCompare(y.a.icao),
    )
    .slice(0, limit)
    .map((x) => x.a)
}
