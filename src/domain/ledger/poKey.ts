/**
 * PO keys — one canonical key for every way a PO number gets written.
 *
 * QuickBooks Online Essentials has no classes or projects, so the document
 * number is the only link between a trip and its invoice and bills. People
 * type the same PO as "PO #00123", "PO# 123", "po 123" or "P0-ABC-001"; this
 * module turns all of those into one key, keeps the text as written, and
 * builds the document numbers that go into QuickBooks.
 *
 * Nothing here guesses: text that cannot be read, or two trips that land on
 * the same key, come back flagged for a person to sort out.
 */

/** QuickBooks refuses document numbers longer than this. */
export const QB_DOC_NUMBER_MAX = 21

export type PoFlag =
  /** Nothing was written. */
  | 'empty'
  /** A stand-in such as "N/A" or "TBD", not a real PO. */
  | 'placeholder'
  /** No letters or digits to build a key from. */
  | 'unreadable'
  /** "P0" (zero) directly in front of a number was read as the label "PO". */
  | 'prefix_assumed'
  /** Too long to fit in a QuickBooks document number. */
  | 'too_long'
  /** Another trip has the same key. Set by `findPoCollisions`. */
  | 'collision'

export type NormalizedPo = {
  /** Exactly what was typed, with spacing tidied. */
  written: string
  /** Canonical key, or null when the text cannot be used as a PO. */
  key: string | null
  /**
   * The PO as it goes into QuickBooks (label removed, zeros and dashes kept
   * as typed). Null when there is no usable PO or it is too long.
   */
  doc_number: string | null
  flags: PoFlag[]
}

const PLACEHOLDER =
  /^(?:N\/?A|NA|NONE|NULL|NIL|TBD|TBA|TODO|PENDING|UNKNOWN|X+|\?+|-+|0+)$/i

/**
 * A leading "PO" label in any of its spellings, plus whatever sits between
 * it and the number ("#", ":", "No.", "Number").
 * "PO" only counts as a label when it is not the start of a longer word.
 */
