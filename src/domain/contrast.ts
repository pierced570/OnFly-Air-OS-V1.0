/**
 * Colour contrast for the staff theme (WCAG 2.x relative luminance).
 *
 * Pure TypeScript. Used by `scripts/theme-contrast.ts` to print the table of
 * text, gold, border and button contrast for dark and light mode, and by the
 * test that keeps both modes above their targets.
 */

export type Rgb = { r: number; g: number; b: number }

/** `#abc`, `#aabbcc` (case-insensitive). Null for anything else. */
export function parseHex(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const h = m[1]!
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
  }
}

function channel(v: number): number {
  const s = v / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

export function relativeLuminance(c: Rgb): number {
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b)
}

/** Contrast ratio between two colours, 1 (same) to 21 (black on white). */
export function contrastRatio(a: string, b: string): number {
  const ca = parseHex(a)
  const cb = parseHex(b)
  if (!ca || !cb) return NaN
  const la = relativeLuminance(ca)
  const lb = relativeLuminance(cb)
  const hi = Math.max(la, lb)
  const lo = Math.min(la, lb)
  return (hi + 0.05) / (lo + 0.05)
}

/**
 * Custom properties of the first CSS rule that lists `selector` as one of its
 * selectors (an exact entry of the comma list, not a longer selector that
 * merely starts with it). `var(--x)` values are followed inside the same
 * rule, so `--text: var(--cream)` comes back as the cream hex.
 */
export function readCssTokens(css: string, selector: string): Record<string, string> {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '')
  let body: string | null = null
  for (const rule of plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = rule[1]!.split(',').map((s) => s.trim())
    if (selectors.includes(selector)) {
      body = rule[2]!
      break
    }
  }
  if (body == null) return {}
  const raw: Record<string, string> = {}
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    raw[m[1]!] = m[2]!.trim()
  }
  const resolve = (value: string, depth = 0): string => {
    const ref = /^var\((--[a-z0-9-]+)\)$/i.exec(value)
    if (!ref || depth > 8) return value
    const next = raw[ref[1]!]
    return next ? resolve(next, depth + 1) : value
  }
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) out[k] = resolve(v)
  return out
}

export type ThemeMode = 'dark' | 'light'

/** Where each mode's tokens live in `src/index.css`. */
export const THEME_SELECTORS: Record<ThemeMode, string> = {
  dark: '[data-theme="dispatcher"][data-appearance="dark"]',
  light: 'html[data-appearance="light"][data-theme="dispatcher"]',
}

export type ContrastRow = {
  /** What is being read, in plain words. */
  what: string
  /** What it sits on. */
  on: string
  fg: string
  bg: string
  ratio: number
  /** Minimum the theme promises for this pair. */
  target: number
  pass: boolean
}

/**
 * The pairs the theme is held to: body text 7:1, secondary text 4.5:1, gold
 * text 4.5:1, borders and control outlines 3:1, the gold button label 4.5:1,
 * each against the page and the card surface.
 */
export function themeContrastRows(tokens: Record<string, string>, mode: ThemeMode): ContrastRow[] {
  const t = (name: string) => tokens[name] ?? ''
  const page = t('--ink')
  const card = t('--surface')
  // Older token sets had no fill/label pair: the button was --gold with the
  // page colour (dark) or the brand ink (light) on it.
  const fill = t('--gold-fill') || t('--gold')
  const label = t('--on-gold') || (mode === 'dark' ? t('--ink') : t('--brand-ink'))
  const pairs: [string, string, string, string, number][] = [
    ['Body text', 'page', t('--cream'), page, 7],
    ['Body text', 'card', t('--cream'), card, 7],
    ['Secondary text', 'page', t('--muted'), page, 4.5],
    ['Secondary text', 'card', t('--muted'), card, 4.5],
    ['Gold text', 'page', t('--gold'), page, 4.5],
    ['Gold text', 'card', t('--gold'), card, 4.5],
    ['Border', 'page', t('--border'), page, 3],
    ['Border', 'card', t('--border'), card, 3],
    ['Gold button label', 'gold button', label, fill, 4.5],
  ]
  return pairs.map(([what, on, fg, bg, target]) => {
    const ratio = contrastRatio(fg, bg)
    return { what, on, fg, bg, ratio, target, pass: Number.isFinite(ratio) && ratio >= target }
  })
}
