/**
 * Trip ledger ↔ Supabase. Rows map one-to-one onto the ledger entities in
 * `@/domain/ledger` (tables from migration 0046; hand marks from 0060; edits
 * by hand from 0064).
 *
 * Every function here needs a signed-in staff member with the "financials"
 * section: row level security refuses everyone else. Errors are thrown, never
 * swallowed — the store decides what to show.
 */

import {
  EMPTY_PARSED_INVOICE,
  resolveLedgerSettings,
  type AuditRow,
  type CustomerInvoice,
  type Funding,
  type HandStamp,
  type InboxItem,
  type LedgerBundle,
  type LedgerSettings,
  type LedgerTrip,
  type MoneyEvent,
  type OperatorAssignment,
  type ParsedOperatorInvoice,
  type Referral,
  type TripMark,
  type TripMarkKind,
} from '@/domain/ledger'
import { db } from '@/lib/db/client'

type Row = Record<string, unknown>

const PAGE = 1000
const CHUNK = 200
/** Ids in one request: they travel in the address. */
const IN_CHUNK = 60

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const LEDGER_TABLES = {
  settings: 'ledger_settings',
  trips: 'ledger_trips',
  assignments: 'ledger_operator_assignments',
  invoices: 'ledger_customer_invoices',
  funding: 'ledger_funding',
  events: 'ledger_money_events',
  referrals: 'ledger_referrals',
  inbox: 'ledger_invoice_inbox',
  audit: 'ledger_audit_log',
  marks: 'ledger_trip_marks',
} as const

// ---------------------------------------------------------------------------
// Row → entity

function str(v: unknown): string | null {
  if (v == null) return null
  const s = String(v)
  return s === '' ? null : s
}

function cents(v: unknown): number | null {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n) : null
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.map((x) => String(x)) : []
}

/** What a person set on the row. Nothing at all before migration 0064. */
function handFromRow(r: Row): HandStamp {
  if (!('hand_fields' in r)) return {}
  return {
    hand_fields: Array.isArray(r.hand_fields) ? strings(r.hand_fields) : null,
    hand_changed_at: str(r.hand_changed_at),
    hand_changed_by: str(r.hand_changed_by),
  }
}

export function tripFromRow(r: Row): LedgerTrip {
  return {
    id: String(r.id),
    trip_id: str(r.trip_id),
    po_key: str(r.po_key),
    po_written: String(r.po_written ?? ''),
    po_collision: Boolean(r.po_collision),
    po_flags: strings(r.po_flags) as LedgerTrip['po_flags'],
    client_name: String(r.client_name ?? ''),
    route: str(r.route),
    flight_date: str(r.flight_date),
    pay_terms: str(r.pay_terms),
    due_date: str(r.due_date),
    quoted_at: str(r.quoted_at),
    booked_at: str(r.booked_at),
    flown_at: str(r.flown_at),
    source: (str(r.source) ?? 'manual') as LedgerTrip['source'],
    legacy_record_id: str(r.legacy_record_id),
    notes: str(r.notes),
    ...('hand_fields' in r
      ? {
          payload_kind: str(r.payload_kind) as LedgerTrip['payload_kind'],
          match_key: str(r.match_key),
          deleted_at: str(r.deleted_at),
          deleted_by: str(r.deleted_by),
          ...handFromRow(r),
        }
      : {}),
  }
}

export function assignmentFromRow(r: Row): OperatorAssignment {
  return {
    id: String(r.id),
    ledger_trip_id: String(r.ledger_trip_id),
    slot: Number(r.slot ?? 1),
    kind: (str(r.kind) ?? 'aircraft') as OperatorAssignment['kind'],
    operator_name: String(r.operator_name ?? ''),
    operator_id: str(r.operator_id),
    aircraft_type: str(r.aircraft_type),
    tail: str(r.tail),
    quoted_cost_cents: cents(r.quoted_cost_cents) ?? 0,
    final_cost_cents: cents(r.final_cost_cents),
    operator_invoice_number: str(r.operator_invoice_number),
    invoice_received_at: str(r.invoice_received_at),
    invoice_due_date: str(r.invoice_due_date),
    document_bucket: str(r.document_bucket),
    document_path: str(r.document_path),
    qb_bill_id: str(r.qb_bill_id),
    qb_bill_doc_number: str(r.qb_bill_doc_number),
    qb_bill_amount_cents: cents(r.qb_bill_amount_cents),
    ...('hand_fields' in r
      ? { removed_at: str(r.removed_at), removed_by: str(r.removed_by), ...handFromRow(r) }
      : {}),
  }
}

