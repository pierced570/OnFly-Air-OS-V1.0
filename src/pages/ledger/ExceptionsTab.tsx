/**
 * Money → Exceptions. The daily work queue: operator invoices that could not
 * be accepted on their own, operators who still need a W-9, and anything the
 * last check against QuickBooks found. An invoice that matches its PO and
 * quote never shows up here.
 */

import { useMemo, useRef, useState } from 'react'
import {
  INTAKE_REASON_LABELS,
  formatBps,
  formatCents,
  searchTripRows,
  type InboxItem,
  type ParsedOperatorInvoice,
  type TripRow,
  type VendorNeedingW9,
} from '@/domain/ledger'
import {
  acceptInboxItem,
  addInboxUpload,
  decideInboxItem,
  dismissInboxItem,
  inboxFileUrl,
  reopenInboxItem,
  updateInboxParsed,
  type ActionResult,
  type LedgerState,
} from '@/lib/ledgerStore'
import {
  ResultNote,
  W9Action,
  centsFromInput,
  centsToInput,
  formatDay,
  useAction,
} from '@/pages/ledger/ledgerUi'
import { MailboxCard } from '@/pages/ledger/MailboxCard'

const SOURCE_LABELS: Record<InboxItem['source'], string> = {
  upload: 'Uploaded',
  email: 'Forwarded email',
  operator_app: 'From the operator app',
}

type Draft = {
  operator_name: string
  po_text: string
  invoice_number: string
  amount: string
  due_date: string
  tail: string
}

function draftOf(p: ParsedOperatorInvoice): Draft {
  return {
    operator_name: p.operator_name ?? '',
    po_text: p.po_text ?? '',
    invoice_number: p.invoice_number ?? '',
    amount: centsToInput(p.amount_cents),
    due_date: p.due_date ?? '',
    tail: p.tail ?? '',
  }
}

function parsedOf(d: Draft): ParsedOperatorInvoice {
  const text = (s: string) => s.trim() || null
  return {
    operator_name: text(d.operator_name),
    po_text: text(d.po_text),
    invoice_number: text(d.invoice_number),
    amount_cents: centsFromInput(d.amount),
    due_date: /^\d{4}-\d{2}-\d{2}$/.test(d.due_date) ? d.due_date : null,
    tail: text(d.tail),
  }
}

