/**
 * Money → Cash. For every operator bill not yet paid: pay it from our own
 * account or use the funder — with the fee that choice saves or costs. The
 * choice waits while the operator has no W-9 on file. Plus what must stay in
 * the bank, who owes us and when to remind them, what the owners have taken
 * out this year, and what each operator was paid for the year-end 1099s.
 */

import { useMemo, useState } from 'react'
import {
  buildCashView,
  formatBps,
  formatCents,
  funderOpenBalance,
  ownerDrawsYtd,
  receivablesAgeing,
  reportableThresholdCents,
  thresholdNeedsChecking,
  totals1099,
  type FundingSource,
  type FundingSuggestion,
  type LedgerSettings,
  type OpenBill,
  type Vendor1099Total,
} from '@/domain/ledger'
import {
  chooseFunding,
  markW9,
  setTypedCash,
  todayUtc,
  updateLedgerSettings,
  type ActionResult,
  type LedgerState,
} from '@/lib/ledgerStore'
import {
  Line,
  Money,
  ResultNote,
  W9Hold,
  centsFromInput,
  centsToInput,
  formatDay,
  formatMonth,
  fundingHeld,
  useAction,
} from '@/pages/ledger/ledgerUi'

function dueWords(bill: OpenBill): string {
  if (bill.days_until_due == null) return 'no due date'
  if (bill.days_until_due < 0) return `${-bill.days_until_due} days late`
  if (bill.days_until_due === 0) return 'due today'
  return `due in ${bill.days_until_due} days`
}

function BillCard({
  state,
  bill,
  suggestion,
  funder,
  onOpenTrip,
}: {
  state: LedgerState
  bill: OpenBill
  suggestion: FundingSuggestion | null
  funder: string
  onOpenTrip: (id: string) => void
}) {
  const action = useAction()
  const [w9Saved, setW9Saved] = useState<ActionResult | null>(null)
  const hold = fundingHeld(
    state,
    state.bundles.find((b) => b.trip.id === bill.ledger_trip_id),
    bill.assignment_id,
  )
  const chosenWords =
    bill.chosen === 'own_cash' ? 'our cash' : bill.chosen === 'funder' ? (bill.chosen_funder ?? funder) : 'card'
  const pick = (source: FundingSource) =>
    void action.run(() =>
      chooseFunding({
        ledger_trip_id: bill.ledger_trip_id,
        assignment_id: bill.assignment_id,
        source,
        funder_name: source === 'funder' ? (bill.chosen_funder ?? funder) : null,
      }),
    )
  const suggested = suggestion?.suggestion ?? null
  return (
    <div className="lgr-glass lgr-card">
      <button
        type="button"
        className="lgr-trip-top lgr-rowbtn"
        onClick={() => onOpenTrip(bill.ledger_trip_id)}
        aria-label={`Open trip ${bill.po_written || ''}`}
      >
        <div style={{ minWidth: 0 }}>
          <div className="lgr-client" style={{ marginTop: 0 }}>
            {bill.operator_name || 'Operator'}
          </div>
          <div className="lgr-meta">
            <span className="lgr-mono lgr-gold">{bill.po_written || 'No PO'}</span> · {bill.client_name} ·{' '}
            {dueWords(bill)}
          </div>
        </div>
        <div className="lgr-margin">
          <div className="v">{formatCents(bill.amount_cents)}</div>
          <div className="k">{bill.amount_is_final ? 'final invoice' : 'quote so far'}</div>
        </div>
      </button>
      {hold ? (
        <>
          {bill.chosen !== 'undecided' ? (
            <div className="lgr-meta" style={{ marginTop: 0 }}>
              Chosen: <b>{chosenWords}</b>.
            </div>
          ) : null}
          <W9Hold state={state} hold={hold} onSaved={setW9Saved} />
        </>
      ) : suggestion ? (
        <div className={`lgr-notice ${suggested === 'own_cash' ? 'lgr-notice--good' : ''}`}>
          <span>
            {suggested === 'own_cash' ? (
              <>
                <b>Pay from our cash.</b> Saves the {formatCents(suggestion.fee_saved_cents)} fee.{' '}
              </>
            ) : suggested === 'funder' ? (
              <>
                <b>Use {funder}.</b> Costs {formatCents(suggestion.funder_fee_cents)}.{' '}
              </>
            ) : null}
            {suggestion.reason}
          </span>
        </div>
      ) : (
        <div className="lgr-meta" style={{ marginTop: 0 }}>
          Chosen: <b>{chosenWords}</b>. Change it below if that is wrong.
        </div>
      )}
      {hold ? null : (
        <div className="lgr-row-btns">
          <button
            type="button"
            className={`lgr-btn ${suggested === 'own_cash' ? 'lgr-btn--solid' : ''} ${bill.chosen === 'own_cash' ? 'is-on' : ''}`}
            disabled={!state.can_edit || action.busy}
            onClick={() => pick('own_cash')}
          >
            Our cash
          </button>
          <button
            type="button"
            className={`lgr-btn ${suggested === 'funder' ? 'lgr-btn--solid' : ''} ${bill.chosen === 'funder' ? 'is-on' : ''}`}
            disabled={!state.can_edit || action.busy}
            onClick={() => pick('funder')}
          >
            {funder}
          </button>
          <button
            type="button"
            className={`lgr-btn ${bill.chosen === 'card' ? 'is-on' : ''}`}
            disabled={!state.can_edit || action.busy}
            onClick={() => pick('card')}
          >
            Card
          </button>
        </div>
      )}
      <ResultNote result={action.result ?? w9Saved} />
    </div>
  )
}

