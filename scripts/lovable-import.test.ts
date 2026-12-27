import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import { buildImportPlan } from '../src/domain/lovableImport'
import { isInside, parseArgs, readExportFolder } from './lovable-import'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const made: string[] = []
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

// Made-up rows under the real header.
const SHEET = [
  'Source,Date,PO,Client,Route,Aircraft,Tail,Operator,Pay Terms,Client Invoiced,Operator Paid,Margin,Funded By',
  'Live,2026-01-05,PO-1001,Acme Air,KAAA → KBBB,Test Jet 100,N100ZZ,Zulu Charter,Net 30,1000,800,200,OFA',
].join('\r\n')

describe('lovable-import command', () => {
  it('reads its options', () => {
    expect(parseArgs(['in', '--out', '/x/out', '--live', 's.json', '--today', '2026-01-02', '--max-kb', '60'])).toMatchObject({
      input: 'in',
      out: '/x/out',
      live: 's.json',
      today: '2026-01-02',
      maxKb: 60,
    })
    expect(parseArgs(['--own-cash', 'OFA', '--own-cash', 'Company', 'in']).ownCash).toEqual(['OFA', 'Company'])
    expect(() => parseArgs(['in', '--nope'])).toThrow()
  })

  it('refuses to write real data inside the repository', () => {
    expect(isInside(ROOT, join(ROOT, 'data', 'out'))).toBe(true)
    expect(isInside(ROOT, ROOT)).toBe(true)
    expect(isInside(ROOT, join(ROOT, '..', 'elsewhere'))).toBe(false)
    expect(isInside(ROOT, tmpdir())).toBe(false)
  })

  it('reads csv files and the csv inside a zip, and leaves bill files alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lovable-import-'))
    made.push(dir)
    const zip = new JSZip()
    zip.file('ofa_financials_made_up.csv', '\uFEFF' + SHEET)
    zip.file('vendor_bills/PO-1001.pdf', 'not a real bill')
    writeFileSync(join(dir, 'ofa_financials_made_up.zip'), await zip.generateAsync({ type: 'nodebuffer' }))
    writeFileSync(join(dir, 'whatever-name.csv'), 'x,y\n1,2')
    writeFileSync(join(dir, 'notes.txt'), 'ignored')

    const files = await readExportFolder(dir)
    expect(files.map((f) => f.name)).toEqual(['ofa_financials_made_up.zip › ofa_financials_made_up.csv', 'whatever-name.csv'])
    const plan = buildImportPlan(files, { today: '2026-12-27' })
    expect(plan.files.map((f) => f.kind)).toEqual(['financials', null])
    expect(plan.tallies[0]).toMatchObject({ table: 'financial_records', fresh: 1 })
  })
})
