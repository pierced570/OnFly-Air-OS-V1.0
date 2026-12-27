/**
 * Trip ledger ↔ Supabase. Rows map one-to-one onto the ledger entities in
 * `@/domain/ledger` (tables from migration 0046; vendor tax records from 0052).
 *
 * Every function here needs a signed-in staff member with the "financials"
 * section: row level security refuses everyone else. Errors are thrown, never
 * swallowed — the store decides what to show.
 */

import {
  EMPTY_PARSED_INVOICE,
  resolveLedgerSettings,
  type CustomerInvoice,
  type Funding,
  type InboxItem,
  type LedgerBundle,
  type LedgerSettings,
  type LedgerTrip,
  type MoneyEvent,
  type OperatorAssignment,
  type ParsedOperatorInvoice,
  type Referral,
  type SyncFinding,
  type VendorTaxRecord,
} from '@/domain/ledger'
import { db } from '@/lib/db/client'

type Row = Record<string, unknown>

const PAGE = 1000
const CHUNK = 200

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
  findings: 'ledger_sync_findings',
  audit: 'ledger_audit_log',
  vendor_tax: 'ledger_vendor_tax',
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

/** A finding as stored: the finding plus when it was first and last seen. */
export type StoredFinding = SyncFinding & {
  first_seen_at: string | null
  last_seen_at: string | null
}

export function findingFromRow(r: Row): StoredFinding {
  return {
    kind: String(r.kind) as SyncFinding['kind'],
    key: String(r.finding_key),
    severity: (str(r.severity) ?? 'medium') as SyncFinding['severity'],
    title: String(r.title ?? ''),
    detail: String(r.detail ?? ''),
    po_written: str(r.po_written),
    ledger_trip_id: str(r.ledger_trip_id),
    ledger_label: String(r.ledger_label ?? ''),
    ledger_cents: cents(r.ledger_cents),
    books_label: String(r.books_label ?? ''),
    books_cents: cents(r.books_cents),
    first_seen_at: str(r.first_seen_at),
    last_seen_at: str(r.last_seen_at),
  }
}

/** One vendor's W-9 and 1099 record. The row id is the vendor key. */
export function vendorTaxFromRow(r: Row): VendorTaxRecord {
  const onFile = r.w9_on_file === true
  return {
    vendor_key: String(r.id ?? ''),
    display_name: String(r.display_name ?? ''),
    w9_on_file: onFile,
    w9_received_on: onFile ? str(r.w9_received_on) : null,
    exempt: r.exempt === true,
    updated_by: str(r.updated_by),
    updated_at: str(r.updated_at),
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

export function assignmentToRow(a: OperatorAssignment): Row {
  return { ...a }
}

export function invoiceToRow(i: CustomerInvoice): Row {
  return { ...i }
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

export function vendorTaxToRow(v: VendorTaxRecord): Row {
  return {
    id: v.vendor_key,
    display_name: v.display_name,
    w9_on_file: v.w9_on_file,
    w9_received_on: v.w9_on_file ? v.w9_received_on : null,
    exempt: v.exempt,
    updated_by: v.updated_by,
    updated_at: v.updated_at,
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
  /** Findings from the last check that are still open. */
  findings: StoredFinding[]
  /** W-9 and 1099 records, one per vendor. */
  vendor_tax: VendorTaxRecord[]
  /** False when the vendor tax table is not there yet (migration 0052). */
  vendor_tax_ready: boolean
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
  const assignments = groupBy(rows.assignments, (a) => a.ledger_trip_id)
  const fundings = groupBy(rows.fundings, (f) => f.ledger_trip_id)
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
 * Vendor tax records. The table arrives with migration 0052; until then the
 * rest of the ledger still loads and the W-9 rule stays off.
 */
export async function loadVendorTax(): Promise<{ ready: boolean; records: VendorTaxRecord[] }> {
  try {
    const rows = await fetchAll(LEDGER_TABLES.vendor_tax, 'id')
    return { ready: true, records: rows.map(vendorTaxFromRow).filter((r) => r.vendor_key) }
  } catch (e) {
    if (isMissingTableError(e)) return { ready: false, records: [] }
    throw e
  }
}

export async function loadLedgerFromDb(): Promise<LedgerDbSnapshot> {
  const T = LEDGER_TABLES
  const [settingsRows, trips, assignments, invoices, fundings, events, referrals, inbox, vendorTax] =
    await Promise.all([
      fetchAll(T.settings, 'id'),
      fetchAll(T.trips, 'id'),
      fetchAll(T.assignments, 'id'),
      fetchAll(T.invoices, 'id'),
      fetchAll(T.funding, 'id'),
      fetchAll(T.events, 'id'),
      fetchAll(T.referrals, 'id'),
      fetchAll(T.inbox, 'id'),
      loadVendorTax(),
    ])
  const { data: findingRows, error: findingError } = await db()
    .from(T.findings)
    .select('*')
    .is('cleared_at', null)
    .order('kind', { ascending: true })
    .limit(2000)
  if (findingError) throw new Error(`${T.findings}: ${findingError.message}`)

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
    findings: ((findingRows ?? []) as Row[]).map(findingFromRow),
    vendor_tax: vendorTax.records,
    vendor_tax_ready: vendorTax.ready,
  }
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
  const events = bundles.flatMap((b) => b.events)
  await upsert(T.events, events.filter((e) => !e.qb_txn_ref).map(eventToRow))
  await saveBooksEvents(events.filter((e) => e.qb_txn_ref))
}

export async function saveTrip(trip: LedgerTrip): Promise<void> {
  await upsert(LEDGER_TABLES.trips, [tripToRow(trip)])
}

export async function saveAssignments(rows: OperatorAssignment[]): Promise<void> {
  await upsert(LEDGER_TABLES.assignments, rows.map(assignmentToRow))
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

export async function saveVendorTax(record: VendorTaxRecord): Promise<void> {
  await upsert(LEDGER_TABLES.vendor_tax, [vendorTaxToRow(record)])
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

/**
 * Store the findings of a check. A finding seen again keeps its row. When
 * `clearMissing` is set (the check covered the whole open period), findings
 * that were open and are no longer found are marked cleared.
 */
export async function saveFindings(
  findings: SyncFinding[],
  runId: string,
  clearMissing: boolean,
): Promise<void> {
  const now = new Date().toISOString()
  await upsert(
    LEDGER_TABLES.findings,
    findings.map((f) => ({
      finding_key: f.key,
      kind: f.kind,
      severity: f.severity,
      title: f.title,
      detail: f.detail,
      po_written: f.po_written,
      ledger_trip_id: f.ledger_trip_id,
      ledger_label: f.ledger_label,
      ledger_cents: f.ledger_cents,
      books_label: f.books_label,
      books_cents: f.books_cents,
      last_seen_at: now,
      cleared_at: null,
      run_id: runId,
    })),
    'finding_key',
  )
  if (!clearMissing) return
  const { error } = await db()
    .from(LEDGER_TABLES.findings)
    .update({ cleared_at: now })
    .is('cleared_at', null)
    .or(`run_id.is.null,run_id.neq.${runId}`)
  if (error) throw new Error(`${LEDGER_TABLES.findings}: ${error.message}`)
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