const TAX_PAGE = 10

/**
 * What each operator was paid in a year, for the year-end 1099s: who has a
 * W-9 on file, who gets a 1099, and a tick box for operators that are exempt.
 */
function Totals1099({ state, thisYear }: { state: LedgerState; thisYear: number }) {
  const [year, setYear] = useState(thisYear)
  const [showAll, setShowAll] = useState(false)
  const action = useAction()
  const rows = useMemo(
    () => totals1099(state.bundles, state.vendor_tax, year),
    [state.bundles, state.vendor_tax, year],
  )
  const firstYear = useMemo(() => {
    let first = thisYear - 1
    for (const b of state.bundles) {
      const y = Number(b.trip.flight_date?.slice(0, 4))
      if (Number.isInteger(y) && y > 1990 && y < first) first = y
    }
    return first
  }, [state.bundles, thisYear])

  const threshold = reportableThresholdCents(year)
  const reportable = rows.filter((r) => r.reportable)
  const missing = reportable.filter((r) => !r.w9_on_file).length
  const undated = rows.reduce((sum, r) => sum + r.undated_cents, 0)
  const visible = showAll ? rows : rows.slice(0, TAX_PAGE)
  const people = (n: number) => `${n} ${n === 1 ? 'operator' : 'operators'}`
  const step = (to: number) => {
    setYear(to)
    setShowAll(false)
    action.clear()
  }

  function toggleExempt(row: Vendor1099Total) {
    void action.run(() =>
      markW9({ operatorName: row.operator_name, onFile: row.w9_on_file, exempt: !row.exempt }),
    )
  }

  return (
    <section className="lgr-glass lgr-card">
      <h3>
        1099 totals
        <small>
          {rows.length === 0
            ? `No operator payments in ${year}.`
            : `${people(rows.length)} paid in ${year}. ${people(reportable.length)} ${reportable.length === 1 ? 'gets' : 'get'} a 1099${
                state.w9_ready && reportable.length ? `, ${missing} of them with no W-9 on file` : ''
              }.`}{' '}
          For {year}, a 1099 goes to anyone paid {formatCents(threshold)} or more, unless they are exempt.
        </small>
      </h3>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }} role="group" aria-label="Year">
        <button
          type="button"
          className="lgr-chipbtn"
          disabled={year <= firstYear}
          aria-label={`Show ${year - 1}`}
          onClick={() => step(year - 1)}
        >
          ‹ {year - 1}
        </button>
        <b className="lgr-mono" aria-live="polite">
          {year}
        </b>
        <button
          type="button"
          className="lgr-chipbtn"
          disabled={year >= thisYear}
          aria-label={`Show ${year + 1}`}
          onClick={() => step(year + 1)}
        >
          {year + 1} ›
        </button>
      </div>
      {thresholdNeedsChecking(year) ? (
        <div className="lgr-meta" style={{ marginTop: 0 }}>
          From 2027 the {formatCents(threshold)} rises with inflation. Check the figure for {year} with the
          accountant.
        </div>
      ) : null}
      {undated > 0 ? (
        <div className="lgr-meta" style={{ marginTop: 0 }}>
          {formatCents(undated)} of this comes from the old sheet, which kept no payment dates. Those payments are
          counted in the year the trip flew until QuickBooks shows the date.
        </div>
      ) : null}
      {rows.length ? (
        <div className="lgr-tax" role="table" aria-label={`1099 totals for ${year}`}>
          <div className="lgr-tax-row lgr-tax-head" role="row">
            <div className="name" role="columnheader">Operator</div>
            <div className="paid" role="columnheader">Paid</div>
            <div className="pay" role="columnheader">Payments</div>
            <div className="w9" role="columnheader">W-9 on file</div>
            <div className="form" role="columnheader">Gets a 1099</div>
            <div className="ex" role="columnheader">Exempt</div>
          </div>
          {visible.map((row) => {
            const name = row.operator_name || 'No operator name'
            return (
              <div className="lgr-tax-row" role="row" key={row.vendor_key || 'no-name'}>
                <div className="name" role="cell">
                  {name}
                  {row.undated_cents > 0 ? (
                    <small>
                      {row.undated_cents >= row.paid_cents
                        ? 'No payment dates yet'
                        : `${formatCents(row.undated_cents)} has no payment date`}
                    </small>
                  ) : null}
                </div>
                <div className="paid" role="cell">
                  {formatCents(row.paid_cents)}
                </div>
                <div className="pay" role="cell">
                  <span className="k">Payments</span>
                  <span className="lgr-mono">{row.payments}</span>
                </div>
                <div className="w9" role="cell">
                  <span className="k">W-9 on file</span>
                  {!state.w9_ready ? (
                    <span className="lgr-mute">—</span>
                  ) : row.w9_on_file ? (
                    'Yes'
                  ) : (
                    <span className={row.reportable ? 'lgr-bad' : ''}>No</span>
                  )}
                </div>
                <div className="form" role="cell">
                  <span className="k">Gets a 1099</span>
                  {row.exempt ? <span className="lgr-mute">Exempt</span> : row.reportable ? <b>Yes</b> : 'No'}
                </div>
                <div className="ex" role="cell">
                  <label className="lgr-check">
                    <input
                      type="checkbox"
                      checked={row.exempt}
                      disabled={!state.can_edit || !state.w9_ready || !row.vendor_key || action.busy}
                      aria-label={`${name} is exempt from a 1099`}
                      onChange={() => toggleExempt(row)}
                    />
                    <span>Exempt</span>
                  </label>
                </div>
              </div>
            )
          })}
        </div>
      ) : null}
      {rows.length > TAX_PAGE ? (
        <button type="button" className="lgr-btn" onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Show fewer' : `Show all ${rows.length}`}
        </button>
      ) : null}
      <div className="lgr-meta" style={{ marginTop: 0 }}>
        Corporations and some freight payments usually do not get a 1099, so the accountant decides who is
        exempt.{' '}
        {state.w9_ready
          ? 'Tick Exempt for those. A W-9 is still needed before they are paid.'
          : 'W-9 checks are not switched on yet, so W-9 and Exempt cannot be recorded here.'}
      </div>
      <ResultNote result={action.result} />
    </section>
  )
}

