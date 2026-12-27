/**
 * Operator invoice intake.
 *
 * An operator's invoice arrives (email, upload box, or handed in from the
 * operator app). Its fields are read once — operator, PO, tail, invoice
 * number, amount, due date — and matched to the open operator assignment.
 *
 * Accepted on its own when the PO and operator match and the amount is
 * within the allowed distance from the quote. Everything else goes to the
 * exceptions queue with a plain reason. Nothing is ever matched on a guess.
 *
 * Rule: the bill equals the final invoice. Accepting an invoice sets the
 * assignment's final cost to the invoice amount.
 */

import { formatBps, formatCents, parseCents, varianceBps, type Bps, type Cents } from './money'
import { matchDocNumber, normalizePo } from './poKey'
import {
  samePartyName,
  type IsoDate,
  type IsoInstant,
  type LedgerBundle,
  type LedgerSettings,
  type OperatorAssignment,
} from './types'

export type ParsedOperatorInvoice = {
  operator_name: string | null
  po_text: string | null
  tail: string | null
  invoice_number: string | null
  amount_cents: Cents | null
  due_date: IsoDate | null
}

export const EMPTY_PARSED_INVOICE: ParsedOperatorInvoice = {
  operator_name: null,
  po_text: null,
  tail: null,
  invoice_number: null,
  amount_cents: null,
  due_date: null,
}

export type IntakeReason =
  | 'no_po_match'
  | 'po_ambiguous'
  | 'duplicate_invoice_number'
  | 'amount_variance'
  | 'second_invoice_one_operator'
  | 'extra_invoice'
  | 'operator_mismatch'
  | 'missing_amount'
  | 'no_quote_to_compare'

export const INTAKE_REASON_LABELS: Record<IntakeReason, string> = {
  no_po_match: 'No matching PO',
  po_ambiguous: 'PO matches more than one trip',
  duplicate_invoice_number: 'Duplicate invoice number',
  amount_variance: 'Amount is off from the quote',
  second_invoice_one_operator: 'Second invoice on a one-operator trip',
  extra_invoice: 'Every operator already has an invoice',
  operator_mismatch: 'Operator does not match the trip',
  missing_amount: 'No amount on the invoice',
  no_quote_to_compare: 'No quote to compare against',
}

export type IntakeTarget = {
  ledger_trip_id: string
  assignment_id: string
  po_written: string
  operator_name: string
  slot: number
  quoted_cost_cents: Cents
}

export type IntakeDecision =
  | {
      outcome: 'auto_accept'
      target: IntakeTarget
      variance_bps: Bps
      message: string
    }
  | {
      outcome: 'exception'
      reason: IntakeReason
      /** One plain sentence for the person working the queue. */
      message: string
      /** The assignment this most likely belongs to, when there is one. */
      suggestion: IntakeTarget | null
      variance_bps: Bps | null
    }

export type IntakeInput = {
  parsed: ParsedOperatorInvoice
  /** Trip spine id when the invoice was handed in against a known trip. */
  trip_id?: string | null
  bundles: LedgerBundle[]
  settings: Pick<LedgerSettings, 'invoice_variance_bps'>
}

