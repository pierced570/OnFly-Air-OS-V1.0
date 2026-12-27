/**
 * Vendor tax paperwork: the W-9 and the year-end 1099.
 *
 *   The rule: a W-9 is on file before a vendor's first payment, and what
 *   each vendor was paid in a calendar year is added up for the 1099.
 *
 * The ledger never makes a payment, so the rule is held at the two places a
 * person acts: the exceptions queue lists every vendor with no W-9 on file,
 * and the funding choice for a bill waits until that vendor's W-9 is in.
 *
 * A vendor is known by name. `vendorKey` is the name with case, punctuation
 * and company endings ("LLC", "Inc") taken off, so "Example Air LLC" and
 * "example air" are one vendor. A W-9 belongs to one name: a shorter or
 * longer form of a name is pointed out to a person, never assumed to be the
 * same company.
 *
 * Pure: no clock, no I/O. Dates are UTC calendar dates passed in.
 */

import { billDueDate } from './cash'
import { assignmentCostCents, eventsOfKind, operatorPaidByAssignment } from './math'
import type { Cents } from './money'
import {
  normalizePartyName,
  samePartyName,
  type IsoDate,
  type IsoInstant,
  type LedgerBundle,
  type OperatorAssignment,
} from './types'

/** What the ledger keeps about one vendor's tax paperwork. */
export type VendorTaxRecord = {
  /** The vendor's name as `vendorKey` writes it. One record per key. */
  vendor_key: string
  /** The name as people write it. */
  display_name: string
  w9_on_file: boolean
  /** The day the W-9 came in. Null while there is none. */
  w9_received_on: IsoDate | null
  /**
   * Does not get a 1099 (a corporation, for one). Only the 1099 table looks
   * at this: a W-9 is still wanted before the first payment.
   */
  exempt: boolean
  updated_by: string | null
  updated_at: IsoInstant | null
}

/** The first year the higher 1099 amount applies to. */
const HIGHER_1099_FROM_YEAR = 2026

/**
 * A year's payments of this much or more get a 1099: $600 for payments made
 * through 2025, $2,000 for payments made in 2026. From 2027 the $2,000 rises
 * with inflation and that figure is not known here, so $2,000 is used and
 * `thresholdNeedsChecking` says to confirm it with the accountant.
 */
export function reportableThresholdCents(year: number): Cents {
  return year >= HIGHER_1099_FROM_YEAR ? 200_000 : 60_000
}

/** True for a year whose 1099 amount rises with inflation (2027 and later). */
export function thresholdNeedsChecking(year: number): boolean {
  return year > HIGHER_1099_FROM_YEAR
}

/** The key a vendor is filed under. Empty when there is no name at all. */
export function vendorKey(name: string | null | undefined): string {
  const raw = String(name ?? '').replace(/\s+/g, ' ').trim()
  // A name that is nothing but punctuation or a company ending still counts
  // as a name, so it can be told apart from "no name".
  return normalizePartyName(raw) || raw.toLowerCase()
}

/** The record for a vendor, by name. Null when nothing has been recorded. */
export function vendorTaxFor(
  records: VendorTaxRecord[],
  name: string | null | undefined,
): VendorTaxRecord | null {
  const key = vendorKey(name)
  if (!key) return null
  return records.find((r) => r.vendor_key === key) ?? null
}

export function hasW9(
  records: VendorTaxRecord[],
  name: string | null | undefined,
): boolean {
  return vendorTaxFor(records, name)?.w9_on_file === true
}

// ---------------------------------------------------------------------------
// Who still needs a W-9

/**
 * `bill_waiting`    — a bill for this vendor is not paid in full yet. Get the
 *                     W-9 before it is paid.
 * `paid_without_w9` — every bill is paid, and no W-9 was ever recorded. Too
 *                     late to hold the payment; the W-9 is still needed.
 */
export type W9Reason = 'bill_waiting' | 'paid_without_w9'

