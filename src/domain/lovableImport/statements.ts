/**
 * The SQL statements of the Lovable data move, one builder per live table.
 *
 * Every statement only adds. A row that is already there is left alone, or
 * has its blanks filled — a value in the new app is never replaced. Each
 * statement stands on its own, so a file can be run whole or one statement
 * at a time.
 */

import type { ClientImportDraft } from '../clientExportImport'
import type { LedgerBundle } from '../ledger/types'
import type { TripDraft } from './dispatch'
import type { SheetRecord } from './financials'
import type { OperatorDraft } from './operators'
import {
  chunkRows,
  fillBlank,
  fillBlankText,
  lit,
  sqlBaseCode,
  sqlNameKey,
  valuesTable,
  wouldFill,
  wouldFillText,
  type Statement,
} from './sql'
import { digitsOf, nameKey, stableUuid } from './util'

/** About how many bytes one statement may carry. */
export type Size = number | undefined

/**
 * Which of the newer columns the live tables have. A column that is not
 * there is left out of the SQL, so the files still run.
 */
export type LiveColumns = {
  /** client_contacts: kind, title, eta_icaos (migration 0035). */
  contact_extras?: boolean
  /** client_contacts: notes (migration 0056). */
  contact_notes?: boolean
  /** operators: insurance, addresses, billing email, website, FAA office, best use, fleet size (migration 0056). */
  operator_extras?: boolean
  /** aircraft: aircraft_class (migration 0056). */
  aircraft_class?: boolean
}

/** Last ten digits: the same phone with or without a leading country code. */
export function phoneKey(text: string | null | undefined): string {
  return digitsOf(text).slice(-10)
}

const SQL_TAIL = (expr: string) => `regexp_replace(upper(${expr}), '[^A-Z0-9-]', '', 'g')`

function clientResolver(x: string): string {
  return `(select c.id from public.clients c
      where c.legacy_key = ${x}.client_key or ${sqlNameKey('c.name')} = ${x}.client_name_key
      order by (c.legacy_key is distinct from ${x}.client_key), c.created_at limit 1)`
}

function operatorResolver(keyExpr: string): string {
  return `(select o.id from public.operators o where ${sqlNameKey('o.name')} = ${keyExpr} order by o.created_at limit 1)`
}

// ---------------------------------------------------------------------------
// Clients

/**
 * What tells one contact of a client from another: its email address, or,
 * for a contact with no email, its name. An email always holds an "@" and
 * a name key never does, so the two cannot be mistaken for each other.
 */
export function contactIdentity(c: { email: string; name: string }): string {
  const email = c.email.trim().toLowerCase()
  return email || `name:${nameKey(c.name)}`
}

/** `identity` is an email address or what `contactIdentity` gives. */
export function clientContactId(legacyKey: string, identity: string): string {
  return stableUuid('client_contact', `${legacyKey}|${identity.trim().toLowerCase()}`)
}

const CLIENT_TEXT = ['billing_terms', 'notes', 'invoice_email', 'po_prefix']

export function clientRowStatements(drafts: ClientImportDraft[], size?: Size): Statement[] {
  const out: Statement[] = []
  const cols = ['legacy_key', 'name_key', 'name', ...CLIENT_TEXT, 'profile']
  const rows = drafts.map((d) => [
    `${lit.text(d.legacy_key)}::text`,
    `${lit.text(nameKey(d.name))}::text`,
    `${lit.text(d.name)}::text`,
    `${lit.text(d.pay_terms || null)}::text`,
    `${lit.text(d.notes || null)}::text`,
    `${lit.text(d.invoice_email || null)}::text`,
    `${lit.text(d.po_prefix || null)}::text`,
    lit.json(d.profile),
  ])
  for (const part of chunkRows(rows, size)) {
    const values = valuesTable('v', cols, part)
    out.push({
      table: 'clients',
      rows: part.length,
      sql: `-- Clients that are not in the new app yet.
insert into public.clients (legacy_key, name, ${CLIENT_TEXT.join(', ')}, profile)
select v.legacy_key, v.name, ${CLIENT_TEXT.map((c) => `v.${c}`).join(', ')}, v.profile
from ${values}
where not exists (
  select 1 from public.clients c
  where ${sqlNameKey('c.name')} = v.name_key and c.legacy_key is distinct from v.legacy_key)
on conflict (legacy_key) where legacy_key is not null do update set
  ${CLIENT_TEXT.map((c) => fillBlankText('clients', c, `excluded.${c}`)).join(',\n  ')},
  profile = excluded.profile || clients.profile
where ${CLIENT_TEXT.map((c) => wouldFillText('clients', c, `excluded.${c}`)).join('\n   or ')}
   or (excluded.profile || clients.profile) is distinct from clients.profile;`,
    })
    out.push({
      table: 'clients',
      rows: part.length,
      sql: `-- Clients already in the new app under the same name: fill blanks only.
update public.clients c set
  ${CLIENT_TEXT.map((col) => `${col} = coalesce(nullif(c.${col}, ''), v.${col})`).join(',\n  ')},
  profile = v.profile || c.profile
from ${values}
where ${sqlNameKey('c.name')} = v.name_key and c.legacy_key is distinct from v.legacy_key
  and (${CLIENT_TEXT.map((col) => wouldFillText('c', col, `v.${col}`)).join('\n   or ')}
   or (v.profile || c.profile) is distinct from c.profile);`,
    })
  }
  return out
}

