/**
 * QuickBooks posting plan — dry run.
 *
 * For each ledger fact this lists the entry that WOULD go into QuickBooks.
 * Nothing here posts anything. The plan is shown on the trip so a person can
 * see what the ledger expects QuickBooks to hold.
 *
 * Guardrails, as code:
 *   - nothing dated on or before the locked date (that tax year is filed),
 *     and nothing at all while that date is not set;
 *   - nothing inside the reconciled period;
 *   - never a delete or a void;
 *   - never a hand-made payment. Money moving in or out is recorded by
 *     matching the bank or card line in QuickBooks, so those steps are
 *     listed as "wait for the bank feed", never as something to post.
 */

import { assignmentCostCents, fundingFeeCents, tripMoney } from './math'
import { formatCents, type Cents } from './money'
import { operatorDocNumber, QB_DOC_NUMBER_MAX } from './poKey'
import {
  funderLabel,
  normalizePartyName,
  type IsoDate,
  type LedgerBundle,
  type LedgerSettings,
} from './types'

export type PostingAction =
  | 'create_invoice'
  | 'create_bill'
  | 'update_bill'
  | 'attach_bill_pdf'
  | 'match_funder_deposit'
  | 'match_bill_payment'
  | 'match_client_payment'
  | 'match_funder_repayment'

export type PostingEntity =
  | 'Invoice'
  | 'Bill'
  | 'Attachable'
  | 'Deposit'
  | 'BillPayment'
  | 'Payment'
  | 'Purchase'

export type PostingOperation = 'create' | 'update' | 'attach' | 'delete' | 'void'

export type PostingMode =
  /** The app would create or update this in QuickBooks. */
  | 'would_post'
  /** QuickBooks already has it. Nothing to do. */
  | 'in_quickbooks'
  /** Done by matching the bank or card line in QuickBooks — never posted. */
  | 'wait_for_bank_feed'
  /** A guardrail stops it. See `blocked_by`. */
  | 'blocked'

export type GuardrailCode =
  | 'lock_date_not_set'
  | 'books_locked'
  | 'reconciled_period'
  | 'no_delete_or_void'
  | 'no_hand_made_payment'
  | 'po_unusable'
  | 'doc_number_too_long'
  | 'no_date'
  | 'no_amount'
  | 'account_not_set'

export type Guardrail = { code: GuardrailCode; message: string }

export type PostingLine = {
  account: string
  amount_cents: Cents
  description: string
}

export type PlannedPosting = {
  /** PO + operator + invoice number + action. The same key never posts twice. */
  idempotency_key: string
  action: PostingAction
  entity: PostingEntity
  operation: PostingOperation
  mode: PostingMode
  doc_number: string | null
  txn_date: IsoDate | null
  party: string | null
  amount_cents: Cents
  lines: PostingLine[]
  memo: string | null
  /** What this entry is, in one plain sentence. */
  summary: string
  blocked_by: Guardrail[]
}

