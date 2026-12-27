/**
 * Trip ledger store.
 *
 * Where the ledger comes from:
 *   live        — a staff member is signed in and the ledger tables answered.
 *                 Edits are saved.
 *   demo        — Supabase is not configured (dev / mock). The ledger is built
 *                 in memory from the old financial records. Edits last until
 *                 the page reloads.
 *   signed_out  — Supabase is configured but nobody is signed in. Same
 *                 in-memory view, read-only: "Sign in to load the live ledger".
 *   error       — signed in, but the ledger could not be loaded. Same
 *                 in-memory view, read-only, with the reason.
 *
 * The page never fails silently: `mode`, `notice` and `error` say which of
 * these it is looking at.
 */

import type { FinancialRecord } from '@/domain/financials'
import { planFreshSheet } from '@/domain/lovableImport/freshSheet'
import {
  applyAcceptedInvoice,
  applyBooksFacts,
  assignmentCostCents,
  bundleFromFinancialRecord,
  bundlesFromFinancialRecords,
  decideOperatorInvoice,
  factsFromBooks,
  findKnownParty,
  funderNamesFromBundles,
  funderLabel,
  fundingHold,
  inboxItemsFromTripDocuments,
  markPoCollisions,
  mergeInbox,
  normalizePo,
  parsedFieldCount,
  resolveLedgerSettings,
  runSyncCheck,
  vendorKey,
  DEFAULT_LEDGER_SETTINGS,
  type BooksSnapshot,
  type Cents,
  type Funding,
  type FundingSource,
  type InboxItem,
  type IntakeDecision,
  type IsoDate,
  type LedgerBundle,
  type LedgerSettings,
  type MoneyEvent,
  type OperatorAssignment,
  type ParsedOperatorInvoice,
  type SyncCheckResult,
  type VendorTaxRecord,
} from '@/domain/ledger'
import {
  loadLedgerFromDb,
  saveAssignments,
  saveBooksEvents,
  saveBundles,
  saveFindings,
  saveFunding,
  saveInboxItem,
  saveInvoice,
  saveSettings,
  saveVendorTax,
  writeAudit,
  type StoredFinding,
} from '@/lib/db/ledgerDb'
import { listFinancials, subscribeFinancials } from '@/lib/financialsStore'
import {
  booksAreLive,
  defaultCheckRange,
  fetchBooksSnapshot,
  sendPostPlanDryRun,
  type BooksRange,
  type PostPlanEcho,
} from '@/lib/ledgerBooks'
import { readEmailedInvoice, readInvoiceFile } from '@/lib/ledgerInvoiceReader'
import { getSession } from '@/lib/staffStore'
import { createSignedUrl, OPERATOR_DOCS_BUCKET, sanitizeFileName } from '@/lib/storage'
import { isSupabaseConfigured, supabase } from '@/lib/supabase'
import { listTrips, subscribeTrips } from '@/lib/tripStore'
import type { PlannedPosting } from '@/domain/ledger'

export type LedgerMode = 'demo' | 'signed_out' | 'loading' | 'live' | 'error'

export type LedgerState = {
  mode: LedgerMode
  /** Buttons work. Live: saved. Demo: until the page reloads. */
  can_edit: boolean
  /** Edits are saved to the database. */
  saves: boolean
  /** Where this view comes from, in one plain sentence. */
  notice: string | null
  /** The last thing that went wrong, in plain words. */
  error: string | null
  busy: boolean
  bundles: LedgerBundle[]
  /** Money not tied to a trip (owner draws). */
  loose_events: MoneyEvent[]
  /** Stored inbox rows plus invoices handed in from the operator app. */
  inbox: InboxItem[]
  settings: LedgerSettings
  /** Open findings from the last check against QuickBooks. */
  findings: StoredFinding[]
  last_check: (SyncCheckResult & { ran_at: string }) | null
  /** The books as last read. `sample` means made up, for demo only. */
  books: BooksSnapshot | null
  /** Bank balance typed by a person when QuickBooks has not supplied one. */
  typed_cash_cents: Cents | null
  /** W-9 and 1099 records, one per operator. Demo: kept until the page reloads. */
  vendor_tax: VendorTaxRecord[]
  /**
   * The W-9 rule is on: the records above are the real picture. False while
   * signed out, and in the live ledger until migration 0052 is applied — the
   * funding choice then works as it did before.
   */
  w9_ready: boolean
}

const SIGN_IN_NOTICE = 'Sign in to load the live ledger. This is the old sheet, read-only.'
const DEMO_NOTICE =
  'Demo mode: built from the old sheet. Changes here last until the page reloads.'

let state: LedgerState = {
  mode: 'loading',
  can_edit: false,
  saves: false,
  notice: null,
  error: null,
  busy: false,
  bundles: [],
  loose_events: [],
  inbox: [],
  settings: DEFAULT_LEDGER_SETTINGS,
  findings: [],
  last_check: null,
  books: null,
  typed_cash_cents: null,
  vendor_tax: [],
  w9_ready: false,
}

