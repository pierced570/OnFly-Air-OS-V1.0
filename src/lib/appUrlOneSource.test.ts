/**
 * The app is moving to a new address. Every link the app generates must come
 * from `src/lib/appUrl.ts`, so the move is one setting. This test reads the
 * source and fails if a file starts building its own address again.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(process.cwd(), 'src')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full))
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full)
  }
  return out
}

/** Code only: block comments and whole-line comments are dropped. */
function codeOf(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n')
}

function filesMatching(re: RegExp, allow: string[] = []): string[] {
  return sourceFiles(SRC)
    .filter((f) => re.test(codeOf(f)))
    .map((f) => relative(SRC, f).split('\\').join('/'))
    .filter((f) => !allow.includes(f))
    .sort()
}

describe('one source for the app address', () => {
  it('only appUrl.ts reads the address setting', () => {
    expect(filesMatching(/env\??\.VITE_APP_URL/, ['lib/appUrl.ts'])).toEqual([])
  })

  it('only appUrl.ts falls back to the page address', () => {
    // QuickBooks sign-in returns to the page the person is on, not a shared link.
    expect(
      filesMatching(/location\??\.origin/, ['lib/appUrl.ts', 'lib/useQuickBooksDashboard.ts']),
    ).toEqual([])
  })

  it('no file hard-codes the app host', () => {
    expect(
      filesMatching(/ofaops\.onflyair\.com|app\.onflyair\.com|[a-z0-9-]+\.vercel\.app/i, ['lib/appUrl.ts']),
    ).toEqual([])
  })
})