function cleanTail(tail: string | null | undefined): string {
  return String(tail ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
}

/** "INV-0077", "inv 77" and "INV77" are the same invoice number. */
function cleanInvoiceNumber(n: string | null | undefined): string {
  const runs = String(n ?? '')
    .toUpperCase()
    .match(/[A-Z]+|[0-9]+/g)
  if (!runs) return ''
  return runs
    .map((run) => (/^[0-9]+$/.test(run) ? run.replace(/^0+(?=[0-9])/, '') : run))
    .join('')
}

function targetOf(bundle: LedgerBundle, a: OperatorAssignment): IntakeTarget {
  return {
    ledger_trip_id: bundle.trip.id,
    assignment_id: a.id,
    po_written: bundle.trip.po_written,
    operator_name: a.operator_name,
    slot: a.slot,
    quoted_cost_cents: a.quoted_cost_cents,
  }
}

/** An invoice is on record for this operator (not just a sheet amount). */
function hasInvoiceOnRecord(a: OperatorAssignment): boolean {
  return (
    a.final_cost_cents != null &&
    Boolean(a.operator_invoice_number || a.document_path)
  )
}

function exception(
  reason: IntakeReason,
  message: string,
  suggestion: IntakeTarget | null = null,
  variance: Bps | null = null,
): IntakeDecision {
  return { outcome: 'exception', reason, message, suggestion, variance_bps: variance }
}

/**
 * When the PO gives no match, offer the single open assignment that fits on
 * operator plus tail or amount. A suggestion only — a person confirms it.
 */
function suggestWithoutPo(input: IntakeInput): IntakeTarget | null {
  const { parsed, bundles, settings } = input
  const scored: Array<{ score: number; target: IntakeTarget }> = []
  for (const bundle of bundles) {
    for (const a of bundle.assignments) {
      if (hasInvoiceOnRecord(a)) continue
      let score = 0
      if (samePartyName(a.operator_name, parsed.operator_name)) score += 2
      if (parsed.tail && cleanTail(a.tail) === cleanTail(parsed.tail)) score += 2
      if (parsed.amount_cents != null && a.quoted_cost_cents > 0) {
        const v = varianceBps(parsed.amount_cents, a.quoted_cost_cents)
        if (v != null && v <= settings.invoice_variance_bps) score += 1
      }
      if (score >= 3) scored.push({ score, target: targetOf(bundle, a) })
    }
  }
  if (!scored.length) return null
  scored.sort((x, y) => y.score - x.score)
  const best = scored[0]!
  // Two equally good fits is not a suggestion.
  if (scored[1] && scored[1].score === best.score) return null
  return best.target
}

/** Decide what happens to one operator invoice. Pure: changes nothing. */
export function decideOperatorInvoice(input: IntakeInput): IntakeDecision {
  const { parsed, bundles, settings } = input

  // 1. The same invoice number from the same operator is never taken twice.
  const wanted = cleanInvoiceNumber(parsed.invoice_number)
  if (wanted) {
    for (const bundle of bundles) {
      for (const a of bundle.assignments) {
        if (cleanInvoiceNumber(a.operator_invoice_number) !== wanted) continue
        if (
          parsed.operator_name &&
          !samePartyName(a.operator_name, parsed.operator_name)
        ) {
          continue
        }
        return exception(
          'duplicate_invoice_number',
          `Invoice ${parsed.invoice_number} from ${a.operator_name || 'this operator'} is already on PO ${bundle.trip.po_written || '(none)'}.`,
          targetOf(bundle, a),
        )
      }
    }
  }

  // 2. Find the trip.
  let bundle: LedgerBundle | null = null
  let slotHint: number | null = null
  if (input.trip_id) {
    bundle = bundles.find((b) => b.trip.trip_id === input.trip_id) ?? null
  }
  if (!bundle) {
    const po = normalizePo(parsed.po_text)
    if (!po.key) {
      return exception(
        'no_po_match',
        po.written
          ? `"${po.written}" is not a PO we can read.`
          : 'No PO on the invoice.',
        suggestWithoutPo(input),
      )
    }
    const byKey = new Map<string, LedgerBundle[]>()
    for (const b of bundles) {
      if (!b.trip.po_key) continue
      const list = byKey.get(b.trip.po_key) ?? []
      list.push(b)
      byKey.set(b.trip.po_key, list)
    }
    const match = matchDocNumber(parsed.po_text, (k) => byKey.has(k))
    if (match.kind === 'none') {
      return exception(
        'no_po_match',
        `PO ${po.written} does not match any trip.`,
        suggestWithoutPo(input),
      )
    }
    if (match.kind === 'ambiguous') {
      return exception(
        'po_ambiguous',
        `PO ${po.written} could be more than one trip. Pick the right one.`,
      )
    }
    const hits = byKey.get(match.key) ?? []
    if (hits.length !== 1) {
      return exception(
        'po_ambiguous',
        `${hits.length} trips share PO ${po.written}. Pick the right one.`,
      )
    }
    bundle = hits[0]!
    slotHint = match.slot > 1 ? match.slot : null
  }

  // 3. Find the operator on that trip.
  const list = [...bundle.assignments].sort((a, b) => a.slot - b.slot)
  const poLabel = bundle.trip.po_written || '(no PO)'
  if (!list.length) {
    return exception(
      'operator_mismatch',
      `PO ${poLabel} has no operator on it yet.`,
    )
  }
  const bySlot = slotHint ? (list.find((a) => a.slot === slotHint) ?? null) : null
  const byName = list.filter((a) =>
    samePartyName(a.operator_name, parsed.operator_name),
  )
  const byTail = parsed.tail
    ? list.filter((a) => cleanTail(a.tail) === cleanTail(parsed.tail))
    : []
  const pool = byName.length ? byName : byTail
  const firstOpen = list.find((a) => !hasInvoiceOnRecord(a)) ?? list[0]!

  let chosen: OperatorAssignment | null = null
  if (bySlot) {
    if (!parsed.operator_name || pool.includes(bySlot)) chosen = bySlot
  } else if (pool.length) {
    chosen = pool.find((a) => !hasInvoiceOnRecord(a)) ?? pool[0]!
  }
  if (!chosen) {
    const names = list.map((a) => a.operator_name || 'unnamed').join(' and ')
    return exception(
      'operator_mismatch',
      parsed.operator_name
        ? `Invoice is from ${parsed.operator_name}, but PO ${poLabel} is assigned to ${names}.`
        : `Could not tell which operator sent this. PO ${poLabel} is assigned to ${names}.`,
      targetOf(bundle, bySlot ?? firstOpen),
    )
  }
  const target = targetOf(bundle, chosen)

  // 4. One invoice per operator.
  if (hasInvoiceOnRecord(chosen)) {
    const existing = chosen.operator_invoice_number
      ? `invoice ${chosen.operator_invoice_number}`
      : 'an invoice'
    return list.length === 1
      ? exception(
          'second_invoice_one_operator',
          `PO ${poLabel} has one operator and already has ${existing}.`,
          target,
        )
      : exception(
          'extra_invoice',
          `${chosen.operator_name || 'This operator'} already has ${existing} on PO ${poLabel}.`,
          target,
        )
  }

  // 5. The amount must be close to the quote.
  if (parsed.amount_cents == null || parsed.amount_cents <= 0) {
    return exception(
      'missing_amount',
      'Could not read the invoice amount. Type it in to continue.',
      target,
    )
  }
  const variance = varianceBps(parsed.amount_cents, chosen.quoted_cost_cents)
  if (variance == null) {
    return exception(
      'no_quote_to_compare',
      `No quote on record for ${chosen.operator_name || 'this operator'} to compare ${formatCents(parsed.amount_cents)} against.`,
      target,
    )
  }
  if (variance > settings.invoice_variance_bps) {
    const higher = parsed.amount_cents > chosen.quoted_cost_cents
    return exception(
      'amount_variance',
      `Invoice is ${formatCents(parsed.amount_cents)}; the quote was ${formatCents(chosen.quoted_cost_cents)} (${formatBps(variance)} ${higher ? 'higher' : 'lower'}). The limit is ${formatBps(settings.invoice_variance_bps)}.`,
      target,
      variance,
    )
  }
  return {
    outcome: 'auto_accept',
    target,
    variance_bps: variance,
    message:
      variance === 0
        ? `Matches PO ${poLabel} and the quote exactly.`
        : `Matches PO ${poLabel}; ${formatBps(variance)} from the quote.`,
  }
}

/**
 * Record an accepted invoice on its assignment. The bill equals the final
 * invoice: the final cost becomes the invoice amount, whatever was quoted.
 */
export function applyAcceptedInvoice(
  assignment: OperatorAssignment,
  parsed: ParsedOperatorInvoice,
  doc: { bucket: string | null; path: string | null },
  at: IsoInstant,
): OperatorAssignment {
  if (parsed.amount_cents == null || parsed.amount_cents <= 0) {
    throw new Error('An invoice needs an amount before it can be accepted.')
  }
  return {
    ...assignment,
    final_cost_cents: parsed.amount_cents,
    operator_invoice_number:
      parsed.invoice_number?.trim() || assignment.operator_invoice_number,
    invoice_due_date: parsed.due_date ?? assignment.invoice_due_date,
    invoice_received_at: at,
    document_bucket: doc.path ? doc.bucket : assignment.document_bucket,
    document_path: doc.path ?? assignment.document_path,
    tail: assignment.tail ?? (parsed.tail ? cleanTail(parsed.tail) : null),
  }
}

// ---------------------------------------------------------------------------
// The inbox

export type InboxSource = 'upload' | 'email' | 'operator_app'
export type InboxStatus = 'new' | 'accepted' | 'dismissed'

export type InboxItem = {
  id: string
  received_at: IsoInstant
  source: InboxSource
  /** Set by a person's accept or dismiss — the one typed state in the ledger. */
  status: InboxStatus
  file_name: string | null
  mime_type: string | null
  storage_bucket: string | null
  storage_path: string | null
  email_from: string | null
  email_subject: string | null
  email_text: string | null
  /** Trip spine id, when the operator app attached it to a trip. */
  trip_id: string | null
  /** The trip document it came from, when handed in from the operator app. */
  document_id: string | null
  parsed: ParsedOperatorInvoice
  matched_ledger_trip_id: string | null
  matched_assignment_id: string | null
  resolved_by: string | null
  resolved_at: IsoInstant | null
  resolution_note: string | null
  /** Stable identity of the source, so the same thing is never queued twice. */
  dedupe_key: string | null
}

type LooseRecord = Record<string, unknown>

function asRecord(v: unknown): LooseRecord | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as LooseRecord) : null
}

