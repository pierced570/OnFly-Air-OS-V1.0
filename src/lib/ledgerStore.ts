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
 *
 * QuickBooks is off. Nothing in this store reads from it or writes to it: the
 * pay states on the Financials sheet come from what a person marks by hand
 * (`marks`), from the old sheet, and from payments already stored.
 */

import type { FinancialRecord } from '@/domain/financials'
import { planFreshSheet } from '@/domain/lovableImport/freshSheet'
import {
  applyAcceptedInvoice,
  assignmentCostCents,
  bundleFromFinancialRecord,
  bundlesFromFinancialRecords,
  clientPay,
  decideOperatorInvoice,
  findKnownParty,
  funderNamesFromBundles,
  funderLabel,
  inboxItemsFromTripDocuments,
  markPoCollisions,
  mergeInbox,
  normalizePo,
  operatorPays,
  parsedFieldCount,
  resolveLedgerSettings,
  tripMarkId,
  DEFAULT_LEDGER_SETTINGS,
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
  type TripMark,
  type TripMarkKind,
} from '@/domain/ledger'
import {
  deleteTripMark,
  loadLedgerFromDb,
  saveAssignments,
  saveBundles,
  saveFunding,
  saveInboxItem,
  saveSettings,
  saveTripMark,
  writeAudit,
} from '@/lib/db/ledgerDb'
import { listFinancials, subscribeFinancials } from '@/lib/financialsStore'
import { readEmailedInvoice, readInvoiceFile } from '@/lib/ledgerInvoiceReader'
import { getSession } from '@/lib/staffStore'
import { createSignedUrl, OPERATOR_DOCS_BUCKET, sanitizeFileName } from '@/lib/storage'
import { isSupabaseConfigured, supabase } from '@/lib/supabase'
import { listTrips, subscribeTrips } from '@/lib/tripStore'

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
  /**
   * What people marked by hand: client invoiced, client paid, operator paid,
   * and a tax amount typed over the worked-out one. App-only records. Demo:
   * kept until the page reloads.
   */
  marks: TripMark[]
  /**
   * Marking by hand is switched on. False while signed out, and in the live
   * ledger until migration 0060 is applied — the sheet still shows every trip.
   */
  marks_ready: boolean
}

const SIGN_IN_NOTICE = 'Sign in to load the live trips. These are sample trips, read-only.'
const DEMO_NOTICE = 'Sample trips. Changes here last until the page reloads.'
const MARKS_OFF = 'Marking by hand is not switched on yet (migration 0060).'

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
  marks: [],
  marks_ready: false,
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
          : 'The live trips could not be loaded. These are sample trips, read-only.',
    error,
    busy: false,
    bundles,
    loose_events: [],
    inbox: mergedInbox(),
    settings: previewSettings(bundles, mode === 'demo' ? state.settings : DEFAULT_LEDGER_SETTINGS),
    marks: mode === 'demo' ? state.marks : [],
    marks_ready: mode === 'demo',
  })
  if (mode === 'demo') void autoProcessInbox()
}