function Rules({ state }: { state: LedgerState }) {
  const s = state.settings
  const [fee, setFee] = useState(String(s.funder_fee_bps / 100))
  const [variance, setVariance] = useState(String(s.invoice_variance_bps / 100))
  const [tax, setTax] = useState(String(s.tax_set_aside_bps / 100))
  const [days, setDays] = useState(String(s.payables_reserve_days))
  const [funder, setFunder] = useState(s.default_funder_name ?? '')
  const [locked, setLocked] = useState(s.books_locked_through ?? '')
  const action = useAction()

  function patch(): Partial<LedgerSettings> | null {
    const pct = (t: string) => {
      const n = Number(t)
      return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 100) : null
    }
    const f = pct(fee)
    const v = pct(variance)
    const t = pct(tax)
    const d = Number(days)
    if (f == null || v == null || t == null || !Number.isInteger(d) || d < 0 || d > 365) return null
    const name = funder.trim()
    return {
      funder_fee_bps: f,
      invoice_variance_bps: v,
      tax_set_aside_bps: t,
      payables_reserve_days: d,
      default_funder_name: name || null,
      funder_names: name && !s.funder_names.includes(name) ? [name, ...s.funder_names] : s.funder_names,
      books_locked_through: /^\d{4}-\d{2}-\d{2}$/.test(locked) ? locked : null,
    }
  }

  return (
    <details className="lgr-glass lgr-card lgr-details">
      <summary>Rules the ledger uses</summary>
      <div className="lgr-form lgr-form--3">
        <label className="lgr-field">
          <span>Funder fee %</span>
          <input className="lgr-input lgr-input--money" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} />
        </label>
        <label className="lgr-field">
          <span>Invoice may differ by %</span>
          <input className="lgr-input lgr-input--money" inputMode="decimal" value={variance} onChange={(e) => setVariance(e.target.value)} />
        </label>
        <label className="lgr-field">
          <span>Tax set-aside %</span>
          <input className="lgr-input lgr-input--money" inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} />
        </label>
        <label className="lgr-field">
          <span>Hold cash for bills due in (days)</span>
          <input className="lgr-input lgr-input--money" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
        </label>
        <label className="lgr-field">
          <span>Funder name</span>
          <input className="lgr-input" value={funder} onChange={(e) => setFunder(e.target.value)} />
        </label>
        <label className="lgr-field">
          <span>Books locked through</span>
          <input className="lgr-input" type="date" value={locked} onChange={(e) => setLocked(e.target.value)} />
        </label>
      </div>
      <div className="lgr-meta" style={{ marginTop: 0 }}>
        An operator invoice within {formatBps(s.invoice_variance_bps)} of its quote is accepted on its own. Nothing is
        ever entered in QuickBooks on or before the locked date.
      </div>
      <button
        type="button"
        className="lgr-btn lgr-btn--gold"
        disabled={!state.can_edit || action.busy}
        onClick={() => {
          const p = patch()
          void action.run(async () =>
            p ? updateLedgerSettings(p) : { ok: false, message: 'Check the numbers: percentages are 0 to 100.' },
          )
        }}
      >
        Save the rules
      </button>
      <ResultNote result={action.result} />
    </details>
  )
}

