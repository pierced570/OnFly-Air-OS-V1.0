/**
 * Lovable data move — dry run and SQL.
 *
 *   npx tsx --tsconfig tsconfig.app.json scripts/lovable-import.ts <folder of exports> --out <folder outside the repo> [--live <snapshot.json>] [--max-kb 60]
 *
 * Give it a folder holding any of the five Lovable exports (clients,
 * financials zip or csv, approved operators, common bases, dispatch records).
 * Each file is recognised by its header row, not its name.
 *
 * It never touches a database. It writes, into --out:
 *   report.txt                  the dry run in plain words (holds real names)
 *   summary.txt                 the same with counts only
 *   00-live-snapshot-query.sql  one read-only query; save its answer and pass it back with --live
 *   NN-<what>.sql               additive SQL to run through the database connector, in name order
 *
 * The exports and everything written here hold real business data, so --out
 * must be outside the repository.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'
import { buildImportPlan, parseLiveSnapshot, type ImportFile, type LiveSnapshot } from '../src/domain/lovableImport'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export type Args = {
  input: string | null
  out: string | null
  live: string | null
  today: string | null
  ownCash: string[]
  maxKb: number | null
  help: boolean
}

export function parseArgs(argv: string[]): Args {
  const args: Args = { input: null, out: null, live: null, today: null, ownCash: [], maxKb: null, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    const next = () => argv[++i] ?? null
    if (a === '--out') args.out = next()
    else if (a === '--live') args.live = next()
    else if (a === '--today') args.today = next()
    else if (a === '--own-cash') args.ownCash.push(next() ?? '')
    else if (a === '--max-kb') args.maxKb = Number(next())
    else if (a === '--help' || a === '-h') args.help = true
    else if (!a.startsWith('--') && !args.input) args.input = a
    else throw new Error(`Unknown option: ${a}`)
  }
  args.ownCash = args.ownCash.filter(Boolean)
  return args
}

/** True when `file` sits inside `dir`. */
export function isInside(dir: string, file: string): boolean {
  const rel = relative(resolve(dir), resolve(file))
  return rel === '' || (!rel.startsWith('..') && !/^([A-Za-z]:)?[\\/]/.test(rel))
}

/** Every csv in the folder, plus the csv files inside any zip (bill files in a zip are left alone). */
export async function readExportFolder(folder: string): Promise<ImportFile[]> {
  const files: ImportFile[] = []
  for (const name of readdirSync(folder).sort()) {
    const path = join(folder, name)
    if (!statSync(path).isFile()) continue
    const ext = extname(name).toLowerCase()
    if (ext === '.csv') files.push({ name, text: readFileSync(path, 'utf8') })
    else if (ext === '.zip') {
      const zip = await JSZip.loadAsync(readFileSync(path))
      for (const entry of Object.values(zip.files)) {
        if (entry.dir || extname(entry.name).toLowerCase() !== '.csv') continue
        files.push({ name: `${name} › ${entry.name}`, text: await entry.async('string') })
      }
    }
  }
  return files
}

const HELP = `Lovable data move — dry run and SQL. Writes files only; never touches a database.

  npx tsx --tsconfig tsconfig.app.json scripts/lovable-import.ts <folder> --out <folder outside the repo>

  <folder>           holds the Lovable exports (csv, or the financials zip)
  --out <folder>     where the report and SQL files go (must be outside the repository)
  --live <file>      the saved answer to 00-live-snapshot-query.sql, to tell new from already there
  --today <date>     today's date in UTC, YYYY-MM-DD (default: now)
  --own-cash <name>  a "Funded By" value that means the company's own money (repeatable)
  --max-kb <n>       largest SQL file to write, in KB (default 900); statements shrink to fit
`

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  if (args.help || !args.input || !args.out) {
    console.log(HELP)
    process.exit(args.help ? 0 : 1)
  }
  const input = resolve(args.input)
  const out = resolve(args.out)
  if (isInside(ROOT, out)) {
    throw new Error('--out is inside the repository. These files hold real business data: pick a folder outside it.')
  }
  if (!existsSync(input) || !statSync(input).isDirectory()) throw new Error(`No such folder: ${input}`)

  let snapshot: LiveSnapshot | null = null
  if (args.live) snapshot = parseLiveSnapshot(readFileSync(resolve(args.live), 'utf8'))

  const today = args.today ?? new Date().toISOString().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error('--today must look like 2026-01-31')

  const files = await readExportFolder(input)
  if (args.maxKb != null && !(args.maxKb >= 8)) throw new Error('--max-kb must be a number, 8 or more')
  const plan = buildImportPlan(files, {
    today,
    snapshot,
    ownCashLabels: args.ownCash,
    maxFileBytes: args.maxKb ? Math.round(args.maxKb * 1024) : undefined,
  })

  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'report.txt'), plan.report)
  writeFileSync(join(out, 'summary.txt'), plan.summary)
  writeFileSync(
    join(out, '00-live-snapshot-query.sql'),
    `-- Read-only. Run it through the database connector, save the answer as a file\n-- outside the repository, and pass that file to the importer with --live.\n${plan.snapshotQuery}`,
  )
  // SQL files left by an earlier run would be run by mistake: clear the ones this command wrote.
  for (const name of readdirSync(out)) {
    if (!/^\d\d-[a-z0-9-]+\.sql$/.test(name) || name.startsWith('00-')) continue
    if (readFileSync(join(out, name), 'utf8').startsWith('-- Lovable data move:')) rmSync(join(out, name))
  }
  for (const f of plan.sqlFiles) writeFileSync(join(out, f.name), f.sql)

  // Counts only on the screen. The full report, with names, stays in the folder.
  console.log(plan.summary)
  console.log(`Written to ${out}: report.txt, summary.txt, 00-live-snapshot-query.sql and ${plan.sqlFiles.length} SQL file(s).`)
}

const invoked = process.argv[1] ? resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false
if (invoked) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
