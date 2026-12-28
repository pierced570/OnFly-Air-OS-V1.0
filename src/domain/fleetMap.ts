/**
 * The fleet map on Network → Who to call: which companies go on it, where,
 * and an honest line about what is and is not shown.
 *
 * A company sits at its home base. An aircraft sits where it was last seen,
 * or at its company's base when nobody has seen it in the last day. Neither
 * one says anything is available, and a name here is a lead until its
 * insurance and certificate are approved. Internal only. Pure TypeScript.
 */

import type { PlaceLookup } from '@/domain/finderPlaces'
import { fanOut } from '@/domain/mapGeo'
import {
  FILTER_CLASSES,
  isKnownToOnFly,
  statusTier,
  type AircraftClass,
  type FinderIndex,
  type FinderOperator,
  type OperatorStatus,
} from '@/domain/operatorDirectory'
import type { MapDot } from '@/domain/operatorFinder'
import type { OurMatch } from '@/domain/ourOperators'

export type MapScope = 'used' | 'all'

export type MapCompany = {
  /** Directory key, or `our:<id>` for one that is only on OnFly's own list. */
  key: string
  name: string
  /** Certificate name when we call them something else. */
  certificateName: string
  base: string
  /** False when the base is only a rough guess. */
  baseConfirmed: boolean
  lat: number
  lon: number
  /** OnFly has used, approved or wants them. */
  known: boolean
  status: OperatorStatus
  phone: string
  classCounts: Partial<Record<AircraftClass, number>>
  aircraft: number
  /** Set when they are on OnFly's own operator list but not on the FAA list. */
  ourId: string | null
}

export type LeftOff = { hidden: number; declined: number; noBase: number }

type Decision = 'show' | keyof LeftOff

/** The one rule for who is on the map; the aircraft dots follow the same one. */
function decide(op: FinderOperator, showHidden: boolean): Decision {
  if (statusTier(op.status) === 9) return 'declined'
  if (op.hidden && !showHidden && !isKnownToOnFly(op)) return 'hidden'
  if (op.lat == null || op.lon == null) return 'noBase'
  return 'show'
}

/**
 * Every company that can be drawn, one pin each at its home base. Companies at
 * the same airport are fanned out, the ones OnFly uses first.
 */
export function buildMapCompanies(
  index: FinderIndex,
  opts: {
    showHidden?: boolean
    /** The number OnFly's own call lists hold, by operator key: it wins. */
    listPhones?: ReadonlyMap<string, { phone: string }> | null
    /** Operators on OnFly's own list with no sure match on the FAA list. */
    apart?: readonly OurMatch[]
    places?: PlaceLookup | null
  } = {},
): MapCompany[] {
  const out: MapCompany[] = []
  for (const op of index.operators) {
    if (!op.active || decide(op, opts.showHidden === true) !== 'show') continue
    out.push({
      key: op.key,
      name: op.displayName,
      certificateName: op.displayName !== op.name ? op.name : '',
      base: op.base,
      baseConfirmed: op.baseConfirmed,
      lat: op.lat!,
      lon: op.lon!,
      known: isKnownToOnFly(op),
      status: op.status,
      phone: opts.listPhones?.get(op.key)?.phone || op.phone,
      classCounts: op.classCounts,
      aircraft: op.aircraft.reduce((n, a) => n + (a.active ? 1 : 0), 0),
      ourId: null,
    })
  }
  for (const m of opts.apart ?? []) {
    const place = opts.places?.(m.our.baseIcao)
    if (!place || place.lat == null || place.lon == null) continue
    out.push({
      key: `our:${m.our.id}`,
      name: m.our.name,
      certificateName: '',
      base: place.label,
      baseConfirmed: true,
      lat: place.lat,
      lon: place.lon,
      known: true,
      status: 'New',
      phone: '',
      classCounts: {},
      aircraft: 0,
      ourId: m.our.id,
    })
  }
  out.sort((a, b) => Number(b.known) - Number(a.known) || b.aircraft - a.aircraft || a.name.localeCompare(b.name))
  return fanOut(out)
}

/**
 * Companies left after the "who we use / all" switch and the class chips. A
 * company stays while it flies at least one class that is switched on; one with
 * no aircraft in any class shows only when nothing is filtered out.
 */
export function filterMapCompanies(
  companies: readonly MapCompany[],
  scope: MapScope,
  classes: ReadonlySet<AircraftClass>,
): MapCompany[] {
  const everything = FILTER_CLASSES.every((c) => classes.has(c))
  return companies.filter(
    (c) =>
      (scope === 'all' || c.known) && (everything || FILTER_CLASSES.some((cls) => classes.has(cls) && c.classCounts[cls])),
  )
}

export type FleetMapTally = {
  companies: number
  /** Of those, the ones only on OnFly's own list, so not in the totals. */
  ourOnly: number
  aircraft: number
  /** Aircraft drawn where they were seen in the last 24 hours. */
  seen: number
  totalCompanies: number
  totalAircraft: number
  /** Companies that are on file but never drawn, and why. */
  leftOff: LeftOff
}

/** Count what is on the map against what is on file. A tail on two certificates counts once. */
export function tallyFleetMap(
  index: FinderIndex,
  companies: readonly MapCompany[],
  dots: readonly MapDot[],
  showHidden: boolean,
): FleetMapTally {
  const tails = new Set<string>()
  const seen = new Set<string>()
  for (const d of dots) {
    tails.add(d.tail)
    if (d.live) seen.add(d.tail)
  }
  const leftOff: LeftOff = { hidden: 0, declined: 0, noBase: 0 }
  let totalCompanies = 0
  const allTails = new Set<string>()
  for (const op of index.operators) {
    if (!op.active) continue
    totalCompanies++
    for (const a of op.aircraft) if (a.active) allTails.add(a.tail)
    const d = decide(op, showHidden)
    if (d !== 'show') leftOff[d]++
  }
  return {
    companies: companies.length,
    ourOnly: companies.reduce((n, c) => n + (c.ourId ? 1 : 0), 0),
    aircraft: tails.size,
    seen: seen.size,
    totalCompanies,
    totalAircraft: allTails.size,
    leftOff,
  }
}

const num = (n: number) => n.toLocaleString('en-US')
const some = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`

/** "Showing 212 companies and 1,140 aircraft, out of the … on file." */
export function fleetMapLine(t: FleetMapTally): string {
  const ours = t.ourOnly ? ` (${num(t.ourOnly)} only on our own list)` : ''
  const shown = `Showing ${some(t.companies, 'company', 'companies')}${ours} and ${num(t.aircraft)} aircraft, out of the ${num(t.totalCompanies)} companies and ${num(t.totalAircraft)} aircraft on the FAA charter list.`
  if (!t.aircraft) return shown
  if (!t.seen) return `${shown} None seen in the last 24 hours, so each one sits at its company's base.`
  const rest = t.aircraft - t.seen
  return `${shown} Last known position for ${num(t.seen)}${rest > 0 ? `; the other ${num(rest)} sit at their company's base` : ''}.`
}

/** Who is on file but not on the map, in words. Empty when nobody is. */
export function leftOffLine(l: LeftOff): string {
  const parts = [
    l.hidden ? `${num(l.hidden)} likely VIP only (tick Show hidden to add them)` : '',
    l.declined ? `${num(l.declined)} declined` : '',
    l.noBase ? `${num(l.noBase)} with no base on file` : '',
  ].filter(Boolean)
  return parts.length ? `Companies left off: ${parts.join(', ')}.` : ''
}