export function invoiceFromRow(r: Row): CustomerInvoice {
  return {
    id: String(r.id),
    ledger_trip_id: String(r.ledger_trip_id),
    qb_invoice_id: str(r.qb_invoice_id),
    doc_number: str(r.doc_number),
    amount_cents: cents(r.amount_cents) ?? 0,
    issued_on: str(r.issued_on),
    due_date: str(r.due_date),
    ...handFromRow(r),
  }
}

export function fundingFromRow(r: Row): Funding {
  return {
    id: String(r.id),
    ledger_trip_id: String(r.ledger_trip_id),
    assignment_id: str(r.assignment_id),
    source: (str(r.source) ?? 'undecided') as Funding['source'],
    funder_name: str(r.funder_name),
    advance_ref: str(r.advance_ref),
    amount_cents: cents(r.amount_cents) ?? 0,
    fee_bps: cents(r.fee_bps),
    fee_cents: cents(r.fee_cents),
    funded_on: str(r.funded_on),
    decided_by: str(r.decided_by),
    decided_at: str(r.decided_at),
  }
}

export function eventFromRow(r: Row): MoneyEvent {
  return {
    id: String(r.id),
    ledger_trip_id: str(r.ledger_trip_id),
    assignment_id: str(r.assignment_id),
    kind: String(r.kind) as MoneyEvent['kind'],
    amount_cents: cents(r.amount_cents) ?? 0,
    occurred_on: str(r.occurred_on),
    qb_txn_type: str(r.qb_txn_type),
    qb_txn_id: str(r.qb_txn_id),
    qb_txn_ref: str(r.qb_txn_ref),
    account_name: str(r.account_name),
    party: str(r.party),
    memo: str(r.memo),
    source: (str(r.source) ?? 'sheet_import') as MoneyEvent['source'],
  }
}

export function referralFromRow(r: Row): Referral {
  return {
    id: String(r.id),
    ledger_trip_id: String(r.ledger_trip_id),
    name: String(r.name ?? ''),
    type: (str(r.type) ?? 'other') as Referral['type'],
    amount_cents: cents(r.amount_cents) ?? 0,
  }
}

function parsedFromJson(v: unknown): ParsedOperatorInvoice {
  const p = (v && typeof v === 'object' ? v : {}) as Row
  return {
    ...EMPTY_PARSED_INVOICE,
    operator_name: str(p.operator_name),
    po_text: str(p.po_text),
    tail: str(p.tail),
    invoice_number: str(p.invoice_number),
    amount_cents: cents(p.amount_cents),
    due_date: str(p.due_date),
  }
}

export function inboxFromRow(r: Row): InboxItem {
  return {
    id: String(r.id),
    received_at: str(r.received_at) ?? new Date(0).toISOString(),
    source: (str(r.source) ?? 'upload') as InboxItem['source'],
    status: (str(r.status) ?? 'new') as InboxItem['status'],
    file_name: str(r.file_name),
    mime_type: str(r.mime_type),
    storage_bucket: str(r.storage_bucket),
    storage_path: str(r.storage_path),
    email_from: str(r.email_from),
    email_subject: str(r.email_subject),
    email_text: str(r.email_text),
    trip_id: str(r.trip_id),
    document_id: str(r.document_id),
    parsed: parsedFromJson(r.parsed),
    matched_ledger_trip_id: str(r.matched_ledger_trip_id),
    matched_assignment_id: str(r.matched_assignment_id),
    resolved_by: str(r.resolved_by),
    resolved_at: str(r.resolved_at),
    resolution_note: str(r.resolution_note),
    dedupe_key: str(r.dedupe_key),
  }
}