export function clientRuleStatements(drafts: ClientImportDraft[], size?: Size): Statement[] {
  const ruleCols = [
    'dual_pilot_required',
    'freight_only',
    'multi_engine_only',
    'single_engine_turboprop_only',
    'no_single_engine_night',
    'hazmat_allowed',
    'other_rules',
  ]
  const rows = drafts.map((d) => [
    `${lit.text(d.legacy_key)}::text`,
    `${lit.text(nameKey(d.name))}::text`,
    `${lit.bool(d.rules.dual_pilot_required)}::boolean`,
    `${lit.bool(d.rules.freight_only)}::boolean`,
    `${lit.bool(d.rules.multi_engine_only)}::boolean`,
    `${lit.bool(d.rules.single_engine_turboprop_only)}::boolean`,
    `${lit.bool(d.rules.no_single_engine_night)}::boolean`,
    `${lit.bool(d.rules.hazmat_allowed)}::boolean`,
    lit.json({
      list: d.rules.other_rules,
      hazmat_notes: d.rules.hazmat_notes || '',
      declared_value_norm: d.rules.declared_value_norm || '',
      exceptions_with_permission: d.rules.exceptions_with_permission,
    }),
  ])
  return chunkRows(rows, size).map((part) => ({
    table: 'client_rules',
    rows: part.length,
    sql: `-- Flight rules for clients that have none yet. Rules set in the new app are kept.
insert into public.client_rules (client_id, ${ruleCols.join(', ')})
select x.cid, ${ruleCols.map((c) => `x.${c}`).join(', ')}
from (select ${clientResolver('v')} as cid, v.*
  from ${valuesTable('v', ['client_key', 'client_name_key', ...ruleCols], part)}) x
where x.cid is not null
on conflict (client_id) do nothing;`,
  }))
}

/**
 * Notes typed on a client's base. A new client gets them with its profile;
 * this fills them in where the client and the base are already there and
 * the base has no note yet. Bases live inside `clients.profile`, so this
 * needs no column of its own.
 */
export function clientBaseNoteStatements(drafts: ClientImportDraft[], size?: Size): Statement[] {
  const rows = drafts.flatMap((d) =>
    (d.profile.bases ?? [])
      .filter((b) => (b.notes ?? '').trim())
      .map((b) => [
        `${lit.text(d.legacy_key)}::text`,
        `${lit.text(nameKey(d.name))}::text`,
        `${lit.text(b.icao.toUpperCase().replace(/[^A-Z0-9]/g, ''))}::text`,
        `${lit.text(b.notes!.trim())}::text`,
      ]),
  )
  const sameBase = `x.cid = c.id and x.icao = ${sqlBaseCode("b.elem ->> 'icao'")}`
  return chunkRows(rows, size).map((part) => ({
    table: 'clients',
    rows: part.length,
    sql: `-- Notes typed on a client's base: added where the base is already there and has no note.
with x as (
  select ${clientResolver('v')} as cid, v.icao, v.notes
  from ${valuesTable('v', ['client_key', 'client_name_key', 'icao', 'notes'], part)})
update public.clients c set profile = jsonb_set(c.profile, '{bases}', (
  select jsonb_agg(case
      when nullif(b.elem ->> 'notes', '') is null and n.notes is not null
        then b.elem || jsonb_build_object('notes', n.notes)
      else b.elem end order by b.ord)
  from jsonb_array_elements(c.profile -> 'bases') with ordinality as b(elem, ord)
  left join lateral (select x.notes from x where ${sameBase} limit 1) n on true))
where jsonb_typeof(c.profile -> 'bases') = 'array'
  and exists (
    select 1 from x, jsonb_array_elements(c.profile -> 'bases') as b(elem)
    where ${sameBase} and nullif(b.elem ->> 'notes', '') is null);`,
  }))
}

/**
 * Client contacts. `cols.contact_extras`: the live table has the kind,
 * title and ETA-bases columns; `cols.contact_notes`: it has the notes column.
 */
