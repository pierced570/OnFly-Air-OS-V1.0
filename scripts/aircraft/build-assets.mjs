/**
 * Aircraft pictures for the app, built from JetGrade's own artwork.
 *
 *   node scripts/aircraft/build-assets.mjs --jetgrade <path to the jetgrade-web checkout>
 *
 * Writes into public/aircraft/:
 *   outlines/<id>.svg   one traced side profile per aircraft type (see outline-map.json)
 *   email/<id>.png      the same outline on a dark tile, for emails (mail clients do not draw SVG)
 *   class/<name>.webp   the four class renders, plus a .jpg copy for emails
 *   CREDITS.md          where every file came from
 *
 * Generated pictures are not built here: pull-generated.mjs fetches them into generated/ and lists
 * them in generated.json, which this script reads for CREDITS.md.
 *
 * The hand-drawn outlines/schematic-*.svg files are kept as they are and only get an email tile.
 * Nothing here talks to the network.
 */
import sharp from 'sharp'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const outDir = path.join(root, 'public/aircraft')

const PATH_OK = /^[MLZ0-9 .-]+$/
const TILE_W = 640
const TILE_H = 300
const INK = '#F4F2EC'
const GOLD = '#C9A227'

const CLASS_RENDERS = {
  'twin-turboprop': 'category-turboprop.jpg',
  'light-jet': 'category-light-jet.jpg',
  'midsize-jet': 'category-supermid.jpg',
  'heavy-jet': 'category-ulr.jpg',
}

function arg(name) {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

/** One dark tile with the outline standing on a gold ground line. */
function tileSvg(viewBox, inner) {
  const pad = 44
  const w = TILE_W - pad * 2
  const h = TILE_H - 96
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE_W}" height="${TILE_H}" viewBox="0 0 ${TILE_W} ${TILE_H}">`,
    '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">',
    '<stop offset="0" stop-color="#1B1B1F"/><stop offset="1" stop-color="#0A0A0C"/>',
    '</linearGradient></defs>',
    `<rect width="${TILE_W}" height="${TILE_H}" fill="url(#bg)"/>`,
    `<svg x="${pad}" y="46" width="${w}" height="${h}" viewBox="${viewBox}" preserveAspectRatio="xMidYMax meet">`,
    `<g fill="${INK}">${inner}</g>`,
    '</svg>',
    `<rect x="${pad - 14}" y="${46 + h + 3}" width="${w + 28}" height="2" fill="${GOLD}" opacity="0.75"/>`,
    '</svg>',
  ].join('')
}

async function writeTile(id, viewBox, inner) {
  const png = await sharp(Buffer.from(tileSvg(viewBox, inner)))
    .png({ compressionLevel: 9, palette: true, colours: 48 })
    .toBuffer()
  await writeFile(path.join(outDir, 'email', `${id}.png`), png)
  return png.length
}

/** Pull the viewBox and drawable markup out of one of our own schematic SVG files. */
function readSchematic(svg) {
  const vb = /viewBox="([^"]+)"/.exec(svg)
  const g = /<g[^>]*>([\s\S]*)<\/g>/.exec(svg)
  if (!vb || !g) throw new Error('schematic SVG is not in the expected shape')
  return { viewBox: vb[1], inner: g[1].replace(/\s+/g, ' ') }
}