const MARK_KINDS: readonly TripMarkKind[] = [
  'client_invoiced',
  'client_paid',
  'operator_paid',
  'tax_typed',
]

/** One thing a person marked by hand on a trip. */
export function tripMarkFromRow(r: Row): TripMark {
  return {
    id: String(r.id ?? ''),
    ledger_trip_id: String(r.ledger_trip_id ?? ''),
    assignment_id: str(r.assignment_id),
    kind: String(r.kind) as TripMarkKind,
    amount_cents: cents(r.amount_cents) ?? 0,
    marked_on: String(r.marked_on ?? '').slice(0, 10),
    note: str(r.note),
    marked_by: str(r.marked_by),
    marked_at: str(r.updated_at) ?? str(r.created_at),
  }
}

// ---------------------------------------------------------------------------
// Entity → row

export function tripToRow(t: LedgerTrip): Row {
  return {
    id: t.id,
    // The column is a uuid; mock and demo trips have other ids.
    trip_id: t.trip_id && UUID_RE.test(t.trip_id) ? t.trip_id : null,
    po_key: t.po_key,
    po_written: t.po_written,
    po_collision: t.po_collision,
    po_flags: t.po_flags,
    client_name: t.client_name,
    route: t.route,
    flight_date: t.flight_date,
    pay_terms: t.pay_terms,
    due_date: t.due_date,
    quoted_at: t.quoted_at,
    booked_at: t.booked_at,
    flown_at: t.flown_at,
    source: t.source,
    legacy_record_id: t.legacy_record_id,
    notes: t.notes,
  }
}

/**
 * The columns every ledger write knows. What a person set by hand is left out:
 * a sync or an import never sends those columns (see `handRow`).
 */
function plain<T extends HandStamp>(row: T): Row {
  const { hand_fields: _f, hand_changed_at: _at, hand_changed_by: _by, ...rest } = row
  return rest
}

export function assignmentToRow(a: OperatorAssignment): Row {
  const { removed_at: _at, removed_by: _by, ...row } = plain(a)
  return row
}

export function invoiceToRow(i: CustomerInvoice): Row {
  return plain(i)
}

/** The same rows with the columns of migration 0064, for a change made by hand. */
const stampToRow = (r: HandStamp): Row => ({
  hand_fields: r.hand_fields ?? null,
  hand_changed_at: r.hand_changed_at ?? null,
  hand_changed_by: r.hand_changed_by ?? null,
})

export function tripToHandRow(t: LedgerTrip): Row {
  return {
    ...tripToRow(t),
    payload_kind: t.payload_kind ?? null,
    match_key: t.match_key ?? null,
    deleted_at: t.deleted_at ?? null,
    deleted_by: t.deleted_by ?? null,
    ...stampToRow(t),
  }
}

export function assignmentToHandRow(a: OperatorAssignment): Row {
  return {
    ...assignmentToRow(a),
    removed_at: a.removed_at ?? null,
    removed_by: a.removed_by ?? null,
    ...stampToRow(a),
  }
}

export function invoiceToHandRow(i: CustomerInvoice): Row {
  return { ...invoiceToRow(i), ...stampToRow(i) }
}

export function fundingToRow(f: Funding): Row {
  return { ...f }
}

export function eventToRow(e: MoneyEvent): Row {
  return { ...e }
}

export function referralToRow(r: Referral): Row {
  return { ...r }
}

export function inboxToRow(i: InboxItem): Row {
  return {
    ...i,
    trip_id: i.trip_id && UUID_RE.test(i.trip_id) ? i.trip_id : null,
  }
}

export function tripMarkToRow(m: TripMark): Row {
  return {
    id: m.id,
    ledger_trip_id: m.ledger_trip_id,
    assignment_id: m.assignment_id,
    kind: m.kind,
    amount_cents: m.amount_cents,
    marked_on: m.marked_on,
    note: m.note,
    marked_by: m.marked_by,
  }
}