export function clientContactStatements(drafts: ClientImportDraft[], cols: LiveColumns = {}, size?: Size): Statement[] {
  const extras = Boolean(cols.contact_extras)
  const notes = Boolean(cols.contact_notes)
  const contactCols = [
    'id', 'name', 'role', 'email', 'cell', 'notify_prefs',
    ...(extras ? ['kind', 'title', 'eta_icaos'] : []),
    ...(notes ? ['notes'] : []),
  ]
  const rows = drafts.flatMap((d) =>
    d.contacts.map((c) => [
      `${lit.text(d.legacy_key)}::text`,
      `${lit.text(nameKey(d.name))}::text`,
      `${lit.text(nameKey(c.name))}::text`,
      lit.uuid(clientContactId(d.legacy_key, contactIdentity(c))),
      `${lit.text(c.name)}::text`,
      `${lit.text(c.role)}::text`,
      `${lit.text(c.email.trim() || null)}::text`,
      `${lit.text(c.cell || null)}::text`,
      lit.json(c.notify_prefs),
      ...(extras
        ? [`${lit.text(c.kind)}::text`, `${lit.text(c.title ?? null)}::text`, lit.json(c.eta_icaos ?? [])]
        : []),
      ...(notes ? [`${lit.text((c.notes ?? '').trim() || null)}::text`] : []),
    ]),
  )
  // The same person: the same email address, or, with no email, the same name.
  const samePerson = (other: string) => `((x.email is not null and lower(${other}.email) = lower(x.email))
      or (x.email is null and ${sqlNameKey(`${other}.name`)} = x.name_key))`
  const out: Statement[] = chunkRows(rows, size).map((part) => ({
    table: 'client_contacts',
    rows: part.length,
    sql: `-- Client contacts: one per email address, or per name where there is no email. A contact already there keeps its details.
insert into public.client_contacts (id, client_id, ${contactCols.slice(1).join(', ')})
select x.id, x.cid, ${contactCols.slice(1).map((c) => `x.${c}`).join(', ')}
from (select ${clientResolver('v')} as cid, v.*
  from ${valuesTable('v', ['client_key', 'client_name_key', 'name_key', ...contactCols], part)}) x
where x.cid is not null
  and not exists (
    select 1 from public.client_contacts cc
    where cc.client_id = x.cid and cc.id <> x.id
      and ${samePerson('cc')})
on conflict (id) do update set
  ${fillBlankText('client_contacts', 'name', 'excluded.name')},
  ${fillBlankText('client_contacts', 'cell', 'excluded.cell')}
where ${wouldFillText('client_contacts', 'name', 'excluded.name')}
   or ${wouldFillText('client_contacts', 'cell', 'excluded.cell')};`,
  }))
  if (!notes) return out
  const noteRows = drafts.flatMap((d) =>
    d.contacts
      .filter((c) => (c.notes ?? '').trim())
      .map((c) => [
        `${lit.text(d.legacy_key)}::text`,
        `${lit.text(nameKey(d.name))}::text`,
        `${lit.text(nameKey(c.name))}::text`,
        lit.uuid(clientContactId(d.legacy_key, contactIdentity(c))),
        `${lit.text(c.email.trim() || null)}::text`,
        `${lit.text(c.notes!.trim())}::text`,
      ]),
  )
  for (const part of chunkRows(noteRows, size)) {
    out.push({
      table: 'client_contacts',
      rows: part.length,
      sql: `-- Notes typed on a contact: added where the contact is already there and has no note.
update public.client_contacts cc set notes = x.notes
from (select ${clientResolver('v')} as cid, v.*
  from ${valuesTable('v', ['client_key', 'client_name_key', 'name_key', 'id', 'email', 'notes'], part)}) x
where cc.client_id = x.cid and nullif(cc.notes, '') is null
  and (cc.id = x.id
    or ${samePerson('cc')});`,
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// Operators

export function operatorContactId(operatorKey: string, cell: string | null, email: string | null): string {
  return stableUuid('operator_contact', `${operatorKey}|${phoneKey(cell)}|${(email ?? '').toLowerCase()}`)
}

type OperatorTextColumn =
  | 'base_icao' | 'region' | 'certificate_no' | 'notes' | 'ops_email'
  | 'insurance_notes' | 'verified_address' | 'billing_address' | 'billing_email' | 'website' | 'faa_office' | 'best_use'
type OperatorNumberColumn = 'usefulness' | 'insurance_amount_cents' | 'fleet_size'

const OPERATOR_TEXT: OperatorTextColumn[] = ['base_icao', 'region', 'certificate_no', 'notes', 'ops_email']
/** The text columns migration 0056 adds to operators. */
const OPERATOR_EXTRA_TEXT: OperatorTextColumn[] = [
  'insurance_notes', 'verified_address', 'billing_address', 'billing_email', 'website', 'faa_office', 'best_use',
]

/** `cols.operator_extras`: the live operators table has the columns migration 0056 adds. */
export function operatorRowStatements(drafts: OperatorDraft[], cols: LiveColumns = {}, size?: Size): Statement[] {
  const out: Statement[] = []
  const text = cols.operator_extras ? [...OPERATOR_TEXT, ...OPERATOR_EXTRA_TEXT] : OPERATOR_TEXT
  // Whole numbers, with the type each is stored as. Insurance is in cents, so it needs the room.
  const numbers: Array<[OperatorNumberColumn, 'int' | 'bigint']> = [
    ['usefulness', 'int'],
    ...(cols.operator_extras
      ? ([['insurance_amount_cents', 'bigint'], ['fleet_size', 'int']] as Array<[OperatorNumberColumn, 'int' | 'bigint']>)
      : []),
  ]
  const data = [...text, ...numbers.map(([c]) => c)]
  const rows = drafts.map((d) => [
    `${lit.text(d.key)}::text`,
    `${lit.text(d.name)}::text`,
    ...text.map((c) => `${lit.text(d[c])}::text`),
    ...numbers.map(([c, type]) => `${lit.int(d[c])}::${type}`),
    lit.json(d.capabilities),
  ])
  for (const part of chunkRows(rows, size)) {
    const values = valuesTable('v', ['name_key', 'name', ...data, 'capabilities'], part)
    out.push({
      table: 'operators',
      rows: part.length,
      sql: `-- Operators that are not in the new app yet. Approval stays the new app's own step.
insert into public.operators (name, ${data.join(', ')}, capabilities)
select v.name, ${data.map((c) => `v.${c}`).join(', ')}, v.capabilities
from ${values}
where not exists (select 1 from public.operators o where ${sqlNameKey('o.name')} = v.name_key)
on conflict (name) do nothing;`,
    })
    out.push({
      table: 'operators',
      rows: part.length,
      sql: `-- Operators already in the new app: fill blanks only. Status, notes and phones there are kept.
update public.operators o set
  ${text.map((c) => `${c} = coalesce(nullif(o.${c}, ''), v.${c})`).join(',\n  ')},
  ${numbers.map(([c]) => `${c} = coalesce(o.${c}, v.${c})`).join(',\n  ')},
  capabilities = v.capabilities || coalesce(o.capabilities, '{}'::jsonb)
from ${values}
where ${sqlNameKey('o.name')} = v.name_key
  and (${text.map((c) => wouldFillText('o', c, `v.${c}`)).join('\n   or ')}
   or ${numbers.map(([c]) => wouldFill('o', c, `v.${c}`)).join('\n   or ')}
   or (v.capabilities || coalesce(o.capabilities, '{}'::jsonb)) is distinct from coalesce(o.capabilities, '{}'::jsonb));`,
    })
  }
  return out
}

export function operatorContactStatements(drafts: OperatorDraft[], size?: Size): Statement[] {
  const rows = drafts.flatMap((d) =>
    d.contacts.map((c) => [
      lit.uuid(operatorContactId(d.key, c.cell, c.email)),
      `${lit.text(d.key)}::text`,
      `${lit.int(c.order)}::int`,
      `${lit.text(c.name)}::text`,
      `${lit.text(c.role)}::text`,
      `${lit.text(c.cell)}::text`,
      `${lit.text(phoneKey(c.cell))}::text`,
      `${lit.text(c.email)}::text`,
      `${lit.bool(c.after_hours)}::boolean`,
    ]),
  )
  return chunkRows(rows, size).map((part) => ({
    table: 'operator_contacts',
    rows: part.length,
    sql: `-- Operator phone lines and people. A number or email already on the operator is not added again.
insert into public.operator_contacts (id, operator_id, name, role, cell, email, after_hours, created_at)
select x.id, x.oid, x.name, x.role, x.cell, x.email, x.after_hours, now() + (x.ord * interval '1 millisecond')
from (select ${operatorResolver('v.op_key')} as oid, v.*
  from ${valuesTable('v', ['id', 'op_key', 'ord', 'name', 'role', 'cell', 'cell_key', 'email', 'after_hours'], part)}) x
where x.oid is not null
  and not exists (
    select 1 from public.operator_contacts oc
    where oc.operator_id = x.oid and oc.id <> x.id
      and ((x.cell_key <> '' and right(regexp_replace(coalesce(oc.cell, ''), '[^0-9]', '', 'g'), 10) = x.cell_key)
        or (x.email is not null and lower(oc.email) = lower(x.email))))
on conflict (id) do nothing;`,
  }))
}

/** `cols.aircraft_class`: the live aircraft table has the class column migration 0056 adds. */
export function aircraftStatements(drafts: OperatorDraft[], cols: LiveColumns = {}, size?: Size): Statement[] {
  const acText = ['type_name', 'category', 'base_icao', ...(cols.aircraft_class ? ['aircraft_class'] : [])]
  const acInt = ['seats', 'range_nm', 'max_payload_lbs']
  const rows = drafts.flatMap((d) =>
    d.aircraft.map((a) => [
      `${lit.text(d.key)}::text`,
      `${lit.text(a.tail)}::text`,
      `${lit.text(a.type_name)}::text`,
      `${lit.text(a.category)}::text`,
      `${lit.text(a.base_icao)}::text`,
      ...(cols.aircraft_class ? [`${lit.text(a.aircraft_class)}::text`] : []),
      `${lit.int(a.seats)}::int`,
      `${lit.int(a.range_nm)}::int`,
      `${lit.int(a.max_payload_lbs)}::int`,
      `${lit.bool(a.active)}::boolean`,
    ]),
  )
  return chunkRows(rows, size).map((part) => ({
    table: 'aircraft',
    rows: part.length,
    sql: `-- Aircraft by tail. A tail already listed under another operator is left where it is.
insert into public.aircraft (operator_id, tail, ${[...acText, ...acInt].join(', ')}, active, spec_source)
select x.oid, x.tail, ${[...acText, ...acInt].map((c) => `x.${c}`).join(', ')}, x.active, 'lovable'
from (select ${operatorResolver('v.op_key')} as oid, v.*
  from ${valuesTable('v', ['op_key', 'tail', ...acText, ...acInt, 'active'], part)}) x
where x.oid is not null
  and not exists (
    select 1 from public.aircraft a
    where ${SQL_TAIL('a.tail')} = x.tail and (a.operator_id <> x.oid or a.tail <> x.tail))
on conflict (operator_id, tail) do update set
  ${acText.map((c) => fillBlankText('aircraft', c, `excluded.${c}`)).join(',\n  ')},
  ${acInt.map((c) => fillBlank('aircraft', c, `excluded.${c}`)).join(',\n  ')}
where ${acText.map((c) => wouldFillText('aircraft', c, `excluded.${c}`)).join('\n   or ')}
   or ${acInt.map((c) => wouldFill('aircraft', c, `excluded.${c}`)).join('\n   or ')};`,
  }))
}

// ---------------------------------------------------------------------------
// Trips

/** The kind of the history entry that marks a trip as brought over from Lovable. */
export const LOVABLE_EVENT = 'lovable_import'

export function tripStatements(
  trips: TripDraft[],
  clientKeyFor: (clientName: string) => string | null = () => null,
  size?: Size,
): Statement[] {
  const cols = [
    'id', 'state', 'client_key', 'client_name_key', 'payload_kind', 'lane_label', 'origin',
    'destination', 'payload_summary', 'ready_label', 'po_number', 'po_match', 'op1_key', 'op2_key',
    'session_meta',
  ]
  const rows = trips.map((t) => [
    lit.uuid(t.id),
    `${lit.text(t.state)}::text`,
    `${lit.text(clientKeyFor(t.client_name))}::text`,
    `${lit.text(nameKey(t.client_name))}::text`,
    `${lit.text(t.payload_kind)}::text`,
    `${lit.text(t.lane_label)}::text`,
    `${lit.text(t.origin)}::text`,
    `${lit.text(t.destination)}::text`,
    `${lit.text(t.payload_summary)}::text`,
    `${lit.text(t.flight_date ?? '')}::text`,
    `${lit.text(t.po_number)}::text`,
    `${lit.text((t.po_number ?? '').trim().toUpperCase())}::text`,
    `${lit.text(t.operator_names[0] ? nameKey(t.operator_names[0]) : null)}::text`,
    `${lit.text(t.operator_names[1] ? nameKey(t.operator_names[1]) : null)}::text`,
    lit.json({
      client_name: t.client_name || null,
      // The mark that tells a trip brought over from Lovable from one made here.
      lovable: {
        source: 'lovable',
        from: 'dispatch_records',
        key: t.key,
        flight_date: t.flight_date,
        aircraft_type: t.aircraft_type,
        pay_terms: t.pay_terms,
        state_path: t.state_path,
        two_operators: t.operator_names.length > 1,
        operator_ids: [],
      },
    }),
  ])
  const marks = trips.map((t) => [
    lit.uuid(t.id),
    `${lit.text(t.operator_names[0] ? nameKey(t.operator_names[0]) : null)}::text`,
    `${lit.text(t.operator_names[1] ? nameKey(t.operator_names[1]) : null)}::text`,
    // No money and no carrier names here: a trip's history can reach the client.
    lit.json({
      source: 'lovable',
      from: 'dispatch_records',
      key: t.key,
      state: t.state,
      state_path: t.state_path,
      flight_date: t.flight_date,
    }),
  ])
  const markStatements: Statement[] = chunkRows(marks, size).map((part) => ({
    table: 'trip_events',
    rows: part.length,
    sql: `-- A lasting mark on each trip brought over. A trip's history cannot be edited, so the mark stays.
insert into public.trip_events (trip_id, actor, kind, payload)
select x.id, 'lovable import', '${LOVABLE_EVENT}',
  x.payload || jsonb_build_object('operator_ids', to_jsonb(array_remove(array[
    ${operatorResolver('x.op1_key')}::text,
    ${operatorResolver('x.op2_key')}::text], null)))
from ${valuesTable('x', ['id', 'op1_key', 'op2_key', 'payload'], part)}
where exists (select 1 from public.trips t where t.id = x.id)
  and not exists (select 1 from public.trip_events e where e.trip_id = x.id and e.kind = '${LOVABLE_EVENT}');`,
  }))
  const tripInserts: Statement[] = chunkRows(rows, size).map((part) => ({
    table: 'trips',
    rows: part.length,
    sql: `-- Lovable dispatch records as trips. A trip already here under the same PO is not added again.
insert into public.trips (id, state, client_id, payload_kind, lane_label, origin, destination,
  payload_summary, ready_label, po_number, assigned_operator_id, session_meta)
select x.id, x.state::trip_state, ${clientResolver('x')}, x.payload_kind, x.lane_label,
  to_jsonb(x.origin), to_jsonb(x.destination), x.payload_summary, x.ready_label, x.po_number,
  ${operatorResolver('x.op1_key')},
  jsonb_set(x.session_meta, '{lovable,operator_ids}', to_jsonb(array_remove(array[
    ${operatorResolver('x.op1_key')}::text,
    ${operatorResolver('x.op2_key')}::text], null)))
from ${valuesTable('x', cols, part)}
where not exists (
  select 1 from public.trips t
  where t.id <> x.id and t.discarded_at is null
    and x.po_match <> '' and upper(btrim(t.po_number)) = x.po_match)
on conflict (id) do nothing;`,
  }))
  return [...tripInserts, ...markStatements]
}

// ---------------------------------------------------------------------------
// Financial records (what the Financials page and the finder's price history read)

export function financialRecordStatements(records: SheetRecord[], size?: Size): Statement[] {
  const textCols = [
    'operator_po', 'client_name', 'route_text', 'aircraft_type', 'tail_number',
    'vendor_name', 'pay_terms', 'referral_name', 'funded_by', 'deposited_to', 'check_deposit_number',
    'notes',
  ] as const
  const numCols = [
    'client_invoiced_amount', 'vendor_amount', 'margin', 'jonnys_profits', 'jonny_invested',
    'jonny_money_owed', 'jonny_money_returned',
  ] as const
  const boolCols = [
    'is_legacy', 'was_it_paid', 'vendor_paid', 'investor_paid', 'has_ofa_seen_profit',
    'bill_logged_in_qb', 'referral_paid_out',
  ] as const
  const stored = ['id', 'date_of_flight', 'due_date', 'source', ...textCols, ...numCols, ...boolCols]
  const cols = [...stored, 'm_po', 'm_route', 'occurrence', 'po_once']
  const rows = records.map(({ record: r, match, occurrence, po_once }) => [
    lit.uuid(r.id),
    lit.date(r.date_of_flight),
    lit.date(r.due_date ?? null),
    // These columns refuse an empty value, so each gets the table's own default instead.
    `${lit.text(r.source || (r.is_legacy ? 'legacy' : 'live'))}::text`,
    ...textCols.map((c) => `${lit.text(r[c] == null ? null : String(r[c]))}::text`),
    ...numCols.map((c) => `${lit.num(Number.isFinite(r[c]) ? r[c] : 0)}::numeric`),
    ...boolCols.map((c) => `${lit.bool(Boolean(r[c]))}::boolean`),
    `${lit.text(match.po)}::text`,
    `${lit.text(match.route_key)}::text`,
    `${lit.int(occurrence)}::int`,
    `${lit.bool(po_once)}::boolean`,
  ])
  return chunkRows(rows, size).map((part) => ({
    table: 'financial_records',
    rows: part.length,
    sql: `-- Sheet rows the new app does not hold yet. Same PO and flight date = same row (date and route when
-- there is no PO). A PO stored under another date is the same row with its date corrected, so it is left too.
insert into public.financial_records (${stored.join(', ')})
select ${stored.map((c) => `x.${c}`).join(', ')}
from ${valuesTable('x', cols, part)}
where (
  select count(*) from public.financial_records f
  where f.id <> x.id
    and f.date_of_flight is not distinct from x.date_of_flight
    and ((x.m_po <> '' and upper(btrim(coalesce(f.operator_po, ''))) = x.m_po)
      or (x.m_po = '' and btrim(coalesce(f.operator_po, '')) = '' and ${sqlNameKey('f.route_text')} = x.m_route))
  ) < x.occurrence
  and not (x.po_once and exists (
    select 1 from public.financial_records f
    where f.id <> x.id and upper(btrim(coalesce(f.operator_po, ''))) = x.m_po))
on conflict (id) do nothing;`,
  }))
}

// ---------------------------------------------------------------------------
// The trip ledger (same rows the in-app "Bring in the old sheet" writes)

type LedgerKeyParts = { po_written: string; flight_date: string | null; route: string | null }

const poText = (t: { po_written: string }): string => (t.po_written ?? '').trim().toUpperCase()

/**
 * How a ledger trip is recognised whatever id it was stored under: PO and flight date (date and
 * route with no PO). The client's name is left out: the new app tidies client names after an import.
 */
export function ledgerMatchKey(t: LedgerKeyParts): string {
  const po = poText(t)
  return po ? `po:${po}|${t.flight_date ?? ''}` : `nopo:${t.flight_date ?? ''}|${nameKey(t.route)}`
}

/** The database side of `ledgerMatchKey()`. */
function sqlLedgerKey(t: string): string {
  return `case when btrim(coalesce(${t}.po_written, '')) <> ''
      then concat('po:', upper(btrim(${t}.po_written)), '|', to_char(${t}.flight_date, 'YYYY-MM-DD'))
      else concat('nopo:', to_char(${t}.flight_date, 'YYYY-MM-DD'), '|', ${sqlNameKey(`${t}.route`)}) end`
}

export type LedgerItem = {
  bundle: LedgerBundle
  key: string
  /** 1 for the first trip in the sheet with this key, 2 for the next, and so on. */
  occurrence: number
  /** PO as written, trimmed, upper case. */
  po: string
  /** True when no other trip of the sheet carries this PO (see `SheetRecord.po_once`). */
  po_once: boolean
}

/** Numbers the trips that share a match key, in sheet order. */
export function ledgerItems(bundles: LedgerBundle[]): LedgerItem[] {
  const seen = new Map<string, number>()
  const poTrips = new Map<string, number>()
  for (const b of bundles) {
    const po = poText(b.trip)
    if (po) poTrips.set(po, (poTrips.get(po) ?? 0) + 1)
  }
  return bundles.map((bundle) => {
    const key = ledgerMatchKey(bundle.trip)
    const occurrence = (seen.get(key) ?? 0) + 1
    seen.set(key, occurrence)
    const po = poText(bundle.trip)
    return { bundle, key, occurrence, po, po_once: Boolean(po) && poTrips.get(po) === 1 }
  })
}

function isUuid(v: string | null): boolean {
  return Boolean(
    v && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v),
  )
}

function childInsert(
  table: string,
  comment: string,
  cols: string[],
  rows: string[][],
  size: Size,
  needsAssignment = false,
): Statement[] {
  return chunkRows(rows, size).map((part) => ({
    table,
    rows: part.length,
    sql: `-- ${comment}
insert into public.${table} (${cols.join(', ')})
select ${cols.map((c) => `v.${c}`).join(', ')}
from ${valuesTable('v', cols, part)}
where exists (select 1 from public.ledger_trips t where t.id = v.ledger_trip_id)${
      needsAssignment
        ? `\n  and (v.assignment_id is null or exists (select 1 from public.ledger_operator_assignments a where a.id = v.assignment_id))`
        : ''
    }
on conflict do nothing;`,
  }))
}

export function ledgerStatements(items: LedgerItem[], funderNames: string[] = [], size?: Size): Statement[] {
  const out: Statement[] = []
  if (!items.length) return out
  const bundles = items.map((i) => i.bundle)
  const text = (v: string | null | undefined) => `${lit.text(v)}::text`
  const big = (v: number | null | undefined) => `${lit.int(v)}::bigint`

  if (funderNames.length) {
    const names = lit.textArray(funderNames)
    out.push({
      table: 'ledger_settings',
      rows: 1,
      sql: `-- Funders named on the sheet are added to the list. None is ever dropped.
insert into public.ledger_settings (id) values ('default') on conflict (id) do nothing;
update public.ledger_settings set
  funder_names = (select coalesce(array_agg(distinct n order by n), '{}') from unnest(funder_names || ${names}) as n),
  default_funder_name = coalesce(default_funder_name, ${lit.text(funderNames[0])}),
  updated_by = 'lovable import'
where id = 'default' and not (funder_names @> ${names});`,
    })
  }

  const tripCols = [
    'id', 'trip_id', 'po_key', 'po_written', 'po_collision', 'po_flags', 'client_name', 'route',
    'flight_date', 'pay_terms', 'due_date', 'source', 'legacy_record_id', 'notes',
  ]
  const trips = items.map(({ bundle: { trip: t }, key, occurrence, po, po_once }) => [
    text(t.id),
    lit.uuid(isUuid(t.trip_id) ? t.trip_id : null),
    text(t.po_key),
    text(t.po_written ?? ''),
    `${lit.bool(Boolean(t.po_collision))}::boolean`,
    lit.textArray(t.po_flags ?? []),
    text(t.client_name ?? ''),
    text(t.route),
    lit.date(t.flight_date),
    text(t.pay_terms),
    lit.date(t.due_date),
    text(t.source),
    text(t.legacy_record_id),
    text(t.notes),
    text(key),
    `${lit.int(occurrence)}::int`,
    text(po),
    `${lit.bool(po_once)}::boolean`,
  ])
  for (const part of chunkRows(trips, size)) {
    out.push({
      table: 'ledger_trips',
      rows: part.length,
      sql: `-- Ledger trips. A trip already in the ledger (same id, the same PO and flight date, or its PO under
-- another date) is left exactly as it is.
insert into public.ledger_trips (${tripCols.join(', ')})
select ${tripCols.map((c) => `v.${c}`).join(', ')}
from ${valuesTable('v', [...tripCols, 'm_key', 'occurrence', 'm_po', 'po_once'], part)}
where (
  select count(*) from public.ledger_trips t
  where t.id <> v.id and (${sqlLedgerKey('t')}) = v.m_key
  ) < v.occurrence
  and not (v.po_once and exists (
    select 1 from public.ledger_trips t
    where t.id <> v.id and upper(btrim(coalesce(t.po_written, ''))) = v.m_po))
on conflict do nothing;`,
    })
  }

  out.push(
    ...childInsert(
      'ledger_operator_assignments',
      'Operators on each ledger trip (operator 1, then operator 2).',
      [
        'id', 'ledger_trip_id', 'slot', 'kind', 'operator_name', 'aircraft_type', 'tail',
        'quoted_cost_cents', 'final_cost_cents', 'document_bucket', 'document_path',
      ],
      bundles.flatMap((b) =>
        b.assignments.map((a) => [
          text(a.id),
          text(a.ledger_trip_id),
          `${lit.int(a.slot)}::int`,
          text(a.kind),
          text(a.operator_name ?? ''),
          text(a.aircraft_type),
          text(a.tail),
          big(a.quoted_cost_cents ?? 0),
          big(a.final_cost_cents),
          text(a.document_bucket),
          text(a.document_path),
        ]),
      ),
      size,
    ),
    ...childInsert(
      'ledger_customer_invoices',
      'What each client was invoiced.',
      ['id', 'ledger_trip_id', 'qb_invoice_id', 'doc_number', 'amount_cents', 'issued_on', 'due_date'],
      bundles.flatMap((b) =>
        b.invoice
          ? [[
              text(b.invoice.id),
              text(b.invoice.ledger_trip_id),
              text(b.invoice.qb_invoice_id),
              text(b.invoice.doc_number),
              big(b.invoice.amount_cents ?? 0),
              lit.date(b.invoice.issued_on),
              lit.date(b.invoice.due_date),
            ]]
          : [],
      ),
      size,
    ),
    ...childInsert(
      'ledger_funding',
      'Who funded each operator payment.',
      [
        'id', 'ledger_trip_id', 'assignment_id', 'source', 'funder_name', 'amount_cents',
        'fee_bps', 'fee_cents', 'decided_by',
      ],
      bundles.flatMap((b) =>
        b.fundings.map((f) => [
          text(f.id),
          text(f.ledger_trip_id),
          text(f.assignment_id),
          text(f.source),
          text(f.funder_name),
          big(f.amount_cents ?? 0),
          `${lit.int(f.fee_bps)}::int`,
          big(f.fee_cents),
          text(f.decided_by),
        ]),
      ),
      size,
      true,
    ),
    ...childInsert(
      'ledger_money_events',
      'The sheet\'s "paid" ticks, kept as unconfirmed until QuickBooks agrees.',
      [
        'id', 'ledger_trip_id', 'assignment_id', 'kind', 'amount_cents', 'occurred_on',
        'account_name', 'party', 'memo', 'source',
      ],
      bundles.flatMap((b) =>
        b.events
          .filter((e) => e.source === 'sheet_import')
          .map((e) => [
            text(e.id),
            text(e.ledger_trip_id),
            text(e.assignment_id),
            text(e.kind),
            big(e.amount_cents ?? 0),
            lit.date(e.occurred_on),
            text(e.account_name),
            text(e.party),
            text(e.memo),
            text(e.source),
          ]),
      ),
      size,
      true,
    ),
    ...childInsert(
      'ledger_referrals',
      'Referral owed on a trip.',
      ['id', 'ledger_trip_id', 'name', 'type', 'amount_cents'],
      bundles.flatMap((b) =>
        b.referral
          ? [[
              text(b.referral.id),
              text(b.referral.ledger_trip_id),
              text(b.referral.name),
              text(b.referral.type),
              big(b.referral.amount_cents ?? 0),
            ]]
          : [],
      ),
      size,
    ),
  )
  return out
}
