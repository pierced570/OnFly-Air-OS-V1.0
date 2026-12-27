import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import pack from '@/fixtures/operator_directory.json'
import {
  FEED_FUNCTION_DIR,
  FEED_SHARED_FILES,
  directoryTailList,
  directoryTailsSource,
} from './adsbFeedBundle'

const root = process.cwd()
const read = (rel: string) => readFileSync(join(root, rel), 'utf8')

describe('the tracking server function shares its logic with the app', () => {
  for (const file of FEED_SHARED_FILES) {
    it(`${file} in the function is an exact copy (run: npm run build:feed)`, () => {
      expect(read(join(FEED_FUNCTION_DIR, file))).toBe(read(join('src/domain', file)))
    })
  }

  it('shared files import nothing the server cannot load', () => {
    expect(read('src/domain/adsbFeed.ts')).not.toMatch(/^\s*import\s/m)
    const imports = [
      ...read('src/domain/adsbFeedService.ts').matchAll(/from\s+'([^']+)'/g),
    ].map((m) => m[1])
    expect(imports).toEqual(['./adsbFeed.ts'])
  })

  it('the tail list in the function matches the operator directory (run: npm run build:feed)', () => {
    const tails = directoryTailList((pack as { aircraft: unknown[][] }).aircraft)
    expect(tails.length).toBeGreaterThan(8000)
    expect(read(join(FEED_FUNCTION_DIR, 'directoryTails.ts'))).toBe(
      directoryTailsSource(tails),
    )
  })

  it('tails are unique, upper case and sorted', () => {
    const tails = directoryTailList([['n2bb'], ['N1AA'], [' n2bb '], [''], [null]])
    expect(tails).toEqual(['N1AA', 'N2BB'])
  })
})
