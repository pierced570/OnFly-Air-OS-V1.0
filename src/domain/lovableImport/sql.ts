/**
 * SQL text for the Lovable data move. Additive only: inserts that skip or
 * fill blanks when the row is already there. No deletes, no drops.
 */

export type Statement = { table: string; rows: number; sql: string }

export const lit = {
  text(v: string | null | undefined): string {
    if (v == null) return 'null'
    // Standard SQL string: double the quote. NUL cannot be stored.
    return `'${String(v).split('\u0000').join('').replace(/'/g, "''")}'`
  },
  num(v: number | null | undefined): string {
    return v == null || !Number.isFinite(v) ? 'null' : String(v)
  },
  int(v: number | null | undefined): string {
    return v == null || !Number.isFinite(v) ? 'null' : String(Math.round(v))
  },
  bool(v: boolean | null | undefined): string {
    return v == null ? 'null' : v ? 'true' : 'false'
  },
  json(v: unknown): string {
    return `${lit.text(JSON.stringify(v))}::jsonb`
  },
  date(v: string | null | undefined): string {
    return v ? `${lit.text(v)}::date` : 'null::date'
  },
  uuid(v: string | null | undefined): string {
    return v ? `${lit.text(v)}::uuid` : 'null::uuid'
  },
  textArray(v: string[]): string {
    return v.length ? `array[${v.map(lit.text).join(', ')}]::text[]` : `'{}'::text[]`
  },
}

/** The database side of `nameKey()` in util.ts: letters and digits only, lower case. */
export function sqlNameKey(expr: string): string {
  return `lower(regexp_replace(coalesce(${expr}, ''), '[^A-Za-z0-9]+', '', 'g'))`
}

/** An airport code the way the base lists are compared: letters and digits, upper case. */
export function sqlBaseCode(expr: string): string {
  return `regexp_replace(upper(coalesce(${expr}, '')), '[^A-Z0-9]', '', 'g')`
}

const SIMPLE_CAST = /::(?:text|int|bigint|numeric|boolean|uuid|date|jsonb)$/

/**
 * `(values …) as v(cols)`. The first row carries the casts and fixes each
 * column's type; later rows drop them, which keeps the files small.
 */
export function valuesTable(alias: string, columns: string[], rows: string[][]): string {
  const body = rows
    .map((r, i) => `    (${(i === 0 ? r : r.map((cell) => cell.replace(SIMPLE_CAST, ''))).join(', ')})`)
    .join(',\n')
  return `(values\n${body}\n  ) as ${alias}(${columns.join(', ')})`
}

/** Keep the value already stored; take the incoming one only where the stored one is blank. */
export function fillBlankText(table: string, column: string, incoming: string): string {
  return `${column} = coalesce(nullif(${table}.${column}, ''), ${incoming})`
}

export function fillBlank(table: string, column: string, incoming: string): string {
  return `${column} = coalesce(${table}.${column}, ${incoming})`
}

/** True when filling a blank would change the stored row. */
export function wouldFillText(table: string, column: string, incoming: string): string {
  return `(nullif(${table}.${column}, '') is null and nullif(${incoming}, '') is not null)`
}

export function wouldFill(table: string, column: string, incoming: string): string {
  return `(${table}.${column} is null and ${incoming} is not null)`
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/** Rows → groups of at most `maxRows` rows and about `maxBytes` bytes, so one statement stays small. */
export function chunkRows(rows: string[][], maxBytes = 200_000, maxRows = 100): string[][][] {
  const out: string[][][] = []
  let current: string[][] = []
  let size = 0
  for (const row of rows) {
    const bytes = row.reduce((n, cell) => n + byteLength(cell) + 2, 8)
    if (current.length && (current.length >= maxRows || size + bytes > maxBytes)) {
      out.push(current)
      current = []
      size = 0
    }
    current.push(row)
    size += bytes
  }
  if (current.length) out.push(current)
  return out
}

export type SqlFile = { name: string; sql: string; statements: number; bytes: number }

function byteLength(s: string): number {
  // UTF-8 length without a Buffer, so this stays usable in the browser.
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4
      i++
    } else n += 3
  }
  return n
}

/**
 * Statements → files, in order, each under `maxBytes`. Every file is one
 * transaction, so a file lands whole or not at all. Run them in name order.
 */
export function packSqlFiles(
  groups: Array<{ label: string; statements: Statement[] }>,
  maxBytes = 900_000,
): SqlFile[] {
  const files: SqlFile[] = []
  const head = (label: string) =>
    [
      `-- Lovable data move: ${label}.`,
      '-- Holds real business data: keep this file out of the repository.',
      '-- Additive only. Safe to run more than once. Run the files in name order.',
      '',
      'begin;',
      '',
    ].join('\n')
  const tail = '\ncommit;\n'
  for (const group of groups) {
    if (!group.statements.length) continue
    let part = 0
    let body: string[] = []
    let size = 0
    const flush = () => {
      if (!body.length) return
      part += 1
      const index = String(files.length + 1).padStart(2, '0')
      const sql = head(group.label) + body.join('\n\n') + tail
      files.push({
        name: `${index}-${group.label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}${part > 1 ? `-part${part}` : ''}.sql`,
        sql,
        statements: body.length,
        bytes: byteLength(sql),
      })
      body = []
      size = 0
    }
    for (const s of group.statements) {
      const bytes = byteLength(s.sql) + 2
      if (body.length && size + bytes > maxBytes - 400) flush()
      body.push(s.sql)
      size += bytes
    }
    flush()
  }
  return files
}