function settingsToRow(s: LedgerSettings): Row {
  return {
    id: 'default',
    funder_fee_bps: s.funder_fee_bps,
    invoice_variance_bps: s.invoice_variance_bps,
    tax_set_aside_bps: s.tax_set_aside_bps,
    payables_reserve_days: s.payables_reserve_days,
    reminder_offsets_days: s.reminder_offsets_days,
    books_locked_through: s.books_locked_through,
    reconciled_through: s.reconciled_through,
    reconciled_accounts: s.reconciled_accounts,
    funder_names: s.funder_names,
    default_funder_name: s.default_funder_name,
    accounts: s.accounts,
    owner_draw_accounts: s.owner_draw_accounts,
  }
}

// ---------------------------------------------------------------------------
// Read

async function fetchAll(table: string, order: string): Promise<Row[]> {
  const out: Row[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db()
      .from(table)
      .select('*')
      .order(order, { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`${table}: ${error.message}`)
    const rows = (data ?? []) as Row[]
    out.push(...rows)
    if (rows.length < PAGE) break
  }
  return out
}

export type LedgerDbSnapshot = {
  settings: LedgerSettings
  bundles: LedgerBundle[]
  /** Money not tied to a trip (owner draws). */
  loose_events: MoneyEvent[]
  inbox: InboxItem[]
  /** What people marked by hand: invoiced, paid, a typed tax amount. */
  marks: TripMark[]
  /** False when the hand-marks table is not there yet (migration 0060). */
  marks_ready: boolean
  /** False when the columns for changes made by hand are not there yet (migration 0064). */
  edits_ready: boolean
}

function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const it of items) {
    const k = key(it)
    const list = m.get(k)
    if (list) list.push(it)
    else m.set(k, [it])
  }
  return m
}

/** Put flat table rows back together as one bundle per trip. */
export function assembleBundles(rows: {
  trips: LedgerTrip[]
  assignments: OperatorAssignment[]
  invoices: CustomerInvoice[]
  fundings: Funding[]
  events: MoneyEvent[]
  referrals: Referral[]
}): { bundles: LedgerBundle[]; loose_events: MoneyEvent[] } {
  const assignments = groupBy(rows.assignments.filter((a) => !a.removed_at), (a) => a.ledger_trip_id)
  const removed = groupBy(rows.assignments.filter((a) => a.removed_at), (a) => a.ledger_trip_id)
  const gone = new Set([...removed.values()].flat().map((a) => a.id))
  const fundings = groupBy(
    rows.fundings.filter((f) => !f.assignment_id || !gone.has(f.assignment_id)),
    (f) => f.ledger_trip_id,
  )
  const events = groupBy(
    rows.events.filter((e) => e.ledger_trip_id),
    (e) => e.ledger_trip_id!,
  )
  const invoices = new Map(rows.invoices.map((i) => [i.ledger_trip_id, i]))
  const referrals = new Map(rows.referrals.map((r) => [r.ledger_trip_id, r]))
  return {
    bundles: rows.trips.map((trip) => ({
      trip,
      assignments: (assignments.get(trip.id) ?? []).sort((a, b) => a.slot - b.slot),
      ...(removed.has(trip.id) ? { removed: removed.get(trip.id)! } : {}),
      invoice: invoices.get(trip.id) ?? null,
      fundings: fundings.get(trip.id) ?? [],
      events: events.get(trip.id) ?? [],
      referral: referrals.get(trip.id) ?? null,
    })),
    loose_events: rows.events.filter((e) => !e.ledger_trip_id),
  }
}

/** True when an error says the table itself is missing. */
export function isMissingTableError(e: unknown): boolean {
  const message = e instanceof Error ? e.message : String(e)
  return /does not exist|schema cache|Could not find the table/i.test(message)
}

/**
 * Hand marks. The table arrives with migration 0060; until then the rest of
 * the ledger still loads and marking by hand stays off.
 */
export async function loadTripMarks(): Promise<{ ready: boolean; marks: TripMark[] }> {
  try {
    const rows = await fetchAll(LEDGER_TABLES.marks, 'id')
    return {
      ready: true,
      marks: rows
        .map(tripMarkFromRow)
        .filter((m) => m.id && m.ledger_trip_id && MARK_KINDS.includes(m.kind)),
    }
  } catch (e) {
    if (isMissingTableError(e)) return { ready: false, marks: [] }
    throw e
  }
}

