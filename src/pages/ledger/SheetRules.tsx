/**
 * Financials → "Settings", folded at the foot of the sheet. The three numbers
 * the sheet still leans on: who the funder is, what the funder charges (it
 * comes off the take-home when the funder pays an operator), and how close an
 * operator's invoice must be to the quote to be accepted without a person.
 */

import { useState } from 'react'
import { formatBps, type LedgerSettings } from '@/domain/ledger'
import { updateLedgerSettings, type LedgerState } from '@/lib/ledgerStore'
import { ResultNote, useAction } from '@/pages/ledger/ledgerUi'

/** "2.5" → 250 basis points, or null when it is not a percentage from 0 to 100. */
function percentToBps(text: string): number | null {
  if (!text.trim()) return null
  const n = Number(text)
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 100) : null
}

export function SheetRules({ state }: { state: LedgerState }) {
  const s = state.settings
  const [funder, setFunder] = useState(s.default_funder_name ?? '')
  const [fee, setFee] = useState(String(s.funder_fee_bps / 100))
  const [variance, setVariance] = useState(String(s.invoice_variance_bps / 100))
  const action = useAction()

  function patch(): Partial<LedgerSettings> | null {
    const f = percentToBps(fee)
    const v = percentToBps(variance)
    if (f == null || v == null) return null
    const name = funder.trim()
    return {
      funder_fee_bps: f,
      invoice_variance_bps: v,
      default_funder_name: name || null,
      funder_names: name && !s.funder_names.includes(name) ? [name, ...s.funder_names] : s.funder_names,
    }
  }

  return (
    <details className="lgr-glass lgr-card lgr-details">
      <summary>
        <span>
          Settings
          <small>The investor, and how close an operator’s invoice must be to the quote.</small>
        </span>
      </summary>
      <div className="lgr-form lgr-form--3">
        <label className="lgr-field">
          <span>Investor name</span>
          <input className="lgr-input" value={funder} onChange={(e) => setFunder(e.target.value)} />
        </label>
        <label className="lgr-field">
          <span>Investor fee %</span>
          <input
            className="lgr-input lgr-input--money"
            inputMode="decimal"
            value={fee}
            onChange={(e) => setFee(e.target.value)}
          />
        </label>
        <label className="lgr-field lgr-field--wide">
          <span>Invoice may differ from quote by %</span>
          <input
            className="lgr-input lgr-input--money"
            inputMode="decimal"
            value={variance}
            onChange={(e) => setVariance(e.target.value)}
          />
        </label>
      </div>
      <div className="lgr-meta lgr-rules-note">
        The investor fee comes off the take-home on a trip the investor paid for. An operator invoice within{' '}
        {formatBps(s.invoice_variance_bps)} of its quote is accepted on its own; anything else waits for a person.
      </div>
      <div className="lgr-row-btns">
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
          {action.busy ? 'Saving…' : 'Save'}
        </button>
      </div>
      <ResultNote result={action.result} />
    </details>
  )
}
