/**
 * Check the ledger against QuickBooks. Report only.
 *
 * Takes the ledger and a QuickBooks snapshot (plain data) and returns every
 * place they disagree, each with the two numbers side by side. It changes
 * nothing, in the ledger or in QuickBooks — a person reads the list and
 * fixes the cause.
 */

import { matchBooksToLedger, type BooksBill, type BooksSnapshot } from './books'
import { assignmentCostCents, kindConfirmed, ledgerTotals, tripMoney } from './math'
import { formatCents, sumCents, type Cents } from './money'
import { poFlagLabel } from './poKey'
import type { IsoDate, LedgerBundle, LedgerSettings } from './types'

export type SyncFindingKind =
  | 'invoice_without_operator_bill'
  | 'bill_without_pdf'
  | 'bill_amount_differs'
  | 'payment_without_feed_match'
  | 'funder_balance_differs'
  | 'receivables_differ'
  | 'margin_differs'
  | 'invoice_amount_differs'
  | 'invoice_missing_in_quickbooks'
  | 'invoice_not_on_ledger'
  | 'bill_not_matched'
  | 'duplicate_document_number'
  | 'paid_on_sheet_open_in_quickbooks'
  | 'payment_not_applied'
  | 'po_needs_attention'

/** Display order and plain titles for each kind of finding. */
export const SYNC_KINDS: Array<{ kind: SyncFindingKind; title: string; hint: string }> = [
  {
    kind: 'invoice_without_operator_bill',
    title: 'Client invoiced, operator bill missing',
    hint: 'Profit looks too high until the operator bill is in QuickBooks.',
  },
  {
    kind: 'bill_without_pdf',
    title: 'Bills with no PDF',
    hint: 'The bill is in QuickBooks but the operator invoice is not attached.',
  },
  {
    kind: 'bill_amount_differs',
    title: 'Bill differs from the final invoice',
    hint: 'The bill should equal the operator\u2019s final invoice.',
  },
  {
    kind: 'payment_without_feed_match',
    title: 'Payments never matched to the bank',
    hint: 'Entered in QuickBooks but not matched to a bank or card line.',
  },
  {
    kind: 'payment_not_applied',
    title: 'Payments not applied to an invoice or bill',
    hint: 'Money recorded in QuickBooks without saying what it paid.',
  },
  {
    kind: 'funder_balance_differs',
    title: 'Funder balance',
    hint: 'What the ledger says is owed to the funder vs the QuickBooks account.',
  },
  {
    kind: 'receivables_differ',
    title: 'Receivables',
    hint: 'Unpaid client invoices on the ledger vs QuickBooks.',
  },
  {
    kind: 'margin_differs',
    title: 'Margin vs gross profit',
    hint: 'Trip margin and QuickBooks gross profit for the same dates must be one number.',
  },
  {
    kind: 'invoice_amount_differs',
    title: 'Client invoice amount differs',
    hint: 'The ledger and QuickBooks disagree on what the client was invoiced.',
  },
  {
    kind: 'invoice_missing_in_quickbooks',
    title: 'Client invoice not in QuickBooks',
    hint: 'The ledger has an invoice amount but QuickBooks has no invoice with this PO.',
  },
  {
    kind: 'paid_on_sheet_open_in_quickbooks',
    title: 'Old sheet says paid, QuickBooks says unpaid',
    hint: 'A typed "paid" from the old sheet that QuickBooks does not back up.',
  },
  {
    kind: 'duplicate_document_number',
    title: 'Same document number twice',
    hint: 'Two invoices or bills in QuickBooks on one PO — a trip may be recorded twice.',
  },
  {
    kind: 'invoice_not_on_ledger',
    title: 'QuickBooks invoice with no trip',
    hint: 'An invoice in QuickBooks whose number matches no trip on the ledger.',
  },
  {
    kind: 'bill_not_matched',
    title: 'QuickBooks bill with no operator',
    hint: 'A bill numbered like a PO that matches no operator on any trip.',
  },
  {
    kind: 'po_needs_attention',
    title: 'PO needs fixing',
    hint: 'These trips cannot be matched to QuickBooks until the PO is sorted out.',
  },
]