const listeners = new Set<() => void>()
/** Inbox rows this session knows about (database rows in live mode). */
let storedInbox: InboxItem[] = []
/** Preview trips edited this session, by trip id. */
const previewEdits = new Map<string, LedgerBundle>()
/** Local previews of files uploaded in demo mode. */
const localFileUrls = new Map<string, string>()
const autoProcessed = new Set<string>()
const bookedSignatures = new Map<string, string>()

function set(patch: Partial<LedgerState>): void {
  state = { ...state, ...patch }
  for (const fn of listeners) fn()
}

export function subscribeLedger(fn: () => void): () => void {
  listeners.add(fn)
  ensureLedgerStarted()
  return () => {
    listeners.delete(fn)
  }
}

export function getLedgerState(): LedgerState {
  return state
}

export function todayUtc(): IsoDate {
  return new Date().toISOString().slice(0, 10)
}

function actor(): string {
  return getSession()?.name?.trim() || authEmail || 'staff'
}

let authEmail: string | null = null

function explain(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  if (/permission denied|row-level security|JWT|not authorized/i.test(msg)) {
    return 'Your sign-in does not have access to Financials.'
  }
  if (/does not exist|schema cache|Could not find the table/i.test(msg)) {
    return 'The ledger tables are not set up yet (migration 0046).'
  }
  if (/Failed to fetch|NetworkError|network/i.test(msg)) {
    return 'Could not reach the database. Check the connection and try again.'
  }
  return msg
}

// ---------------------------------------------------------------------------
// Building the view

function previewBundles(): LedgerBundle[] {
  const built = bundlesFromFinancialRecords(listFinancials())
  if (!previewEdits.size) return built
  return built.map((b) => previewEdits.get(b.trip.id) ?? b)
}

function operatorAppInbox(): InboxItem[] {
  try {
    return inboxItemsFromTripDocuments(
      listTrips().map((t) => {
        const loose = t as unknown as {
          po_number?: string | null
          quick?: { po?: string | null } | null
          documents?: readonly unknown[] | null
        }
        return {
          id: t.id,
          po: loose.po_number ?? loose.quick?.po ?? null,
          documents: loose.documents ?? [],
        }
      }),
    )
  } catch (e) {
    console.warn('[ledger] could not read trip documents', e)
    return []
  }
}

function mergedInbox(): InboxItem[] {
  return mergeInbox(storedInbox, operatorAppInbox())
}

function isPreview(): boolean {
  return state.mode === 'demo' || state.mode === 'signed_out' || state.mode === 'error'
}

/** Settings for the in-memory view: defaults, with funder names read off the trips. */
function previewSettings(bundles: LedgerBundle[], current: LedgerSettings): LedgerSettings {
  if (current.funder_names.length) return current
  const names = funderNamesFromBundles(bundles)
  if (!names.length) return current
  return { ...current, funder_names: names, default_funder_name: names[0] ?? null }
}

function showPreview(mode: 'demo' | 'signed_out' | 'error', error: string | null = null): void {
  if (mode !== 'demo') {
    previewEdits.clear()
    storedInbox = []
  }
  const bundles = previewBundles()
  set({
    mode,
    can_edit: mode === 'demo',
    saves: false,
    notice:
      mode === 'demo'
        ? DEMO_NOTICE
        : mode === 'signed_out'
          ? SIGN_IN_NOTICE
          : 'The live ledger could not be loaded. This is the old sheet, read-only.',
    error,
    busy: false,
    bundles,
    loose_events: [],
    inbox: mergedInbox(),
    settings: previewSettings(bundles, mode === 'demo' ? state.settings : DEFAULT_LEDGER_SETTINGS),
    findings: mode === 'demo' ? state.findings : [],
    vendor_tax: mode === 'demo' ? state.vendor_tax : [],
    w9_ready: mode === 'demo',
  })
  if (mode === 'demo') void autoProcessInbox()
}

async function loadLive(): Promise<void> {
  set({ mode: 'loading', busy: true, error: null, notice: 'Loading the live ledger…' })
  try {
    const snap = await loadLedgerFromDb()
    storedInbox = snap.inbox
    set({
      mode: 'live',
      can_edit: true,
      saves: true,
      notice: snap.bundles.length
        ? null
        : 'The live ledger has no trips yet. Bring in the old sheet below, or book a trip.',
      error: null,
      busy: false,
      bundles: markPoCollisions(snap.bundles),
      loose_events: snap.loose_events,
      inbox: mergedInbox(),
      settings: snap.settings,
      findings: snap.findings,
      vendor_tax: snap.vendor_tax,
      w9_ready: snap.vendor_tax_ready,
    })
    void syncBookedTrips()
    void autoProcessInbox()
  } catch (e) {
    showPreview('error', explain(e))
  }
}

let started = false

export function ensureLedgerStarted(): void {
  if (started) return
  started = true
  subscribeFinancials(onFinancialsChanged)
  subscribeTrips(onTripsChanged)
  if (!isSupabaseConfigured || !supabase) {
    showPreview('demo')
    return
  }
  const client = supabase
  client.auth.onAuthStateChange((_event, session) => {
    authEmail = session?.user?.email ?? null
    if (session) void loadLive()
    else showPreview('signed_out')
  })
  void client.auth
    .getSession()
    .then(({ data }) => {
      authEmail = data.session?.user?.email ?? null
      if (data.session) return loadLive()
      showPreview('signed_out')
    })
    .catch((e) => showPreview('error', explain(e)))
}

