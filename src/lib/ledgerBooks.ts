/**
 * Read-only view of the books for the ledger's check against QuickBooks.
 *
 * Real mode asks the `quickbooks-api` edge function for a snapshot (it only
 * reads). Mock mode builds a made-up snapshot from the ledger itself, with a
 * few deliberate disagreements, so the check screen can be tried without
 * QuickBooks. A sample snapshot is always marked `source: 'sample'`.
 *
 * Nothing here writes to QuickBooks.
 */

import { isRealQbEnabled } from '@/adapters/accounting'
import {
  addDays,
  assignmentCostCents,
  funderOpenBalance,
  ledgerTotals,
  normalizePo,
  operatorDocNumber,
  operatorPaidByAssignment,
  tripMoney,
  type BooksBill,
  type BooksClearedState,
  type BooksInvoice,
  type BooksOwnerDraw,
  type BooksPayment,
  type BooksSnapshot,
  type IsoDate,
  type LedgerBundle,
  type LedgerSettings,
  type PlannedPosting,
} from '@/domain/ledger'
import { isSupabaseConfigured, supabase } from '@/lib/supabase'

export type BooksRange = { from: IsoDate; to: IsoDate }

/**
 * The period a check covers by default: everything after the books were
 * locked, or this calendar year when no lock date is set.
 */
export function defaultCheckRange(
  settings: Pick<LedgerSettings, 'books_locked_through'>,
  today: IsoDate,
): BooksRange {
  const from = settings.books_locked_through
    ? addDays(settings.books_locked_through, 1)
    : `${today.slice(0, 4)}-01-01`
  return { from: from > today ? today : from, to: today }
}

/** True when the check talks to the real QuickBooks company. */
export function booksAreLive(): boolean {
  return isRealQbEnabled() && isSupabaseConfigured && Boolean(supabase)
}

// ---------------------------------------------------------------------------
// Real: quickbooks-api `ledger_snapshot`

type Loose = Record<string, unknown>

function obj(v: unknown): Loose {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Loose) : {}
}

function list(v: unknown): Loose[] {
  return Array.isArray(v) ? v.map(obj) : []
}

function text(v: unknown): string | null {
  if (v == null) return null
  const s = String(v).trim()
  return s || null
}

function cents(v: unknown): number | null {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n) : null
}

function date(v: unknown): IsoDate | null {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v ?? ''))
  return m ? m[1]! : null
}

const CLEARED: BooksClearedState[] = ['cleared', 'reconciled', 'uncleared', 'unknown']
const PAYMENT_TYPES: BooksPayment['type'][] = ['Payment', 'BillPayment', 'Deposit', 'Purchase']

/** Read a snapshot sent by the edge function, trusting nothing about its shape. */
export function booksSnapshotFromJson(raw: unknown, range: BooksRange, today: IsoDate): BooksSnapshot {
  const r = obj(raw)
  const invoices: BooksInvoice[] = list(r.invoices).map((i) => ({
    id: String(i.id ?? ''),
    doc_number: text(i.doc_number),
    customer: text(i.customer),
    total_cents: cents(i.total_cents) ?? 0,
    balance_cents: cents(i.balance_cents) ?? 0,
    txn_date: date(i.txn_date),
    due_date: date(i.due_date),
  }))
  const bills: BooksBill[] = list(r.bills).map((b) => ({
    id: String(b.id ?? ''),
    doc_number: text(b.doc_number),
    vendor: text(b.vendor),
    total_cents: cents(b.total_cents) ?? 0,
    balance_cents: cents(b.balance_cents) ?? 0,
    txn_date: date(b.txn_date),
    due_date: date(b.due_date),
    has_attachment: typeof b.has_attachment === 'boolean' ? b.has_attachment : null,
  }))
  const payments: BooksPayment[] = list(r.payments)
    .filter((p) => PAYMENT_TYPES.includes(p.type as BooksPayment['type']))
    .map((p) => ({
      id: String(p.id ?? ''),
      type: p.type as BooksPayment['type'],
      txn_date: date(p.txn_date),
      total_cents: cents(p.total_cents) ?? 0,
      party: text(p.party),
      account_name: text(p.account_name),
      line_accounts: Array.isArray(p.line_accounts) ? p.line_accounts.map(String) : [],
      memo: text(p.memo),
      links: list(p.links)
        .filter((l) => l.type === 'Invoice' || l.type === 'Bill')
        .map((l) => ({
          type: l.type as 'Invoice' | 'Bill',
          id: String(l.id ?? ''),
          amount_cents: cents(l.amount_cents),
        })),
      cleared: CLEARED.includes(p.cleared as BooksClearedState)
        ? (p.cleared as BooksClearedState)
        : 'unknown',
    }))
  const owner_draws: BooksOwnerDraw[] = list(r.owner_draws).map((d) => ({
    ref: String(d.ref ?? ''),
    partner: String(d.partner ?? ''),
    account_name: String(d.account_name ?? ''),
    txn_date: date(d.txn_date),
    amount_cents: cents(d.amount_cents) ?? 0,
  }))
  return {
    as_of: date(r.as_of) ?? today,
    from: date(r.from) ?? range.from,
    to: date(r.to) ?? range.to,
    source: 'quickbooks',
    invoices: invoices.filter((i) => i.id),
    bills: bills.filter((b) => b.id),
    payments: payments.filter((p) => p.id),
    funder_liability_cents: cents(r.funder_liability_cents),
    receivables_cents: cents(r.receivables_cents),
    receivables_count: cents(r.receivables_count),
    gross_profit_cents: cents(r.gross_profit_cents),
    cash_balance_cents: cents(r.cash_balance_cents),
    owner_draws: owner_draws.filter((d) => d.ref),
    warnings: Array.isArray(r.warnings) ? r.warnings.map(String) : [],
  }
}

