/**
 * Lovable "approved operators" and "common bases / call order" exports →
 * operator drafts for the live operators, operator contacts and aircraft.
 *
 * The import only adds: a value already in the new app is never replaced.
 */

import { airportCodeOf, cellOf, digitsOf, isYes, nameKey, objectsFromRows, parseMoney, tailOf, type CsvRow } from './util'

export type OperatorContactDraft = {
  /** Order the contacts are added in: the named person first. */
  order: number
  name: string
  role: string
  cell: string | null
  email: string | null
  after_hours: boolean
}

export type AircraftDraft = {
  tail: string
  type_name: string | null
  category: string | null
  /** Lovable's "Class" column: piston, turboprop, light jet and so on. */
  aircraft_class: string | null
  seats: number | null
  range_nm: number | null
  max_payload_lbs: number | null
  base_icao: string | null
  active: boolean
}

export type OperatorDraft = {
  key: string
  name: string
  base_icao: string | null
  region: string | null
  certificate_no: string | null
  usefulness: number | null
  notes: string | null
  ops_email: string | null
  /** Insurance cover in whole US cents. The export gives whole dollars. */
  insurance_amount_cents: number | null
  insurance_notes: string | null
  verified_address: string | null
  billing_address: string | null
  billing_email: string | null
  website: string | null
  faa_office: string | null
  best_use: string | null
  /** How many aircraft the operator says it flies. Lovable stores 0 for "not set". */
  fleet_size: number | null
  /** What the operator can do, plus Lovable's own vetting facts under `lovable`. */
  capabilities: Record<string, unknown>
  contacts: OperatorContactDraft[]
  aircraft: AircraftDraft[]
  sources: Array<'approved_operators' | 'base_priority'>
}

export type OperatorParse = {
  operators: OperatorDraft[]
  flags: string[]
  /** Rows read per file kind. */
  rows: number
  /** Base lists found in the call-order file (nowhere to store them yet). */
  bases: number
  callOrderRows: number
}

function intOrNull(v: string): number | null {
  const n = Number(v.replace(/[^0-9.-]/g, ''))
  return v.trim() && Number.isFinite(n) ? Math.round(n) : null
}

function textOrNull(v: string): string | null {
  return v.trim() ? v.trim() : null
}

/** A count or an amount that has to be more than nothing to mean anything. */
function positiveOrNull(n: number | null): number | null {
  return n != null && n > 0 ? n : null
}

/** "$1,000,000" or "1000000" (whole dollars) → whole cents. */
function centsOrNull(v: string): number | null {
  const dollars = positiveOrNull(parseMoney(v))
  return dollars == null ? null : Math.round(dollars * 100)
}

function splitList(v: string): string[] {
  return v
    .split('|')
    .map((p) => p.trim())
    .filter(Boolean)
}

const ALL_HOURS = /24\s*\/\s*7|24\s*-?\s*h(?:ou)?rs?\b|after\s*h(?:ou)?rs?\b/i

/** "24/7 - Terri" → "Terri", "24/7" → "". */
function withoutAllHours(label: string): string {
  return label
    .replace(ALL_HOURS, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s\-–:]+|[\s\-–:]+$/g, '')
}

/**
 * Every phone line of an operator, the one that answers at night ahead of the
 * office ones. The same number can sit in several columns; the label a person typed next to it
 * ("24/7 - Terri", "Owner - Hal") is the name it keeps.
 */
function contactsFrom(row: CsvRow): OperatorContactDraft[] {
  const labelled = splitList(cellOf(row, 'Extra Contacts')).map((p) => {
    const m = p.match(/^(.*?):\s*(.+)$/)
    return { label: m ? m[1]!.trim() : '', phone: m ? m[2]!.trim() : p }
  })
  const labelOf = new Map<string, string>()
  for (const { label, phone } of labelled) {
    const key = digitsOf(phone)
    if (key && label && !labelOf.has(key)) labelOf.set(key, label)
  }
  const nightLine = digitsOf(cellOf(row, '24hr Phone'))

  const out: Array<Omit<OperatorContactDraft, 'order'>> = []
  const seen = new Set<string>()
  const add = (c: Omit<OperatorContactDraft, 'order' | 'after_hours'>) => {
    const digits = c.cell ? digitsOf(c.cell) : ''
    const key = digits ? `p:${digits}` : c.email ? `e:${c.email.toLowerCase()}` : ''
    if (!key || seen.has(key)) return
    seen.add(key)
    const label = labelOf.get(digits) ?? ''
    const after_hours = Boolean(digits && digits === nightLine) || ALL_HOURS.test(label)
    const named = withoutAllHours(label)
    out.push({ ...c, name: c.name || named || (after_hours ? '24 hour line' : 'Main line'), after_hours })
  }
  const line = (role: string, phone: string, fallback = '') => {
    const cell = phone.trim()
    if (cell) add({ name: labelOf.has(digitsOf(cell)) ? '' : fallback, role, cell, email: null })
  }
  // A named person goes in under their own name; a bare number under its label.
  add({
    name: cellOf(row, 'Primary Contact'),
    role: 'primary',
    cell: textOrNull(cellOf(row, 'Contact Phone')),
    email: textOrNull(cellOf(row, 'Contact Email')),
  })
  line('ops', cellOf(row, '24hr Phone'), '24 hour line')
  line('ops', cellOf(row, 'Backup Phone'), 'Backup line')
  line('office', cellOf(row, 'Company Number'), 'Main line')
  for (const p of splitList(cellOf(row, 'Additional Phones'))) line('office', p, 'Phone')
  for (const { label, phone } of labelled) line('ops', phone, label || 'Contact')
  // The person Lovable names, then the lines that answer at night, then the rest.
  const person = cellOf(row, 'Primary Contact')
  const rank = (c: (typeof out)[number]) => (person && c.name === person ? 0 : c.after_hours ? 1 : 2)
  return out
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
    .map(({ c }, order) => ({ ...c, order }))
}

