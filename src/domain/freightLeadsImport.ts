/**
 * Freight leads import — turns the lane sheet (CSV) into the pack the sales
 * list reads. Pure TypeScript; scripts/import-freight-leads.ts does the file
 * reading and writing.
 *
 * The pack holds only what the sheet says. Owner, next step, due date, status
 * and notes are typed by staff and kept apart, keyed by lane, so a new import
 * cannot overwrite them. Running the import twice gives the same bytes.
 */

import { parseCsvRecords } from './operatorDirectoryImport'
import {
  freightClean,
  freightLaneKey,
  parseCount,
  parseKnownName,
  parseWhoFlewIt,
  type FreightLane,
  type FreightLeadPack,
} from './freightLeadsParse'

export const FREIGHT_LEAD_COLUMNS = [
  'priority',
  'from_area',
  'to_area',
  'direct_flights_30d',
  'days_flown',
  'carriers',
  'who_flew_it',
  'likely_shipper',
  'likely_receiver',
  'why',
  'how_sure',
  'ask',
] as const

export type FreightLeadImportReport = {
  rows: number
  lanes: number
  skipped: string[]
  missingColumns: string[]
  byPriority: Record<string, number>
  noShipper: number
  noReceiver: number
}

export function buildFreightLeadPack(
  csvText: string,
  source = 'onfly_leads.csv',
): { pack: FreightLeadPack; report: FreightLeadImportReport } {
  const records = parseCsvRecords(csvText)
  const header = records[0] ? Object.keys(records[0]) : []
  const missingColumns = FREIGHT_LEAD_COLUMNS.filter((c) => !header.includes(c))

  const lanes: FreightLane[] = []
  const skipped: string[] = []
  const used = new Set<string>()

  records.forEach((r, i) => {
    const fromArea = freightClean(r.from_area)
    const toArea = freightClean(r.to_area)
    if (!fromArea || !toArea) {
      skipped.push(`row ${i + 1}: no from or to area`)
      return
    }
    const base = freightLaneKey(fromArea, toArea)
    let key = base
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`
    used.add(key)

    lanes.push({
      key,
      priority: parseCount(r.priority ?? '') ?? 9,
      fromArea,
      toArea,
      flights30d: parseCount(r.direct_flights_30d ?? ''),
      daysFlown: parseCount(r.days_flown ?? ''),
      carrierCount: parseCount(r.carriers ?? ''),
      whoFlewIt: parseWhoFlewIt(r.who_flew_it ?? ''),
      likelyShipper: parseKnownName(r.likely_shipper ?? ''),
      likelyReceiver: parseKnownName(r.likely_receiver ?? ''),
      why: freightClean(r.why),
      howSure: freightClean(r.how_sure),
      ask: freightClean(r.ask),
    })
  })

  const byPriority: Record<string, number> = {}
  for (const l of lanes) byPriority[String(l.priority)] = (byPriority[String(l.priority)] ?? 0) + 1

  return {
    pack: { version: 1, source, lanes },
    report: {
      rows: records.length,
      lanes: lanes.length,
      skipped,
      missingColumns,
      byPriority,
      noShipper: lanes.filter((l) => !l.likelyShipper).length,
      noReceiver: lanes.filter((l) => !l.likelyReceiver).length,
    },
  }
}

/** Stable text for the fixture: same pack in, same bytes out. */
export function serializeFreightLeadPack(pack: FreightLeadPack): string {
  return `${JSON.stringify(pack, null, 2)}\n`
}
