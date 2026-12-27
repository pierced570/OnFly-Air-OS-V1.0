/**
 * Rebuild the Big lift carrier pack from the source sheet.
 *
 *   npx tsx scripts/import-big-lift.ts            write the fixture
 *   npx tsx scripts/import-big-lift.ts --check    exit 1 if a rebuild would change it
 *
 * Source:  data/big-lift/onfly_big_lift.csv   one row per carrier
 * Output:  src/fixtures/big_lift.json         reference data — safe to regenerate
 *
 * What staff log on the Big lift tab (calls, prices, notes, phone confirmed)
 * is kept in the browser store, not in this file, so a rebuild never touches
 * it. Running it twice on the same file changes nothing.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildBigLiftPack, serializeBigLiftPack } from '../src/domain/bigLiftImport'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = path.join(root, 'data', 'big-lift', 'onfly_big_lift.csv')
const PACK_FILE = path.join(root, 'src', 'fixtures', 'big_lift.json')

const { pack, report } = buildBigLiftPack(readFileSync(SOURCE, 'utf8'))
const text = serializeBigLiftPack(pack)
const same = existsSync(PACK_FILE) && readFileSync(PACK_FILE, 'utf8') === text

console.log(
  `${report.carriers} carriers from ${report.rows} rows · ${report.withPhone} with a phone · ${report.withEmail} with an email · ${report.withLimits} with a door size or max load · ${report.phoneConfirmed} phone confirmed`,
)
if (report.missingColumns.length) console.log(`Columns missing from the file: ${report.missingColumns.join(', ')}`)
for (const s of report.skipped) console.log(`Skipped ${s}`)

if (process.argv.includes('--check')) {
  console.log(same ? 'Up to date — a rebuild changes nothing.' : 'Out of date — a rebuild would change the fixture.')
  process.exit(same ? 0 : 1)
}

if (same) {
  console.log('No changes.')
} else {
  writeFileSync(PACK_FILE, text)
  console.log('Wrote src/fixtures/big_lift.json')
}