function text(v: unknown): string | null {
  if (v == null) return null
  const s = String(v).trim()
  return s || null
}

function isoDate(v: unknown): IsoDate | null {
  const s = text(v)
  if (!s) return null
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s)
  return m ? m[1]! : null
}

/**
 * Read the fields an operator typed in the operator app. They ride in the
 * trip document's `meta` (in memory) or `parsed` (database) object.
 */
export function parsedFromOperatorMeta(meta: unknown): ParsedOperatorInvoice {
  const m = asRecord(meta) ?? {}
  const amount = m.amount_cents != null ? Number(m.amount_cents) : null
  return {
    operator_name: text(m.operator_name),
    po_text: text(m.po ?? m.po_number ?? m.po_text),
    tail: text(m.tail ?? m.tail_number),
    invoice_number: text(m.invoice_number),
    amount_cents:
      amount != null && Number.isFinite(amount)
        ? Math.round(amount)
        : parseCents(m.amount as string | number | null | undefined),
    due_date: isoDate(m.due_date),
  }
}

export type TripDocumentLike = {
  id?: unknown
  kind?: unknown
  title?: unknown
  at?: unknown
  url?: unknown
  meta?: unknown
  parsed?: unknown
}

/**
 * Operator invoices handed in from the operator app arrive as trip documents
 * with kind `operator_invoice`. Turn them into inbox items.
 */