export type SyncSeverity = 'high' | 'medium' | 'low'

export type SyncFinding = {
  kind: SyncFindingKind
  /** Stable identity, so a finding seen again is the same finding. */
  key: string
  severity: SyncSeverity
  /** What is wrong, in one line. */
  title: string
  detail: string
  po_written: string | null
  ledger_trip_id: string | null
  /** The two numbers that disagree. */
  ledger_label: string
  ledger_cents: Cents | null
  books_label: string
  books_cents: Cents | null
}

export type SyncCheckInput = {
  bundles: LedgerBundle[]
  snapshot: BooksSnapshot
  settings: Pick<LedgerSettings, 'funder_fee_bps' | 'accounts'>
  /** Payments this recent are not yet expected to be matched to the bank. */
  feed_grace_days?: number
}

export type SyncCheckResult = {
  ran_at_date: IsoDate
  source: BooksSnapshot['source']
  from: IsoDate | null
  to: IsoDate | null
  findings: SyncFinding[]
  /** Checks that could not run, and why. */
  skipped: string[]
  trips_checked: number
}

function inRange(date: IsoDate | null, from: IsoDate | null, to: IsoDate | null): boolean {
  if (!date) return false
  if (from && date < from) return false
  if (to && date > to) return false
  return true
}

function daysBetween(a: IsoDate, b: IsoDate): number {
  return Math.round(
    (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000,
  )
}

function diffLabel(a: Cents, b: Cents): string {
  return formatCents(Math.abs(a - b))
}

export function runSyncCheck(input: SyncCheckInput): SyncCheckResult {
  const { bundles, snapshot, settings } = input
  const grace = input.feed_grace_days ?? 5
  const findings: SyncFinding[] = []
  const skipped: string[] = [...snapshot.warnings]
  const match = matchBooksToLedger(bundles, snapshot)
  const scoped = bundles.filter((b) =>
    inRange(b.trip.flight_date, snapshot.from, snapshot.to),
  )

  const add = (f: SyncFinding) => findings.push(f)
  const po = (b: LedgerBundle) => b.trip.po_written || '(no PO)'

  for (const b of scoped) {
    const money = tripMoney(b, settings)
    const booksInvoices = match.invoicesByTrip.get(b.trip.id) ?? []
    const usable = Boolean(b.trip.po_key) && !b.trip.po_collision

    // --- POs that cannot be matched at all.
    if (!usable) {
      const why = b.trip.po_collision
        ? 'Another trip uses the same PO.'
        : (b.trip.po_flags.map(poFlagLabel)[0] ?? 'The PO cannot be read.')
      add({
        kind: 'po_needs_attention',
        key: `po_needs_attention:${b.trip.id}`,
        severity: 'medium',
        title: `${b.trip.client_name || 'Trip'} · ${po(b)}`,
        detail: `${why} Nothing on this trip can be checked against QuickBooks until it is fixed.`,
        po_written: b.trip.po_written,
        ledger_trip_id: b.trip.id,
        ledger_label: 'Invoiced on the ledger',
        ledger_cents: money.invoiced_cents,
        books_label: 'In QuickBooks',
        books_cents: null,
      })
      continue
    }

    const invoiced = money.invoiced_cents > 0 || booksInvoices.length > 0

    // --- Invoices with no operator bill.
    if (invoiced) {
      const costed = b.assignments.filter(
        (a) => assignmentCostCents(a) > 0 || a.operator_name.trim(),
      )
      const missing = costed.filter(
        (a) => !(match.billsByAssignment.get(a.id)?.length),
      )
      const billed = sumCents(
        costed.flatMap((a) =>
          (match.billsByAssignment.get(a.id) ?? []).map((x) => x.total_cents),
        ),
      )
      if (!costed.length) {
        add({
          kind: 'invoice_without_operator_bill',
          key: `invoice_without_operator_bill:${b.trip.id}`,
          severity: 'high',
          title: `${po(b)} · no operator on the trip`,
          detail: `${b.trip.client_name} was invoiced ${formatCents(money.invoiced_cents)} but the trip has no operator cost, so the whole invoice shows as profit.`,
          po_written: b.trip.po_written,
          ledger_trip_id: b.trip.id,
          ledger_label: 'Operator cost on the ledger',
          ledger_cents: 0,
          books_label: 'Operator bills in QuickBooks',
          books_cents: billed,
        })
      } else if (missing.length) {
        add({
          kind: 'invoice_without_operator_bill',
          key: `invoice_without_operator_bill:${b.trip.id}`,
          severity: 'high',
          title:
            costed.length > 1
              ? `${po(b)} · ${missing.length} of ${costed.length} operator bills missing`
              : `${po(b)} · operator bill missing`,
          detail: `No bill in QuickBooks for ${missing
            .map((a) => a.operator_name || 'the operator')
            .join(' or ')}. Profit is overstated by ${formatCents(
            sumCents(missing.map(assignmentCostCents)),
          )} until it is entered.`,
          po_written: b.trip.po_written,
          ledger_trip_id: b.trip.id,
          ledger_label: 'Operator cost on the ledger',
          ledger_cents: money.operator_invoices_cents,
          books_label: 'Operator bills in QuickBooks',
          books_cents: billed,
        })
      }
    }

    // --- Per operator: bill amount and PDF.
    for (const a of b.assignments) {
      const bills = match.billsByAssignment.get(a.id) ?? []
      if (bills.length > 1) {
        add({
          kind: 'duplicate_document_number',
          key: `duplicate_document_number:bill:${a.id}`,
          severity: 'high',
          title: `${po(b)} · ${bills.length} bills for ${a.operator_name || 'one operator'}`,
          detail: `QuickBooks has ${bills.length} bills that match this operator (${bills
            .map((x) => `${x.doc_number ?? 'no number'} ${formatCents(x.total_cents)}`)
            .join(', ')}). The trip may be recorded twice.`,
          po_written: b.trip.po_written,
          ledger_trip_id: b.trip.id,
          ledger_label: 'Operator cost on the ledger',
          ledger_cents: assignmentCostCents(a),
          books_label: 'Bills in QuickBooks',
          books_cents: sumCents(bills.map((x) => x.total_cents)),
        })
        continue
      }
      const bill: BooksBill | undefined = bills[0]
      if (!bill) continue
      const cost = assignmentCostCents(a)
      if (bill.total_cents !== cost) {
        add({
          kind: 'bill_amount_differs',
          key: `bill_amount_differs:${a.id}`,
          severity: 'high',
          title: `${po(b)} · ${a.operator_name || 'operator'} is off by ${diffLabel(bill.total_cents, cost)}`,
          detail:
            a.final_cost_cents != null
              ? 'The bill in QuickBooks does not equal the operator\u2019s final invoice. Update the bill to the invoice amount.'
              : 'The bill in QuickBooks does not equal the quote, and the final invoice is not in yet.',
          po_written: b.trip.po_written,
          ledger_trip_id: b.trip.id,
          ledger_label: a.final_cost_cents != null ? 'Final invoice' : 'Quote',
          ledger_cents: cost,
          books_label: 'Bill in QuickBooks',
          books_cents: bill.total_cents,
        })
      }
      if (bill.has_attachment === false) {
        add({
          kind: 'bill_without_pdf',
          key: `bill_without_pdf:${a.id}`,
          severity: 'medium',
          title: `${po(b)} · ${a.operator_name || 'operator'} bill has no PDF`,
          detail: a.document_path
            ? 'The invoice is on file here but not attached to the bill in QuickBooks.'
            : 'No operator invoice on file here or in QuickBooks. Ask the operator for it.',
          po_written: b.trip.po_written,
          ledger_trip_id: b.trip.id,
          ledger_label: 'Bill amount',
          ledger_cents: cost,
          books_label: 'Bill in QuickBooks',
          books_cents: bill.total_cents,
        })
      }
    }

    // --- The client invoice itself.
    if (booksInvoices.length > 1) {
      add({
        kind: 'duplicate_document_number',
        key: `duplicate_document_number:invoice:${b.trip.id}`,
        severity: 'high',
        title: `${po(b)} · ${booksInvoices.length} client invoices`,
        detail: `QuickBooks has ${booksInvoices.length} invoices on this PO (${booksInvoices
          .map((x) => formatCents(x.total_cents))
          .join(', ')}). A deposit may have been booked as a second sale.`,
        po_written: b.trip.po_written,
        ledger_trip_id: b.trip.id,
        ledger_label: 'Invoiced on the ledger',
        ledger_cents: money.invoiced_cents,
        books_label: 'Invoiced in QuickBooks',
        books_cents: sumCents(booksInvoices.map((x) => x.total_cents)),
      })
    } else if (booksInvoices.length === 1) {
      const inv = booksInvoices[0]!
      if (money.invoiced_cents !== inv.total_cents) {
        add({
          kind: 'invoice_amount_differs',
          key: `invoice_amount_differs:${b.trip.id}`,
          severity: 'high',
          title: `${po(b)} · invoice is off by ${diffLabel(money.invoiced_cents, inv.total_cents)}`,
          detail: `${b.trip.client_name}: the ledger and QuickBooks disagree on the invoice amount.`,
          po_written: b.trip.po_written,
          ledger_trip_id: b.trip.id,
          ledger_label: 'Invoiced on the ledger',
          ledger_cents: money.invoiced_cents,
          books_label: 'Invoice in QuickBooks',
          books_cents: inv.total_cents,
        })
      }
      const sheetPaid =
        money.client_paid_cents >= money.invoiced_cents &&
        money.invoiced_cents > 0 &&
        !kindConfirmed(b.events, 'client_payment')
      if (sheetPaid && inv.balance_cents > 0) {
        add({
          kind: 'paid_on_sheet_open_in_quickbooks',
          key: `paid_on_sheet_open_in_quickbooks:${b.trip.id}`,
          severity: 'high',
          title: `${po(b)} · ${formatCents(inv.balance_cents)} still open in QuickBooks`,
          detail: `The old sheet says ${b.trip.client_name} paid. QuickBooks still shows a balance — the payment may have been booked as a new sale instead of against the invoice.`,
          po_written: b.trip.po_written,
          ledger_trip_id: b.trip.id,
          ledger_label: 'Paid per the old sheet',
          ledger_cents: money.client_paid_cents,
          books_label: 'Unpaid in QuickBooks',
          books_cents: inv.balance_cents,
        })
      }
    } else if (money.invoiced_cents > 0) {
      add({
        kind: 'invoice_missing_in_quickbooks',
        key: `invoice_missing_in_quickbooks:${b.trip.id}`,
        severity: 'high',
        title: `${po(b)} · no invoice in QuickBooks`,
        detail: `${b.trip.client_name}: the ledger shows ${formatCents(money.invoiced_cents)} invoiced, but QuickBooks has no invoice numbered with this PO.`,
        po_written: b.trip.po_written,
        ledger_trip_id: b.trip.id,
        ledger_label: 'Invoiced on the ledger',
        ledger_cents: money.invoiced_cents,
        books_label: 'Invoice in QuickBooks',
        books_cents: null,
      })
    }
  }

  // --- QuickBooks documents that match nothing.
  for (const inv of match.unmatchedInvoices) {
    if (!inRange(inv.txn_date, snapshot.from, snapshot.to)) continue
    add({
      kind: 'invoice_not_on_ledger',
      key: `invoice_not_on_ledger:${inv.id}`,
      severity: 'medium',
      title: `Invoice ${inv.doc_number ?? '(no number)'} · ${inv.customer ?? 'unknown client'}`,
      detail: 'This QuickBooks invoice does not match any trip. Its number may be mistyped, or the trip was never logged.',
      po_written: inv.doc_number,
      ledger_trip_id: null,
      ledger_label: 'On the ledger',
      ledger_cents: null,
      books_label: 'Invoice in QuickBooks',
      books_cents: inv.total_cents,
    })
  }
  for (const bill of match.unmatchedBills) {
    if (!inRange(bill.txn_date, snapshot.from, snapshot.to)) continue
    add({
      kind: 'bill_not_matched',
      key: `bill_not_matched:${bill.id}`,
      severity: 'low',
      title: `Bill ${bill.doc_number ?? '(no number)'} · ${bill.vendor ?? 'unknown vendor'}`,
      detail: 'This QuickBooks bill is numbered like a PO but matches no operator on any trip.',
      po_written: bill.doc_number,
      ledger_trip_id: null,
      ledger_label: 'On the ledger',
      ledger_cents: null,
      books_label: 'Bill in QuickBooks',
      books_cents: bill.total_cents,
    })
  }
  for (const doc of match.ambiguousDocs) {
    add({
      kind: 'po_needs_attention',
      key: `po_needs_attention:${doc.type}:${doc.id}`,
      severity: 'medium',
      title: `${doc.type} ${doc.doc_number} could be more than one trip`,
      detail: 'More than one trip fits this document number, so it was not matched to any of them.',
      po_written: doc.doc_number,
      ledger_trip_id: null,
      ledger_label: 'On the ledger',
      ledger_cents: null,
      books_label: 'In QuickBooks',
      books_cents: null,
    })
  }

  // --- Payments with no bank match, or applied to nothing.
  let unknownCleared = 0
  for (const p of snapshot.payments) {
    if (!inRange(p.txn_date, snapshot.from, snapshot.to)) continue
    const label = `${p.type === 'BillPayment' ? 'Bill payment' : p.type} · ${p.party ?? 'unknown'} · ${p.txn_date ?? ''}`
    if (p.cleared === 'unknown') unknownCleared += 1
    if (
      p.cleared === 'uncleared' &&
      p.txn_date != null &&
      daysBetween(p.txn_date, snapshot.as_of) > grace
    ) {
      add({
        kind: 'payment_without_feed_match',
        key: `payment_without_feed_match:${p.type}:${p.id}`,
        severity: 'high',
        title: label,
        detail: `Entered in QuickBooks ${daysBetween(p.txn_date, snapshot.as_of)} days ago and never matched to a bank or card line. If the real charge was also recorded, this payment is counted twice.`,
        po_written: null,
        ledger_trip_id: null,
        ledger_label: 'Matched to the bank',
        ledger_cents: 0,
        books_label: 'Payment in QuickBooks',
        books_cents: p.total_cents,
      })
    }
    if ((p.type === 'Payment' || p.type === 'BillPayment') && p.links.length === 0) {
      add({
        kind: 'payment_not_applied',
        key: `payment_not_applied:${p.type}:${p.id}`,
        severity: 'medium',
        title: label,
        detail:
          p.type === 'Payment'
            ? 'Money from a client that is not applied to any invoice.'
            : 'A payment to a vendor that is not applied to any bill.',
        po_written: null,
        ledger_trip_id: null,
        ledger_label: 'Applied',
        ledger_cents: 0,
        books_label: 'Payment in QuickBooks',
        books_cents: p.total_cents,
      })
    }
  }
  if (unknownCleared > 0) {
    skipped.push(
      `QuickBooks did not say whether ${unknownCleared} payment${unknownCleared === 1 ? ' was' : 's were'} matched to the bank.`,
    )
  }

  // --- The three totals. These use every trip, not just the date range,
  // because the QuickBooks balances are running totals.
  const all = ledgerTotals(bundles, settings)
  if (snapshot.funder_liability_cents == null) {
    skipped.push(`Funder balance: no balance read for "${settings.accounts.funder_liability}".`)
  } else if (all.funder_principal_open_cents !== snapshot.funder_liability_cents) {
    add({
      kind: 'funder_balance_differs',
      key: 'funder_balance_differs',
      severity: 'high',
      title: `Off by ${diffLabel(all.funder_principal_open_cents, snapshot.funder_liability_cents)}`,
      detail: `Advances not yet repaid on the ledger vs the "${settings.accounts.funder_liability}" account in QuickBooks.`,
      po_written: null,
      ledger_trip_id: null,
      ledger_label: 'Owed to the funder on the ledger',
      ledger_cents: all.funder_principal_open_cents,
      books_label: `"${settings.accounts.funder_liability}" in QuickBooks`,
      books_cents: snapshot.funder_liability_cents,
    })
  }

  if (snapshot.receivables_cents == null) {
    skipped.push('Receivables: QuickBooks did not return a receivables total.')
  } else if (all.receivable_cents !== snapshot.receivables_cents) {
    const count =
      snapshot.receivables_count != null
        ? ` The ledger has ${all.open_invoices} unpaid invoices; QuickBooks has ${snapshot.receivables_count}.`
        : ''
    add({
      kind: 'receivables_differ',
      key: 'receivables_differ',
      severity: 'high',
      title: `Off by ${diffLabel(all.receivable_cents, snapshot.receivables_cents)}`,
      detail: `Unpaid client invoices on the ledger vs accounts receivable in QuickBooks.${count}`,
      po_written: null,
      ledger_trip_id: null,
      ledger_label: 'Receivables on the ledger',
      ledger_cents: all.receivable_cents,
      books_label: 'Receivables in QuickBooks',
      books_cents: snapshot.receivables_cents,
    })
  }

  if (snapshot.gross_profit_cents == null) {
    skipped.push('Margin: QuickBooks did not return gross profit for these dates.')
  } else {
    const scopedTotals = ledgerTotals(scoped, settings)
    if (scopedTotals.margin_cents !== snapshot.gross_profit_cents) {
      add({
        kind: 'margin_differs',
        key: 'margin_differs',
        severity: 'high',
        title: `Off by ${diffLabel(scopedTotals.margin_cents, snapshot.gross_profit_cents)}`,
        detail: `Trip margin for ${scoped.length} trips flown ${snapshot.from ?? 'from the start'} to ${snapshot.to ?? snapshot.as_of} vs QuickBooks gross profit for the same dates.`,
        po_written: null,
        ledger_trip_id: null,
        ledger_label: 'Trip margin on the ledger',
        ledger_cents: scopedTotals.margin_cents,
        books_label: 'Gross profit in QuickBooks',
        books_cents: snapshot.gross_profit_cents,
      })
    }
  }

  const order = new Map(SYNC_KINDS.map((k, i) => [k.kind, i]))
  findings.sort(
    (a, b) =>
      (order.get(a.kind) ?? 99) - (order.get(b.kind) ?? 99) ||
      a.title.localeCompare(b.title),
  )
  return {
    ran_at_date: snapshot.as_of,
    source: snapshot.source,
    from: snapshot.from,
    to: snapshot.to,
    findings,
    skipped,
    trips_checked: scoped.length,
  }
}

/** Findings grouped by kind, in display order, empty groups left out. */
export function groupFindings(findings: SyncFinding[]): Array<{
  kind: SyncFindingKind
  title: string
  hint: string
  findings: SyncFinding[]
}> {
  return SYNC_KINDS.map((k) => ({
    ...k,
    findings: findings.filter((f) => f.kind === k.kind),
  })).filter((g) => g.findings.length > 0)
}