function capabilitiesFrom(row: CsvRow): Record<string, unknown> {
  const caps: Record<string, unknown> = {}
  const flag = (key: string, header: string) => {
    const v = cellOf(row, header)
    if (v) caps[key] = isYes(v)
  }
  flag('pax', 'Pax')
  flag('cargo', 'Cargo')
  flag('hazmat', 'Hazmat')
  flag('medivac', 'Medivac')
  flag('ops_24hr', '24hr Ops')
  const lovable: Record<string, string> = {}
  const keep = (key: string, header: string) => {
    const v = cellOf(row, header)
    if (v) lovable[key] = v
  }
  keep('approval_tier', 'Approval Tier')
  keep('onboarding_status', 'Onboarding Status')
  keep('call_out_time', 'Call-Out Time')
  keep('argus', 'Argus')
  keep('wyvern', 'Wyvern')
  caps.lovable = { source: 'lovable', ...lovable }
  return caps
}

function draftFrom(row: CsvRow, source: OperatorDraft['sources'][number]): OperatorDraft | null {
  const name = cellOf(row, 'Company')
  if (!name) return null
  const base = cellOf(row, 'Base Location', 'Operator Base')
  return {
    key: nameKey(name),
    name,
    base_icao: airportCodeOf(base),
    region: textOrNull(cellOf(row, 'Region')),
    certificate_no: textOrNull(cellOf(row, 'Certificate #')),
    usefulness: intOrNull(cellOf(row, 'Usefulness')),
    notes: textOrNull(cellOf(row, 'Notes', 'Operator Notes')),
    ops_email: textOrNull(cellOf(row, 'General Email')),
    insurance_amount_cents: centsOrNull(cellOf(row, 'Insurance $')),
    insurance_notes: textOrNull(cellOf(row, 'Insurance Info')),
    verified_address: textOrNull(cellOf(row, 'Verified Address')),
    billing_address: textOrNull(cellOf(row, 'Billing Address')),
    billing_email: textOrNull(cellOf(row, 'Billing Email')),
    website: textOrNull(cellOf(row, 'Website')),
    faa_office: textOrNull(cellOf(row, 'FAA District')),
    best_use: textOrNull(cellOf(row, 'Best Use')),
    fleet_size: positiveOrNull(intOrNull(cellOf(row, 'Total Aircraft'))),
    capabilities: capabilitiesFrom(row),
    contacts: contactsFrom(row),
    aircraft: [],
    sources: [source],
  }
}