const LABEL =
  /^(?:PURCHASE\s+ORDER|P\.\s*O\.?|PO|P0)(?![A-Z])(?:[\s#:.-]|NUMBER(?![A-Z])|NUM(?![A-Z])|NO\.?(?![A-Z0-9]))*/i

function tidy(text: unknown): string {
  return String(text ?? '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u00A0\u2007\u202F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The PO with its "PO #" label removed, still as typed. */
function stripLabel(written: string): string {
  const m = LABEL.exec(written)
  if (!m) return written.replace(/^#\s*/, '').trim()
  return written.slice(m[0].length).trim()
}

/** Letters and digits in runs, leading zeros dropped: "AB-0012" → "AB-12". */
function canonicalBody(body: string): string | null {
  const runs = body.toUpperCase().match(/[A-Z]+|[0-9]+/g)
  if (!runs?.length) return null
  return runs
    .map((run) => (/^[0-9]+$/.test(run) ? run.replace(/^0+(?=[0-9])/, '') : run))
    .join('-')
}

/**
 * Read a PO as written. Always returns the written text; `key` is null when
 * the PO cannot be used (see `flags` for why).
 */
export function normalizePo(text: unknown): NormalizedPo {
  const written = tidy(text)
  if (!written) {
    return { written, key: null, doc_number: null, flags: ['empty'] }
  }
  if (PLACEHOLDER.test(written)) {
    return { written, key: null, doc_number: null, flags: ['placeholder'] }
  }
  const body = stripLabel(written)
  if (!body) {
    return { written, key: null, doc_number: null, flags: ['empty'] }
  }
  if (PLACEHOLDER.test(body)) {
    return { written, key: null, doc_number: null, flags: ['placeholder'] }
  }
  const key = canonicalBody(body)
  if (!key) {
    return { written, key: null, doc_number: null, flags: ['unreadable'] }
  }
  const flags: PoFlag[] = []
  // "P0123" could be PO 123 with a typo, or the code P-0123. Say so.
  if (/^P0[0-9]/i.test(written)) flags.push('prefix_assumed')
  if (body.length > QB_DOC_NUMBER_MAX) {
    flags.push('too_long')
    return { written, key, doc_number: null, flags }
  }
  return { written, key, doc_number: body, flags }
}

/** The canonical key only, or null. */
export function poKey(text: unknown): string | null {
  return normalizePo(text).key
}

/** Operator 1 has no suffix; operator 2 is "-B", operator 3 "-C", and so on. */
export function operatorSuffix(slot: number): string {
  const n = Math.floor(slot)
  if (!(n >= 2)) return ''
  if (n > 26) return `-${n}`
  return `-${String.fromCharCode(64 + n)}`
}

export type OperatorDocNumber = {
  doc_number: string | null
  flags: PoFlag[]
}

/**
 * The QuickBooks document number for an operator's bill on a trip:
 * the PO for the first operator, PO-B for the second.
 */
export function operatorDocNumber(po: unknown, slot = 1): OperatorDocNumber {
  const n = normalizePo(po)
  if (!n.key) return { doc_number: null, flags: n.flags }
  const suffix = operatorSuffix(slot)
  const others = n.flags.filter((f) => f !== 'too_long')
  const asTyped = n.doc_number ? `${n.doc_number}${suffix}` : null
  if (asTyped && asTyped.length <= QB_DOC_NUMBER_MAX) {
    return { doc_number: asTyped, flags: others }
  }
  // The typed form does not fit — the shorter canonical key may.
  const short = `${n.key}${suffix}`
  if (short.length <= QB_DOC_NUMBER_MAX) {
    return { doc_number: short, flags: others }
  }
  return { doc_number: null, flags: [...others, 'too_long'] }
}

/** The second operator's document number (PO-B). */
export function secondOperatorDocNumber(po: unknown): OperatorDocNumber {
  return operatorDocNumber(po, 2)
}

export type DocNumberMatch =
  | { kind: 'match'; key: string; slot: number }
  | {
      kind: 'ambiguous'
      /** Every trip key + operator slot this document number could mean. */
      candidates: Array<{ key: string; slot: number }>
    }
  | { kind: 'none'; key: string | null }

/**
 * Work out which trip (and which operator on it) a QuickBooks document
 * number belongs to. "1234-B" is the second operator on PO 1234 — unless a
 * trip's own PO is "1234-B", in which case both readings are returned and a
 * person decides.
 */
export function matchDocNumber(
  docNumber: unknown,
  hasKey: (key: string) => boolean,
): DocNumberMatch {
  const n = normalizePo(docNumber)
  if (!n.key) return { kind: 'none', key: null }
  const candidates: Array<{ key: string; slot: number }> = []
  if (hasKey(n.key)) candidates.push({ key: n.key, slot: 1 })

  const body = stripLabel(n.written).toUpperCase()
  const suffix = /^(.*[A-Z0-9])\s*-\s*([B-Z])$/.exec(body)
  if (suffix) {
    const baseKey = canonicalBody(suffix[1]!)
    const slot = suffix[2]!.charCodeAt(0) - 64
    if (baseKey && baseKey !== n.key && hasKey(baseKey)) {
      candidates.push({ key: baseKey, slot })
    }
  }
  if (candidates.length === 1) {
    return { kind: 'match', key: candidates[0]!.key, slot: candidates[0]!.slot }
  }
  if (candidates.length > 1) return { kind: 'ambiguous', candidates }
  return { kind: 'none', key: n.key }
}

export type PoCollision = {
  key: string
  /** Ids of every record that landed on this key. */
  ids: string[]
  /** The different ways it was written. */
  written: string[]
}

export type PoAudit = {
  collisions: PoCollision[]
  /** Records whose PO could not be read at all. */
  unusable: Array<{ id: string; written: string; flags: PoFlag[] }>
}

/**
 * Find POs that cannot be trusted as a unique link: two records on one key,
 * and records with no readable PO. Flagged for a person — never resolved here.
 */
export function findPoCollisions(
  items: Array<{ id: string; po: unknown }>,
): PoAudit {
  const byKey = new Map<string, { ids: string[]; written: Set<string> }>()
  const unusable: PoAudit['unusable'] = []
  for (const item of items) {
    const n = normalizePo(item.po)
    if (!n.key) {
      unusable.push({ id: item.id, written: n.written, flags: n.flags })
      continue
    }
    const hit = byKey.get(n.key) ?? { ids: [], written: new Set<string>() }
    hit.ids.push(item.id)
    hit.written.add(n.written)
    byKey.set(n.key, hit)
  }
  const collisions: PoCollision[] = []
  for (const [key, hit] of byKey) {
    if (hit.ids.length > 1) {
      collisions.push({ key, ids: hit.ids, written: [...hit.written] })
    }
  }
  collisions.sort((a, b) => a.key.localeCompare(b.key))
  return { collisions, unusable }
}

/** Plain words for a flag, for the exceptions queue. */
export function poFlagLabel(flag: PoFlag): string {
  switch (flag) {
    case 'empty':
      return 'No PO written'
    case 'placeholder':
      return 'PO is a placeholder, not a number'
    case 'unreadable':
      return 'PO has no letters or numbers'
    case 'prefix_assumed':
      return 'Read "P0" as "PO" — check the number'
    case 'too_long':
      return `PO is longer than QuickBooks allows (${QB_DOC_NUMBER_MAX} characters)`
    case 'collision':
      return 'Another trip uses the same PO'
  }
}
