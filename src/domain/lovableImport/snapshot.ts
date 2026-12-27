/**
 * A read-only picture of what the live database already holds, so the dry
 * run can say "new", "would change" or "already there" instead of guessing,
 * and so the SQL only has to carry what is new.
 *
 * `LIVE_SNAPSHOT_QUERY` is one SELECT. Run it through the database
 * connector, save what comes back as a file outside the repository, and
 * hand that file to the importer. The answer is kept short on purpose
 * (keys, not rows) because it has to be copied by hand.
 */

import { sqlNameKey } from './sql'

export type LiveSnapshot = {
  taken_at?: string
  /** True when client contacts have the kind, title and ETA-bases columns. */
  contact_extras: boolean
  clients: Array<{ id: string; legacy_key: string | null; name: string; blank: string[]; profile_keys: string[] }>
  /** `id8` is the first eight characters of the contact's id. */
  client_contacts: Array<{ client_id: string; id8: string; email: string | null; blank: string[] }>
  /** Ids of clients that already have flight rules. */
  client_rules: string[]
  operators: Array<{ id: string; name: string; blank: string[]; cap_keys: string[] }>
  /** `cell` is the last ten digits of the number. */
  operator_contacts: Array<{ operator_id: string; cell: string | null; email: string | null }>
  aircraft: Array<{ operator_id: string; tail: string; blank: string[] }>
  trips: {
    /** POs of trips that are not discarded, trimmed and upper case. */
    pos: string[]
    /** Keys of trips an earlier Lovable import made. */
    lovable_keys: string[]
  }
  /** How many stored sheet rows carry each match key (see `financialMatchKey`). */
  financial_keys: Record<string, number>
  /** How many stored sheet rows carry each PO (trimmed, upper case), whatever their date. */
  financial_pos: Record<string, number>
  /** The same two counts for ledger trips (see `ledgerMatchKey`). */
  ledger_keys: Record<string, number>
  ledger_pos: Record<string, number>
}

// One letter per column that is blank, to keep the answer short.
const CLIENT_BLANKS = { t: 'billing_terms', n: 'notes', i: 'invoice_email', p: 'po_prefix' }
const CONTACT_BLANKS = { n: 'name', c: 'cell' }
const OPERATOR_BLANKS = { b: 'base_icao', r: 'region', c: 'certificate_no', n: 'notes', e: 'ops_email', u: 'usefulness' }
const AIRCRAFT_BLANKS = { t: 'type_name', c: 'category', b: 'base_icao', s: 'seats', r: 'range_nm', p: 'max_payload_lbs' }
const NUMBER_COLUMNS = ['usefulness', 'seats', 'range_nm', 'max_payload_lbs']

function letters(alias: string, map: Record<string, string>): string {
  const parts = Object.entries(map).map(([letter, column]) =>
    NUMBER_COLUMNS.includes(column)
      ? `case when ${alias}.${column} is null then '${letter}' end`
      : `case when coalesce(${alias}.${column}, '') = '' then '${letter}' end`,
  )
  return `concat(${parts.join(', ')})`
}

function namesOf(code: unknown, map: Record<string, string>): string[] {
  return String(code ?? '')
    .split('')
    .map((letter) => map[letter])
    .filter((column): column is string => Boolean(column))
}

/** Match keys of one table: "PO|date", or "|date|route" for a row with no PO. */
function matchKeys(table: string, po: string, date: string, route: string): string {
  return `(select coalesce(json_agg(case
        when btrim(coalesce(${po}, '')) <> '' then concat(upper(btrim(${po})), '|', to_char(${date}, 'YYYY-MM-DD'))
        else concat('|', to_char(${date}, 'YYYY-MM-DD'), '|', ${sqlNameKey(route)}) end), '[]'::json)
      from public.${table})`
}

/** One read-only statement. It changes nothing. */
export const LIVE_SNAPSHOT_QUERY = `select json_build_object(
  'at', now(),
  'x', (select count(*) = 3 from information_schema.columns
      where table_schema = 'public' and table_name = 'client_contacts' and column_name in ('kind', 'title', 'eta_icaos')),
  'c', (select coalesce(json_agg(json_build_array(c.legacy_key, c.name, ${letters('c', CLIENT_BLANKS)},
      (select coalesce(json_agg(k), '[]'::json) from jsonb_object_keys(c.profile) k),
      (select count(*) from public.client_rules r where r.client_id = c.id),
      (select coalesce(json_agg(concat(left(cc.id::text, 8), '|', lower(coalesce(cc.email, '')), '|', ${letters('cc', CONTACT_BLANKS)})), '[]'::json)
        from public.client_contacts cc where cc.client_id = c.id)
    ) order by c.created_at, c.id), '[]'::json) from public.clients c),
  'o', (select coalesce(json_agg(json_build_array(o.name, ${letters('o', OPERATOR_BLANKS)},
      (select coalesce(json_agg(k), '[]'::json) from jsonb_object_keys(coalesce(o.capabilities, '{}'::jsonb)) k),
      (select coalesce(json_agg(concat(right(regexp_replace(coalesce(oc.cell, ''), '[^0-9]', '', 'g'), 10), '|', lower(coalesce(oc.email, '')))), '[]'::json)
        from public.operator_contacts oc where oc.operator_id = o.id),
      (select coalesce(string_agg(concat(regexp_replace(upper(a.tail), '[^A-Z0-9-]', '', 'g'), nullif(concat(':', ${letters('a', AIRCRAFT_BLANKS)}), ':')), ' '), '')
        from public.aircraft a where a.operator_id = o.id)
    ) order by o.created_at, o.id), '[]'::json) from public.operators o),
  't', json_build_array(
      (select coalesce(json_agg(upper(btrim(po_number))), '[]'::json) from public.trips
        where discarded_at is null and btrim(coalesce(po_number, '')) <> ''),
      (select coalesce(json_agg(payload ->> 'key'), '[]'::json) from public.trip_events
        where kind = 'lovable_import' and payload ->> 'key' is not null)),
  'f', ${matchKeys('financial_records', 'operator_po', 'date_of_flight', 'route_text')},
  'l', ${matchKeys('ledger_trips', 'po_written', 'flight_date', 'route')}
) as snapshot;
`