export type VendorNeedingW9 = {
  vendor_key: string
  operator_name: string
  reason: W9Reason
  /** Bills not paid in full, including one with nothing paid on it yet. */
  unpaid_bills: number
  /** What is still to pay on those bills. */
  unpaid_cents: Cents
  /** The earliest due date among the unpaid bills. */
  earliest_due: IsoDate | null
  /** Bills that already have money paid on them. */
  paid_bills: number
  /** Money already paid to this vendor with no W-9 on file. */
  paid_cents: Cents
  /**
   * A vendor with a W-9 on file whose name is a shorter or longer form of
   * this one. A hint for a person; it does not count as this vendor's W-9.
   */
  similar_on_file: string | null
}

/**
 * Every vendor with no W-9 on file that has a bill waiting or has already
 * been paid. Bills waiting come first, earliest due date first; then vendors
 * paid without a W-9, largest amount first. Operators with no name are left
 * out: there is nothing to file a W-9 under.
 */
export function vendorsNeedingW9(
  bundles: LedgerBundle[],
  records: VendorTaxRecord[],
): VendorNeedingW9[] {
  const onFile = new Set(records.filter((r) => r.w9_on_file).map((r) => r.vendor_key))
  const rows = new Map<string, VendorNeedingW9>()

  for (const bundle of bundles) {
    const paidBy = operatorPaidByAssignment(bundle.assignments, bundle.events)
    for (const a of bundle.assignments) {
      const key = vendorKey(a.operator_name)
      if (!key || onFile.has(key)) continue
      const paid = Math.max(0, paidBy.get(a.id) ?? 0)
      const open = Math.max(0, assignmentCostCents(a) - paid)
      // Not paid in full, or nothing paid on it at all yet.
      const waiting = open > 0 || paid === 0

      const row = rows.get(key) ?? {
        vendor_key: key,
        operator_name: a.operator_name.trim(),
        reason: 'paid_without_w9' as W9Reason,
        unpaid_bills: 0,
        unpaid_cents: 0,
        earliest_due: null,
        paid_bills: 0,
        paid_cents: 0,
        similar_on_file: null,
      }
      if (waiting) {
        row.reason = 'bill_waiting'
        row.unpaid_bills += 1
        row.unpaid_cents += open
        const due = billDueDate(bundle, a)
        if (due && (!row.earliest_due || due < row.earliest_due)) row.earliest_due = due
      }
      if (paid > 0) {
        row.paid_bills += 1
        row.paid_cents += paid
      }
      rows.set(key, row)
    }
  }

  const filed = records.filter((r) => r.w9_on_file)
  const out = [...rows.values()].map((row) => ({
    ...row,
    similar_on_file:
      filed.find((r) => samePartyName(r.display_name || r.vendor_key, row.operator_name))
        ?.display_name ?? null,
  }))
  const rank = (v: VendorNeedingW9) => (v.reason === 'bill_waiting' ? 0 : 1)
  return out.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.reason === 'bill_waiting'
        ? (a.earliest_due ?? '9999-12-31').localeCompare(b.earliest_due ?? '9999-12-31') ||
          b.unpaid_cents - a.unpaid_cents
        : b.paid_cents - a.paid_cents) ||
      a.operator_name.localeCompare(b.operator_name),
  )
}

// ---------------------------------------------------------------------------
// The funding choice waits for the W-9

/** Whether a funding choice may be made, and if not, why, in plain words. */
export type FundingGate =
  | { ok: true }
  | {
      ok: false
      reason: string
      /** The operator whose W-9 is missing. Null when the bill has no name on it. */
      operator_name: string | null
    }

/** A funding choice for an operator's bill is allowed once their W-9 is on file. */
export function canChooseFunding(
  assignment: Pick<OperatorAssignment, 'operator_name'>,
  records: VendorTaxRecord[],
): FundingGate {
  const name = assignment.operator_name.trim()
  if (!vendorKey(name)) {
    return {
      ok: false,
      reason:
        'This bill has no operator name, so there is no W-9 to check. Name the operator on the trip first.',
      operator_name: null,
    }
  }
  if (hasW9(records, name)) return { ok: true }
  return {
    ok: false,
    reason: `No W-9 on file for ${name}. Get one before this bill is paid.`,
    operator_name: name,
  }
}

