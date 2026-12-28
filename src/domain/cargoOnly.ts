/**
 * Cargo only: companies that fly freight and not people, sorted by the size
 * of aircraft they fly.
 *
 *   big     airliner types: 737, 727, DC-9, 747, 767, C-130, Convair, CRJ
 *   medium  light jets and Falcons, and turboprops bigger than a King Air:
 *           Metro, Beech 1900, Shorts, Saab
 *   small   King Air size and below: Beech 99, Caravan, Baron, Bonanza
 *
 * Two sources feed the list: the carrier sheet behind the old Big lift tab,
 * and companies in the FAA directory whose work type is Cargo or that a person
 * marked "Cargo only" in Who to call. Staff only. Pure TypeScript.
 */

import { bigLiftShortName, type BigLiftCarrier } from '@/domain/bigLiftParse'
import { normalizeOperatorName } from '@/domain/basePriority'
import type { FinderOperator } from '@/domain/operatorDirectory'

export const CARGO_SIZES = [
  { id: 'big', label: 'Big', example: '737, 727, DC-9 and up' },
  { id: 'medium', label: 'Medium', example: 'Falcons, Learjets, Metros' },
  { id: 'small', label: 'Small', example: 'King Air and smaller' },
] as const

export type CargoSize = (typeof CARGO_SIZES)[number]['id']

export function parseCargoSize(raw: string | null | undefined): CargoSize | null {
  return CARGO_SIZES.find((s) => s.id === raw)?.id ?? null
}

/** First match wins, so the narrow names come before the broad ones. */
const RULES: Array<[RegExp, CargoSize]> = [
  // Regional jets share a type number with the Challenger business jet.
  [/\bCRJ|CL-?600-2B19|CL-?600-2C10/i, 'big'],
  [/\b(?:7[0-8]7|A3[0-8]0)\b|\bMD-?(?:10|11|8\d|90)\b|\bDC-?(?:3|6|7|8|9|10)\b|\bAN-?(?:12|26|124)\b/i, 'big'],
  [/\bC-?130|L-?382|hercules|\bC-?(?:46|118|123)\b|convair|\bCV-?\d|\bATR\b|electra|\bIL-?76\b/i, 'big'],
  [/beech\s*99|bandeirante|EMB-?110|MU-?2\b|king air|caravan|\bC-?208|twin otter|DHC-?6|PC-?12|kodiak/i, 'small'],
  [/baron|bonanza|aerostar|navajo|chieftain|cheyenne|commander|beech\s*18|islander|cessna|piston/i, 'small'],
  [/falcon|learjet|\blear\b|\bLR-?\d|citation|hawker|gulfstream|\bG-?(?:V|IV|III|II)\b|GA-?1159|challenger|CL-?600|\bBD-?[17]00|jetstream/i, 'medium'],
  [/shorts|short bros|\bSD3|skyvan|metro|merlin|SA22[67]|beech\s*1900|saab|brasilia|EMB-?120|skycourier|dornier|other twin turboprop/i, 'medium'],
]

/** The size of one aircraft type as written, or null when it is not one we can place. */
export function cargoSizeOfAircraft(type: string): CargoSize | null {
  return RULES.find(([re]) => re.test(type))?.[1] ?? null
}

/** Every size named in a line such as "DC-9 freighter, Falcon 20", biggest first. */
export function cargoSizesOf(aircraft: string | readonly string[]): CargoSize[] {
  const parts = typeof aircraft === 'string' ? aircraft.split(/,|\/|\band\b/i) : aircraft
  const found = new Set(parts.map((p) => cargoSizeOfAircraft(p)))
  return CARGO_SIZES.map((s) => s.id).filter((id) => found.has(id))
}

export type CargoCompany = {
  key: string
  name: string
  base: string
  baseConfirmed: boolean
  phone: string
  /** "14 × Learjet 35/36, 9 × Falcon 20" */
  fleet: string
  sizes: CargoSize[]
  /** Towns their planes sit in most, from tracking. Where they have been, not where they are free. */
  often: string[]
}

function sameCompany(a: string, b: string): boolean {
  const x = normalizeOperatorName(bigLiftShortName(a))
  const y = normalizeOperatorName(bigLiftShortName(b))
  if (!x || !y) return false
  return x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `)
}

/**
 * Cargo companies from the FAA directory that the carrier sheet does not
 * already hold, busiest first.
 */
export function cargoCompanies(
  operators: readonly FinderOperator[],
  carriers: readonly Pick<BigLiftCarrier, 'operator'>[],
): CargoCompany[] {
  const out: Array<CargoCompany & { hours: number }> = []
  for (const op of operators) {
    if (!op.active || (op.workType !== 'Cargo' && op.status !== 'Cargo only') || op.status === 'Declined') continue
    if (carriers.some((c) => sameCompany(c.operator, op.name) || sameCompany(c.operator, op.displayName))) continue
    const counts = new Map<string, number>()
    for (const a of op.aircraft) if (a.active) counts.set(a.model, (counts.get(a.model) ?? 0) + 1)
    const models = [...counts].sort((a, b) => b[1] - a[1])
    out.push({
      key: op.key,
      name: op.displayName,
      base: op.base,
      baseConfirmed: op.baseConfirmed,
      phone: op.phone,
      fleet: models
        .slice(0, 3)
        .map(([model, n]) => (n > 1 ? `${n} × ${model}` : model))
        .join(', '),
      sizes: cargoSizesOf(models.map(([model]) => model)),
      often: op.spots.slice(0, 3).map((s) => s.spot.label),
      hours: op.hours30d ?? 0,
    })
  }
  return out
    .sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name))
    .map(({ hours: _hours, ...c }) => c)
}

export function filterCargoCompanies(query: string, companies: readonly CargoCompany[]): CargoCompany[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return [...companies]
  return companies.filter((c) => {
    const text = `${c.name} ${c.fleet} ${c.base} ${c.often.join(' ')}`.toLowerCase()
    const tight = text.replace(/[^a-z0-9]+/g, '')
    return words.every((w) => text.includes(w) || tight.includes(w.replace(/[^a-z0-9]+/g, '') || '\u0000'))
  })
}