async function loadLive(): Promise<void> {
  set({ mode: 'loading', busy: true, error: null, notice: 'Loading the live trips…' })
  try {
    const snap = await loadLedgerFromDb()
    storedInbox = snap.inbox
    set({
      mode: 'live',
      can_edit: true,
      saves: true,
      notice: snap.bundles.length
        ? null
        : 'No trips here yet. Bring in the old sheet under Import, or book a trip.',
      error: null,
      busy: false,
      bundles: markPoCollisions(snap.bundles),
      loose_events: snap.loose_events,
      inbox: mergedInbox(),
      settings: snap.settings,
      marks: snap.marks,
      marks_ready: snap.marks_ready,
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
 * nothing. Old "paid" ticks arrive as "paid, per the old sheet".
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
        ? 'Sign in to make changes.'
        : 'This is read-only right now.',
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
          ? 'Added. The fields could not be read from this file. Type them once below.'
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

// ---------------------------------------------------------------------------
// Hand marks: invoiced, paid, and a typed tax amount.
//
// App-only records. Nothing here is sent to QuickBooks or to a bank.

function isRealDay(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const ms = Date.parse(`${date}T00:00:00Z`)
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date
}

const NOTE_MAX = 500

function cleanNote(note: string | null | undefined): string | null {
  const text = String(note ?? '').replace(/\s+/g, ' ').trim()
  return text ? text.slice(0, NOTE_MAX) : null
}

/** The day a mark is for: the one given, else today. Refuses a day that is not real or not yet here. */
function markDay(on: IsoDate | null | undefined): { ok: true; day: IsoDate } | { ok: false; message: string } {
  const today = todayUtc()
  const day = on?.trim() || today
  if (!isRealDay(day)) return { ok: false, message: 'Pick the date it happened.' }
  if (day > today) return { ok: false, message: 'The date cannot be after today.' }
  return { ok: true, day }
}

function marksGate(): ActionResult | null {
  if (!state.can_edit) return readOnly()
  if (!state.marks_ready) return { ok: false, message: MARKS_OFF }
  return null
}

function marksExcept(id: string): TripMark[] {
  return state.marks.filter((m) => m.id !== id)
}

async function putMark(mark: TripMark, label: string): Promise<ActionResult> {
  const saved = await persist(label, () => saveTripMark(mark))
  if (!saved.ok) return saved
  set({ marks: [...marksExcept(mark.id), mark] })
  return { ok: true }
}

function newMark(
  kind: TripMarkKind,
  ledgerTripId: string,
  amount: Cents,
  day: IsoDate,
  note: string | null | undefined,
  assignmentId: string | null = null,
): TripMark {
  return {
    id: tripMarkId(kind, ledgerTripId, assignmentId),
    ledger_trip_id: ledgerTripId,
    assignment_id: assignmentId,
    kind,
    amount_cents: amount,
    marked_on: day,
    note: cleanNote(note),
    marked_by: actor(),
    marked_at: new Date().toISOString(),
  }
}

/** Mark the client's invoice as sent. */
export async function markClientInvoiced(input: {
  ledger_trip_id: string
  on?: IsoDate | null
  note?: string | null
}): Promise<ActionResult> {
  const gate = marksGate()
  if (gate) return gate
  const bundle = state.bundles.find((b) => b.trip.id === input.ledger_trip_id)
  if (!bundle) return { ok: false, message: 'That trip was not found.' }
  const price = bundle.invoice?.amount_cents ?? 0
  if (price <= 0) return { ok: false, message: 'There is no client price on this trip yet.' }
  const day = markDay(input.on)
  if (!day.ok) return day
  const saved = await putMark(
    newMark('client_invoiced', bundle.trip.id, price, day.day, input.note),
    'Could not save the mark',
  )
  return saved.ok ? { ok: true, message: 'Marked as invoiced.' } : saved
}

/** Mark the client as paid: what is still open on the trip, on the day given. */
export async function markClientPaid(input: {
  ledger_trip_id: string
  on?: IsoDate | null
  note?: string | null
}): Promise<ActionResult> {
  const gate = marksGate()
  if (gate) return gate
  const bundle = state.bundles.find((b) => b.trip.id === input.ledger_trip_id)
  if (!bundle) return { ok: false, message: 'That trip was not found.' }
  const id = tripMarkId('client_paid', bundle.trip.id)
  const before = clientPay(bundle, marksExcept(id))
  if (before.price_cents <= 0) {
    return { ok: false, message: 'There is no client price on this trip yet.' }
  }
  if (before.open_cents <= 0) return { ok: false, message: 'The client has already paid this trip.' }
  const day = markDay(input.on)
  if (!day.ok) return day
  const saved = await putMark(
    newMark('client_paid', bundle.trip.id, before.open_cents, day.day, input.note),
    'Could not save the mark',
  )
  return saved.ok ? { ok: true, message: 'Marked as paid by the client.' } : saved
}

/** Mark one operator as paid: what is still open on their bill, on the day given. */
export async function markOperatorPaid(input: {
  ledger_trip_id: string
  assignment_id: string
  on?: IsoDate | null
  note?: string | null
}): Promise<ActionResult> {
  const gate = marksGate()
  if (gate) return gate
  const bundle = state.bundles.find((b) => b.trip.id === input.ledger_trip_id)
  const assignment = bundle?.assignments.find((a) => a.id === input.assignment_id)
  if (!bundle || !assignment) return { ok: false, message: 'That operator was not found on the trip.' }
  const id = tripMarkId('operator_paid', bundle.trip.id, assignment.id)
  const before = operatorPays(bundle, marksExcept(id)).find((o) => o.assignment_id === assignment.id)
  if (!before) return { ok: false, message: 'That operator was not found on the trip.' }
  if (before.state === 'paid') {
    return { ok: false, message: `${assignment.operator_name || 'This operator'} is already paid.` }
  }
  const day = markDay(input.on)
  if (!day.ok) return day
  const saved = await putMark(
    newMark('operator_paid', bundle.trip.id, before.open_cents, day.day, input.note, assignment.id),
    'Could not save the mark',
  )
  return saved.ok
    ? { ok: true, message: `${assignment.operator_name || 'Operator'} marked as paid.` }
    : saved
}

/**
 * Type the tax for a trip over the worked-out amount, or pass null to go back
 * to the worked-out one.
 */
export async function setTypedTax(ledgerTripId: string, cents: Cents | null): Promise<ActionResult> {
  const gate = marksGate()
  if (gate) return gate
  const bundle = state.bundles.find((b) => b.trip.id === ledgerTripId)
  if (!bundle) return { ok: false, message: 'That trip was not found.' }
  const id = tripMarkId('tax_typed', bundle.trip.id)
  if (cents == null) return clearTripMark(id)
  if (!Number.isFinite(cents) || cents < 0) {
    return { ok: false, message: 'Type the tax as an amount, like 412.50.' }
  }
  const saved = await putMark(
    newMark('tax_typed', bundle.trip.id, Math.round(cents), todayUtc(), null),
    'Could not save the tax',
  )
  return saved.ok ? { ok: true, message: 'Tax saved as typed.' } : saved
}

/** Take a hand mark back. The trip goes back to what it was before the mark. */
export async function clearTripMark(markId: string): Promise<ActionResult> {
  const gate = marksGate()
  if (gate) return gate
  if (!state.marks.some((m) => m.id === markId)) return { ok: true }
  const saved = await persist('Could not take the mark back', () => deleteTripMark(markId))
  if (!saved.ok) return saved
  set({ marks: marksExcept(markId) })
  return { ok: true, message: 'Taken back.' }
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
 * figures only — an accepted invoice, a funding choice and payments already
 * stored are never overwritten, and nothing is ever removed.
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
      // A booked trip starts with no payments: a person marks them on the sheet.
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
    marks: [],
    marks_ready: false,
  }
}