export function inboxItemsFromTripDocuments(
  trips: Array<{
    id: string
    po?: string | null
    documents?: readonly unknown[] | null
  }>,
  storageBucket = 'trip-docs',
): InboxItem[] {
  const out: InboxItem[] = []
  for (const trip of trips) {
    for (const raw of trip.documents ?? []) {
      const doc = asRecord(raw) as TripDocumentLike | null
      if (!doc || doc.kind !== 'operator_invoice') continue
      const id = text(doc.id)
      if (!id) continue
      const meta = asRecord(doc.meta) ?? asRecord(doc.parsed) ?? {}
      const parsed = parsedFromOperatorMeta(meta)
      const url = text(doc.url)
      // A stored file is a bucket path; inline photos and stubs are not.
      const stored =
        text(meta.storage_path) ??
        text(meta.path) ??
        (url && !/^(data:|blob:|https?:|[a-z_]+:)/i.test(url) ? url : null)
      out.push({
        id: `doc:${id}`,
        received_at: text(doc.at) ?? new Date(0).toISOString(),
        source: 'operator_app',
        status: 'new',
        file_name: text(doc.title) ?? text(meta.file_name),
        mime_type: text(meta.mime_type),
        storage_bucket: stored ? (text(meta.storage_bucket) ?? storageBucket) : null,
        storage_path: stored,
        email_from: null,
        email_subject: null,
        email_text: null,
        trip_id: trip.id,
        document_id: id,
        parsed: { ...parsed, po_text: parsed.po_text ?? text(trip.po) },
        matched_ledger_trip_id: null,
        matched_assignment_id: null,
        resolved_by: null,
        resolved_at: null,
        resolution_note: null,
        dedupe_key: `doc:${id}`,
      })
    }
  }
  return out
}

/**
 * Merge inbox sources. A stored row wins over a freshly derived one with the
 * same identity, so a decision already made is never shown as new again.
 */
export function mergeInbox(stored: InboxItem[], derived: InboxItem[]): InboxItem[] {
  const seen = new Set<string>()
  const out: InboxItem[] = []
  for (const item of [...stored, ...derived]) {
    const key = item.dedupe_key ?? item.id
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out.sort((a, b) => b.received_at.localeCompare(a.received_at))
}
