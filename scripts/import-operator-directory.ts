/**
 * Rebuild the operator directory from the source files.
 *
 *   npm run import:operators              write the fixtures
 *   npm run import:operators -- --check   exit 1 if a rebuild would change them
 *   npm run import:operators -- --matches list how the approved sheet matched
 *   npm run import:operators -- --conflicts list where the file and OnFly's own fields differ
 *
 * Sources (data/operator-directory/):
 *   onfly_operators.csv     one row per certificate holder, with 30-day tracking
 *   onfly_aircraft.csv      one row per tail on a certificate, with where it sits
 *   onfly_routes_30d.csv    routes each operator repeated in the tracked 30 days
 *   onfly_tips.csv          tips: where planes sit (told by people, or tracked)
 *   approved_network.json   OnFly's approved-operators sheet
 *
 * Output (src/fixtures/):
 *   operator_directory.json    reference data — safe to regenerate
 *   operator_routes.json       reference data — safe to regenerate
 *   operator_tips.json         tips from the file; a tip is never deleted
 *   operator_owner_seed.json   OnFly's own fields — existing values are kept
 *
 * Running it twice on the same files changes nothing. Nothing here touches a
 * database: the packs are files in the repo, loaded only by staff screens.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildOperatorDirectory,
  serializeDirectoryPack,
  serializeOwnerSeed,
  serializeRoutePack,
  serializeTipPack,
  type AirportCoords,
  type ApprovedSheetRow,
} from '../src/domain/operatorDirectoryImport'
import type { DirectoryPack, OwnerSeed } from '../src/domain/operatorDirectory'
import type { TipPack } from '../src/domain/operatorIntelPack'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const src = (f: string) => path.join(root, 'data', 'operator-directory', f)
const out = (f: string) => path.join(root, 'src', 'fixtures', f)

const PACK_FILE = out('operator_directory.json')
const SEED_FILE = out('operator_owner_seed.json')
const ROUTES_FILE = out('operator_routes.json')
const TIPS_FILE = out('operator_tips.json')

function readJson<T>(file: string): T | null {
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : null
}
function readText(file: string): string | undefined {
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined
}

type CatalogRow = [string, string, string, string, string, number, number, string]
const catalog = JSON.parse(
  readFileSync(path.join(root, 'src', 'data', 'airports_catalog.json'), 'utf8'),
) as CatalogRow[]
const airports: Record<string, AirportCoords> = {}
for (const r of catalog) {
  airports[r[0]] = { lat: r[5], lon: r[6], city: r[2], state: r[3], iata: r[4], name: r[1] }
}

const result = buildOperatorDirectory({
  operatorsCsv: readFileSync(src('onfly_operators.csv'), 'utf8'),
  aircraftCsv: readFileSync(src('onfly_aircraft.csv'), 'utf8'),
  routesCsv: readText(src('onfly_routes_30d.csv')),
  tipsCsv: readText(src('onfly_tips.csv')),
  approved: readJson<ApprovedSheetRow[]>(src('approved_network.json')) ?? [],
  airports,
  previousPack: readJson<DirectoryPack>(PACK_FILE),
  previousSeed: readJson<OwnerSeed>(SEED_FILE),
  previousTips: readJson<TipPack>(TIPS_FILE),
})

const files: [file: string, text: string][] = [
  [PACK_FILE, serializeDirectoryPack(result.pack)],
  [SEED_FILE, serializeOwnerSeed(result.seed)],
  [ROUTES_FILE, serializeRoutePack(result.routes)],
  [TIPS_FILE, serializeTipPack(result.tips)],
]
const changed = files.filter(([file, text]) => !existsSync(file) || readFileSync(file, 'utf8') !== text)
const same = changed.length === 0

const r = result.report
console.log(
  `${r.operators} operators (${r.inactiveOperators} inactive) · ${r.aircraft} aircraft (${r.inactiveAircraft} inactive) · ${r.ownerEntries} with OnFly notes`,
)
if (r.orphanAircraft) console.log(`${r.orphanAircraft} aircraft rows had no operator and were skipped`)
console.log(
  `${r.spots} tracked places (${r.spotsUnplaced.length} not on the map) · ${r.routes} repeated routes · ${r.tips} tips${r.tipsCarried ? ` (${r.tipsCarried} kept from before)` : ''}`,
)
if (r.orphanRoutes) console.log(`${r.orphanRoutes} route rows had no operator and were skipped`)
if (r.tipOperatorsUnmatched.length) {
  console.log(`Tip operators not in the directory: ${r.tipOperatorsUnmatched.join('; ')}`)
}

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

if (r.ownerConflicts.length) {
  console.log(
    `${r.ownerConflicts.length} fields differ between the file and what OnFly has on file — OnFly's value was kept${process.argv.includes('--conflicts') ? ':' : ' (list them with --conflicts)'}`,
  )
  if (process.argv.includes('--conflicts')) {
    for (const c of r.ownerConflicts) {
      console.log(`  ${c.operator} · ${c.field}\n    on file: ${c.onFile.replace(/\n/g, ' / ')}\n    in file: ${c.inFile.replace(/\n/g, ' / ')}`)
    }
  }
}
if (process.argv.includes('--unplaced') && r.spotsUnplaced.length) {
  console.log(`Not on the map: ${r.spotsUnplaced.join(' ')}`)
}

if (process.argv.includes('--check')) {
  console.log(same ? 'Up to date — a rebuild changes nothing.' : 'Out of date — a rebuild would change the fixtures.')
  process.exit(same ? 0 : 1)
}

if (same) {
  console.log('No changes.')
} else {
  for (const [file, text] of changed) writeFileSync(file, text)
  console.log(`Wrote ${changed.map(([file]) => path.relative(root, file)).join(', ')}`)
}
