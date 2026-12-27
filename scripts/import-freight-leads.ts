/**
 * Rebuild the freight-lead lane pack from the source sheet.
 *
 *   npx tsx scripts/import-freight-leads.ts            write the fixture
 *   npx tsx scripts/import-freight-leads.ts --check    exit 1 if a rebuild would change it
 *
 * Source:  data/freight-leads/onfly_leads.csv   one row per lane
 * Output:  src/fixtures/freight_leads.json      reference data — safe to regenerate
 *
 * Owner, next step, due date, status and notes are typed by staff on the Leads
 * page and kept apart from this file, so a rebuild never touches them.
 * Running it twice on the same file changes nothing.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildFreightLeadPack, serializeFreightLeadPack } from '../src/domain/freightLeadsImport'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = path.join(root, 'data', 'freight-leads', 'onfly_leads.csv')
const PACK_FILE = path.join(root, 'src', 'fixtures', 'freight_leads.json')

const { pack, report } = buildFreightLeadPack(readFileSync(SOURCE, 'utf8'))
const text = serializeFreightLeadPack(pack)
const same = existsSync(PACK_FILE) && readFileSync(PACK_FILE, 'utf8') === text

const priorities = Object.entries(report.byPriority)
  .sort(([a], [b]) => Number(a) - Number(b))
  .map(([p, n]) => `${n} priority ${p}`)
  .join(', ')
console.log(
  `${report.lanes} lanes from ${report.rows} rows (${priorities}) · ${report.noShipper} with no shipper named · ${report.noReceiver} with no receiver named`,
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
  console.log('Wrote src/fixtures/freight_leads.json')
}