export const EMPTY_SNAPSHOT: LiveSnapshot = {
  contact_extras: false,
  clients: [],
  client_contacts: [],
  client_rules: [],
  operators: [],
  operator_contacts: [],
  aircraft: [],
  trips: { pos: [], lovable_keys: [] },
  financial_keys: {},
  financial_pos: {},
  ledger_keys: {},
  ledger_pos: {},
}

function unwrap(value: unknown): unknown {
  if (typeof value === 'string') return unwrap(readJson(value))
  if (Array.isArray(value)) return value.length ? unwrap(value[0]) : null
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>
    if ('snapshot' in o) return unwrap(o.snapshot)
    if ('result' in o && !('c' in o)) return unwrap(o.result)
    return o
  }
  return null
}

function readJson(text: string): unknown {
  const s = text.trim()
  try {
    return JSON.parse(s)
  } catch {
    // The connector wraps its answer in a notice. Take the JSON out of the middle.
    const start = s.search(/[[{]/)
    const end = Math.max(s.lastIndexOf(']'), s.lastIndexOf('}'))
    if (start < 0 || end <= start) throw new Error('The snapshot file holds no JSON.')
    return JSON.parse(s.slice(start, end + 1))
  }
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const text = (v: unknown): string | null => (v == null || v === '' ? null : String(v))

/** Counts the match keys of one table, and how often each PO appears whatever its date. */
function keyCounts(saved: unknown): { keys: Record<string, number>; pos: Record<string, number> } {
  const keys: Record<string, number> = {}
  const pos: Record<string, number> = {}
  // A list of entries; an older snapshot grouped them under each client's name.
  const entries = Array.isArray(saved)
    ? saved
    : saved && typeof saved === 'object'
      ? Object.values(saved as Record<string, unknown>).flatMap(list)
      : []
  for (const raw of entries) {
    const entry = String(raw)
    let key: string
    if (entry.startsWith('|')) {
      const [, date = '', route = ''] = entry.split('|')
      key = `nopo:${date}|${route}`
    } else {
      const cut = entry.lastIndexOf('|')
      const po = entry.slice(0, cut)
      key = `po:${po}|${entry.slice(cut + 1)}`
      pos[po] = (pos[po] ?? 0) + 1
    }
    keys[key] = (keys[key] ?? 0) + 1
  }
  return { keys, pos }
}

/** Reads the saved answer to `LIVE_SNAPSHOT_QUERY`, however it was wrapped when it was saved. */
export function parseLiveSnapshot(saved: string): LiveSnapshot {
  const raw = unwrap(saved) as Record<string, unknown> | null
  if (!raw || typeof raw !== 'object' || !('c' in raw) || !('o' in raw)) {
    throw new Error('The snapshot file is not the answer to the snapshot query.')
  }
  const out: LiveSnapshot = {
    ...EMPTY_SNAPSHOT,
    taken_at: text(raw.at) ?? undefined,
    contact_extras: raw.x === true,
    clients: [],
    client_contacts: [],
    client_rules: [],
    operators: [],
    operator_contacts: [],
    aircraft: [],
  }
  list(raw.c).forEach((row, i) => {
    const [legacyKey, name, blank, profileKeys, rules, contacts] = list(row)
    const id = `client-${i}`
    out.clients.push({
      id,
      legacy_key: text(legacyKey),
      name: String(name ?? ''),
      blank: namesOf(blank, CLIENT_BLANKS),
      profile_keys: list(profileKeys).map(String),
    })
    if (Number(rules) > 0) out.client_rules.push(id)
    for (const c of list(contacts)) {
      const [id8 = '', email = '', code = ''] = String(c).split('|')
      out.client_contacts.push({ client_id: id, id8, email: text(email), blank: namesOf(code, CONTACT_BLANKS) })
    }
  })
  list(raw.o).forEach((row, i) => {
    const [name, blank, capKeys, contacts, tails] = list(row)
    const id = `operator-${i}`
    out.operators.push({
      id,
      name: String(name ?? ''),
      blank: namesOf(blank, OPERATOR_BLANKS),
      cap_keys: list(capKeys).map(String),
    })
    for (const c of list(contacts)) {
      const [cell = '', email = ''] = String(c).split('|')
      out.operator_contacts.push({ operator_id: id, cell: text(cell), email: text(email) })
    }
    for (const entry of String(tails ?? '').split(' ')) {
      const [tail = '', code = ''] = entry.split(':')
      if (tail) out.aircraft.push({ operator_id: id, tail, blank: namesOf(code, AIRCRAFT_BLANKS) })
    }
  })
  const [pos, lovableKeys] = list(raw.t)
  out.trips = { pos: list(pos).map(String), lovable_keys: list(lovableKeys).map(String) }
  const sheet = keyCounts(raw.f)
  out.financial_keys = sheet.keys
  out.financial_pos = sheet.pos
  const ledger = keyCounts(raw.l)
  out.ledger_keys = ledger.keys
  out.ledger_pos = ledger.pos
  return out
}
