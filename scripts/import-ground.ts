/**
 * Rebuild the ground packs from the source files.
 *
 *   npm run import:ground            write the fixtures
 *   npm run import:ground -- --check exit 1 if a rebuild would change them
 *
 * Sources (data/ground/):
 *   onfly_ground_vans.csv   one row per trucking or courier company
 *   us_vans.csv             the rest of the country, from scripts/pull-us-vans.py
 *   registry_check.csv      which of the first file are still registered, and where
 *   onfly_forklifts.csv     one row per FBO or handler at an airport
 *
 * Output (src/fixtures/):
 *   ground_carriers.json       reference data — safe to regenerate
 *   ground_carrier_seed.json   OnFly's own answers — existing values are kept
 *   airport_forklifts.json     starter list of forklifts by airport
 *
 * Running it twice on the same files changes nothing. Nothing is written to
 * the live database; what staff type in the app stays in the app.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AirportForkliftPack } from '../src/domain/airportForklifts'
import type { GroundCarrierPack } from '../src/domain/groundCarriers'
import {
  buildForkliftPack,
  buildGroundCarrierPack,
  serializeForkliftPack,
  serializeGroundCarrierPack,
  serializeGroundCarrierSeed,
  type GroundCarrierSeed,
  type ImportAirport,
} from '../src/domain/groundImport'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const src = (f: string) => path.join(root, 'data', 'ground', f)
const out = (f: string) => path.join(root, 'src', 'fixtures', f)

const PACK_FILE = out('ground_carriers.json')
const SEED_FILE = out('ground_carrier_seed.json')
const FORKLIFT_FILE = out('airport_forklifts.json')

function readJson<T>(file: string): T | null {
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : null
}

type CatalogRow = [string, string, string, string, string, number, number, string]
const catalog = JSON.parse(
  readFileSync(path.join(root, 'src', 'data', 'airports_catalog.json'), 'utf8'),
) as CatalogRow[]
const airports: ImportAirport[] = catalog.map((r) => ({
  icao: r[0],
  iata: r[4] || '',
  city: r[2],
  state: r[3],
  lat: r[5],
  lon: r[6],
}))

const vans = buildGroundCarrierPack({
  vansCsv: readFileSync(src('onfly_ground_vans.csv'), 'utf8'),
  usVansCsv: readFileSync(src('us_vans.csv'), 'utf8'),
  registryCsv: readFileSync(src('registry_check.csv'), 'utf8'),
  airports,
  previousPack: readJson<GroundCarrierPack>(PACK_FILE),
  previousSeed: readJson<GroundCarrierSeed>(SEED_FILE),
})
const forklifts = buildForkliftPack({
  forkliftsCsv: readFileSync(src('onfly_forklifts.csv'), 'utf8'),
  airports,
  previousPack: readJson<AirportForkliftPack>(FORKLIFT_FILE),
})

const files: Array<[string, string]> = [
  [PACK_FILE, serializeGroundCarrierPack(vans.pack)],
  [SEED_FILE, serializeGroundCarrierSeed(vans.seed)],
  [FORKLIFT_FILE, serializeForkliftPack(forklifts.pack)],
]
const same = files.every(([file, text]) => existsSync(file) && readFileSync(file, 'utf8') === text)

const v = vans.report
console.log(
  `${v.carriers} carriers from ${v.rows} rows (${v.inactive} no longer on the file) · ${v.goodFirstCall} good first calls · ${v.seedEntries} with OnFly answers`,
)
console.log(`No longer registered, kept but hidden: ${v.notRegistered}`)
console.log(`Placed on the map: ${v.placedByCity} · measured from their airport only: ${v.notPlaced}`)
if (v.sharedNames.length) console.log(`Names shared by more than one company: ${v.sharedNames.length}`)
if (v.websitesInEmail) console.log(`${v.websitesInEmail} row(s) had a website in the email column — kept as a website`)
if (v.noEmail) console.log(`${v.noEmail} row(s) have no email`)
if (v.duplicateKeys.length) console.log(`Skipped duplicate rows: ${v.duplicateKeys.join(', ')}`)
if (v.unknownAirports.length) console.log(`Airports not in the catalogue: ${v.unknownAirports.join(', ')}`)
if (v.statusesIgnored)
  console.log(`${v.statusesIgnored} row(s) carry a status other than New — approval is set in the app, not by import`)

const f = forklifts.report
console.log(
  `${f.rows} forklift rows · ${f.byStatus.called} called, ${f.byStatus.listed} listed, ${f.byStatus.ask} ask · ${f.noPhone} with no phone`,
)
if (f.unknownAirports.length) console.log(`Forklift airports not in the catalogue: ${f.unknownAirports.join(', ')}`)
if (f.duplicateIds.length) console.log(`Skipped duplicate forklift rows: ${f.duplicateIds.join(', ')}`)

if (process.argv.includes('--check')) {
  if (!same) {
    console.error('Fixtures are out of date — run: npm run import:ground')
    process.exit(1)
  }
  console.log('Fixtures are up to date.')
} else if (same) {
  console.log('No changes.')
} else {
  for (const [file, text] of files) {
    writeFileSync(file, text)
    console.log(`Wrote ${path.relative(root, file)}`)
  }
}
