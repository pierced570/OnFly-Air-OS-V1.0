/**
 * Trip ledger entities.
 *
 * One ledger trip per PO drives everything. Nothing here is a typed status:
 * "paid", "invoiced" and "closed" are worked out from the facts below
 * (assignments, the customer invoice, funding and money events) every time
 * they are shown. See `status.ts`.
 */

import type { Bps, Cents } from './money'
import type { PoFlag } from './poKey'

/** Calendar date, UTC, "YYYY-MM-DD". */
export type IsoDate = string
/** Instant, UTC, ISO 8601. */
export type IsoInstant = string

export type LedgerTripSource = 'booking' | 'sheet_import' | 'manual'

/**
 * What a person changed on a row by hand (migration 0064). A column named in
 * `hand_fields` belongs to that person: a sync or an import leaves it alone.
 */
export type HandStamp = {
  hand_fields?: string[] | null
  hand_changed_at?: IsoInstant | null
  hand_changed_by?: string | null
}

export type LedgerTrip = {
  id: string
  /** Link to the Trip spine. Null for trips imported from the old sheet. */
  trip_id: string | null
  /** Canonical PO key; null when the PO cannot be read. */
  po_key: string | null
  /** The customer's PO exactly as written. */
  po_written: string
  /** True when another trip shares this key — a person must sort it out. */
  po_collision: boolean
  po_flags: PoFlag[]
  client_name: string
  route: string | null
  flight_date: IsoDate | null
  pay_terms: string | null
  due_date: IsoDate | null
  /** Facts from the Trip spine's event log, when the trip is linked. */
  quoted_at: IsoInstant | null
  booked_at: IsoInstant | null
  flown_at: IsoInstant | null
  source: LedgerTripSource
  /** Id of the old financial record this trip was imported from, if any. */
  legacy_record_id: string | null
  notes: string | null
  /** What was carried, when a person said so here. Else the trip record says. */
  payload_kind?: 'cargo' | 'pax' | 'both' | null
  /** How a sheet import knew this trip before a person changed its PO, date or route. */
  match_key?: string | null
  /** Deleted by a person. The row is kept, and it can be brought back. */
  deleted_at?: IsoInstant | null
  deleted_by?: string | null
} & HandStamp

export type AssignmentKind = 'aircraft' | 'ground' | 'fbo' | 'other'

/** One operator (or other vendor) doing part of a trip. 1..n per trip. */
export type OperatorAssignment = {
  id: string
  ledger_trip_id: string
  /** 1 for the first operator, 2 for the second (bill document number PO-B). */
  slot: number
  kind: AssignmentKind
  operator_name: string
  operator_id: string | null
  aircraft_type: string | null
  tail: string | null
  /** What the operator quoted when the trip was booked. */
  quoted_cost_cents: Cents
  /** The operator's final invoice amount. Null until the invoice arrives. */
  final_cost_cents: Cents | null
  operator_invoice_number: string | null
  invoice_received_at: IsoInstant | null
  invoice_due_date: IsoDate | null
  /** Where the invoice PDF or photo is stored (private bucket). */
  document_bucket: string | null
  document_path: string | null
  /** The matching bill in QuickBooks, as last read from QuickBooks. */
  qb_bill_id: string | null
  qb_bill_doc_number: string | null
  qb_bill_amount_cents: Cents | null
  /** Taken off the trip by a person. The row is kept. */
  removed_at?: IsoInstant | null
  removed_by?: string | null
} & HandStamp

export type CustomerInvoice = {
  id: string
  ledger_trip_id: string
  qb_invoice_id: string | null
  /** QuickBooks document number — the PO. */
  doc_number: string | null
  amount_cents: Cents
  issued_on: IsoDate | null
  due_date: IsoDate | null
} & HandStamp

/**
 * Who puts up the money for an operator bill.
 * `undecided` is a real state: nobody has chosen yet.
 */
export type FundingSource = 'own_cash' | 'funder' | 'card' | 'undecided'

export type Funding = {
  id: string
  ledger_trip_id: string
  /** The operator bill this funds; null when one advance covers the trip. */
  assignment_id: string | null
  source: FundingSource
  /** Which funder — a name from settings, never a constant. */
  funder_name: string | null
  /** The advance's own reference (deposit number, transfer id). */
  advance_ref: string | null
  /** Amount advanced. */
  amount_cents: Cents
  /** Fee rate for this advance; null = the rate in settings. */
  fee_bps: Bps | null
  /** Fee as recorded, when the old books are trusted over the formula. */
  fee_cents: Cents | null
  funded_on: IsoDate | null
  decided_by: string | null
  decided_at: IsoInstant | null
}