async function invokeQuickBooks(action: string, body: Loose): Promise<Loose> {
  if (!supabase) throw new Error('Supabase is not configured.')
  const { data, error } = await supabase.functions.invoke('quickbooks-api', {
    body: { action, company_id: 'onfly', ...body },
  })
  if (error) throw new Error(error.message || `QuickBooks ${action} failed`)
  const out = obj(data)
  if (out.error) throw new Error(String(out.error))
  return out
}

/** Read the books for a period. Read-only. */
export async function fetchBooksSnapshot(
  range: BooksRange,
  settings: LedgerSettings,
  bundles: LedgerBundle[],
  today: IsoDate,
): Promise<BooksSnapshot> {
  if (!booksAreLive()) return sampleBooksSnapshot(bundles, settings, range, today)
  const raw = await invokeQuickBooks('ledger_snapshot', {
    from: range.from,
    to: range.to,
    accounts: {
      funder_liability: settings.accounts.funder_liability,
      checking: settings.accounts.checking,
      owner_draws: settings.owner_draw_accounts,
    },
  })
  return booksSnapshotFromJson(raw.snapshot ?? raw, range, today)
}

// ---------------------------------------------------------------------------
// Dry run of a posting plan

export type PostPlanEcho = {
  /** Always true: nothing in this app posts to QuickBooks. */
  dry_run: true
  live: boolean
  would_post: number
  message: string
}

/**
 * Send a posting plan to QuickBooks' edge function as a dry run. The function
 * only echoes the plan back; nothing is posted. In mock mode the echo is
 * built here.
 */
export async function sendPostPlanDryRun(postings: PlannedPosting[]): Promise<PostPlanEcho> {
  const wouldPost = postings.filter((p) => p.mode === 'would_post')
  if (!booksAreLive()) {
    return {
      dry_run: true,
      live: false,
      would_post: wouldPost.length,
      message: `Dry run only: ${wouldPost.length} ${wouldPost.length === 1 ? 'entry' : 'entries'} would be posted. Nothing was sent to QuickBooks.`,
    }
  }
  const raw = await invokeQuickBooks('post_plan', {
    dryRun: true,
    postings: wouldPost.map((p) => ({
      idempotency_key: p.idempotency_key,
      action: p.action,
      entity: p.entity,
      doc_number: p.doc_number,
      txn_date: p.txn_date,
      party: p.party,
      amount_cents: p.amount_cents,
      lines: p.lines,
    })),
  })
  return {
    dry_run: true,
    live: true,
    would_post: Number(raw.would_post ?? wouldPost.length),
    message:
      text(raw.message) ??
      `Dry run only: ${wouldPost.length} entries would be posted. Nothing was sent to QuickBooks.`,
  }
}

