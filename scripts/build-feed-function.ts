/**
 * Refresh the files the tracking server function shares with the app:
 *   - copies src/domain/adsbFeed.ts and adsbFeedService.ts verbatim
 *   - regenerates the list of directory tails
 *
 * Run after changing either domain file or re-importing the operator
 * directory:  npm run build:feed
 */

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  FEED_FUNCTION_DIR,
  FEED_SHARED_FILES,
  directoryTailList,
  directoryTailsSource,
} from '../src/domain/adsbFeedBundle.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, FEED_FUNCTION_DIR)
mkdirSync(outDir, { recursive: true })

for (const file of FEED_SHARED_FILES) {
  copyFileSync(join(root, 'src/domain', file), join(outDir, file))
  console.log(`copied ${file}`)
}

const pack = JSON.parse(
  readFileSync(join(root, 'src/fixtures/operator_directory.json'), 'utf8'),
) as { aircraft: unknown[][] }
const tails = directoryTailList(pack.aircraft)
writeFileSync(join(outDir, 'directoryTails.ts'), directoryTailsSource(tails))
console.log(`wrote directoryTails.ts (${tails.length} tails)`)