export type MoneyEventKind =
  /** Client pays the invoice. */
  | 'client_payment'
  /** OnFly pays an operator bill. */
  | 'operator_payment'
  /** The funder's money arrives. */
  | 'funder_advance'
  /** Principal and fee go back to the funder. */
  | 'funder_repayment'
  /** Card or payment-processing fee. */
  | 'processing_fee'
  | 'referral_payout'
  /** An operator sends money back. Lowers cost; never income. */
  | 'operator_refund'
  /** A partner takes money out. Not tied to a trip. */
  | 'owner_draw'

/**
 * Where a money event came from.
 * `quickbooks`  — a Payment, BillPayment, Deposit or Purchase that exists in
 *                 QuickBooks and is linked to the invoice or bill.
 * `sheet_import` — the old sheet's typed "paid?" box. Shown, but marked as
 *                 not yet confirmed by QuickBooks.
 * `manual`      — a person marked it paid in the app (see `payMarks.ts`).
 *                 App-only: it is never sent to QuickBooks or a bank, and it
 *                 is stored as a hand mark, never as a money event row.
 */
export type MoneyEventSource = 'quickbooks' | 'sheet_import' | 'manual'

export type MoneyEvent = {
  id: string
  ledger_trip_id: string | null
  assignment_id: string | null
  kind: MoneyEventKind
  amount_cents: Cents
  occurred_on: IsoDate | null
  qb_txn_type: string | null
  qb_txn_id: string | null
  /** Unique reference to the QuickBooks transaction, so re-sync never doubles. */
  qb_txn_ref: string | null
  account_name: string | null
  /** Partner (owner draws), funder, or payee. */
  party: string | null
  memo: string | null
  source: MoneyEventSource
}

export type ReferralType = 'flat' | 'share_of_margin' | 'other'

export type Referral = {
  id: string
  ledger_trip_id: string
  name: string
  type: ReferralType
  amount_cents: Cents
}

/** Everything the ledger knows about one trip. */
export type LedgerBundle = {
  trip: LedgerTrip
  assignments: OperatorAssignment[]
  /** Operators a person took off the trip. They count for nothing; they only keep a sync from bringing them back. */
  removed?: OperatorAssignment[]
  invoice: CustomerInvoice | null
  fundings: Funding[]
  events: MoneyEvent[]
  referral: Referral | null
}

export type LedgerAccounts = {
  /** Income account for client invoices. */
  income: string
  /** Cost account for operator bills. */
  cost_of_goods: string
  /** Liability account that carries what the funder is owed. */
  funder_liability: string
  /** Bank account the funder's money lands in. */
  funder_bank: string | null
  /** Expense account for the funder's fee. */
  funder_fee_expense: string
  /** Expense account for card and payment-processing fees. */
  processing_fee_expense: string
  /** Main operating bank account. */
  checking: string | null
}

export type OwnerDrawAccount = { partner: string; account_name: string }

/** Ledger settings — data, never code. Stored in `ledger_settings`. */
export type LedgerSettings = {
  /** The funder's fee on money advanced. 100 = 1%. */
  funder_fee_bps: Bps
  /** An operator invoice within this much of the quote is accepted as is. */
  invoice_variance_bps: Bps
  /** Share of each month's profit set aside for tax. */
  tax_set_aside_bps: Bps
  /** Days of operator bills to keep in reserve. */
  payables_reserve_days: number
  /** Days after the due date that reminders go out. 0 = on the due date. */
  reminder_offsets_days: number[]
  /**
   * Nothing dated on or before this is ever changed in QuickBooks
   * (that tax year is filed). Null = not set, which blocks every posting.
   */
  books_locked_through: IsoDate | null
  /** The bank account is reconciled through this date. */
  reconciled_through: IsoDate | null
  /**
   * Accounts the reconciled period covers. Empty = every posting dated in
   * the period is blocked.
   */
  reconciled_accounts: string[]
  /** People or companies who advance money for operator bills. */
  funder_names: string[]
  default_funder_name: string | null
  accounts: LedgerAccounts
  owner_draw_accounts: OwnerDrawAccount[]
}

