/**
 * Operator records made in this browser because the database could not take
 * them (local development, or a write that was turned down). Kept so the
 * record is still there after a reload. With a working database this list
 * stays empty: the record lives in the operators table like any other.
 *
 * Deliberately tiny and free of other stores, so the network loader can read
 * it without a loop of imports.
 */

import type { OperatorRow } from '@/lib/types'

const KEY = 'onfly.operators.local.v1'

function read(): OperatorRow[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const raw = localStorage.getItem(KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (o): o is OperatorRow =>
        Boolean(o) &&
        typeof o === 'object' &&
        typeof (o as OperatorRow).id === 'string' &&
        typeof (o as OperatorRow).name === 'string',
    )
  } catch {
    return []
  }
}

export function listLocalOperators(): OperatorRow[] {
  return read()
}

/** Keep (or replace) one operator record in this browser. */
export function saveLocalOperator(op: OperatorRow): void {
  const rows = read().filter((o) => o.id !== op.id)
  rows.push(op)
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, JSON.stringify(rows))
  } catch {
    /* storage full or blocked: the record still shows until the page is reloaded */
  }
}

export function isLocalOperator(id: string): boolean {
  return read().some((o) => o.id === id)
}

// ---------------------------------------------------------------------------
// Changes to operator records that could not go to the database
// ---------------------------------------------------------------------------

const PATCH_KEY = 'onfly.operators.localPatch.v1'

function readPatches(): Record<string, Partial<OperatorRow>> {
  try {
    if (typeof localStorage === 'undefined') return {}
    const parsed: unknown = JSON.parse(localStorage.getItem(PATCH_KEY) ?? '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, Partial<OperatorRow>>)
      : {}
  } catch {
    return {}
  }
}

/** What this browser changed on operator records, by operator id. */
export function listLocalOperatorPatches(): Record<string, Partial<OperatorRow>> {
  return readPatches()
}

/** Keep a change to one operator record in this browser, on top of earlier ones. */
export function saveLocalOperatorPatch(id: string, patch: Partial<OperatorRow>): void {
  // A record that only lives here is changed in place.
  const mine = read().find((o) => o.id === id)
  if (mine) {
    saveLocalOperator({ ...mine, ...patch })
    return
  }
  const all = readPatches()
  all[id] = { ...all[id], ...patch }
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(PATCH_KEY, JSON.stringify(all))
  } catch {
    /* storage full or blocked: the change still shows until the page is reloaded */
  }
}