/**
 * The same question for one bill on a trip. When one funding choice covers
 * the whole trip, changing it decides for every operator on the trip, so
 * every one of them needs a W-9 on file.
 */
export function fundingHold(
  bundle: LedgerBundle,
  assignmentId: string,
  records: VendorTaxRecord[],
): FundingGate {
  const assignment = bundle.assignments.find((a) => a.id === assignmentId)
  if (!assignment) return { ok: true }
  const own = bundle.fundings.some((f) => f.assignment_id === assignmentId)
  const wholeTrip = !own && bundle.fundings.some((f) => f.assignment_id == null)
  const covered = wholeTrip
    ? [assignment, ...bundle.assignments.filter((a) => a.id !== assignmentId)]
    : [assignment]
  for (const a of covered) {
    const gate = canChooseFunding(a, records)
    if (!gate.ok) return gate
  }
  return { ok: true }
}

// ---------------------------------------------------------------------------
// 1099 totals

export type Vendor1099Total = {
  /** Empty for payments to an operator with no name. */
  vendor_key: string
  operator_name: string
  /** Everything paid to this vendor in the year. */
  paid_cents: Cents
  /** How many payments that is. */
  payments: number
  /**
   * The part of `paid_cents` with no payment date: the old sheet's "paid"
   * ticks, counted in the year the trip flew. Zero when every payment counted
   * carries its own date.
   */
  undated_cents: Cents
  w9_on_file: boolean
  exempt: boolean
  /** Paid at least `reportableThresholdCents(year)` in the year, and not exempt. */
  reportable: boolean
}

function yearOf(date: string | null | undefined): string | null {
  const m = /^(\d{4})-\d{2}-\d{2}/.exec(String(date ?? ''))
  return m ? m[1]! : null
}

/**
 * What each vendor was paid in one calendar year, largest first.
 *
 * Only money that moved counts: payments of an operator's bill. A bill, a
 * quote or a funder's advance is not a payment. Money an operator sent back
 * is not taken off.
 *
 * A payment counts in the year of its payment date (a UTC calendar date). A
 * payment with no date of its own (the old sheet never recorded one) counts
 * in the year the trip flew and is also added to `undated_cents`, so the
 * screen can say how much of the total rests on that.
 */
export function totals1099(
  bundles: LedgerBundle[],
  records: VendorTaxRecord[],
  year: number,
): Vendor1099Total[] {
  if (!Number.isInteger(year)) return []
  const wanted = String(year).padStart(4, '0')
  const threshold = reportableThresholdCents(year)
  const byKey = new Map(records.map((r) => [r.vendor_key, r]))
  const totals = new Map<string, Vendor1099Total>()

  for (const bundle of bundles) {
    const byId = new Map(bundle.assignments.map((a) => [a.id, a]))
    const first = [...bundle.assignments].sort((a, b) => a.slot - b.slot)[0]
    for (const e of eventsOfKind(bundle.events, 'operator_payment')) {
      const paidOn = yearOf(e.occurred_on)
      const counted = paidOn ?? yearOf(bundle.trip.flight_date)
      if (counted !== wanted) continue
      // A payment tied to the trip but to no operator is the first operator's.
      const a = (e.assignment_id ? byId.get(e.assignment_id) : undefined) ?? first
      const name = a?.operator_name.trim() || e.party?.trim() || ''
      const key = vendorKey(name)
      const record = key ? byKey.get(key) : undefined
      const row = totals.get(key) ?? {
        vendor_key: key,
        operator_name: record?.display_name || name,
        paid_cents: 0,
        payments: 0,
        undated_cents: 0,
        w9_on_file: record?.w9_on_file === true,
        exempt: record?.exempt === true,
        reportable: false,
      }
      row.paid_cents += e.amount_cents
      row.payments += 1
      if (!paidOn) row.undated_cents += e.amount_cents
      totals.set(key, row)
    }
  }

  return [...totals.values()]
    .map((row) => ({
      ...row,
      reportable: row.paid_cents >= threshold && !row.exempt,
    }))
    .sort(
      (a, b) =>
        b.paid_cents - a.paid_cents || a.operator_name.localeCompare(b.operator_name),
    )
}