/** Safe defaults. Private values (funder, bank accounts, locked dates) are data. */
export const DEFAULT_LEDGER_SETTINGS: LedgerSettings = {
  funder_fee_bps: 100,
  invoice_variance_bps: 500,
  tax_set_aside_bps: 2500,
  payables_reserve_days: 30,
  reminder_offsets_days: [0, 7, 14],
  books_locked_through: null,
  reconciled_through: null,
  reconciled_accounts: [],
  funder_names: [],
  default_funder_name: null,
  accounts: {
    income: 'Services',
    cost_of_goods: 'Cost of goods sold',
    funder_liability: 'Lines of credit',
    funder_bank: null,
    funder_fee_expense: 'Commissions & fees',
    processing_fee_expense: 'QuickBooks Payments Fees',
    checking: null,
  },
  owner_draw_accounts: [],
}

/** Merge stored settings over the defaults, ignoring anything malformed. */
export function resolveLedgerSettings(
  stored: Partial<LedgerSettings> | null | undefined,
): LedgerSettings {
  const s = stored ?? {}
  const d = DEFAULT_LEDGER_SETTINGS
  const int = (v: unknown, fallback: number, min = 0) => {
    const n = Number(v)
    return Number.isFinite(n) && n >= min ? Math.round(n) : fallback
  }
  const date = (v: unknown): IsoDate | null =>
    typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null
  const strings = (v: unknown): string[] =>
    Array.isArray(v)
      ? v.map((x) => String(x ?? '').trim()).filter(Boolean)
      : []
  const offsets = Array.isArray(s.reminder_offsets_days)
    ? s.reminder_offsets_days
        .map((n) => Number(n))
        .filter((n) => Number.isFinite(n) && n >= 0)
        .map((n) => Math.round(n))
    : []
  const accounts = (s.accounts ?? {}) as Partial<LedgerAccounts>
  const text = (v: unknown, fallback: string) => {
    const t = typeof v === 'string' ? v.trim() : ''
    return t || fallback
  }
  const optional = (v: unknown) => {
    const t = typeof v === 'string' ? v.trim() : ''
    return t || null
  }
  return {
    funder_fee_bps: int(s.funder_fee_bps, d.funder_fee_bps),
    invoice_variance_bps: int(s.invoice_variance_bps, d.invoice_variance_bps),
    tax_set_aside_bps: int(s.tax_set_aside_bps, d.tax_set_aside_bps),
    payables_reserve_days: int(s.payables_reserve_days, d.payables_reserve_days),
    reminder_offsets_days: offsets.length
      ? [...new Set(offsets)].sort((a, b) => a - b)
      : d.reminder_offsets_days,
    books_locked_through: date(s.books_locked_through),
    reconciled_through: date(s.reconciled_through),
    reconciled_accounts: strings(s.reconciled_accounts),
    funder_names: strings(s.funder_names),
    default_funder_name: optional(s.default_funder_name),
    accounts: {
      income: text(accounts.income, d.accounts.income),
      cost_of_goods: text(accounts.cost_of_goods, d.accounts.cost_of_goods),
      funder_liability: text(
        accounts.funder_liability,
        d.accounts.funder_liability,
      ),
      funder_bank: optional(accounts.funder_bank),
      funder_fee_expense: text(
        accounts.funder_fee_expense,
        d.accounts.funder_fee_expense,
      ),
      processing_fee_expense: text(
        accounts.processing_fee_expense,
        d.accounts.processing_fee_expense,
      ),
      checking: optional(accounts.checking),
    },
    owner_draw_accounts: Array.isArray(s.owner_draw_accounts)
      ? s.owner_draw_accounts
          .map((a) => ({
            partner: String(a?.partner ?? '').trim(),
            account_name: String(a?.account_name ?? '').trim(),
          }))
          .filter((a) => a.partner && a.account_name)
      : [],
  }
}

/** The name to show for the funder when a funding record has none. */
export function funderLabel(
  settings: Pick<LedgerSettings, 'default_funder_name' | 'funder_names'>,
  name?: string | null,
): string {
  return (
    name?.trim() ||
    settings.default_funder_name ||
    settings.funder_names[0] ||
    'Investor'
  )
}

/** Compare operator / vendor names without punctuation or company suffixes. */
export function normalizePartyName(name: string | null | undefined): string {
  return String(name ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(
      /\b(llc|l l c|inc|incorporated|corp|corporation|co|company|ltd|limited|lp|llp|pllc|dba)\b/g,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim()
}

/** Same party, allowing for a shorter form of the same name. */
export function samePartyName(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const x = normalizePartyName(a)
  const y = normalizePartyName(b)
  if (!x || !y) return false
  if (x === y) return true
  const [short, long] = x.length <= y.length ? [x, y] : [y, x]
  // "acme air" vs "acme air charter": every word of the short name, in order.
  if (short.length < 4) return false
  return ` ${long} `.includes(` ${short} `)
}
