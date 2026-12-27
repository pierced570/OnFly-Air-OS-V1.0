/**
 * Small pure helpers for the Lovable data move: CSV reading, stable ids,
 * name keys, dates and money. No I/O, UTC only.
 */

/** CSV text → rows of cells. Leading BOM, quoted cells, doubled quotes, CRLF. Blank lines are dropped. */
export function parseCsvRows(text: string): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const rows: string[][] = []
  let cur: string[] = []
  let field = ''
  let inQuotes = false
  const endRow = () => {
    cur.push(field)
    field = ''
    if (cur.some((c) => c.trim())) rows.push(cur)
    cur = []
  }
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"'
          i++
        } else inQuotes = false
      } else field += ch
      continue
    }
    if (ch === '"') inQuotes = true
    else if (ch === ',') {
      cur.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      endRow()
    } else field += ch
  }
  if (field.length || cur.length) endRow()
  return rows
}

export type CsvRow = Record<string, string>

/** Rows after the header, keyed by the header's cell text (trimmed). */
export function objectsFromRows(header: string[], rows: string[][]): CsvRow[] {
  const keys = header.map((h) => h.trim())
  return rows.map((cols) => {
    const row: CsvRow = {}
    keys.forEach((k, i) => {
      if (k) row[k] = (cols[i] ?? '').trim()
    })
    return row
  })
}

/** A cell by any of its header names, whatever the letter case. */
export function cellOf(row: CsvRow, ...names: string[]): string {
  const keys = Object.keys(row)
  for (const name of names) {
    const want = name.toLowerCase()
    const key = keys.find((k) => k.trim().toLowerCase() === want)
    if (key && row[key] != null && row[key]!.trim()) return row[key]!.trim()
  }
  return ''
}

// ---------------------------------------------------------------------------
// Stable ids

function hash128(str: string): [number, number, number, number] {
  let h1 = 1779033703
  let h2 = 3144134277
  let h3 = 1013904242
  let h4 = 2773480762
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i)
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067)
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233)
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213)
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179)
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067)
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233)
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213)
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179)
  h1 ^= h2 ^ h3 ^ h4
  h2 ^= h1
  h3 ^= h1
  h4 ^= h1
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0]
}

/**
 * The same uuid for the same thing every time, so a second run finds the row
 * the first run wrote. Shaped like a version-5 uuid.
 */
export function stableUuid(kind: string, key: string): string {
  const hex = hash128(`lovable:${kind}:${key}`)
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('')
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-')
}

// ---------------------------------------------------------------------------
// Names, dates, money

/** Letters and digits only, lower case. The database side uses the same rule (see sql.ts). */
export function nameKey(name: string | null | undefined): string {
  return (name ?? '').replace(/[^A-Za-z0-9]+/g, '').toLowerCase()
}

export function digitsOf(text: string | null | undefined): string {
  return (text ?? '').replace(/[^0-9]/g, '')
}

/** "2026-03-09", "3/9/2026" or "3/9/26" → "2026-03-09". Anything else → null. */
export function parseDateIso(text: string | null | undefined): string | null {
  const s = (text ?? '').trim()
  if (!s) return null
  let y: number
  let m: number
  let d: number
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/)
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/)
  if (iso) {
    y = Number(iso[1])
    m = Number(iso[2])
    d = Number(iso[3])
  } else if (us) {
    m = Number(us[1])
    d = Number(us[2])
    y = Number(us[3])
    if (y < 100) y += 2000
  } else return null
  const t = new Date(Date.UTC(y, m - 1, d))
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null
  return t.toISOString().slice(0, 10)
}

/** "$1,234.50", "(200)", "1234" → a number. Blank or not a number → null. */
export function parseMoney(text: string | null | undefined): number | null {
  const s = (text ?? '').trim()
  if (!s) return null
  const negative = /^\(.*\)$/.test(s) || s.startsWith('-')
  const n = Number(s.replace(/[^0-9.]/g, ''))
  if (!Number.isFinite(n) || !/[0-9]/.test(s)) return null
  return negative ? -n : n
}

export function isYes(text: string | null | undefined): boolean {
  return /^(y|yes|true|1|x|paid)$/i.test((text ?? '').trim())
}

/** An airport code out of a place cell: "KDTW", "Detroit (KDTW)", "DTW". Null when there is none. */
export function airportCodeOf(text: string | null | undefined): string | null {
  const s = (text ?? '').trim()
  if (!s) return null
  if (/^[A-Za-z][A-Za-z0-9]{2,3}$/.test(s)) return s.toUpperCase()
  const four = s.match(/\b([A-Z][A-Z0-9]{3})\b/)
  if (four) return four[1]!
  const paren = s.match(/\(([A-Za-z][A-Za-z0-9]{2,3})\)/)
  return paren ? paren[1]!.toUpperCase() : null
}

/** A registration that looks real: "N123AB", "C-GABC", "XA-ABC". */
export function tailOf(text: string | null | undefined): string | null {
  const s = (text ?? '').trim().toUpperCase()
  if (/^N[1-9][0-9A-Z]{0,4}$/.test(s)) return s
  if (/^[A-Z0-9]{1,2}-[A-Z0-9]{3,5}$/.test(s)) return s
  return null
}
