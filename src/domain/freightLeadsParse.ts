/**
 * Freight leads — the shape of the lane pack and the readers for the source
 * sheet. Pure TypeScript, no imports, shared by the import script and the
 * sales screen.
 *
 * A lane is a pair of areas that had repeat freight flights in the last 30
 * days. The shipper and receiver on a lane are guesses unless `howSure` says
 * otherwise, and the screen must say so.
 */

export type FreightLaneCarrier = {
  /** As written, e.g. "Ameristar DC-9s". */
  name: string
  /** Flights in the 30 days. Null when the file gives no count. */
  flights: number | null
}

export type FreightLane = {
  /** Stable id from the airport codes, e.g. "LRD+ELP>BMI". */
  key: string
  /** 1 = work first. */
  priority: number
  /** As written, e.g. "LRD Laredo / ELP El Paso". */
  fromArea: string
  toArea: string
  flights30d: number | null
  daysFlown: number | null
  carrierCount: number | null
  whoFlewIt: FreightLaneCarrier[]
  /** Empty when the file says "Not known". */
  likelyShipper: string
  likelyReceiver: string
  why: string
  /** As written, e.g. "General knowledge, not checked". */
  howSure: string
  /** Suggested opening question. A script line for a person to say — nothing is sent. */
  ask: string
}

export type FreightLeadPack = {
  version: 1
  source: string
  lanes: FreightLane[]
}

const clean = (s: string | undefined | null) => String(s ?? '').replace(/\s+/g, ' ').trim()

/** Whole number or null. "26" → 26, "" → null, "about 5" → null. */
export function parseCount(raw: string): number | null {
  const s = clean(raw).replace(/,/g, '')
  return /^\d+$/.test(s) ? Number(s) : null
}

/** "Not known", "Unknown", "?" and blank all mean we have no name. */
export function parseKnownName(raw: string): string {
  const s = clean(raw)
  return /^(not known|unknown|n\/a|none|\?+)?$/i.test(s) ? '' : s
}

/** "Royal 7; McNeely 4; Ameristar DC-9s 2" → name and flight count each. */
export function parseWhoFlewIt(raw: string): FreightLaneCarrier[] {
  const out: FreightLaneCarrier[] = []
  for (const part of String(raw ?? '').split(';')) {
    const s = clean(part)
    if (!s) continue
    const m = s.match(/^(.*\S)\s+(\d+)$/)
    out.push(m ? { name: m[1]!, flights: Number(m[2]) } : { name: s, flights: null })
  }
  return out
}

/** "LRD Laredo / ELP El Paso" → ["LRD Laredo", "ELP El Paso"]. A slash without spaces is part of a name. */
export function splitAreas(area: string): string[] {
  return clean(area)
    .split(/\s+\/\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** "GSP Greenville/Greer/Spartanburg" → { code: "GSP", place: "Greenville/Greer/Spartanburg" }. */
export function areaParts(segment: string): { code: string; place: string } {
  const m = clean(segment).match(/^([A-Z0-9]{3,4})\s+(.*)$/)
  return m ? { code: m[1]!, place: m[2]! } : { code: '', place: clean(segment) }
}

function areaKey(area: string): string {
  return splitAreas(area)
    .map((seg) => {
      const { code, place } = areaParts(seg)
      return code || place.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    })
    .join('+')
}

/** Stable key for a lane: "LRD+ELP>BMI". */
export function freightLaneKey(fromArea: string, toArea: string): string {
  return `${areaKey(fromArea)}>${areaKey(toArea)}`
}

export const freightClean = clean
