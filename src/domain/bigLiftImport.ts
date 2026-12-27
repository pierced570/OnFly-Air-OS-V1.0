/**
 * Big lift import — turns the carrier sheet (CSV) into the pack the Big lift
 * tab reads. Pure TypeScript; the script in scripts/import-big-lift.ts does
 * the file reading and writing.
 *
 * The pack is reference data only. What staff add on the screen (calls,
 * prices, notes, "phone confirmed") lives in the browser store, keyed by
 * carrier, and is never part of this file — so a new import cannot overwrite
 * it. Running the import twice on the same file gives the same bytes.
 */

import { parseCsvRecords } from './operatorDirectoryImport'
import {
  bigLiftClean,
  bigLiftKey,
  parseBigLiftConfirmed,
  parseBigLiftEmails,
  parseBigLiftLimits,
  parseBigLiftPhone,
  type BigLiftCarrier,
  type BigLiftPack,
  type BigLiftPhone,
} from './bigLiftParse'

export const BIG_LIFT_COLUMNS = [
  'aircraft',
  'operator',
  'who_to_call',
  'phone',
  'second_phone',
  'email',
  'planes_seen_flying_30d',
  'max_load_or_door',
  'last_result',
  'last_contact',
  'contact_source',
  'phone_confirmed',
] as const

export type BigLiftImportReport = {
  rows: number
  carriers: number
  skipped: string[]
  missingColumns: string[]
  withPhone: number
  withEmail: number
  withLimits: number
  phoneConfirmed: number
}

export function buildBigLiftPack(
  csvText: string,
  source = 'onfly_big_lift.csv',
): { pack: BigLiftPack; report: BigLiftImportReport } {
  const records = parseCsvRecords(csvText)
  const header = records[0] ? Object.keys(records[0]) : []
  const missingColumns = BIG_LIFT_COLUMNS.filter((c) => !header.includes(c))

  const carriers: BigLiftCarrier[] = []
  const skipped: string[] = []
  const used = new Set<string>()

  records.forEach((r, i) => {
    const operator = bigLiftClean(r.operator)
    if (!operator) {
      skipped.push(`row ${i + 1}: no operator name`)
      return
    }
    let key = bigLiftKey(operator) || `carrier-${i + 1}`
    for (let n = 2; used.has(key); n++) key = `${bigLiftKey(operator)}-${n}`
    used.add(key)

    const phones = [parseBigLiftPhone(r.phone ?? ''), parseBigLiftPhone(r.second_phone ?? '')].filter(
      (p): p is BigLiftPhone => p != null,
    )
    const limitText = bigLiftClean(r.max_load_or_door)
    carriers.push({
      key,
      operator,
      aircraft: bigLiftClean(r.aircraft),
      whoToCall: bigLiftClean(r.who_to_call),
      phones,
      emails: parseBigLiftEmails(r.email ?? ''),
      seenFlying30d: bigLiftClean(r.planes_seen_flying_30d),
      limitText,
      limits: parseBigLiftLimits(limitText),
      lastResult: bigLiftClean(r.last_result),
      lastContact: bigLiftClean(r.last_contact),
      contactSource: bigLiftClean(r.contact_source),
      phoneConfirmed: parseBigLiftConfirmed(r.phone_confirmed ?? ''),
    })
  })

  return {
    pack: { version: 1, source, carriers },
    report: {
      rows: records.length,
      carriers: carriers.length,
      skipped,
      missingColumns,
      withPhone: carriers.filter((c) => c.phones.length > 0).length,
      withEmail: carriers.filter((c) => c.emails.length > 0).length,
      withLimits: carriers.filter((c) => c.limits != null).length,
      phoneConfirmed: carriers.filter((c) => c.phoneConfirmed).length,
    },
  }
}

/** Stable text for the fixture: same pack in, same bytes out. */
export function serializeBigLiftPack(pack: BigLiftPack): string {
  return `${JSON.stringify(pack, null, 2)}\n`
}