/** How many trips the old sheet holds — shown on the "bring it in" button. */
export function oldSheetTripCount(): number {
  return listFinancials().length
}

/**
 * One time: copy the old sheet into the live ledger, as the signed-in person.
 * Ids are derived from the old record ids, so running it twice changes
 * nothing. Old "paid" ticks arrive as unconfirmed until QuickBooks says so.
 */
export async function importOldSheetToLive(): Promise<{
  ok: boolean
  trips: number
  error?: string
}> {
  if (state.mode !== 'live') {
    return { ok: false, trips: 0, error: 'Sign in with a code first.' }
  }
  set({ busy: true, error: null, notice: 'Bringing in the old sheet…' })
  try {
    const bundles = bundlesFromFinancialRecords(listFinancials())
    await saveBundles(bundles)
    if (!state.settings.funder_names.length) {
      const next = previewSettings(bundles, state.settings)
      if (next !== state.settings) await saveSettings(next, actor())
    }
    await writeAudit({
      action: 'import_old_sheet',
      dry_run: false,
      actor: actor(),
      note: `${bundles.length} trips copied from the old sheet`,
    })
    await loadLive()
    return { ok: true, trips: bundles.length }
  } catch (e) {
    const msg = explain(e)
    set({ busy: false, error: msg })
    return { ok: false, trips: 0, error: msg }
  }
}

/**
 * Bring in a fresh copy of the sheet, from a file the signed-in person
 * chose: the csv Lovable's Financials page exports (or the one in its zip).
 * Only trips the ledger does not hold yet are added. A trip already there is
 * never changed, so choosing the same file twice adds nothing.
 */
export async function importSheetFileToLive(csvText: string): Promise<{
  ok: boolean
  added: number
  already: number
  error?: string
}> {
  if (state.mode !== 'live') {
    return { ok: false, added: 0, already: 0, error: 'Sign in with a code first.' }
  }
  const plan = planFreshSheet(csvText, {
    bundles: state.bundles,
    // Rows the old sheet already holds keep their ids, so a trip is the same trip either way in.
    financials: listFinancials().map((r) => ({
      id: r.id,
      po: r.operator_po,
      date: r.date_of_flight,
      route: r.route_text,
    })),
  })
  if (plan.error) {
    set({ error: plan.error })
    return { ok: false, added: 0, already: 0, error: plan.error }
  }
  set({ busy: true, error: null, notice: 'Bringing in the sheet you chose…' })
  try {
    await saveBundles(plan.add)
    if (!state.settings.funder_names.length) {
      const next = previewSettings(plan.add, state.settings)
      if (next !== state.settings) await saveSettings(next, actor())
    }
    const left = plan.po_taken
      ? ` ${plan.po_taken} left out: their PO is already on another trip.`
      : ''
    const note = `${plan.add.length} trips added from a chosen sheet file; ${plan.already} were already in the ledger.${left}`
    await writeAudit({ action: 'import_sheet_file', dry_run: false, actor: actor(), note })
    await loadLive()
    set({
      notice: `${plan.add.length} trips added from the sheet. ${plan.already} were already here and were left as they are.${left}`,
    })
    return { ok: true, added: plan.add.length, already: plan.already }
  } catch (e) {
    const msg = explain(e)
    set({ busy: false, error: msg })
    return { ok: false, added: 0, already: 0, error: msg }
  }
}

/** Load again from the database (or rebuild the in-memory view). */
export async function refreshLedger(): Promise<void> {
  ensureLedgerStarted()
  if (state.mode === 'live' || state.mode === 'error') {
    if (isSupabaseConfigured && supabase) await loadLive()
    return
  }
  if (isPreview()) set({ bundles: previewBundles(), inbox: mergedInbox() })
}

let financialsTimer: ReturnType<typeof setTimeout> | null = null

function onFinancialsChanged(): void {
  if (financialsTimer) clearTimeout(financialsTimer)
  financialsTimer = setTimeout(() => {
    financialsTimer = null
    if (isPreview()) set({ bundles: previewBundles() })
    else if (state.mode === 'live') void syncBookedTrips()
  }, 250)
}

function onTripsChanged(): void {
  if (state.mode === 'loading') return
  const next = mergedInbox()
  if (next.length !== state.inbox.length || next.some((item, i) => item !== state.inbox[i])) {
    set({ inbox: next })
    if (state.can_edit) void autoProcessInbox()
  }
}

// ---------------------------------------------------------------------------
// In-memory helpers

function replaceBundle(next: LedgerBundle): void {
  if (!state.saves) previewEdits.set(next.trip.id, next)
  set({ bundles: state.bundles.map((b) => (b.trip.id === next.trip.id ? next : b)) })
}

function putInboxItem(item: InboxItem): void {
  const key = item.dedupe_key ?? item.id
  const rest = storedInbox.filter((i) => (i.dedupe_key ?? i.id) !== key && i.id !== item.id)
  storedInbox = [item, ...rest]
  set({ inbox: mergedInbox() })
}

export type ActionResult = { ok: true; message?: string } | { ok: false; message: string }

