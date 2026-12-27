/**
 * Rebuild the operator directory from the source files.
 *
 *   npm run import:operators            write the fixtures
 *   npm run import:operators -- --check exit 1 if a rebuild would change them
 *
 * Sources (data/operator-directory/):
 *   onfly_operators.csv     one row per certificate holder
 *   onfly_aircraft.csv      one row per tail on a certificate
 *   approved_network.json   OnFly's approved-operators sheet
 *
 * Output (src/fixtures/):
 *   operator_directory.json    reference data — safe to regenerate
 *   operator_owner_seed.json   OnFly's own fields — existing values are kept
 *
 * Running it twice on the same files changes nothing.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildOperatorDirectory,
  serializeDirectoryPack,
  serializeOwnerSeed,
  type AirportCoords,
  type ApprovedSheetRow,
} from '../src/domain/operatorDirectoryImport'
import type { DirectoryPack, OwnerSeed } from '../src/domain/operatorDirectory'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const src = (f: string) => path.join(root, 'data', 'operator-directory', f)
const out = (f: string) => path.join(root, 'src', 'fixtures', f)

const PACK_FILE = out('operator_directory.json')
const SEED_FILE = out('operator_owner_seed.json')

function readJson<T>(file: string): T | null {
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : null
}

type CatalogRow = [string, string, string, string, string, number, number, string]
const catalog = JSON.parse(
  readFileSync(path.join(root, 'src', 'data', 'airports_catalog.json'), 'utf8'),
) as CatalogRow[]
const airports: Record<string, AirportCoords> = {}
for (const r of catalog) {
  airports[r[0]] = { lat: r[5], lon: r[6], city: r[2], state: r[3] }
}

const result = buildOperatorDirectory({
  operatorsCsv: readFileSync(src('onfly_operators.csv'), 'utf8'),
  aircraftCsv: readFileSync(src('onfly_aircraft.csv'), 'utf8'),
  approved: readJson<ApprovedSheetRow[]>(src('approved_network.json')) ?? [],
  airports,
  previousPack: readJson<DirectoryPack>(PACK_FILE),
  previousSeed: readJson<OwnerSeed>(SEED_FILE),
})

const packText = serializeDirectoryPack(result.pack)
const seedText = serializeOwnerSeed(result.seed)
const same =
  existsSync(PACK_FILE) &&
  existsSync(SEED_FILE) &&
  readFileSync(PACK_FILE, 'utf8') === packText &&
  readFileSync(SEED_FILE, 'utf8') === seedText

const r = result.report
console.log(
  `${r.operators} operators (${r.inactiveOperators} inactive) · ${r.aircraft} aircraft (${r.inactiveAircraft} inactive) · ${r.ownerEntries} with OnFly notes`,
)
if (r.orphanAircraft) console.log(`${r.orphanAircraft} aircraft rows had no operator and were skipped`)

const byHow = { certificate: 0, name: 0, 'not on the FAA list': 0 }
for (const m of r.approvedMatches) byHow[m.how]++
console.log(
  `Approved sheet: ${byHow.certificate} matched by certificate, ${byHow.name} by name, ${byHow['not on the FAA list']} not on the FAA list`,
)
if (process.argv.includes('--matches')) {
  for (const m of r.approvedMatches) {
    console.log(`  ${m.approved.padEnd(26)} ${m.how.padEnd(20)} ${m.matchedTo}${m.key.startsWith('x:') ? '' : ` [${m.key}]`}`)
  }
}

if (process.argv.includes('--check')) {
  console.log(same ? 'Up to date — a rebuild changes nothing.' : 'Out of date — a rebuild would change the fixtures.')
  process.exit(same ? 0 : 1)
}

if (same) {
  console.log('No changes.')
} else {
  writeFileSync(PACK_FILE, packText)
  writeFileSync(SEED_FILE, seedText)
  console.log('Wrote src/fixtures/operator_directory.json and operator_owner_seed.json')
}