/** Fold a second sighting of the same company into the first: blanks get filled, nothing is replaced. */
function mergeDraft(into: OperatorDraft, from: OperatorDraft): void {
  into.base_icao ??= from.base_icao
  into.region ??= from.region
  into.certificate_no ??= from.certificate_no
  into.usefulness ??= from.usefulness
  into.notes ??= from.notes
  into.ops_email ??= from.ops_email
  into.insurance_amount_cents ??= from.insurance_amount_cents
  into.insurance_notes ??= from.insurance_notes
  into.verified_address ??= from.verified_address
  into.billing_address ??= from.billing_address
  into.billing_email ??= from.billing_email
  into.website ??= from.website
  into.faa_office ??= from.faa_office
  into.best_use ??= from.best_use
  into.fleet_size ??= from.fleet_size
  const mine = (into.capabilities.lovable ?? {}) as Record<string, unknown>
  const theirs = (from.capabilities.lovable ?? {}) as Record<string, unknown>
  into.capabilities = { ...from.capabilities, ...into.capabilities, lovable: { ...theirs, ...mine } }
  const seen = new Set(
    into.contacts.map((c) => (c.cell ? `p:${digitsOf(c.cell)}` : `e:${(c.email ?? '').toLowerCase()}`)),
  )
  for (const c of from.contacts) {
    const key = c.cell ? `p:${digitsOf(c.cell)}` : `e:${(c.email ?? '').toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    into.contacts.push({ ...c, order: into.contacts.length })
  }
  for (const a of from.aircraft) addAircraft(into, a)
  for (const s of from.sources) if (!into.sources.includes(s)) into.sources.push(s)
}

function addAircraft(op: OperatorDraft, a: AircraftDraft): void {
  const hit = op.aircraft.find((x) => x.tail === a.tail)
  if (!hit) {
    op.aircraft.push(a)
    return
  }
  hit.type_name ??= a.type_name
  hit.category ??= a.category
  hit.aircraft_class ??= a.aircraft_class
  hit.seats ??= a.seats
  hit.range_nm ??= a.range_nm
  hit.max_payload_lbs ??= a.max_payload_lbs
  hit.base_icao ??= a.base_icao
}

/**
 * The approved-operators file: two header rows (company columns, then the
 * aircraft columns: Tail #, Aircraft Type, Category, Class, Seats, Range,
 * Max Payload, Active), then a COMPANY row followed by its "aircraft" rows.
 */
export function parseApprovedOperators(rows: string[][]): OperatorParse {
  const flags: string[] = []
  const byKey = new Map<string, OperatorDraft>()
  const header = rows[0] ?? []
  let current: OperatorDraft | null = null
  let read = 0
  for (const cols of rows.slice(1)) {
    const type = (cols[0] ?? '').trim().toLowerCase()
    if (type === 'company') {
      read += 1
      const draft = draftFrom(objectsFromRows(header, [cols])[0]!, 'approved_operators')
      if (!draft) {
        flags.push('A company row has no company name — skipped.')
        current = null
        continue
      }
      const existing = byKey.get(draft.key)
      if (existing) {
        flags.push(`Company listed twice: ${draft.name}. The two rows were folded into one operator.`)
        mergeDraft(existing, draft)
        current = existing
      } else {
        byKey.set(draft.key, draft)
        current = draft
      }
      continue
    }
    if (type === 'aircraft' && current) {
      const tail = tailOf(cols[1])
      if (!tail) {
        if ((cols[1] ?? '').trim() && !/^\(no tail/i.test((cols[1] ?? '').trim())) {
          flags.push(`${current.name}: an aircraft line has no usable tail number — skipped.`)
        }
        continue
      }
      addAircraft(current, {
        tail,
        type_name: textOrNull(cols[2] ?? ''),
        category: textOrNull(cols[3] ?? ''),
        aircraft_class: textOrNull(cols[4] ?? ''),
        seats: intOrNull(cols[5] ?? ''),
        range_nm: intOrNull(cols[6] ?? ''),
        max_payload_lbs: intOrNull(cols[7] ?? ''),
        base_icao: current.base_icao,
        active: !/^no$/i.test((cols[8] ?? '').trim()),
      })
    }
  }
  return { operators: [...byKey.values()], flags, rows: read, bases: 0, callOrderRows: 0 }
}

/** The call-order file: a BASE row, then one "call" row per operator in calling order. */
export function parseBasePriority(rows: string[][]): OperatorParse {
  const flags: string[] = []
  const byKey = new Map<string, OperatorDraft>()
  const header = rows[0] ?? []
  let bases = 0
  let calls = 0
  for (const row of objectsFromRows(header, rows.slice(1))) {
    const type = cellOf(row, 'Type').toLowerCase()
    if (type === 'base') {
      bases += 1
      continue
    }
    if (type !== 'call') continue
    const draft = draftFrom(row, 'base_priority')
    // "(no priority list set)" sits in the company column of an empty base.
    if (!draft || draft.name.startsWith('(') || !draft.key) continue
    calls += 1
    for (const part of splitList(cellOf(row, 'Aircraft Locations (tails @ base)'))) {
      // "N123AB Some Type @ KXXX"
      const m = part.match(/^(\S+)\s*(.*?)(?:\s*@\s*(.+))?$/)
      const tail = tailOf(m?.[1])
      if (!tail) continue
      addAircraft(draft, {
        tail,
        type_name: textOrNull(m?.[2] ?? ''),
        category: null,
        aircraft_class: null,
        seats: null,
        range_nm: null,
        max_payload_lbs: null,
        base_icao: airportCodeOf(m?.[3]) ?? draft.base_icao,
        active: true,
      })
    }
    const existing = byKey.get(draft.key)
    if (existing) mergeDraft(existing, draft)
    else byKey.set(draft.key, draft)
  }
  return { operators: [...byKey.values()], flags, rows: calls, bases, callOrderRows: calls }
}

/** One operator list out of both files. The approved-operators file is read first, so its values win. */
export function mergeOperatorParses(parses: OperatorParse[]): OperatorDraft[] {
  const byKey = new Map<string, OperatorDraft>()
  for (const p of parses) {
    for (const op of p.operators) {
      const existing = byKey.get(op.key)
      if (existing) mergeDraft(existing, op)
      else byKey.set(op.key, structuredClone(op))
    }
  }
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name))
}