/** True once migration 0064 is applied: a trip row carries `hand_fields`. */
async function handColumnsReady(trips: Row[]): Promise<boolean> {
  if (trips.length) return 'hand_fields' in trips[0]!
  const { error } = await db().from(LEDGER_TABLES.trips).select('hand_fields').limit(1)
  return !error
}

export async function loadLedgerFromDb(): Promise<LedgerDbSnapshot> {
  const T = LEDGER_TABLES
  const [settingsRows, trips, assignments, invoices, fundings, events, referrals, inbox, marks] =
    await Promise.all([
      fetchAll(T.settings, 'id'),
      fetchAll(T.trips, 'id'),
      fetchAll(T.assignments, 'id'),
      fetchAll(T.invoices, 'id'),
      fetchAll(T.funding, 'id'),
      fetchAll(T.events, 'id'),
      fetchAll(T.referrals, 'id'),
      fetchAll(T.inbox, 'id'),
      loadTripMarks(),
    ])

  const { bundles, loose_events } = assembleBundles({
    trips: trips.map(tripFromRow),
    assignments: assignments.map(assignmentFromRow),
    invoices: invoices.map(invoiceFromRow),
    fundings: fundings.map(fundingFromRow),
    events: events.map(eventFromRow),
    referrals: referrals.map(referralFromRow),
  })
  return {
    settings: resolveLedgerSettings(
      (settingsRows[0] ?? null) as Partial<LedgerSettings> | null,
    ),
    bundles,
    loose_events,
    inbox: inbox.map(inboxFromRow),
    marks: marks.marks,
    marks_ready: marks.ready,
    edits_ready: await handColumnsReady(trips),
  }
}

async function fetchIn(table: string, column: string, values: string[]): Promise<Row[]> {
  const out: Row[] = []
  for (let i = 0; i < values.length; i += IN_CHUNK) {
    const { data, error } = await db()
      .from(table)
      .select('*')
      .in(column, values.slice(i, i + IN_CHUNK))
    if (error) throw new Error(`${table}: ${error.message}`)
    out.push(...((data ?? []) as Row[]))
  }
  return out
}

/**
 * Some trips as they stand in the database right now, deleted ones included.
 * A sync reads these before it writes: what another desk changed since this
 * page loaded is never written over.
 */
export async function loadBundles(want: {
  trip_ids: string[]
  legacy_record_ids: string[]
}): Promise<LedgerBundle[]> {
  const T = LEDGER_TABLES
  const [byId, byRecord] = await Promise.all([
    fetchIn(T.trips, 'id', want.trip_ids),
    fetchIn(T.trips, 'legacy_record_id', want.legacy_record_ids),
  ])
  const trips = [...new Map([...byId, ...byRecord].map((r) => [String(r.id), r])).values()]
  const ids = trips.map((r) => String(r.id))
  const [assignments, invoices, fundings, events, referrals] = await Promise.all(
    [T.assignments, T.invoices, T.funding, T.events, T.referrals].map((t) => fetchIn(t, 'ledger_trip_id', ids)),
  )
  return assembleBundles({
    trips: trips.map(tripFromRow),
    assignments: assignments!.map(assignmentFromRow),
    invoices: invoices!.map(invoiceFromRow),
    fundings: fundings!.map(fundingFromRow),
    events: events!.map(eventFromRow),
    referrals: referrals!.map(referralFromRow),
  }).bundles
}

/** The audit log for one trip's rows, newest first. */
export async function loadTripAudit(rowIds: string[]): Promise<AuditRow[]> {
  const T = LEDGER_TABLES
  const { data, error } = await db()
    .from(T.audit)
    .select('id, at, actor, action, table_name, row_id, before, after, note')
    .in('table_name', [T.trips, T.assignments, T.invoices, T.funding, T.marks])
    .in('row_id', rowIds)
    .order('at', { ascending: false })
    .limit(PAGE)
  if (error) throw new Error(`${T.audit}: ${error.message}`)
  return (data ?? []) as AuditRow[]
}