function readOnly(): ActionResult {
  return {
    ok: false,
    message:
      state.mode === 'signed_out'
        ? 'Sign in to load the live ledger.'
        : 'The ledger is read-only right now.',
  }
}

async function persist(label: string, work: () => Promise<void>): Promise<ActionResult> {
  if (!state.saves) return { ok: true }
  try {
    await work()
    return { ok: true }
  } catch (e) {
    const message = `${label}: ${explain(e)}`
    set({ error: message })
    return { ok: false, message }
  }
}

// ---------------------------------------------------------------------------
// Operator invoice inbox

/** What the intake rules say about one inbox item. Pure — nothing is saved. */
export function decideInboxItem(item: InboxItem): IntakeDecision {
  return decideOperatorInvoice({
    parsed: item.parsed,
    trip_id: item.trip_id,
    bundles: state.bundles,
    settings: state.settings,
  })
}

/**
 * Accept an invoice onto an operator's assignment: the final cost becomes the
 * invoice amount (the bill equals the final invoice) and the file is linked.
 */
export async function acceptInboxItem(
  itemId: string,
  target: { ledger_trip_id: string; assignment_id: string },
  by: string = actor(),
): Promise<ActionResult> {
  if (!state.can_edit) return readOnly()
  const item = state.inbox.find((i) => i.id === itemId)
  if (!item) return { ok: false, message: 'That invoice is no longer in the inbox.' }
  const bundle = state.bundles.find((b) => b.trip.id === target.ledger_trip_id)
  const assignment = bundle?.assignments.find((a) => a.id === target.assignment_id)
  if (!bundle || !assignment) return { ok: false, message: 'That trip or operator was not found.' }
  const now = new Date().toISOString()
  let updated: OperatorAssignment
  try {
    updated = applyAcceptedInvoice(
      assignment,
      item.parsed,
      { bucket: item.storage_bucket, path: item.storage_path },
      now,
    )
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) }
  }
  const resolved: InboxItem = {
    ...item,
    status: 'accepted',
    matched_ledger_trip_id: bundle.trip.id,
    matched_assignment_id: assignment.id,
    resolved_by: by,
    resolved_at: now,
  }
  const saved = await persist('Could not save the invoice', async () => {
    await saveAssignments([updated])
    await saveInboxItem(resolved)
  })
  if (!saved.ok) return saved
  replaceBundle({
    ...bundle,
    assignments: bundle.assignments.map((a) => (a.id === updated.id ? updated : a)),
  })
  putInboxItem(resolved)
  return {
    ok: true,
    message: `Invoice accepted on ${bundle.trip.po_written || 'the trip'} for ${assignment.operator_name || 'the operator'}.`,
  }
}

export async function dismissInboxItem(
  itemId: string,
  note: string,
  by: string = actor(),
): Promise<ActionResult> {
  if (!state.can_edit) return readOnly()
  const item = state.inbox.find((i) => i.id === itemId)
  if (!item) return { ok: false, message: 'That invoice is no longer in the inbox.' }
  const resolved: InboxItem = {
    ...item,
    status: 'dismissed',
    resolved_by: by,
    resolved_at: new Date().toISOString(),
    resolution_note: note.trim() || null,
  }
  const saved = await persist('Could not dismiss the invoice', () => saveInboxItem(resolved))
  if (!saved.ok) return saved
  putInboxItem(resolved)
  return { ok: true, message: 'Dismissed.' }
}

/** Put a dismissed invoice back in the queue. */
export async function reopenInboxItem(itemId: string): Promise<ActionResult> {
  if (!state.can_edit) return readOnly()
  const item = state.inbox.find((i) => i.id === itemId)
  if (!item || item.status !== 'dismissed') {
    return { ok: false, message: 'Only a dismissed invoice can be reopened.' }
  }
  const reopened: InboxItem = {
    ...item,
    status: 'new',
    resolved_by: null,
    resolved_at: null,
    resolution_note: null,
  }
  const saved = await persist('Could not reopen the invoice', () => saveInboxItem(reopened))
  if (!saved.ok) return saved
  putInboxItem(reopened)
  return { ok: true }
}

/** Fix the fields read from an invoice. Typed once, kept with the item. */
export async function updateInboxParsed(
  itemId: string,
  parsed: ParsedOperatorInvoice,
): Promise<ActionResult> {
  if (!state.can_edit) return readOnly()
  const item = state.inbox.find((i) => i.id === itemId)
  if (!item) return { ok: false, message: 'That invoice is no longer in the inbox.' }
  const next: InboxItem = { ...item, parsed }
  const saved = await persist('Could not save the fields', () => saveInboxItem(next))
  if (!saved.ok) return saved
  autoProcessed.delete(item.id)
  putInboxItem(next)
  return { ok: true }
}

/**
 * Name the operator on an invoice when its text mentions one we know. The
 * operators on the trip its PO points at are tried first.
 */
function withKnownOperator(parsed: ParsedOperatorInvoice, text: string): ParsedOperatorInvoice {
  if (parsed.operator_name || !text.trim()) return parsed
  const key = normalizePo(parsed.po_text).key
  const onTrip = key
    ? state.bundles
        .filter((b) => b.trip.po_key === key)
        .flatMap((b) => b.assignments.map((a) => a.operator_name))
    : []
  const everyone = new Set(
    state.bundles.flatMap((b) => b.assignments.map((a) => a.operator_name)).filter(Boolean),
  )
  const found = findKnownParty(text, onTrip) ?? findKnownParty(text, everyone)
  return found ? { ...parsed, operator_name: found } : parsed
}