async function main() {
  const jetgrade = arg('--jetgrade')
  if (!jetgrade) {
    console.error('Pass --jetgrade <path to the jetgrade-web checkout>')
    process.exit(1)
  }
  const map = JSON.parse(await readFile(path.join(here, 'outline-map.json'), 'utf8'))
  for (const d of ['outlines', 'email', 'class']) {
    await mkdir(path.join(outDir, d), { recursive: true })
  }

  const credits = []
  let bytes = 0

  for (const [id, slug] of Object.entries(map)) {
    const raw = JSON.parse(
      await readFile(path.join(jetgrade, 'public/side-profiles', `${slug}.json`), 'utf8'),
    )
    const [x, y, w, h] = raw.box
    if (typeof raw.d !== 'string' || !PATH_OK.test(raw.d) || !(w > 0 && h > 0)) {
      throw new Error(`side profile ${slug} is not in the expected shape`)
    }
    const viewBox = `${x} ${y} ${w} ${h}`
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"><path fill="#000" d="${raw.d}"/></svg>\n`
    await writeFile(path.join(outDir, 'outlines', `${id}.svg`), svg)
    bytes += svg.length
    bytes += await writeTile(id, viewBox, `<path d="${raw.d}"/>`)
    const licences = [...new Set((raw.refs ?? []).map((r) => r.license).filter(Boolean))]
    credits.push({
      id,
      slug,
      kind: raw.kind === 'drawing' ? 'three-view drawing, traced' : 'side elevation, traced',
      licences: licences.join(', ') || 'see JetGrade file',
    })
  }

  const schematics = (await readdir(path.join(outDir, 'outlines')))
    .filter((f) => f.startsWith('schematic-') && f.endsWith('.svg'))
    .sort()
  for (const f of schematics) {
    const svg = await readFile(path.join(outDir, 'outlines', f), 'utf8')
    const { viewBox, inner } = readSchematic(svg)
    bytes += svg.length
    bytes += await writeTile(f.replace(/\.svg$/, ''), viewBox, inner)
  }

  for (const [name, file] of Object.entries(CLASS_RENDERS)) {
    const src = path.join(jetgrade, 'src/assets', file)
    const webp = path.join(outDir, 'class', `${name}.webp`)
    const jpg = path.join(outDir, 'class', `${name}.jpg`)
    await sharp(src).resize({ width: 1200 }).webp({ quality: 72 }).toFile(webp)
    await sharp(src).resize({ width: 640 }).jpeg({ quality: 74, mozjpeg: true }).toFile(jpg)
    bytes += (await stat(webp)).size + (await stat(jpg)).size
  }

  const generated = JSON.parse(await readFile(path.join(here, 'generated.json'), 'utf8'))

  const lines = [
    '# Aircraft pictures — where each file came from',
    '',
    'Built by `scripts/aircraft/build-assets.mjs`. Do not hand-edit the generated files; re-run the script.',
    '',
    'No file here is a photograph of a real aircraft, and none shows a registration, an operator or a person.',
    '',
    '## Class renders (`class/`)',
    '',
    'JetGrade artwork: computer-generated renders made for the JetGrade site. Each `.webp` has a `.jpg` copy for emails.',
    '',
    '| File | From | Shows |',
    '| --- | --- | --- |',
    '| `class/twin-turboprop.webp` | JetGrade | A typical twin turboprop |',
    '| `class/light-jet.webp` | JetGrade | A typical light jet |',
    '| `class/midsize-jet.webp` | JetGrade | A typical midsize jet |',
    '| `class/heavy-jet.webp` | JetGrade | A typical heavy jet |',
    '',
    '## Traced side profiles (`outlines/`, with an email tile of the same name in `email/`)',
    '',
    'JetGrade artwork: one outline per type, traced by JetGrade from a side elevation of the real type',
    '(or from a three-view drawing). The reference licences are listed here; the full reference list for',
    'each outline (page, author, licence) is kept in the JetGrade side-profile file of the same slug.',
    '',
    '| File | From | JetGrade slug | How it was made | Reference licences |',
    '| --- | --- | --- | --- | --- |',
    ...credits.map(
      (c) =>
        `| \`outlines/${c.id}.svg\` | JetGrade | \`${c.slug}\` | ${c.kind} | ${c.licences} |`,
    ),
    '',
    '## Simplified drawings (`outlines/schematic-*.svg`)',
    '',
    'Drawn by hand for this app, for types JetGrade has no traced outline of. They show the general',
    'shape of the class only and are not to scale.',
    '',
    '| File | From | Used for |',
    '| --- | --- | --- |',
    ...schematics.map((f) => `| \`outlines/${f}\` | Drawn for this app | ${SCHEMATIC_USE[f] ?? 'Class silhouette'} |`),
    '',
    '## Generated pictures (`generated/`)',
    '',
    ...generatedSection(generated),
    '',
  ]
  await writeFile(path.join(outDir, 'CREDITS.md'), lines.join('\n'))

  console.log(
    `outlines: ${credits.length} traced + ${schematics.length} drawn; total ${(bytes / 1024).toFixed(0)} KB`,
  )
}

/** The generated-pictures part of CREDITS.md, from generated.json (written by pull-generated.mjs). */
function generatedSection(rows) {
  if (!rows.length) {
    return [
      'None yet. `scripts/aircraft/pull-generated.mjs` fetches a generated picture (Higgsfield) into',
      '`generated/` and records it in `scripts/aircraft/generated.json`; re-running this build lists it here.',
      'It needs one image host allowed first — the script names it.',
    ]
  }
  return [
    'Made with an image generator. Pictures only: never used for door, cabin or fit sizes.',
    '',
    '| File | From | Shows |',
    '| --- | --- | --- |',
    ...rows.map((r) => '| `' + r.file + '` | ' + r.from + ' | ' + r.shows + ' |'),
  ]
}

const SCHEMATIC_USE = {
  'schematic-piston-twin.svg': 'Low-wing piston twins (Navajo, Cessna 400 series, Baron and similar)',
  'schematic-piston-twin-high.svg': 'High-wing piston twins (Islander, Tecnam, Partenavia and similar)',
  'schematic-single-piston.svg': 'Single-engine piston aircraft',
  'schematic-boxy-twin.svg': 'Box-body twin turboprops (Shorts 330/360, Skyvan)',
  'schematic-prop-liner.svg': 'Large prop freighters and airliners (Convair, DC-6, EMB-120 and similar)',
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