function UploadBox({ canEdit }: { canEdit: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<Array<{ name: string; result: ActionResult }>>([])

  async function take(files: FileList | File[] | null) {
    const list = files ? Array.from(files) : []
    if (!list.length) return
    setBusy(true)
    const out: Array<{ name: string; result: ActionResult }> = []
    for (const file of list) {
      out.push({ name: file.name, result: await addInboxUpload(file) })
    }
    setResults(out)
    setBusy(false)
    if (input.current) input.current.value = ''
  }

  return (
    <>
      <label
        className={`lgr-drop ${over ? 'is-over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          if (canEdit) void take(e.dataTransfer.files)
        }}
      >
        <input
          ref={input}
          type="file"
          accept="application/pdf,image/*,.pdf,.txt,.eml"
          multiple
          disabled={!canEdit || busy}
          onChange={(e) => void take(e.target.files)}
        />
        <b>{busy ? 'Reading…' : 'Add an operator invoice'}</b>
        <span>
          {canEdit
            ? 'Tap to choose a PDF or take a photo. If it matches a PO and the quote, it is filed on its own.'
            : 'Sign in to add invoices.'}
        </span>
      </label>
      {results.map((r) => (
        <div
          key={r.name}
          className={`lgr-notice ${r.result.ok ? 'lgr-notice--good' : 'lgr-notice--bad'}`}
          role="status"
        >
          <span>
            <b>{r.name}</b> — {r.result.message}
          </span>
        </div>
      ))}
    </>
  )
}

function InboxCard({ state, item, rows }: { state: LedgerState; item: InboxItem; rows: TripRow[] }) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(item.parsed))
  const [picking, setPicking] = useState(false)
  const [pickQuery, setPickQuery] = useState('')
  const [dismissing, setDismissing] = useState(false)
  const [note, setNote] = useState('')
  const action = useAction()

  const decision = decideInboxItem(item)
  const target = decision.outcome === 'auto_accept' ? decision.target : decision.suggestion
  const dirty = JSON.stringify(draftOf(item.parsed)) !== JSON.stringify(draft)
  const picks = useMemo(
    () =>
      picking && pickQuery.trim().length >= 2
        ? searchTripRows(rows, pickQuery)
            .slice(0, 6)
            .flatMap((r) => r.bundle.assignments.map((a) => ({ row: r, a })))
        : [],
    [picking, pickQuery, rows],
  )

  const set = (key: keyof Draft) => (e: { target: { value: string } }) =>
    setDraft((d) => ({ ...d, [key]: e.target.value }))

  async function openFile() {
    const url = await inboxFileUrl(item)
    if (url) window.open(url, '_blank', 'noopener')
    return url
      ? ({ ok: true } as ActionResult)
      : ({ ok: false, message: 'There is no file to open for this one.' } as ActionResult)
  }

  return (
    <div className="lgr-glass lgr-card">
      <div className="lgr-trip-top">
        <div style={{ minWidth: 0 }}>
          <div className="lgr-client" style={{ marginTop: 0 }}>
            {item.file_name || item.email_subject || 'Operator invoice'}
          </div>
          <div className="lgr-meta">
            {SOURCE_LABELS[item.source]} · {formatDay(item.received_at)}
            {item.email_from ? ` · ${item.email_from}` : ''}
          </div>
        </div>
        <span className={`lgr-chip ${decision.outcome === 'auto_accept' ? 'lgr-chip--green' : 'lgr-chip--gold'}`}>
          {decision.outcome === 'auto_accept' ? 'Ready to accept' : INTAKE_REASON_LABELS[decision.reason]}
        </span>
      </div>

      <div className="lgr-meta" style={{ marginTop: 0, color: 'var(--lgr-ink)' }}>
        {decision.message}
      </div>

      <div className="lgr-form lgr-form--3">
        <label className="lgr-field">
          <span>PO</span>
          <input className="lgr-input lgr-mono" value={draft.po_text} onChange={set('po_text')} autoCapitalize="characters" />
        </label>
        <label className="lgr-field">
          <span>Amount</span>
          <input className="lgr-input lgr-input--money" inputMode="decimal" placeholder="0.00" value={draft.amount} onChange={set('amount')} />
        </label>
        <label className="lgr-field full">
          <span>Operator</span>
          <input className="lgr-input" value={draft.operator_name} onChange={set('operator_name')} />
        </label>
        <label className="lgr-field">
          <span>Invoice number</span>
          <input className="lgr-input lgr-mono" value={draft.invoice_number} onChange={set('invoice_number')} />
        </label>
        <label className="lgr-field">
          <span>Due date</span>
          <input className="lgr-input" type="date" value={draft.due_date} onChange={set('due_date')} />
        </label>
        <label className="lgr-field">
          <span>Tail</span>
          <input className="lgr-input lgr-mono" value={draft.tail} onChange={set('tail')} autoCapitalize="characters" />
        </label>
      </div>

      {target ? (
        <div className="lgr-pair">
          <div>
            <div className="k">{decision.outcome === 'auto_accept' ? 'Matches' : 'Best guess'}</div>
            <div className="v" style={{ fontFamily: 'var(--ofa-font)' }}>
              <span className="lgr-mono lgr-gold">{target.po_written || 'No PO'}</span> · {target.operator_name || 'operator'}
            </div>
          </div>
          <div>
            <div className="k">Quoted</div>
            <div className="v">
              {formatCents(target.quoted_cost_cents)}
              {decision.variance_bps != null ? (
                <span className="lgr-mute"> · {formatBps(decision.variance_bps)} off</span>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      <div className="lgr-row-btns">
        {dirty ? (
          <button
            type="button"
            className="lgr-btn lgr-btn--gold"
            disabled={!state.can_edit || action.busy}
            onClick={() => void action.run(() => updateInboxParsed(item.id, parsedOf(draft)))}
          >
            Save what I typed
          </button>
        ) : target ? (
          <button
            type="button"
            className="lgr-btn lgr-btn--solid"
            disabled={!state.can_edit || action.busy}
            onClick={() =>
              void action.run(() =>
                acceptInboxItem(item.id, {
                  ledger_trip_id: target.ledger_trip_id,
                  assignment_id: target.assignment_id,
                }),
              )
            }
          >
            Accept on {target.po_written || 'this trip'}
          </button>
        ) : null}
        <button type="button" className={`lgr-btn ${picking ? 'is-on' : ''}`} disabled={!state.can_edit} onClick={() => setPicking((v) => !v)}>
          Pick the trip myself
        </button>
        <button type="button" className="lgr-btn" disabled={action.busy} onClick={() => void action.run(openFile)}>
          Open file
        </button>
        <button type="button" className={`lgr-btn lgr-btn--quiet ${dismissing ? 'is-on' : ''}`} disabled={!state.can_edit} onClick={() => setDismissing((v) => !v)}>
          Not ours
        </button>
      </div>

      {picking ? (
        <div style={{ display: 'grid', gap: 8 }}>
          <input
            className="lgr-input"
            type="search"
            placeholder="Find the trip: PO, client, operator or tail"
            aria-label="Find the trip"
            value={pickQuery}
            onChange={(e) => setPickQuery(e.target.value)}
          />
          {picks.map(({ row, a }) => (
            <button
              key={a.id}
              type="button"
              className="lgr-btn"
              style={{ justifyContent: 'space-between', textAlign: 'left', height: 'auto', padding: '10px 14px' }}
              disabled={action.busy || dirty}
              onClick={() =>
                void action.run(() => acceptInboxItem(item.id, { ledger_trip_id: row.id, assignment_id: a.id }))
              }
            >
              <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <span className="lgr-mono lgr-gold">{row.po_written || 'No PO'}</span> · {a.operator_name || 'operator'}
                <br />
                <span className="lgr-mute">
                  {row.client_name} · {formatDay(row.flight_date)}
                </span>
              </span>
              <span className="lgr-mono">{formatCents(a.final_cost_cents ?? a.quoted_cost_cents)}</span>
            </button>
          ))}
          {pickQuery.trim().length >= 2 && picks.length === 0 ? (
            <div className="lgr-meta">No trip matches that.</div>
          ) : null}
          {dirty ? <div className="lgr-meta">Save what you typed first.</div> : null}
        </div>
      ) : null}

      {dismissing ? (
        <div style={{ display: 'grid', gap: 8 }}>
          <input
            className="lgr-input"
            placeholder="Why? (duplicate, not an invoice, wrong company…)"
            aria-label="Why this is not ours"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button
            type="button"
            className="lgr-btn"
            disabled={action.busy || !note.trim()}
            onClick={() => void action.run(() => dismissInboxItem(item.id, note.trim()))}
          >
            Remove from the queue
          </button>
        </div>
      ) : null}

      <ResultNote result={action.result} />
    </div>
  )
}

const W9_PAGE = 8

const bills = (n: number) => `${n} ${n === 1 ? 'bill' : 'bills'}`

/** "2 bills · $9,400.00 · first due Jan 4, 2027" */
function w9Waiting(v: VendorNeedingW9): string {
  if (v.reason === 'paid_without_w9') {
    return `${bills(v.paid_bills)} already paid · ${formatCents(v.paid_cents)}`
  }
  const parts = [
    bills(v.unpaid_bills),
    v.unpaid_cents > 0 ? formatCents(v.unpaid_cents) : 'no amount yet',
    v.earliest_due
      ? `${v.unpaid_bills === 1 ? 'due' : 'first due'} ${formatDay(v.earliest_due)}`
      : 'no due date',
  ]
  if (v.paid_cents > 0) parts.push(`${formatCents(v.paid_cents)} already paid`)
  return parts.join(' · ')
}

function W9Card({
  state,
  vendor,
  onSaved,
}: {
  state: LedgerState
  vendor: VendorNeedingW9
  onSaved: (result: ActionResult) => void
}) {
  const waiting = vendor.reason === 'bill_waiting'
  return (
    <div className="lgr-glass lgr-card">
      <div className="lgr-trip-top">
        <div style={{ minWidth: 0 }}>
          <div className="lgr-client" style={{ marginTop: 0 }}>
            {vendor.operator_name}
          </div>
          <div className="lgr-meta">{w9Waiting(vendor)}</div>
        </div>
        <span
          className={`lgr-chip ${waiting ? 'lgr-chip--gold' : 'lgr-chip--red'}`}
          style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
        >
          {waiting ? 'Bill waiting' : 'Paid without a W-9'}
        </span>
      </div>
      {vendor.similar_on_file ? (
        <div className="lgr-meta" style={{ marginTop: 0 }}>
          {vendor.similar_on_file} has a W-9 on file. If this is the same company, record it here too.
        </div>
      ) : null}
      <W9Action state={state} operatorName={vendor.operator_name} onSaved={onSaved} />
    </div>
  )
}

/** Operators with no W-9 on file: bills waiting first, then those already paid. */
function W9Group({ state, vendors }: { state: LedgerState; vendors: VendorNeedingW9[] }) {
  const [shown, setShown] = useState(W9_PAGE)
  const [saved, setSaved] = useState<ActionResult | null>(null)
  if (!state.w9_ready) {
    return state.mode === 'live' ? (
      <div className="lgr-notice" role="note">
        <span>
          W-9 checks are not switched on yet. They start once the vendor tax table is added (migration 0052).
        </span>
      </div>
    ) : null
  }
  const visible = vendors.slice(0, shown)
  const more = vendors.length - visible.length
  return (
    <>
      <div className="lgr-eyebrow">W-9 needed before paying · {vendors.length}</div>
      <ResultNote result={saved} />
      {vendors.length === 0 ? (
        <div className="lgr-glass lgr-empty">Every operator with a bill has a W-9 on file.</div>
      ) : (
        <div className="lgr-list">
          {visible.map((v) => (
            <W9Card key={v.vendor_key} state={state} vendor={v} onSaved={setSaved} />
          ))}
          {more > 0 ? (
            <button type="button" className="lgr-btn" onClick={() => setShown((n) => n + W9_PAGE * 3)}>
              Show {Math.min(more, W9_PAGE * 3)} more of {more}
            </button>
          ) : null}
        </div>
      )}
    </>
  )
}

export function ExceptionsTab({
  state,
  rows,
  w9,
  onOpenTrip,
  onGoToCheck,
}: {
  state: LedgerState
  rows: TripRow[]
  /** Operators with no W-9 on file. Empty while W-9 checks are off. */
  w9: VendorNeedingW9[]
  onOpenTrip: (id: string) => void
  onGoToCheck: () => void
}) {
  const waiting = state.inbox.filter((i) => i.status === 'new')
  const done = state.inbox
    .filter((i) => i.status !== 'new')
    .sort((a, b) => (b.resolved_at ?? '').localeCompare(a.resolved_at ?? ''))
    .slice(0, 12)
  const reopen = useAction()
  const high = state.findings.filter((f) => f.severity === 'high')

  return (
    <>
      <UploadBox canEdit={state.can_edit} />
      <MailboxCard state={state} />

      <div className="lgr-eyebrow">Invoices waiting for a person · {waiting.length}</div>
      {waiting.length === 0 ? (
        <div className="lgr-glass lgr-empty">
          Nothing waiting. Invoices that match their PO and quote are filed without anyone touching them.
        </div>
      ) : (
        <div className="lgr-list">
          {waiting.map((item) => (
            <InboxCard key={item.id} state={state} item={item} rows={rows} />
          ))}
        </div>
      )}

      <W9Group state={state} vendors={w9} />

      <div className="lgr-glass lgr-card">
        <h3>
          From the check against QuickBooks
          <small>
            {state.last_check
              ? `Last run ${formatDay(state.last_check.ran_at_date)} · ${state.findings.length} open, ${high.length} that matter most.`
              : 'The check has not been run yet.'}
          </small>
        </h3>
        {high.slice(0, 5).map((f) => (
          <div className="lgr-finding" key={f.key}>
            <div className="t">{f.title}</div>
            <div className="d">{f.detail}</div>
            {f.ledger_trip_id ? (
              <button type="button" className="lgr-link lgr-link--tap" style={{ alignSelf: 'flex-start' }} onClick={() => onOpenTrip(f.ledger_trip_id!)}>
                Open the trip
              </button>
            ) : null}
          </div>
        ))}
        <button type="button" className="lgr-btn" onClick={onGoToCheck}>
          {state.last_check ? 'See every finding' : 'Run the check'}
        </button>
      </div>

      {done.length ? (
        <details className="lgr-glass lgr-card lgr-details">
          <summary>Recently handled · {done.length}</summary>
          <div className="lgr-rows">
            {done.map((i) => (
              <div className="lgr-line" key={i.id}>
                <div className="l">
                  {i.file_name || i.email_subject || 'Operator invoice'}
                  <small>
                    {i.status === 'accepted'
                      ? `Accepted${i.resolved_by === 'auto' ? ' on its own' : i.resolved_by ? ` by ${i.resolved_by}` : ''}`
                      : `Removed${i.resolution_note ? `: ${i.resolution_note}` : ''}`}
                    {i.resolved_at ? ` · ${formatDay(i.resolved_at)}` : ''}
                  </small>
                </div>
                <div className="r">
                  {i.status === 'dismissed' ? (
                    <button
                      type="button"
                      className="lgr-link lgr-link--tap"
                      disabled={!state.can_edit || reopen.busy}
                      onClick={() => void reopen.run(() => reopenInboxItem(i.id))}
                    >
                      Put back
                    </button>
                  ) : i.matched_ledger_trip_id ? (
                    <button type="button" className="lgr-link lgr-link--tap" onClick={() => onOpenTrip(i.matched_ledger_trip_id!)}>
                      Open trip
                    </button>
                  ) : (
                    formatCents(i.parsed.amount_cents)
                  )}
                </div>
              </div>
            ))}
          </div>
          <ResultNote result={reopen.result} />
        </details>
      ) : null}
    </>
  )
}