// ---------------------------------------------------------------------------
// Write

async function upsert(table: string, rows: Row[], onConflict = 'id'): Promise<void> {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const { error } = await db()
      .from(table)
      .upsert(rows.slice(i, i + CHUNK), { onConflict })
    if (error) throw new Error(`${table}: ${error.message}`)
  }
}

/** Insert or update whole trips. Parents first, so the links hold. */
export async function saveBundles(bundles: LedgerBundle[]): Promise<void> {
  if (!bundles.length) return
  const T = LEDGER_TABLES
  await upsert(T.trips, bundles.map((b) => tripToRow(b.trip)))
  await upsert(T.assignments, bundles.flatMap((b) => b.assignments.map(assignmentToRow)))
  await upsert(
    T.invoices,
    bundles.flatMap((b) => (b.invoice ? [invoiceToRow(b.invoice)] : [])),
  )
  await upsert(T.funding, bundles.flatMap((b) => b.fundings.map(fundingToRow)))
  await upsert(
    T.referrals,
    bundles.flatMap((b) => (b.referral ? [referralToRow(b.referral)] : [])),
  )
  // Events read from QuickBooks are keyed by their transaction reference.
  // A payment marked by hand is a hand mark, never a money event row.
  const events = bundles.flatMap((b) => b.events).filter((e) => e.source !== 'manual')
  await upsert(T.events, events.filter((e) => !e.qb_txn_ref).map(eventToRow))
  await saveBooksEvents(events.filter((e) => e.qb_txn_ref))
}

export async function saveTrip(trip: LedgerTrip): Promise<void> {
  await upsert(LEDGER_TABLES.trips, [tripToRow(trip)])
}

/** Change some columns of one row. A row that is not there, or not ours to change, is an error. */
async function patchRow(table: string, id: string, patch: Row): Promise<void> {
  if (!Object.keys(patch).length) return
  const { data, error } = await db().from(table).update(patch).eq('id', id).select('id')
  if (error) throw new Error(`${table}: ${error.message}`)
  if (!data?.length) throw new Error('That row was not found. Reload the page and try again.')
}

function patchBetween(before: Row, after: Row): Row {
  return Object.fromEntries(
    Object.entries(after).filter(([k, v]) => JSON.stringify(v ?? null) !== JSON.stringify(before[k] ?? null)),
  )
}

/**
 * Save what a person changed on a trip: only the columns that changed, so two
 * desks on the same trip do not undo each other. The trip goes first, so the
 * links hold; saving the same edit again changes nothing more.
 */
export async function saveHandEdit(before: LedgerBundle | null, after: LedgerBundle): Promise<void> {
  const T = LEDGER_TABLES
  if (!before) await upsert(T.trips, [tripToHandRow(after.trip)])
  else await patchRow(T.trips, after.trip.id, patchBetween(tripToHandRow(before.trip), tripToHandRow(after.trip)))

  const had = new Map((before?.assignments ?? []).map((a) => [a.id, a]))
  const wasRemoved = new Set((before?.removed ?? []).map((a) => a.id))
  for (const a of [...after.assignments, ...(after.removed ?? [])]) {
    if (wasRemoved.has(a.id)) continue
    const old = had.get(a.id)
    if (!old) await upsert(T.assignments, [assignmentToHandRow(a)])
    else await patchRow(T.assignments, a.id, patchBetween(assignmentToHandRow(old), assignmentToHandRow(a)))
  }
  if (after.invoice) {
    if (!before?.invoice) await upsert(T.invoices, [invoiceToHandRow(after.invoice)])
    else {
      await patchRow(
        T.invoices,
        after.invoice.id,
        patchBetween(invoiceToHandRow(before.invoice), invoiceToHandRow(after.invoice)),
      )
    }
  }
  await upsert(
    T.funding,
    after.fundings.filter((f) => !before?.fundings.includes(f)).map(fundingToRow),
  )
}

