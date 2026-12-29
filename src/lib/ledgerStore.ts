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
 *
 * A trip can be changed, deleted and brought back by hand. What a person
 * changed stays changed: see `mergeBookedTrip` and `syncBookedTrips`.
 */

import type { FinancialRecord } from '@/domain/financials'
import { planFreshSheet, type FreshSheetPlan } from '@/domain/lovableImport/freshSheet'
import { billBaseName, OPERATOR_BILLS_BUCKET, type SheetBill } from '@/domain/lovableImport/sheetBills'
import {
  applyAcceptedInvoice,
  applyTripEdit,
  assignmentCostCents,
  bundleFromFinancialRecord,
  bundlesFromFinancialRecords,
  clientPay,
  decideOperatorInvoice,
  findKnownParty,
  funderNamesFromBundles,
  funderLabel,
  inboxItemsFromTripDocuments,
  isAddedByHand,
  isHeld,
  lockForDate,
  lockForTrip,
  markPoCollisions,
  mergeInbox,
  newTripBundle,
  normalizePo,
  operatorPays,
  parsedFieldCount,
  rebaseEdit,
  resolveLedgerSettings,
  stampChanges,
  stampDeleted,
  tripChanges,
  tripEditOf,
  tripEditProblem,
  tripMarkId,
  DEFAULT_LEDGER_SETTINGS,
  TRIP_MARK_KINDS,
  type AuditRow,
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
  type TripChange,
  type TripEdit,
  type TripLock,
  type TripMark,
  type TripMarkKind,
} from '@/domain/ledger'
import {
  assignmentToHandRow,
  attachBillFile,
  deleteTripMark,
  fundingToRow,
  invoiceToHandRow,
  LEDGER_TABLES,
  loadBundles,
  loadLedgerFromDb,
  loadTripAudit,
  saveAssignments,
  saveBundles,
  saveFunding,
  saveHandEdit,
  saveInboxItem,
  saveSettings,
  saveTripMark,
  saveTripStamp,
  tripMarkToRow,
  tripToHandRow,
  writeAudit,
} from '@/lib/db/ledgerDb'
import { insertSheetFinancials } from '@/lib/db/persistFinancial'
import { addSheetFinancials, listFinancials, subscribeFinancials } from '@/lib/financialsStore'
import { readEmailedInvoice, readInvoiceFile } from '@/lib/ledgerInvoiceReader'
import { payloadOfLedgerTrip } from '@/lib/ledgerWeights'
import type { SheetFile } from '@/lib/sheetFile'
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
  /** Trips a person deleted. Kept, and one tap brings them back. */
  deleted: LedgerBundle[]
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
  /** Editing, adding and deleting trips is switched on (migration 0064 in the live ledger). */
  edits_ready: boolean
  /** Trips in a closed period a person unlocked, by trip id. Until they leave the page. */
  unlocked: ReadonlySet<string>
}

const SIGN_IN_NOTICE = 'Sign in to load the live trips. These are sample trips, read-only.'
const DEMO_NOTICE = 'Sample trips. Changes here last until the page reloads.'
const MARKS_OFF = 'Marking by hand is not switched on yet (migration 0060).'
const EDITS_OFF = 'Changing trips is not switched on yet (database update 0064).'

let state: LedgerState = {
  mode: 'loading',
  can_edit: false,
  saves: false,
  notice: null,
  error: null,
  busy: false,
  bundles: [],
  deleted: [],
  loose_events: [],
  inbox: [],
  settings: DEFAULT_LEDGER_SETTINGS,
  marks: [],
  marks_ready: false,
  edits_ready: false,
  unlocked: new Set(),
}

const listeners = new Set<() => void>()
/** Inbox rows this session knows about (database rows in live mode). */
let storedInbox: InboxItem[] = []
/** Preview trips edited this session, by trip id. */
const previewEdits = new Map<string, LedgerBundle>()
/** Changes made in demo mode, kept the way the database keeps them. */
let previewAudit: AuditRow[] = []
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
  if (/ledger_trips_po_key_uniq/.test(msg)) {
    return 'Another trip already has that PO. Reload the page and try again.'
  }
  if (/Failed to fetch|NetworkError|network/i.test(msg)) {
    return 'Could not reach the database. Check the connection and try again.'
  }
  return msg
}