export function CashTab({ state, onOpenTrip }: { state: LedgerState; onOpenTrip: (id: string) => void }) {
  const today = todayUtc()
  const fromBooks = state.books?.source === 'quickbooks' ? state.books.cash_balance_cents : null
  const cash = state.typed_cash_cents ?? fromBooks
  const [typed, setTyped] = useState(centsToInput(state.typed_cash_cents))

  const view = useMemo(
    () => buildCashView({ bundles: state.bundles, settings: state.settings, as_of: today, cash_balance_cents: cash }),
    [state.bundles, state.settings, today, cash],
  )
  const ageing = useMemo(
    () => receivablesAgeing(state.bundles, state.settings, today),
    [state.bundles, state.settings, today],
  )
  const draws = useMemo(
    () => ownerDrawsYtd(state.loose_events, today, state.settings.owner_draw_accounts.map((a) => a.partner)),
    [state.loose_events, state.settings.owner_draw_accounts, today],
  )
  const funderOpen = useMemo(() => funderOpenBalance(state.bundles, state.settings), [state.bundles, state.settings])
  const [showAllOwed, setShowAllOwed] = useState(false)
  const owed = showAllOwed ? ageing.rows : ageing.rows.slice(0, 8)
  const r = view.reserve

  return (
    <>
      <div className="lgr-two">
        <section className="lgr-glass lgr-card">
          <h3>
            Cash in the bank
            <small>
              {fromBooks != null && state.typed_cash_cents == null
                ? `Read from QuickBooks on ${formatDay(state.books?.as_of)}.`
                : 'Type today’s bank balance to get a suggestion for each bill.'}
            </small>
          </h3>
          <label className="lgr-field">
            <span>Bank balance today</span>
            <input
              className="lgr-input lgr-input--money"
              inputMode="decimal"
              placeholder={fromBooks != null ? centsToInput(fromBooks) : '0.00'}
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value)
                setTypedCash(centsFromInput(e.target.value))
              }}
            />
          </label>
          <div className="lgr-rows">
            <Line label="In the bank" value={<Money cents={cash} />} />
            <Line
              label={`Set aside for tax (${formatBps(state.settings.tax_set_aside_bps)})`}
              hint={`Of ${formatCents(r.basis_profit_cents)} profit in ${formatMonth(r.basis_month)}`}
              value={<Money cents={-r.tax_set_aside_cents} />}
            />
            <Line
              label={`Bills we pay ourselves, next ${r.payables_days} days`}
              hint={`${r.payables_count} bills`}
              value={<Money cents={-r.payables_cents} />}
            />
            <Line label="Free to use" value={<Money cents={view.free_cents} signed />} total />
          </div>
        </section>

        <section className="lgr-glass lgr-card">
          <h3>
            {view.funder_name}
            <small>What the ledger says is owed. The Check screen compares it with QuickBooks.</small>
          </h3>
          <div className="lgr-rows">
            <Line label="Advanced and not yet repaid" value={<Money cents={funderOpen.principal_cents} />} />
            <Line label="With fees" value={<Money cents={funderOpen.with_fees_cents} />} />
            <Line label="Fees so far this year" value={<Money cents={view.funder_fees_ytd_cents} />} />
            <Line
              label="Fee saved by the suggestions below"
              hint={`Fee is ${formatBps(state.settings.funder_fee_bps)} of each bill`}
              value={<Money cents={view.fee_saved_cents} signed />}
              total
            />
          </div>
        </section>
      </div>

      <div className="lgr-eyebrow">Bills to decide · {view.suggestions.length}</div>
      {view.suggestions.length === 0 ? (
        <div className="lgr-glass lgr-empty">Every unpaid operator bill has a funding choice.</div>
      ) : (
        <div className="lgr-list">
          {view.suggestions.map((s) => (
            <BillCard key={s.assignment_id} state={state} bill={s} suggestion={s} funder={view.funder_name} onOpenTrip={onOpenTrip} />
          ))}
        </div>
      )}

      {view.decided.length ? (
        <details className="lgr-details">
          <summary>Already decided, not yet paid · {view.decided.length}</summary>
          <div className="lgr-list">
            {view.decided.slice(0, 20).map((b) => (
              <BillCard key={b.assignment_id} state={state} bill={b} suggestion={null} funder={view.funder_name} onOpenTrip={onOpenTrip} />
            ))}
            {view.decided.length > 20 ? (
              <div className="lgr-meta">And {view.decided.length - 20} more — find them on the Trips screen.</div>
            ) : null}
          </div>
        </details>
      ) : null}

      <section className="lgr-glass lgr-card">
        <h3>
          Clients who owe us
          <small>
            {ageing.count} unpaid invoices, {formatCents(ageing.total_cents)} in all.{' '}
            {ageing.reminders_today.length
              ? `${ageing.reminders_today.length} are due a reminder today.`
              : 'No reminders due today.'}
          </small>
        </h3>
        <div className="lgr-rows">
          {ageing.buckets
            .filter((b) => b.count > 0)
            .map((b) => (
              <Line key={b.id} label={b.label} hint={`${b.count} invoices`} value={<Money cents={b.total_cents} />} />
            ))}
        </div>
        {owed.length ? (
          <div className="lgr-rows">
            {owed.map((row) => (
              <button
                type="button"
                className="lgr-line lgr-rowbtn"
                key={row.ledger_trip_id}
                onClick={() => onOpenTrip(row.ledger_trip_id)}
              >
                <div className="l">
                  <span className="lgr-mono lgr-gold">{row.po_written || 'No PO'}</span> {row.client_name}
                  <small>
                    {row.due_date ? `Due ${formatDay(row.due_date)}` : 'No due date'}
                    {row.days_overdue != null && row.days_overdue > 0 ? ` · ${row.days_overdue} days late` : ''}
                    {row.next_reminder_on ? ` · remind ${formatDay(row.next_reminder_on)}` : ''}
                  </small>
                </div>
                <div className="r">{formatCents(row.open_cents)}</div>
              </button>
            ))}
          </div>
        ) : null}
        {ageing.rows.length > 8 ? (
          <button type="button" className="lgr-btn" onClick={() => setShowAllOwed((v) => !v)}>
            {showAllOwed ? 'Show fewer' : `Show all ${ageing.rows.length}`}
          </button>
        ) : null}
      </section>

      <section className="lgr-glass lgr-card">
        <h3>
          Owner draws this year
          <small>Money the owners took out. Read from QuickBooks; not part of any trip.</small>
        </h3>
        {draws.length === 0 ? (
          <div className="lgr-meta">
            None read yet. Run the check on the Check screen once the draw accounts are set.
          </div>
        ) : (
          <div className="lgr-rows">
            {draws.map((d) => (
              <Line
                key={d.partner}
                label={d.partner}
                hint={`${d.count} draws${d.last_on ? ` · last ${formatDay(d.last_on)}` : ''}`}
                value={<Money cents={d.total_cents} />}
              />
            ))}
          </div>
        )}
      </section>

      <Totals1099 state={state} thisYear={Number(today.slice(0, 4))} />

      <Rules state={state} />
    </>
  )
}
