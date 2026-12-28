/**
 * Prints the contrast of the staff theme in dark and light mode.
 *
 *   npx tsx scripts/theme-contrast.ts            # src/index.css
 *   npx tsx scripts/theme-contrast.ts other.css  # any copy of it
 *
 * Exits 1 when a pair is under its target, so it can gate a change.
 * Targets: body text 7:1, secondary text 4.5:1, gold text 4.5:1, borders and
 * control outlines 3:1, gold button label 4.5:1.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  THEME_SELECTORS,
  readCssTokens,
  themeContrastRows,
  type ThemeMode,
} from '../src/domain/contrast'

const file = resolve(process.argv[2] ?? 'src/index.css')
const css = readFileSync(file, 'utf8')

let failed = 0
console.log(`Theme contrast for ${file}`)
for (const mode of ['dark', 'light'] as ThemeMode[]) {
  const tokens = readCssTokens(css, THEME_SELECTORS[mode])
  console.log(`\n${mode.toUpperCase()} MODE`)
  console.log('| What | On | Colour | Surface | Ratio | Target | |')
  console.log('|---|---|---|---|---|---|---|')
  for (const row of themeContrastRows(tokens, mode)) {
    if (!row.pass) failed += 1
    console.log(
      `| ${row.what} | ${row.on} | ${row.fg} | ${row.bg} | ${row.ratio.toFixed(2)}:1 | ${row.target}:1 | ${row.pass ? 'ok' : 'LOW'} |`,
    )
  }
}

if (failed) {
  console.log(`\n${failed} pair(s) under target.`)
  process.exit(1)
}
console.log('\nAll pairs meet their targets.')