/** Fill in the fields of a forwarded email that arrived with none read yet. */
async function withFieldsFromEmail(item: InboxItem): Promise<InboxItem> {
  if (item.source !== 'email' || parsedFieldCount(item.parsed) > 0) return item
  const read = await readEmailedInvoice(item, async () => {
    if (!item.storage_bucket || !item.storage_path) return null
    const url = await createSignedUrl(item.storage_bucket, item.storage_path, 120)
    const res = url ? await fetch(url) : null
    return res?.ok ? await res.blob() : null
  })
  const parsed = withKnownOperator(read.parsed, read.text)
  return parsedFieldCount(parsed) > 0 ? { ...item, parsed } : item
}

/**
 * Add an uploaded invoice (PDF or photo) to the inbox. Fields are read from
 * the file where they can be; an invoice that passes every intake rule is
 * accepted straight away, anything else waits in the queue with its reason.
 */
export async function addInboxUpload(file: File): Promise<ActionResult> {
  if (!state.can_edit) return readOnly()
  const dedupe = `upload:${file.name}:${file.size}:${file.lastModified}`
  if (state.inbox.some((i) => i.dedupe_key === dedupe)) {
    return { ok: false, message: 'That file is already in the inbox.' }
  }
  set({ busy: true })
  try {
    const read = await readInvoiceFile(file)
    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    let bucket: string | null = null
    let path: string | null = null
    if (state.saves && supabase) {
      const safe = sanitizeFileName(file.name || 'invoice.pdf')
      const target = `ledger-inbox/${now.slice(0, 7)}/${id}_${safe}`
      const { error } = await supabase.storage.from(OPERATOR_DOCS_BUCKET).upload(target, file, {
        upsert: false,
        contentType: file.type || 'application/octet-stream',
      })
      if (error) throw new Error(`The file could not be stored: ${error.message}`)
      bucket = OPERATOR_DOCS_BUCKET
      path = target
    } else if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      localFileUrls.set(id, URL.createObjectURL(file))
    }
    const item: InboxItem = {
      id,
      received_at: now,
      source: 'upload',
      status: 'new',
      file_name: file.name || null,
      mime_type: file.type || null,
      storage_bucket: bucket,
      storage_path: path,
      email_from: null,
      email_subject: null,
      email_text: null,
      trip_id: null,
      document_id: null,
      parsed: withKnownOperator(read.parsed, `${file.name}\n${read.text}`),
      matched_ledger_trip_id: null,
      matched_assignment_id: null,
      resolved_by: null,
      resolved_at: null,
      resolution_note: null,
      dedupe_key: dedupe,
    }
    const saved = await persist('Could not add the invoice', () => saveInboxItem(item))
    if (!saved.ok) return saved
    putInboxItem(item)
    const accepted = await autoProcessInbox()
    if (accepted.includes(id)) {
      return { ok: true, message: 'Read, matched and accepted. Nothing more to do.' }
    }
    return {
      ok: true,
      message:
        read.how === 'none'
          ? 'Added. The fields could not be read from this file — type them once below.'
          : 'Added to the queue. Check the fields below.',
    }
  } catch (e) {
    const message = explain(e)
    set({ error: message })
    return { ok: false, message }
  } finally {
    set({ busy: false })
  }
}

/**
 * Accept every new inbox item that passes all the intake rules. Returns the
 * ids accepted. Each item is tried once per session unless its fields change.
 */
async function autoProcessInbox(): Promise<string[]> {
  if (!state.can_edit) return []
  const accepted: string[] = []
  for (const queued of state.inbox) {
    if (queued.status !== 'new' || autoProcessed.has(queued.id)) continue
    autoProcessed.add(queued.id)
    const item = await withFieldsFromEmail(queued)
    if (item !== queued) {
      const saved = await persist('Could not save the fields', () => saveInboxItem(item))
      if (!saved.ok) continue
      putInboxItem(item)
    }
    const decision = decideInboxItem(item)
    if (decision.outcome !== 'auto_accept') continue
    const result = await acceptInboxItem(
      item.id,
      {
        ledger_trip_id: decision.target.ledger_trip_id,
        assignment_id: decision.target.assignment_id,
      },
      'auto',
    )
    if (result.ok) accepted.push(item.id)
  }
  return accepted
}

/** A link to look at a stored invoice file. Null when there is none. */
export async function inboxFileUrl(item: {
  id: string
  storage_bucket: string | null
  storage_path: string | null
}): Promise<string | null> {
  const local = localFileUrls.get(item.id)
  if (local) return local
  if (!item.storage_bucket || !item.storage_path) return null
  return createSignedUrl(item.storage_bucket, item.storage_path, 60 * 10)
}

// ---------------------------------------------------------------------------
// Funding choice

/**
 * Record who pays an operator bill: our own cash, the funder, or a card.
 * One of the two things a person decides in the ledger. Held while the
 * operator has no W-9 on file.
 */