function clean(text: string | null | undefined): string {
  return (
    String(text ?? '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '') || '-'
  )
}

/** PO + operator + invoice number (+ what is being done). */
export function idempotencyKey(parts: {
  po_key: string | null
  operator?: string | null
  invoice_number?: string | null
  action: PostingAction
}): string {
  const operator = normalizePartyName(parts.operator).replace(/ /g, '-') || '-'
  return [
    parts.po_key ?? '-',
    operator,
    clean(parts.invoice_number),
    parts.action,
  ].join('|')
}

export type WriteRequest = {
  operation: PostingOperation
  entity: PostingEntity
  txn_date: IsoDate | null
  /** Bank, card and category accounts the entry touches. */
  accounts: string[]
}

type GuardSettings = Pick<
  LedgerSettings,
  'books_locked_through' | 'reconciled_through' | 'reconciled_accounts'
>

/**
 * The rules every write to QuickBooks must pass. Returns the reasons it is
 * refused; an empty list means the guardrails allow it.
 */
export function checkWriteGuardrails(
  request: WriteRequest,
  settings: GuardSettings,
): Guardrail[] {
  const out: Guardrail[] = []
  if (request.operation === 'delete' || request.operation === 'void') {
    out.push({
      code: 'no_delete_or_void',
      message: 'The app never deletes or voids anything in QuickBooks.',
    })
  }
  if (
    request.operation === 'create' &&
    (request.entity === 'Payment' || request.entity === 'BillPayment')
  ) {
    out.push({
      code: 'no_hand_made_payment',
      message:
        'Payments are never created by hand. Match the bank or card line in QuickBooks instead.',
    })
  }
  if (!settings.books_locked_through) {
    out.push({
      code: 'lock_date_not_set',
      message:
        'The locked-books date is not set, so nothing can be posted. Set it in the ledger settings.',
    })
  }
  if (!request.txn_date) {
    out.push({ code: 'no_date', message: 'The entry has no date.' })
    return out
  }
  if (settings.books_locked_through && request.txn_date <= settings.books_locked_through) {
    out.push({
      code: 'books_locked',
      message: `Dated ${request.txn_date}. Books are locked through ${settings.books_locked_through} (that year is filed).`,
    })
  }
  if (settings.reconciled_through && request.txn_date <= settings.reconciled_through) {
    const guarded = settings.reconciled_accounts.map((a) => a.trim().toLowerCase())
    const touches =
      guarded.length === 0 ||
      request.accounts.some((a) => guarded.includes(a.trim().toLowerCase()))
    if (touches) {
      out.push({
        code: 'reconciled_period',
        message: `Dated ${request.txn_date}. The bank is reconciled through ${settings.reconciled_through}.`,
      })
    }
  }
  return out
}

function finish(
  entry: Omit<PlannedPosting, 'mode' | 'blocked_by'> & { exists?: boolean },
  settings: GuardSettings,
  extra: Guardrail[] = [],
): PlannedPosting {
  const { exists, ...rest } = entry
  if (exists) return { ...rest, mode: 'in_quickbooks', blocked_by: [] }
  const blocked = [
    ...extra,
    ...checkWriteGuardrails(
      {
        operation: rest.operation,
        entity: rest.entity,
        txn_date: rest.txn_date,
        accounts: rest.lines.map((l) => l.account),
      },
      settings,
    ),
  ]
  return { ...rest, mode: blocked.length ? 'blocked' : 'would_post', blocked_by: blocked }
}

function feed(entry: Omit<PlannedPosting, 'mode' | 'blocked_by'>): PlannedPosting {
  return { ...entry, mode: 'wait_for_bank_feed', blocked_by: [] }
}

/**
 * The QuickBooks entries one trip implies, in the order they happen.
 * Dry run only: this is a description, not an instruction to post.
 */
export function planTripPostings(
  bundle: LedgerBundle,
  settings: LedgerSettings,
  opts: { bill_has_attachment?: (assignmentId: string) => boolean | null } = {},
): PlannedPosting[] {
  const { trip, assignments, invoice, fundings } = bundle
  const { accounts } = settings
  const out: PlannedPosting[] = []
  const money = tripMoney(bundle, settings)
  const usablePo = Boolean(trip.po_key) && !trip.po_collision
  const poGuard: Guardrail[] = usablePo
    ? []
    : [
        {
          code: 'po_unusable',
          message: trip.po_collision
            ? 'Another trip uses the same PO. Sort that out first.'
            : 'The PO cannot be read, so there is no document number to post under.',
        },
      ]
  const po = trip.po_written || '(no PO)'
  const route = trip.route ? ` · ${trip.route}` : ''

  // 1. Trip booked → invoice to the client.
  if (invoice && invoice.amount_cents > 0) {
    const doc = operatorDocNumber(trip.po_written, 1)
    out.push(
      finish(
        {
          idempotency_key: idempotencyKey({ po_key: trip.po_key, action: 'create_invoice' }),
          action: 'create_invoice',
          entity: 'Invoice',
          operation: 'create',
          doc_number: invoice.doc_number ?? doc.doc_number,
          txn_date: invoice.issued_on ?? trip.flight_date,
          party: trip.client_name,
          amount_cents: invoice.amount_cents,
          lines: [
            {
              account: accounts.income,
              amount_cents: invoice.amount_cents,
              description: `Charter ${po}${route}`,
            },
          ],
          memo: po,
          summary: `Invoice ${trip.client_name || 'the client'} ${formatCents(invoice.amount_cents)}, numbered with the PO.`,
          exists: Boolean(invoice.qb_invoice_id),
        },
        settings,
        [
          ...poGuard,
          ...(usablePo && !doc.doc_number && !invoice.doc_number
            ? [
                {
                  code: 'doc_number_too_long' as const,
                  message: `The PO is longer than QuickBooks allows (${QB_DOC_NUMBER_MAX} characters).`,
                },
              ]
            : []),
        ],
      ),
    )
  }

  // 2. Operator assigned → one bill each. Invoice arrives → bill = invoice.
  for (const a of [...assignments].sort((x, y) => x.slot - y.slot)) {
    const doc = operatorDocNumber(trip.po_written, a.slot)
    const docGuard: Guardrail[] = [
      ...poGuard,
      ...(usablePo && !doc.doc_number
        ? [
            {
              code: 'doc_number_too_long' as const,
              message: `The PO is longer than QuickBooks allows (${QB_DOC_NUMBER_MAX} characters).`,
            },
          ]
        : []),
    ]
    const name = a.operator_name || 'the operator'
    const cost = assignmentCostCents(a)
    const base = {
      entity: 'Bill' as const,
      doc_number: a.qb_bill_doc_number ?? doc.doc_number,
      txn_date: trip.flight_date,
      party: a.operator_name || null,
      memo: po,
    }
    const billExists = Boolean(a.qb_bill_id)
    out.push(
      finish(
        {
          ...base,
          idempotency_key: idempotencyKey({
            po_key: trip.po_key,
            operator: a.operator_name,
            action: 'create_bill',
          }),
          action: 'create_bill',
          operation: 'create',
          amount_cents: billExists ? (a.qb_bill_amount_cents ?? cost) : a.quoted_cost_cents || cost,
          lines: [
            {
              account: accounts.cost_of_goods,
              amount_cents: billExists ? (a.qb_bill_amount_cents ?? cost) : a.quoted_cost_cents || cost,
              description: `${po}${route}${a.tail ? ` · ${a.tail}` : ''}`,
            },
          ],
          summary:
            a.slot > 1
              ? `Bill from ${name} at the quoted cost, numbered PO${doc.doc_number ? ` (${doc.doc_number})` : ''} for the second operator.`
              : `Bill from ${name} at the quoted cost, numbered with the PO.`,
          exists: billExists,
        },
        settings,
        [
          ...docGuard,
          ...(cost <= 0
            ? [{ code: 'no_amount' as const, message: 'No cost on record for this operator.' }]
            : []),
        ],
      ),
    )

    if (a.final_cost_cents != null) {
      const settled = billExists && a.qb_bill_amount_cents === a.final_cost_cents
      const createdAtFinal = !billExists && a.quoted_cost_cents === a.final_cost_cents
      if (!createdAtFinal) {
        out.push(
          finish(
            {
              ...base,
              idempotency_key: idempotencyKey({
                po_key: trip.po_key,
                operator: a.operator_name,
                invoice_number: a.operator_invoice_number,
                action: 'update_bill',
              }),
              action: 'update_bill',
              operation: 'update',
              amount_cents: a.final_cost_cents,
              lines: [
                {
                  account: accounts.cost_of_goods,
                  amount_cents: a.final_cost_cents,
                  description: `Final invoice${a.operator_invoice_number ? ` ${a.operator_invoice_number}` : ''}`,
                },
              ],
              summary: `Set the ${name} bill to the final invoice, ${formatCents(a.final_cost_cents)}.`,
              exists: settled,
            },
            settings,
            docGuard,
          ),
        )
      }
      if (a.document_path) {
        out.push(
          finish(
            {
              ...base,
              entity: 'Attachable',
              idempotency_key: idempotencyKey({
                po_key: trip.po_key,
                operator: a.operator_name,
                invoice_number: a.operator_invoice_number,
                action: 'attach_bill_pdf',
              }),
              action: 'attach_bill_pdf',
              operation: 'attach',
              amount_cents: a.final_cost_cents,
              lines: [],
              summary: `Attach the ${name} invoice to the bill.`,
              exists: opts.bill_has_attachment?.(a.id) === true,
            },
            settings,
            docGuard,
          ),
        )
      }
    }

    // Operator paid → matched in the bank feed, never created here.
    out.push(
      feed({
        ...base,
        entity: 'BillPayment',
        idempotency_key: idempotencyKey({
          po_key: trip.po_key,
          operator: a.operator_name,
          invoice_number: a.operator_invoice_number,
          action: 'match_bill_payment',
        }),
        action: 'match_bill_payment',
        operation: 'create',
        txn_date: null,
        amount_cents: cost,
        lines: [],
        summary: `When the payment to ${name} shows in the bank or card feed, match it to this bill.`,
      }),
    )
  }

  // 3. Funder funds it → deposit from the liability account, memo = PO.
  for (const f of fundings.filter((x) => x.source === 'funder' && x.amount_cents > 0)) {
    const who = funderLabel(settings, f.funder_name)
    out.push(
      feed({
        idempotency_key: idempotencyKey({
          po_key: trip.po_key,
          operator: who,
          invoice_number: f.advance_ref,
          action: 'match_funder_deposit',
        }),
        action: 'match_funder_deposit',
        entity: 'Deposit',
        operation: 'create',
        doc_number: null,
        txn_date: f.funded_on,
        party: who,
        amount_cents: f.amount_cents,
        lines: [
          {
            account: accounts.funder_liability,
            amount_cents: f.amount_cents,
            description: `Advance from ${who}`,
          },
        ],
        memo: po,
        summary: `When ${who}'s ${formatCents(f.amount_cents)} shows in the bank feed${accounts.funder_bank ? ` for ${accounts.funder_bank}` : ''}, record it against "${accounts.funder_liability}" with the PO in the memo.`,
      }),
    )
    const fee = fundingFeeCents(f, settings.funder_fee_bps)
    out.push(
      feed({
        idempotency_key: idempotencyKey({
          po_key: trip.po_key,
          operator: who,
          invoice_number: f.advance_ref,
          action: 'match_funder_repayment',
        }),
        action: 'match_funder_repayment',
        entity: 'Purchase',
        operation: 'create',
        doc_number: null,
        txn_date: null,
        party: who,
        amount_cents: f.amount_cents + fee,
        lines: [
          {
            account: accounts.funder_liability,
            amount_cents: f.amount_cents,
            description: 'Advance repaid',
          },
          { account: accounts.funder_fee_expense, amount_cents: fee, description: 'Fee' },
        ],
        memo: po,
        summary: `When the repayment to ${who} shows in the bank feed, split it: ${formatCents(f.amount_cents)} to "${accounts.funder_liability}" and ${formatCents(fee)} to "${accounts.funder_fee_expense}".`,
      }),
    )
  }

  // 4. Client pays → matched in the bank feed against the invoice.
  if (invoice && invoice.amount_cents > 0) {
    out.push(
      feed({
        idempotency_key: idempotencyKey({ po_key: trip.po_key, action: 'match_client_payment' }),
        action: 'match_client_payment',
        entity: 'Payment',
        operation: 'create',
        doc_number: invoice.doc_number,
        txn_date: null,
        party: trip.client_name,
        amount_cents: money.receivable_cents,
        lines: [],
        memo: po,
        summary:
          money.receivable_cents > 0
            ? `When ${trip.client_name || 'the client'}'s payment shows in the bank feed, match it to the invoice. Do not record it as a new sale.`
            : 'The client has paid. Nothing more to match.',
      }),
    )
  }
  return out
}

export const POSTING_MODE_LABELS: Record<PostingMode, string> = {
  would_post: 'Would post',
  in_quickbooks: 'Already in QuickBooks',
  wait_for_bank_feed: 'Wait for the bank feed',
  blocked: 'Blocked',
}