// ---------------------------------------------------------------------------
// Building the view

/** Trips on the sheet and trips a person deleted, apart. */
function splitDeleted(bundles: LedgerBundle[]): Pick<LedgerState, 'bundles' | 'deleted'> {
  return {
    bundles: markPoCollisions(bundles.filter((b) => !b.trip.deleted_at)),
    deleted: bundles.filter((b) => b.trip.deleted_at),
  }
}

function previewBundles(): Pick<LedgerState, 'bundles' | 'deleted'> {
  const built = bundlesFromFinancialRecords(listFinancials())
  if (!previewEdits.size) return { bundles: built, deleted: [] }
  const known = new Set(built.map((b) => b.trip.id))
  return splitDeleted([
    ...built.map((b) => {
      const edited = previewEdits.get(b.trip.id)
      return edited ? mergeBookedTrip(edited, b) : b
    }),
    // Trips added by hand have no record behind them.
    ...[...previewEdits.values()].filter((b) => !known.has(b.trip.id)),
  ])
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
    previewAudit = []
    storedInbox = []
  }
  const { bundles, deleted } = previewBundles()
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
    deleted,
    loose_events: [],
    inbox: mergedInbox(),
    settings: previewSettings(bundles, mode === 'demo' ? state.settings : DEFAULT_LEDGER_SETTINGS),
    marks: mode === 'demo' ? state.marks : [],
    marks_ready: mode === 'demo',
    edits_ready: mode === 'demo',
    unlocked: new Set(),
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
      notice: snap.bundles.some((b) => !b.trip.deleted_at)
        ? null
        : 'No trips here yet. Bring in the Lovable file under Import, or book a trip.',
      error: null,
      busy: false,
      ...splitDeleted(snap.bundles),
      loose_events: snap.loose_events,
      inbox: mergedInbox(),
      settings: snap.settings,
      marks: snap.marks,
      marks_ready: snap.marks_ready,
      edits_ready: snap.edits_ready,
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

/** A sheet file read and compared with what is here. Nothing is saved yet. */
export type SheetImport = FreshSheetPlan & {
  /** Bills to store whose file is in the chosen zip. */
  bills: SheetBill[]
  /** Bills the sheet names that the chosen file does not hold. */
  bills_missing: number
  open: SheetFile['open']
}

/**
 * Read a fresh copy of the sheet the signed-in person chose (the zip Lovable's
 * Financials page exports, or its csv) and work out what it would add.
 */