export async function chooseFunding(input: {
  ledger_trip_id: string
  assignment_id: string
  source: FundingSource
  funder_name?: string | null
}): Promise<ActionResult> {
  if (!state.can_edit) return readOnly()
  const bundle = state.bundles.find((b) => b.trip.id === input.ledger_trip_id)
  const assignment = bundle?.assignments.find((a) => a.id === input.assignment_id)
  if (!bundle || !assignment) return { ok: false, message: 'That bill was not found.' }
  if (state.w9_ready) {
    const hold = fundingHold(bundle, assignment.id, state.vendor_tax)
    if (!hold.ok) return { ok: false, message: hold.reason }
  }

  const own = bundle.fundings.find((f) => f.assignment_id === assignment.id)
  const wholeTrip = bundle.fundings.find((f) => f.assignment_id == null)
  const existing = own ?? wholeTrip ?? null
  const coversTrip = existing != null && existing.assignment_id == null
  const amount = coversTrip
    ? bundle.assignments.reduce((s, a) => s + assignmentCostCents(a), 0)
    : assignmentCostCents(assignment)
  const funding: Funding = {
    id: existing?.id ?? `funding:${assignment.id}`,
    ledger_trip_id: bundle.trip.id,
    assignment_id: coversTrip ? null : assignment.id,
    source: input.source,
    funder_name:
      input.source === 'funder' ? funderLabel(state.settings, input.funder_name) : null,
    advance_ref: existing?.advance_ref ?? null,
    amount_cents: amount,
    // A fresh choice uses the fee rate in settings, not an old recorded fee.
    fee_bps: null,
    fee_cents: null,
    funded_on: existing?.funded_on ?? null,
    decided_by: actor(),
    decided_at: new Date().toISOString(),
  }
  const saved = await persist('Could not save the funding choice', () => saveFunding(funding))
  if (!saved.ok) return saved
  replaceBundle({
    ...bundle,
    fundings: [...bundle.fundings.filter((f) => f.id !== funding.id), funding],
  })
  return { ok: true }
}

export function setTypedCash(cents: Cents | null): void {
  set({ typed_cash_cents: cents })
}

// ---------------------------------------------------------------------------
// W-9 and 1099

function isRealDay(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const ms = Date.parse(`${date}T00:00:00Z`)
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date
}

/**
 * Record that an operator's W-9 is on file (or is not), and whether they are
 * exempt from a 1099. With the W-9 on file the funding choice for their
 * bills opens up. `receivedOn` is a UTC day; left out, it stays as recorded,
 * or is today for a W-9 recorded for the first time.
 */
export async function markW9(input: {
  operatorName: string
  onFile: boolean
  receivedOn?: IsoDate | null
  exempt?: boolean
}): Promise<ActionResult> {
  if (!state.can_edit) return readOnly()
  if (!state.w9_ready) {
    return { ok: false, message: 'W-9 tracking is not switched on yet (migration 0052).' }
  }
  const name = input.operatorName.replace(/\s+/g, ' ').trim()
  const key = vendorKey(name)
  if (!key) return { ok: false, message: 'There is no operator name to file a W-9 under.' }

  const existing = state.vendor_tax.find((r) => r.vendor_key === key) ?? null
  let receivedOn: IsoDate | null = null
  if (input.onFile) {
    const today = todayUtc()
    receivedOn = input.receivedOn ?? existing?.w9_received_on ?? today
    if (!isRealDay(receivedOn)) return { ok: false, message: 'Pick the date the W-9 was received.' }
    if (receivedOn > today) return { ok: false, message: 'The date received cannot be after today.' }
  }
  const record: VendorTaxRecord = {
    vendor_key: key,
    display_name: existing?.display_name || name,
    w9_on_file: input.onFile,
    w9_received_on: receivedOn,
    exempt: input.exempt ?? existing?.exempt ?? false,
    updated_by: actor(),
    updated_at: new Date().toISOString(),
  }
  const who = record.display_name
  // Say what changed. The W-9 comes first when both did.
  const w9Changed = (existing?.w9_on_file ?? false) !== record.w9_on_file
  const exemptChanged = (existing?.exempt ?? false) !== record.exempt
  const message =
    !w9Changed && exemptChanged
      ? record.exempt
        ? `${who} is marked exempt from a 1099.`
        : `${who} is no longer marked exempt.`
      : record.w9_on_file
        ? `W-9 on file for ${who}.`
        : w9Changed
          ? `W-9 taken off for ${who}.`
          : `No W-9 on file for ${who}.`

  const saved = await persist('Could not save the W-9', () => saveVendorTax(record))
  if (!saved.ok) return saved
  if (state.saves) {
    // The table write is logged by the database; this adds the plain line.
    await writeAudit({
      action: 'vendor_w9',
      dry_run: false,
      actor: record.updated_by,
      table_name: 'ledger_vendor_tax',
      row_id: key,
      note: message,
      after: {
        w9_on_file: record.w9_on_file,
        w9_received_on: record.w9_received_on,
        exempt: record.exempt,
      },
    }).catch((e) => console.warn('[ledger] audit log write failed', e))
  }
  set({ vendor_tax: [...state.vendor_tax.filter((r) => r.vendor_key !== key), record] })
  return { ok: true, message }
}