/** Delete trips, or bring them back: one stamp on each row. Nothing is removed. */
export async function saveTripStamp(ids: string[], patch: Partial<LedgerTrip>): Promise<void> {
  const T = LEDGER_TABLES
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const part = ids.slice(i, i + IN_CHUNK)
    const { data, error } = await db().from(T.trips).update(patch).in('id', part).select('id')
    if (error) throw new Error(`${T.trips}: ${error.message}`)
    if ((data?.length ?? 0) !== part.length) {
      throw new Error('Some of those trips were not found. Reload the page and try again.')
    }
  }
}

export async function saveAssignments(rows: OperatorAssignment[]): Promise<void> {
  await upsert(LEDGER_TABLES.assignments, rows.map(assignmentToRow))
}

/**
 * Store an operator's bill and put it on their line. The place is worked out
 * from the operator's line, so a bill sent twice is stored once; a line that
 * got a bill from somewhere else meanwhile keeps that one.
 */
export async function attachBillFile(bill: {
  assignment_id: string
  bucket: string
  path: string
  mime: string
  body: Blob
}): Promise<void> {
  const { error } = await db()
    .storage.from(bill.bucket)
    .upload(bill.path, bill.body, { contentType: bill.mime, upsert: false })
  if (error && !/already exists|duplicate/i.test(error.message)) throw new Error(`${bill.bucket}: ${error.message}`)
  const { error: linkError } = await db()
    .from(LEDGER_TABLES.assignments)
    .update({ document_bucket: bill.bucket, document_path: bill.path })
    .eq('id', bill.assignment_id)
    .is('document_path', null)
  if (linkError) throw new Error(`${LEDGER_TABLES.assignments}: ${linkError.message}`)
}

export async function saveInvoice(invoice: CustomerInvoice): Promise<void> {
  await upsert(LEDGER_TABLES.invoices, [invoiceToRow(invoice)])
}

export async function saveFunding(funding: Funding): Promise<void> {
  await upsert(LEDGER_TABLES.funding, [fundingToRow(funding)])
}

export async function saveInboxItem(item: InboxItem): Promise<void> {
  await upsert(LEDGER_TABLES.inbox, [inboxToRow(item)])
}

export async function saveTripMark(mark: TripMark): Promise<void> {
  await upsert(LEDGER_TABLES.marks, [tripMarkToRow(mark)])
}

/** Take a hand mark back. */
export async function deleteTripMark(id: string): Promise<void> {
  const { error } = await db().from(LEDGER_TABLES.marks).delete().eq('id', id)
  if (error) throw new Error(`${LEDGER_TABLES.marks}: ${error.message}`)
}

/**
 * Store money events read from QuickBooks. One row per QuickBooks transaction
 * link: reading the same books twice updates rows, it never adds new ones.
 */
export async function saveBooksEvents(events: MoneyEvent[]): Promise<void> {
  const rows = events
    .filter((e) => e.qb_txn_ref)
    .map((e) => {
      // Keep the id of the row already stored for this reference.
      const { id: _id, ...rest } = eventToRow(e)
      return rest
    })
  await upsert(LEDGER_TABLES.events, rows, 'qb_txn_ref')
}

export async function saveSettings(settings: LedgerSettings, by: string | null): Promise<void> {
  await upsert(LEDGER_TABLES.settings, [{ ...settingsToRow(settings), updated_by: by }])
}

/** Add a line to the audit log. Table writes are logged by the database itself. */
export async function writeAudit(entry: {
  action: string
  dry_run: boolean
  actor?: string | null
  table_name?: string | null
  row_id?: string | null
  note?: string | null
  after?: unknown
}): Promise<void> {
  const { error } = await db().from(LEDGER_TABLES.audit).insert({
    action: entry.action,
    dry_run: entry.dry_run,
    actor: entry.actor ?? null,
    table_name: entry.table_name ?? null,
    row_id: entry.row_id ?? null,
    note: entry.note ?? null,
    after: entry.after ?? null,
  })
  if (error) throw new Error(`${LEDGER_TABLES.audit}: ${error.message}`)
}
