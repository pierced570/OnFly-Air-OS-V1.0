/**
 * Bring one generated aircraft picture (Higgsfield) into the app.
 *
 *   node scripts/aircraft/pull-generated.mjs <name> <picture address> "<what it shows>"
 *
 *   e.g. node scripts/aircraft/pull-generated.mjs piston-twin-studio \
 *          https://d8j0ntlcm91z4.cloudfront.net/<the rest of the address> \
 *          "A typical low-wing piston twin on a studio background"
 *
 * The picture address is the result link of the finished generation in
 * Higgsfield. It is passed in, not kept in this file: the address carries the
 * account's id and this repository is public.
 *
 * THE ONE HOST THIS NEEDS
 *   d8j0ntlcm91z4.cloudfront.net   (where Higgsfield serves finished pictures)
 * In a cloud session that host has to be on the environment's allowed list
 * before this can run. Until then the download is refused and nothing is
 * written. The script accepts no other host.
 *
 * What it writes:
 *   public/aircraft/generated/<name>.webp   for the app (at most 1280 px wide)
 *   public/aircraft/generated/<name>.jpg    for emails (640 px wide)
 *   scripts/aircraft/generated.json         one row per picture, read by
 *                                           build-assets.mjs for CREDITS.md
 *
 * Before a generated picture goes anywhere a client or a dispatcher sees it,
 * LOOK AT IT:
 *   - no registration, airline or operator name, logo or person in it;
 *   - it looks like the type it is meant to be;
 *   - it is only ever a picture. Door, cabin and fit drawings are drawn from
 *     the numbers in src/domain/aircraftProfiles.ts, never from a generated
 *     picture.
 * Then re-run build-assets.mjs so CREDITS.md lists it.
 */
import sharp from 'sharp'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ALLOWED_HOSTS = ['d8j0ntlcm91z4.cloudfront.net']
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024
const FOLDER_BUDGET_BYTES = 6 * 1024 * 1024

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const outDir = path.join(root, 'public/aircraft/generated')
const manifestPath = path.join(here, 'generated.json')

function fail(message) {
  console.error(message)
  process.exit(1)
}

async function folderBytes(dir) {
  let total = 0
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    total += entry.isDirectory() ? await folderBytes(full) : (await stat(full)).size
  }
  return total
}

async function main() {
  const [name, address, shows] = process.argv.slice(2)
  if (!name || !address || !shows) {
    fail('usage: node scripts/aircraft/pull-generated.mjs <name> <picture address> "<what it shows>"')
  }
  if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(name)) {
    fail('name: lower-case letters, digits and dashes only, e.g. piston-twin-studio')
  }

  let url
  try {
    url = new URL(address)
  } catch {
    fail('That is not a web address.')
  }
  if (url.protocol !== 'https:' || !ALLOWED_HOSTS.includes(url.hostname)) {
    fail(`Only pictures on ${ALLOWED_HOSTS.join(', ')} are fetched. Got: ${url.hostname}`)
  }

  // curl follows the session's proxy and certificate settings; plain fetch does not.
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'onfly-generated-'))
  const raw = path.join(tmp, 'picture')
  try {
    try {
      execFileSync(
        'curl',
        ['--fail', '--silent', '--show-error', '--location', '--max-time', '90', '--max-filesize', String(MAX_DOWNLOAD_BYTES), '--output', raw, url.href],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      )
    } catch (e) {
      const why = String(e?.stderr ?? e?.message ?? e).trim()
      fail(
        [
          'Could not fetch the picture. Nothing was written.',
          why,
          `If the network refused it: ${ALLOWED_HOSTS[0]} has to be on the environment's allowed hosts first.`,
        ].join('\n'),
      )
    }

    const meta = await sharp(raw).metadata()
    if (!meta.width || !meta.height) fail('The download is not a picture. Nothing was written.')

    await mkdir(outDir, { recursive: true })
    const webp = path.join(outDir, `${name}.webp`)
    const jpg = path.join(outDir, `${name}.jpg`)
    await sharp(raw).resize({ width: 1280, withoutEnlargement: true }).webp({ quality: 76 }).toFile(webp)
    await sharp(raw).resize({ width: 640, withoutEnlargement: true }).jpeg({ quality: 76, mozjpeg: true }).toFile(jpg)

    const rows = existsSync(manifestPath) ? JSON.parse(await readFile(manifestPath, 'utf8')) : []
    const row = { file: `generated/${name}.webp`, from: 'Generated (Higgsfield)', shows: shows.trim() }
    const kept = rows.filter((r) => r.file !== row.file)
    kept.push(row)
    kept.sort((a, b) => a.file.localeCompare(b.file))
    await writeFile(manifestPath, JSON.stringify(kept, null, 2) + '\n')

    const total = await folderBytes(path.join(root, 'public/aircraft'))
    const kb = (n) => `${(n / 1024).toFixed(0)} KB`
    console.log(`wrote public/aircraft/generated/${name}.webp (${kb((await stat(webp)).size)}) and .jpg (${kb((await stat(jpg)).size)})`)
    console.log(`source picture: ${meta.width} x ${meta.height}`)
    console.log(`public/aircraft is now ${kb(total)}${total > FOLDER_BUDGET_BYTES ? ' — OVER the 6 MB budget, drop or shrink something' : ''}`)
    console.log('')
    console.log('Next:')
    console.log('  1. Open the picture and check it: no registration, name, logo or person; right kind of aircraft.')
    console.log('  2. node scripts/aircraft/build-assets.mjs --jetgrade <path to jetgrade-web>   (adds it to CREDITS.md)')
    console.log('  3. Use it as a picture only — never for door, cabin or fit sizes.')
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

await main()