// ---------------------------------------------------------------------------
// Settings

export async function updateLedgerSettings(
  patch: Partial<LedgerSettings>,
): Promise<ActionResult> {
  if (!state.can_edit) return readOnly()
  const next = resolveLedgerSettings({ ...state.settings, ...patch })
  const saved = await persist('Could not save the settings', () => saveSettings(next, actor()))
  if (!saved.ok) return saved
  set({ settings: next })
  return { ok: true, message: 'Settings saved.' }
}

// ---------------------------------------------------------------------------
// Check against QuickBooks (report only)

export function checkRangeDefault(): BooksRange {
  return defaultCheckRange(state.settings, todayUtc())
}

/**
 * Read the books and compare. Report only: this never changes QuickBooks,
 * and the only thing it writes to the ledger is what it read (payments that
 * exist in QuickBooks, bill and invoice ids) and the list of findings.
 */
export async function runLedgerCheck(range: BooksRange = checkRangeDefault()): Promise<ActionResult> {
  ensureLedgerStarted()
  set({ busy: true, error: null })
  try {
    const today = todayUtc()
    const snapshot = await fetchBooksSnapshot(range, state.settings, state.bundles, today)
    let bundles = state.bundles
    let loose = state.loose_events

    if (snapshot.source === 'quickbooks') {
      const facts = factsFromBooks(bundles, snapshot, state.settings)
      bundles = applyBooksFacts(bundles, facts)
      const draws = facts.events.filter((e) => !e.ledger_trip_id)
      const drawRefs = new Set(draws.map((e) => e.qb_txn_ref))
      loose = [...loose.filter((e) => !e.qb_txn_ref || !drawRefs.has(e.qb_txn_ref)), ...draws]
      if (state.saves) {
        const touchedAssignments = new Set(facts.assignment_updates.map((u) => u.assignment_id))
        const touchedTrips = new Set(facts.invoice_updates.map((u) => u.ledger_trip_id))
        await saveBooksEvents(facts.events)
        await saveAssignments(
          bundles.flatMap((b) => b.assignments.filter((a) => touchedAssignments.has(a.id))),
        )
        for (const b of bundles) {
          if (b.invoice && touchedTrips.has(b.trip.id)) await saveInvoice(b.invoice)
        }
      }
    }

    const result = runSyncCheck({ bundles, snapshot, settings: state.settings })
    const ranAt = new Date().toISOString()
    const known = new Map(state.findings.map((f) => [f.key, f]))
    const findings: StoredFinding[] = result.findings.map((f) => ({
      ...f,
      first_seen_at: known.get(f.key)?.first_seen_at ?? ranAt,
      last_seen_at: ranAt,
    }))

    if (state.saves && snapshot.source === 'quickbooks') {
      const whole = checkRangeDefault()
      const coversWhole = range.from <= whole.from && range.to >= whole.to
      await saveFindings(result.findings, crypto.randomUUID(), coversWhole)
    }

    set({
      bundles,
      loose_events: loose,
      books: snapshot,
      last_check: { ...result, ran_at: ranAt },
      findings,
      busy: false,
    })
    return {
      ok: true,
      message: result.findings.length
        ? `${result.findings.length} ${result.findings.length === 1 ? 'thing' : 'things'} to look at.`
        : 'The ledger and the books agree.',
    }
  } catch (e) {
    const message = `The check could not run: ${explain(e)}`
    set({ busy: false, error: message })
    return { ok: false, message }
  }
}

export function booksAreSample(): boolean {
  return !booksAreLive()
}

/**
 * Send a trip's posting plan as a dry run. Nothing is posted; the attempt is
 * written to the audit log with its dry-run flag.
 */
export async function dryRunPostings(
  ledgerTripId: string,
  postings: PlannedPosting[],
): Promise<ActionResult & { echo?: PostPlanEcho }> {
  try {
    const echo = await sendPostPlanDryRun(postings)
    if (state.saves) {
      await writeAudit({
        action: 'qb_post_plan',
        dry_run: true,
        actor: actor(),
        table_name: 'ledger_trips',
        row_id: ledgerTripId,
        note: echo.message,
        after: postings
          .filter((p) => p.mode === 'would_post')
          .map((p) => ({
            idempotency_key: p.idempotency_key,
            action: p.action,
            doc_number: p.doc_number,
            amount_cents: p.amount_cents,
          })),
      }).catch((e) => console.warn('[ledger] audit log write failed', e))
    }
    return { ok: true, message: echo.message, echo }
  } catch (e) {
    return { ok: false, message: `The dry run could not be sent: ${explain(e)}` }
  }
}

// ---------------------------------------------------------------------------
// Booked trips → ledger (live mode)

function bookedSignature(b: LedgerBundle): string {
  return JSON.stringify([
    b.trip.po_written,
    b.trip.client_name,
    b.trip.route,
    b.trip.flight_date,
    b.trip.pay_terms,
    b.trip.due_date,
    b.invoice?.amount_cents ?? 0,
    b.invoice?.qb_invoice_id ?? null,
    b.invoice?.doc_number ?? null,
    b.assignments.map((a) => [a.slot, a.kind, a.operator_name, a.tail, a.aircraft_type, a.quoted_cost_cents]),
    b.referral ? [b.referral.name, b.referral.amount_cents] : null,
  ])
}