// ---------------------------------------------------------------------------
// Sample books (mock mode)

/**
 * Made-up books built from the ledger, with a few planted disagreements so
 * every kind of finding can be seen. Deterministic: the same ledger always
 * gives the same sample.
 */
export function sampleBooksSnapshot(
  bundles: LedgerBundle[],
  settings: LedgerSettings,
  range: BooksRange,
  today: IsoDate,
): BooksSnapshot {
  const invoices: BooksInvoice[] = []
  const bills: BooksBill[] = []
  const payments: BooksPayment[] = []
  const inRange = bundles
    .filter(
      (b) =>
        b.trip.po_key &&
        !b.trip.po_collision &&
        b.trip.flight_date &&
        b.trip.flight_date >= range.from &&
        b.trip.flight_date <= range.to,
    )
    .sort((a, b) => a.trip.id.localeCompare(b.trip.id))

  inRange.forEach((bundle, n) => {
    const money = tripMoney(bundle, settings)
    const doc = normalizePo(bundle.trip.po_written).doc_number ?? bundle.trip.po_key!
    const flown = bundle.trip.flight_date!

    // Customer invoice — one in 23 is missing, one in 31 is off by $25.
    if (bundle.invoice && bundle.invoice.amount_cents > 0 && n % 23 !== 5) {
      const total = bundle.invoice.amount_cents + (n % 31 === 7 ? 2_500 : 0)
      const paid = money.client_paid_cents >= bundle.invoice.amount_cents
      const id = `sample-inv-${n}`
      invoices.push({
        id,
        doc_number: doc,
        customer: bundle.trip.client_name,
        total_cents: total,
        balance_cents: paid ? 0 : total,
        txn_date: flown,
        due_date: bundle.invoice.due_date ?? bundle.trip.due_date,
      })
      if (paid) {
        payments.push({
          id: `sample-pay-${n}`,
          type: 'Payment',
          txn_date: addDays(flown, 20),
          total_cents: total,
          party: bundle.trip.client_name,
          account_name: settings.accounts.checking ?? 'Checking',
          line_accounts: [],
          memo: null,
          links: [{ type: 'Invoice', id, amount_cents: total }],
          // One in 41 was typed in and never matched to the bank.
          cleared: n % 41 === 4 ? 'uncleared' : 'cleared',
        })
      }
    }

    // Operator bills — one in 37 was never entered, one in 29 is off by $40,
    // one in 11 has no file attached.
    const paidBy = operatorPaidByAssignment(bundle.assignments, bundle.events)
    for (const a of bundle.assignments) {
      if (a.final_cost_cents == null || n % 37 === 9) continue
      const total = assignmentCostCents(a) + (n % 29 === 3 ? 4_000 : 0)
      const paid = (paidBy.get(a.id) ?? 0) >= assignmentCostCents(a)
      const id = `sample-bill-${n}-${a.slot}`
      bills.push({
        id,
        doc_number: operatorDocNumber(bundle.trip.po_written, a.slot).doc_number ?? doc,
        vendor: a.operator_name,
        total_cents: total,
        balance_cents: paid ? 0 : total,
        txn_date: flown,
        due_date: a.invoice_due_date,
        has_attachment: n % 11 !== 2,
      })
      if (paid) {
        payments.push({
          id: `sample-billpay-${n}-${a.slot}`,
          type: 'BillPayment',
          txn_date: addDays(flown, 10),
          total_cents: total,
          party: a.operator_name,
          account_name: settings.accounts.checking ?? 'Checking',
          line_accounts: [],
          memo: null,
          links: [{ type: 'Bill', id, amount_cents: total }],
          cleared: 'cleared',
        })
      }
    }
  })

  const totals = ledgerTotals(inRange, settings)
  const all = ledgerTotals(bundles, settings)
  return {
    as_of: today,
    from: range.from,
    to: range.to,
    source: 'sample',
    invoices,
    bills,
    payments,
    funder_liability_cents: funderOpenBalance(bundles, settings).principal_cents,
    receivables_cents: all.receivable_cents,
    receivables_count: null,
    gross_profit_cents: totals.margin_cents,
    cash_balance_cents: null,
    owner_draws: [],
    warnings: [
      'Sample books: QuickBooks is not connected in this mode, so these numbers are made up from the ledger.',
    ],
  }
}
