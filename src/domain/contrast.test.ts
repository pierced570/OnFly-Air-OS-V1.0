import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  THEME_SELECTORS,
  contrastRatio,
  parseHex,
  readCssTokens,
  themeContrastRows,
  type ThemeMode,
} from './contrast'

describe('contrastRatio', () => {
  it('is 21 for black on white and 1 for the same colour', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect(contrastRatio('#c9a227', '#c9a227')).toBeCloseTo(1, 5)
  })

  it('does not care which colour is in front', () => {
    expect(contrastRatio('#c9a227', '#0c0c0e')).toBeCloseTo(contrastRatio('#0c0c0e', '#c9a227'), 8)
  })

  it('reads short and long hex, and rejects anything else', () => {
    expect(parseHex('#fff')).toEqual({ r: 255, g: 255, b: 255 })
    expect(parseHex('C9A227')).toEqual({ r: 201, g: 162, b: 39 })
    expect(parseHex('rgb(0,0,0)')).toBeNull()
    expect(Number.isNaN(contrastRatio('gold', '#000'))).toBe(true)
  })
})

describe('readCssTokens', () => {
  const css = [
    '/* a comment with a { brace */',
    '.a, .b .c { --ink: #111111; --text: var(--cream); --cream: #eeeeee; }',
    '.b { --ink: #222222; }',
  ].join('\n')

  it('takes the rule that lists the selector exactly', () => {
    expect(readCssTokens(css, '.b')['--ink']).toBe('#222222')
    expect(readCssTokens(css, '.a')['--ink']).toBe('#111111')
  })

  it('follows var() inside the same rule', () => {
    expect(readCssTokens(css, '.a')['--text']).toBe('#eeeeee')
  })

  it('is empty when the selector is not there', () => {
    expect(readCssTokens(css, '.nope')).toEqual({})
  })
})

describe('staff theme in src/index.css', () => {
  const css = readFileSync(resolve(__dirname, '../index.css'), 'utf8')

  for (const mode of ['dark', 'light'] as ThemeMode[]) {
    it(`${mode} mode meets every contrast target`, () => {
      const tokens = readCssTokens(css, THEME_SELECTORS[mode])
      const rows = themeContrastRows(tokens, mode)
      expect(rows.length).toBe(9)
      const low = rows.filter((r) => !r.pass).map((r) => `${r.what} on ${r.on}: ${r.ratio.toFixed(2)}`)
      expect(low).toEqual([])
    })

    it(`${mode} mode keeps the brand gold on filled buttons`, () => {
      const tokens = readCssTokens(css, THEME_SELECTORS[mode])
      expect(tokens['--gold-fill']?.toLowerCase()).toBe('#c9a227')
    })
  }

  it('dark mode is charcoal, not black, and the card steps up from the page', () => {
    const t = readCssTokens(css, THEME_SELECTORS.dark)
    expect(contrastRatio(t['--ink']!, '#000000')).toBeGreaterThan(1.15)
    expect(contrastRatio(t['--surface']!, t['--ink']!)).toBeGreaterThan(1.12)
    expect(contrastRatio(t['--surface-2']!, t['--surface']!)).toBeGreaterThan(1.12)
  })

  it('light mode is cream paper, not white, with a lighter card on it', () => {
    const t = readCssTokens(css, THEME_SELECTORS.light)
    expect(contrastRatio(t['--ink']!, '#ffffff')).toBeGreaterThan(1.15)
    expect(contrastRatio(t['--surface']!, t['--ink']!)).toBeGreaterThan(1.1)
  })
})