/**
 * Keep booked trips in the ledger. A trip booked through dispatch writes a
 * financial record (`trip-<id>`); that record becomes a ledger trip with its
 * operator assignment(s). Later changes to the booking update the quoted
 * figures only — an accepted invoice, a funding choice and payments read
 * from QuickBooks are never overwritten, and nothing is ever removed.
 */
export function mergeBookedTrip(existing: LedgerBundle, fresh: LedgerBundle): LedgerBundle {
  const bySlot = new Map(existing.assignments.map((a) => [a.slot, a]))
  const assignments = fresh.assignments.map((a) => {
    const old = bySlot.get(a.slot)
    if (!old) return { ...a, ledger_trip_id: existing.trip.id }
    return {
      ...old,
      kind: a.kind,
      operator_name: a.operator_name || old.operator_name,
      tail: a.tail ?? old.tail,
      aircraft_type: a.aircraft_type ?? old.aircraft_type,
      quoted_cost_cents: a.quoted_cost_cents,
    }
  })
  const kept = existing.assignments.filter((a) => !fresh.assignments.some((f) => f.slot === a.slot))
  return {
    ...existing,
    trip: {
      ...existing.trip,
      po_key: fresh.trip.po_key,
      po_written: fresh.trip.po_written,
      po_flags: fresh.trip.po_flags,
      client_name: fresh.trip.client_name || existing.trip.client_name,
      route: fresh.trip.route ?? existing.trip.route,
      flight_date: fresh.trip.flight_date ?? existing.trip.flight_date,
      pay_terms: fresh.trip.pay_terms ?? existing.trip.pay_terms,
      due_date: fresh.trip.due_date ?? existing.trip.due_date,
    },
    assignments: [...assignments, ...kept].sort((a, b) => a.slot - b.slot),
    invoice: fresh.invoice
      ? {
          ...(existing.invoice ?? fresh.invoice),
          ledger_trip_id: existing.trip.id,
          amount_cents: fresh.invoice.amount_cents,
          qb_invoice_id: fresh.invoice.qb_invoice_id ?? existing.invoice?.qb_invoice_id ?? null,
          doc_number: fresh.invoice.doc_number ?? existing.invoice?.doc_number ?? null,
          issued_on: existing.invoice?.issued_on ?? fresh.invoice.issued_on,
          due_date: fresh.invoice.due_date ?? existing.invoice?.due_date ?? null,
        }
      : existing.invoice,
    referral: fresh.referral
      ? { ...fresh.referral, id: existing.referral?.id ?? fresh.referral.id, ledger_trip_id: existing.trip.id }
      : existing.referral,
  }
}

let syncingBooked = false

async function syncBookedTrips(): Promise<void> {
  if (state.mode !== 'live' || syncingBooked) return
  syncingBooked = true
  try {
    const booked = (listFinancials() as FinancialRecord[]).filter((r) => r.id.startsWith('trip-'))
    if (!booked.length) return
    let bundles = state.bundles
    const changed: LedgerBundle[] = []
    for (const record of booked) {
      // Payments are learned from QuickBooks, never from the old page's boxes.
      const fresh: LedgerBundle = { ...bundleFromFinancialRecord(record), events: [] }
      const signature = bookedSignature(fresh)
      if (bookedSignatures.get(record.id) === signature) continue
      const existing = bundles.find(
        (b) =>
          b.trip.legacy_record_id === record.id ||
          (fresh.trip.trip_id != null && b.trip.trip_id === fresh.trip.trip_id),
      )
      let next: LedgerBundle
      if (existing) {
        if (bookedSignature(existing) === signature) {
          bookedSignatures.set(record.id, signature)
          continue
        }
        next = mergeBookedTrip(existing, fresh)
        bundles = bundles.map((b) => (b.trip.id === existing.trip.id ? next : b))
      } else {
        next = fresh
        bundles = [...bundles, next]
      }
      // A PO already used by another trip is flagged, not refused.
      bundles = markPoCollisions(bundles)
      next = bundles.find((b) => b.trip.id === next.trip.id) ?? next
      changed.push(next)
      bookedSignatures.set(record.id, signature)
    }
    if (!changed.length) return
    await saveBundles(changed)
    set({ bundles, notice: null })
  } catch (e) {
    set({ error: `A booked trip could not be added to the ledger: ${explain(e)}` })
  } finally {
    syncingBooked = false
  }
}

/** Test hook: forget everything and start again. */
export function __resetLedgerStoreForTests(): void {
  started = false
  storedInbox = []
  previewEdits.clear()
  localFileUrls.clear()
  autoProcessed.clear()
  bookedSignatures.clear()
  state = {
    mode: 'loading',
    can_edit: false,
    saves: false,
    notice: null,
    error: null,
    busy: false,
    bundles: [],
    loose_events: [],
    inbox: [],
    settings: DEFAULT_LEDGER_SETTINGS,
    findings: [],
    last_check: null,
    books: null,
    typed_cash_cents: null,
    vendor_tax: [],
    w9_ready: false,
  }
}