export function planSheetImport(file: SheetFile): SheetImport | null {
  if (state.mode !== 'live') {
    set({ error: 'Sign in with a code first.' })
    return null
  }
  const plan = planFreshSheet(file.text, {
    bundles: everyTrip(),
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
    return null
  }
  set({ error: null })
  const bills = plan.bills.filter((b) => file.files.has(billBaseName(b.file)))
  return { ...plan, bills, bills_missing: plan.bills.length - bills.length, open: file.open }
}

const BILLS_AT_ONCE = 4
/** This many bills refused in a row means it is not the file: stop asking. */
const BILLS_GIVE_UP = 5

/** Store the bills and put each on its operator. Returns how many did not make it. */
async function saveSheetBills(plan: SheetImport): Promise<number> {
  const queue = [...plan.bills]
  let done = 0
  let failed = 0
  let inARow = 0
  const worker = async () => {
    while (queue.length && inARow < BILLS_GIVE_UP) {
      const bill = queue.shift()!
      try {
        const body = await plan.open(billBaseName(bill.file))
        if (!body) throw new Error('The file could not be read.')
        await attachBillFile({ ...bill, bucket: OPERATOR_BILLS_BUCKET, body })
        done += 1
        inARow = 0
      } catch (e) {
        failed += 1
        inARow += 1
        console.warn('[ledger] a bill did not save', explain(e))
      }
      set({ notice: `Trips are in. Saving the operator bills: ${done} of ${plan.bills.length}…` })
    }
  }
  await Promise.all(Array.from({ length: BILLS_AT_ONCE }, worker))
  return failed + queue.length
}

/**
 * Save what `planSheetImport` found. Only trips the ledger does not hold yet
 * are added and only operators without a bill get one, so choosing the same
 * file twice adds nothing. A trip changed by hand is still known by how it
 * first came in, and a deleted one stays deleted.
 */
export async function runSheetImport(plan: SheetImport): Promise<{
  ok: boolean
  added: number
  already: number
  bills: number
  error?: string
}> {
  const none = { ok: false, added: 0, already: 0, bills: 0 }
  if (state.mode !== 'live') return { ...none, error: 'Sign in with a code first.' }
  set({ busy: true, error: null, notice: `Bringing in ${plan.add.length} trips…` })
  try {
    await saveBundles(plan.add)
    if (!state.settings.funder_names.length) {
      const next = previewSettings(plan.add, state.settings)
      if (next !== state.settings) await saveSettings(next, actor())
    }
    // The old sheet is what the next PO number is worked out from. The trips are
    // in either way, so a refusal here is said, not thrown.
    let oldSheet = ''
    try {
      await insertSheetFinancials(plan.records)
      addSheetFinancials(plan.records)
    } catch (e) {
      oldSheet = ` The next PO numbers may be behind (${explain(e)}): choose the file again to finish.`
    }
    const billsLeft = await saveSheetBills(plan)
    const bills = plan.bills.length - billsLeft
    const left = plan.po_taken ? ` ${plan.po_taken} left out: their PO is already on another trip.` : ''
    const billsNote =
      (bills ? ` ${bills} operator ${bills === 1 ? 'bill' : 'bills'} attached.` : '') +
      (billsLeft ? ` ${billsLeft} did not save: choose the same file again to finish them.` : '')
    const said = `${plan.add.length} trips added from the sheet. ${plan.already} were already here and were left as they are.${left}${billsNote}${oldSheet}`
    await writeAudit({ action: 'import_sheet_file', dry_run: false, actor: actor(), note: said })
    await loadLive()
    set({ notice: said })
    return { ok: !billsLeft && !oldSheet, added: plan.add.length, already: plan.already, bills }
  } catch (e) {
    const msg = explain(e)
    set({ busy: false, error: msg, notice: null })
    return { ...none, error: msg }
  }
}

/** Load again from the database (or rebuild the in-memory view). */
export async function refreshLedger(): Promise<void> {
  ensureLedgerStarted()
  if (state.mode === 'live' || state.mode === 'error') {
    if (isSupabaseConfigured && supabase) await loadLive()
    return
  }
  if (isPreview()) set({ ...previewBundles(), inbox: mergedInbox() })
}

let financialsTimer: ReturnType<typeof setTimeout> | null = null

function onFinancialsChanged(): void {
  if (financialsTimer) clearTimeout(financialsTimer)
  financialsTimer = setTimeout(() => {
    financialsTimer = null
    if (isPreview()) set(previewBundles())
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

/** Every trip the ledger holds, deleted ones included. */
function everyTrip(): LedgerBundle[] {
  return [...state.bundles, ...state.deleted]
}

/** Put trips on the sheet in place of what was there under the same ids. */
function putBundles(next: LedgerBundle[]): void {
  if (!state.saves) for (const b of next) previewEdits.set(b.trip.id, b)
  const byId = new Map(next.map((b) => [b.trip.id, b]))
  const rest = everyTrip().map((b) => {
    const put = byId.get(b.trip.id)
    byId.delete(b.trip.id)
    return put ?? b
  })
  set(splitDeleted([...rest, ...byId.values()]))
}

function replaceBundle(next: LedgerBundle): void {
  putBundles([next])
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

/** The lock on a trip in a closed period, or null when it is open or a person unlocked it. */
export function tripLock(bundle: LedgerBundle): TripLock | null {
  if (state.unlocked.has(bundle.trip.id)) return null
  return lockForTrip(bundle.trip, state.settings)
}

function lockGate(bundle: LedgerBundle): ActionResult | null {
  const lock = tripLock(bundle)
  return lock ? { ok: false, message: `This trip is locked. ${lock.reason} Unlock it first.` } : null
}

/**
 * A payment that lands after the closed period is new business: it can be
 * marked on a locked trip. One dated inside the period needs the unlock.
 */
function markGate(bundle: LedgerBundle, on: IsoDate): ActionResult | null {
  const lock = tripLock(bundle)
  if (!lock || on > lock.through) return null
  return { ok: false, message: `That date is in a closed period. ${lock.reason} Unlock the trip first.` }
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
  const locked = lockGate(bundle)
  if (locked) return locked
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
  // Accepted by a person, it is theirs: a booking or an import leaves it alone.
  if (state.edits_ready && by !== 'auto') updated = stampChanges(assignment, updated, { ...handStamp(), by })
  const next = {
    ...bundle,
    assignments: bundle.assignments.map((a) => (a.id === updated.id ? updated : a)),
  }
  const saved = await persist('Could not save the invoice', async () => {
    if (state.edits_ready) await saveHandEdit(bundle, next)
    else await saveAssignments([updated])
    await saveInboxItem(resolved)
  })
  if (!saved.ok) return saved
  logPreview(bundle, next)
  replaceBundle(next)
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

/** An invoice never files itself onto a locked trip, or over a cost a person typed. */
function needsPerson(target: { ledger_trip_id: string; assignment_id: string }): boolean {
  const bundle = state.bundles.find((b) => b.trip.id === target.ledger_trip_id)
  const operator = bundle?.assignments.find((a) => a.id === target.assignment_id)
  return (
    !bundle ||
    lockForTrip(bundle.trip, state.settings) != null ||
    isHeld(operator, 'quoted_cost_cents') ||
    isHeld(operator, 'final_cost_cents')
  )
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
    if (decision.outcome !== 'auto_accept' || needsPerson(decision.target)) continue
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
  const locked = lockGate(bundle)
  if (locked) return locked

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
  const next = { ...bundle, fundings: [...bundle.fundings.filter((f) => f.id !== funding.id), funding] }
  logPreview(bundle, next)
  replaceBundle(next)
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
  const old = state.marks.find((m) => m.id === mark.id)
  logPreviewRow(LEDGER_TABLES.marks, mark.id, old ? tripMarkToRow(old) : null, tripMarkToRow(mark))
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
  const locked = markGate(bundle, day.day)
  if (locked) return locked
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
  const locked = markGate(bundle, day.day)
  if (locked) return locked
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
  const locked = markGate(bundle, day.day)
  if (locked) return locked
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
  const locked = lockGate(bundle)
  if (locked) return locked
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
  const mark = state.marks.find((m) => m.id === markId)
  if (!mark) return { ok: true }
  const bundle = state.bundles.find((b) => b.trip.id === mark.ledger_trip_id)
  const locked = bundle && markGate(bundle, mark.marked_on)
  if (locked) return locked
  const saved = await persist('Could not take the mark back', () => deleteTripMark(markId))
  if (!saved.ok) return saved
  logPreviewRow(LEDGER_TABLES.marks, mark.id, tripMarkToRow(mark), null)
  set({ marks: marksExcept(markId) })
  return { ok: true, message: 'Taken back.' }
}

// ---------------------------------------------------------------------------
// Changing trips by hand: edit, add, delete, bring back, unlock.
//
// App-only, like the hand marks. The database logs every one of these writes
// itself (`ledger_audit()`); that log is what "Changes" on a trip shows.

let lastStamp = 0

/** Who and when for a change made by hand. Every stamp is later than the last: that is how a hand change is known. */
function handStamp(): { by: string; at: string } {
  lastStamp = Math.max(Date.now(), lastStamp + 1)
  return { by: actor(), at: new Date(lastStamp).toISOString() }
}

function editsGate(): ActionResult | null {
  if (!state.can_edit) return readOnly()
  if (!state.edits_ready) return { ok: false, message: EDITS_OFF }
  return null
}

/** Demo mode has no database to keep the log, so it is kept here in the same shape. */
function logPreviewRow(
  table: string,
  row_id: string,
  before: AuditRow['before'],
  after: AuditRow['after'],
  extra: Partial<AuditRow> = {},
): void {
  if (state.saves) return
  previewAudit.push({
    id: previewAudit.length + 1,
    at: new Date().toISOString(),
    actor: actor(),
    action: !before ? 'insert' : !after ? 'delete' : 'update',
    table_name: table,
    row_id,
    before,
    after,
    note: null,
    ...extra,
  })
}

function logPreview(before: LedgerBundle | null, after: LedgerBundle): void {
  if (state.saves) return
  const T = LEDGER_TABLES
  if (before?.trip !== after.trip) {
    logPreviewRow(T.trips, after.trip.id, before ? tripToHandRow(before.trip) : null, tripToHandRow(after.trip))
  }
  const had = [...(before?.assignments ?? []), ...(before?.removed ?? [])]
  for (const a of [...after.assignments, ...(after.removed ?? [])]) {
    const old = had.find((x) => x.id === a.id)
    if (old !== a) logPreviewRow(T.assignments, a.id, old ? assignmentToHandRow(old) : null, assignmentToHandRow(a))
  }
  if (after.invoice && after.invoice !== before?.invoice) {
    const old = before?.invoice
    logPreviewRow(T.invoices, after.invoice.id, old ? invoiceToHandRow(old) : null, invoiceToHandRow(after.invoice))
  }
  for (const f of after.fundings) {
    const old = before?.fundings.find((x) => x.id === f.id)
    if (old !== f) logPreviewRow(T.funding, f.id, old ? fundingToRow(old) : null, fundingToRow(f))
  }
}

export type EditResult = ActionResult & { ledger_trip_id?: string }

/**
 * Save a person's edit, or a trip added by hand (`ledger_trip_id` null).
 * Moving a trip into a closed period, or adding one there, needs a reason.
 */
export async function saveTripEdit(input: {
  ledger_trip_id: string | null
  edit: TripEdit
  /** The boxes as they were when they were opened: only what differs is a change. */
  opened?: TripEdit
  reason?: string | null
}): Promise<EditResult> {
  const gate = editsGate()
  if (gate) return gate
  const before = input.ledger_trip_id
    ? (state.bundles.find((b) => b.trip.id === input.ledger_trip_id) ?? null)
    : null
  if (input.ledger_trip_id && !before) return { ok: false, message: 'That trip was not found.' }
  const locked = before && lockGate(before)
  if (locked) return locked
  const base = before ?? newTripBundle(`manual:${crypto.randomUUID()}`)
  const id = base.trip.id
  const payload = payloadOfLedgerTrip(base.trip)
  const edit = input.opened ? rebaseEdit(input.opened, input.edit, tripEditOf(base, payload)) : input.edit
  const problem = tripEditProblem(base, edit, state.marks.filter((m) => m.ledger_trip_id === id))
  if (problem) return { ok: false, message: problem }

  const reason = cleanNote(input.reason)
  const into = state.unlocked.has(id) ? null : lockForDate(edit.flight_date, state.settings)
  if (into && !reason) return { ok: false, message: `That date is in a closed period. ${into.reason} Say why.` }

  const edited = applyTripEdit(base, edit, {
    ...handStamp(),
    settings: state.settings,
    payload,
  })
  if (edited === before) return { ok: true, ledger_trip_id: id }
  // A PO another trip already has is flagged, not refused.
  const next =
    markPoCollisions([...state.bundles.filter((b) => b.trip.id !== id), edited]).find((b) => b.trip.id === id) ??
    edited
  const saved = await persist('Could not save the trip', async () => {
    if (into) await noteUnlock(id, reason!)
    await saveHandEdit(before, next)
  })
  if (!saved.ok) {
    if (before) void rereadTrip(id)
    return saved
  }
  if (into && !state.saves) await noteUnlock(id, reason!)
  logPreview(before, next)
  replaceBundle(next)
  return { ok: true, message: before ? 'Saved.' : 'Trip added.', ledger_trip_id: id }
}

/** After a save that stopped part way: show the trip as the database has it. */
async function rereadTrip(id: string): Promise<void> {
  try {
    const [found] = await loadBundles({ trip_ids: [id], legacy_record_ids: [] })
    if (found) replaceBundle(found)
  } catch {
    // The save already said what went wrong.
  }
}

/** Delete trips: a stamp on each, never a real delete. Locked ones are left alone. */
export async function deleteTrips(ids: string[]): Promise<ActionResult> {
  const gate = editsGate()
  if (gate) return gate
  const picked = state.bundles.filter((b) => ids.includes(b.trip.id))
  const open = picked.filter((b) => !tripLock(b))
  if (!picked.length) return { ok: false, message: 'That trip was not found.' }
  if (!open.length) return lockGate(picked[0]!)!
  const ctx = handStamp()
  const next = open.map((b) => stampDeleted(b, true, ctx))
  const saved = await persist('Could not delete', () =>
    saveTripStamp(
      open.map((b) => b.trip.id),
      {
        deleted_at: ctx.at,
        deleted_by: ctx.by,
        po_collision: true,
        hand_changed_at: ctx.at,
        hand_changed_by: ctx.by,
      },
    ),
  )
  if (!saved.ok) return saved
  open.forEach((b, i) => logPreview(b, next[i]!))
  putBundles(next)
  const kept = picked.length - open.length
  return {
    ok: true,
    message:
      `${open.length} ${open.length === 1 ? 'trip' : 'trips'} deleted.` +
      (kept ? ` ${kept} locked and left alone.` : ''),
  }
}

/** Bring a deleted trip back, just as it was. */
export async function restoreTrip(id: string): Promise<ActionResult> {
  const gate = editsGate()
  if (gate) return gate
  const before = state.deleted.find((b) => b.trip.id === id)
  if (!before) return { ok: false, message: 'That trip was not found.' }
  const ctx = handStamp()
  const back = stampDeleted(before, false, ctx)
  const next = markPoCollisions([...state.bundles, back]).find((b) => b.trip.id === id) ?? back
  const saved = await persist('Could not bring it back', () =>
    saveTripStamp([id], {
      deleted_at: null,
      deleted_by: null,
      po_collision: next.trip.po_collision,
      hand_changed_at: ctx.at,
      hand_changed_by: ctx.by,
    }),
  )
  if (!saved.ok) return saved
  logPreview(before, next)
  putBundles([next])
  return { ok: true, message: 'Brought back.' }
}

function noteUnlock(id: string, reason: string): Promise<void> {
  const entry = { action: 'unlock', actor: actor(), note: reason }
  if (!state.saves) {
    logPreviewRow(LEDGER_TABLES.trips, id, null, null, entry)
    return Promise.resolve()
  }
  return writeAudit({ ...entry, dry_run: false, table_name: LEDGER_TABLES.trips, row_id: id })
}

/** Unlock one trip in a closed period, on purpose. The reason goes into its Changes first. */
export async function unlockTrip(id: string, reason: string): Promise<ActionResult> {
  if (!state.can_edit) return readOnly()
  const bundle = state.bundles.find((b) => b.trip.id === id)
  if (!bundle) return { ok: false, message: 'That trip was not found.' }
  const why = cleanNote(reason)
  if (!why) return { ok: false, message: 'Say why, in a few words.' }
  if (!tripLock(bundle)) return { ok: true }
  const saved = await persist('Could not unlock', () => noteUnlock(id, why))
  if (!saved.ok) return saved
  if (!state.saves) await noteUnlock(id, why)
  set({ unlocked: new Set([...state.unlocked, id]) })
  return { ok: true }
}

/** Lock every unlocked trip again. Leaving the page does this on its own. */
export function relockTrips(): void {
  if (state.unlocked.size) set({ unlocked: new Set() })
}

/** Everything that changed on a trip: who, when, the old value and the new one. */
export async function loadTripChanges(
  id: string,
): Promise<{ ok: true; changes: TripChange[] } | { ok: false; message: string }> {
  const bundle = everyTrip().find((b) => b.trip.id === id)
  if (!bundle) return { ok: false, message: 'That trip was not found.' }
  const operators = [...bundle.assignments, ...(bundle.removed ?? [])].map((a) => a.id)
  const rows = new Set([
    id,
    ...operators,
    ...(bundle.invoice ? [bundle.invoice.id] : []),
    ...bundle.fundings.map((f) => f.id),
    // A mark that was taken back has no row any more, but its id is known.
    ...TRIP_MARK_KINDS.map((kind) => tripMarkId(kind, id)),
    ...operators.map((a) => tripMarkId('operator_paid', id, a)),
  ])
  if (!state.saves) {
    return { ok: true, changes: tripChanges(previewAudit.filter((r) => r.row_id && rows.has(r.row_id))) }
  }
  try {
    return { ok: true, changes: tripChanges(await loadTripAudit([...rows])) }
  } catch (e) {
    return { ok: false, message: explain(e) }
  }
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
 * figures only: an accepted invoice, a funding choice, payments already
 * stored and anything a person changed by hand (`hand_fields`) are never
 * overwritten, an operator a person took off does not come back, and nothing
 * is ever removed.
 */
export function mergeBookedTrip(existing: LedgerBundle, fresh: LedgerBundle): LedgerBundle {
  const { trip, invoice } = existing
  const mine = [...existing.assignments, ...(existing.removed ?? [])]
  // The same operator is the same row, else the booking's nth operator: a line's id can change
  // when the booking is saved. An operator a person added is never one of the booking's.
  const byId = new Map(mine.map((a) => [a.id, a]))
  const spoken = new Set(fresh.assignments.map((a) => a.id))
  const booked = mine.filter((a) => !isAddedByHand(a)).sort((a, b) => a.slot - b.slot)
  const slots = new Set(mine.map((a) => a.slot))
  const updated = new Map<string, OperatorAssignment>()
  const added: OperatorAssignment[] = []
  for (const [i, a] of [...fresh.assignments].sort((x, y) => x.slot - y.slot).entries()) {
    const nth = booked[i]
    const old = byId.get(a.id) ?? (nth && !spoken.has(nth.id) ? nth : undefined)
    if (old) {
      if (old.removed_at) continue
      const keep = <K extends keyof OperatorAssignment>(field: K, value: OperatorAssignment[K]) =>
        isHeld(old, field) ? old[field] : value
      updated.set(old.id, {
        ...old,
        kind: a.kind,
        operator_name: keep('operator_name', a.operator_name || old.operator_name),
        tail: keep('tail', a.tail ?? old.tail),
        aircraft_type: keep('aircraft_type', a.aircraft_type ?? old.aircraft_type),
        quoted_cost_cents: keep('quoted_cost_cents', a.quoted_cost_cents),
      })
      continue
    }
    let slot = a.slot
    while (slots.has(slot)) slot += 1
    slots.add(slot)
    added.push({ ...a, slot, ledger_trip_id: trip.id })
  }
  const keepTrip = <K extends keyof LedgerBundle['trip']>(field: K, value: LedgerBundle['trip'][K]) =>
    isHeld(trip, field) ? trip[field] : value
  return {
    ...existing,
    trip: {
      ...trip,
      ...(isHeld(trip, 'po_written')
        ? {}
        : { po_key: fresh.trip.po_key, po_written: fresh.trip.po_written, po_flags: fresh.trip.po_flags }),
      client_name: keepTrip('client_name', fresh.trip.client_name || trip.client_name),
      route: keepTrip('route', fresh.trip.route ?? trip.route),
      flight_date: keepTrip('flight_date', fresh.trip.flight_date ?? trip.flight_date),
      pay_terms: keepTrip('pay_terms', fresh.trip.pay_terms ?? trip.pay_terms),
      due_date: keepTrip('due_date', fresh.trip.due_date ?? trip.due_date),
    },
    assignments: [...existing.assignments.map((a) => updated.get(a.id) ?? a), ...added].sort(
      (a, b) => a.slot - b.slot,
    ),
    invoice: fresh.invoice
      ? {
          ...(invoice ?? fresh.invoice),
          ledger_trip_id: trip.id,
          amount_cents: isHeld(invoice, 'amount_cents') ? invoice!.amount_cents : fresh.invoice.amount_cents,
          qb_invoice_id: fresh.invoice.qb_invoice_id ?? invoice?.qb_invoice_id ?? null,
          doc_number: fresh.invoice.doc_number ?? invoice?.doc_number ?? null,
          issued_on: invoice?.issued_on ?? fresh.invoice.issued_on,
          due_date: isHeld(invoice, 'due_date')
            ? invoice!.due_date
            : (fresh.invoice.due_date ?? invoice?.due_date ?? null),
        }
      : invoice,
    referral: fresh.referral
      ? { ...fresh.referral, id: existing.referral?.id ?? fresh.referral.id, ledger_trip_id: trip.id }
      : existing.referral,
  }
}

/** The ledger trip a booking belongs to, whether it is on the sheet or deleted. */
function findBooked(bundles: LedgerBundle[], fresh: LedgerBundle): LedgerBundle | undefined {
  return bundles.find(
    (b) =>
      b.trip.legacy_record_id === fresh.trip.legacy_record_id ||
      (fresh.trip.trip_id != null && b.trip.trip_id === fresh.trip.trip_id),
  )
}

/**
 * What a booking would change on the sheet: the new trip, the changed one, or
 * null for nothing. A deleted trip stays deleted and a trip in a closed period
 * stays as it is, unlocked or not: only a person changes that one.
 */
function bookingChange(existing: LedgerBundle | undefined, fresh: LedgerBundle): LedgerBundle | null {
  if (!existing) return fresh
  if (existing.trip.deleted_at || lockForTrip(existing.trip, state.settings)) return null
  const next = mergeBookedTrip(existing, fresh)
  return bookedSignature(next) === bookedSignature(existing) ? null : next
}

/** What the trip page says now, for a booked trip whose ledger copy was changed or locked. */
export function bookingFor(bundle: LedgerBundle): LedgerBundle | null {
  const record = bundle.trip.trip_id
    ? (listFinancials() as FinancialRecord[]).find((r) => r.id === bundle.trip.legacy_record_id)
    : null
  return record ? bundleFromFinancialRecord(record) : null
}

let syncingBooked = false

async function syncBookedTrips(): Promise<void> {
  if (state.mode !== 'live' || syncingBooked) return
  syncingBooked = true
  try {
    const pending: Array<{ fresh: LedgerBundle; record_id: string; signature: string }> = []
    for (const record of listFinancials() as FinancialRecord[]) {
      if (!record.id.startsWith('trip-')) continue
      // A booked trip starts with no payments: a person marks them on the sheet.
      const fresh: LedgerBundle = { ...bundleFromFinancialRecord(record), events: [] }
      const signature = bookedSignature(fresh)
      if (bookedSignatures.get(record.id) === signature) continue
      if (bookingChange(findBooked(everyTrip(), fresh), fresh)) {
        pending.push({ fresh, record_id: record.id, signature })
      } else {
        bookedSignatures.set(record.id, signature)
      }
    }
    if (!pending.length) return

    // Another desk may have changed these since this page loaded: start from
    // the rows as they stand now, never from the copy in memory.
    const stored = await loadBundles({
      trip_ids: pending.flatMap(({ fresh }) => [findBooked(everyTrip(), fresh)?.trip.id ?? fresh.trip.id]),
      legacy_record_ids: pending.map((p) => p.record_id),
    })
    const known = new Map(everyTrip().map((b) => [b.trip.id, b]))
    for (const b of stored) known.set(b.trip.id, b)
    const changed: string[] = []
    for (const { fresh } of pending) {
      const next = bookingChange(findBooked([...known.values()], fresh), fresh)
      if (!next) continue
      known.set(next.trip.id, next)
      changed.push(next.trip.id)
    }
    // A PO already used by another trip is flagged, not refused.
    const after = splitDeleted([...known.values()])
    const isStored = new Set(stored.map((b) => b.trip.id))
    await saveBundles(
      after.bundles
        .filter((b) => changed.includes(b.trip.id))
        // On a trip already stored, a booking says nothing about who fronted the money or what was paid.
        .map((b) => (isStored.has(b.trip.id) ? { ...b, fundings: [], events: [] } : b)),
    )
    for (const p of pending) bookedSignatures.set(p.record_id, p.signature)
    set({ ...after, notice: null })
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
  previewAudit = []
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
    deleted: [],
    loose_events: [],
    inbox: [],
    settings: DEFAULT_LEDGER_SETTINGS,
    marks: [],
    marks_ready: false,
    edits_ready: false,
    unlocked: new Set(),
  }
}
