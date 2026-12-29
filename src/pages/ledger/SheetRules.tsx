/**
 * Financials → "Settings", folded at the foot of the sheet. The three numbers
 * the sheet still leans on: who the funder is, what the funder charges (it
 * comes off the take-home when the funder pays an operator), and how close an
 * operator's invoice must be to the quote to be accepted without a person.
 */

import { useEffect, useState } from 'react'
import { formatBps, type LedgerSettings } from '@/domain/ledger'
import { DEFAULT_PAY_LINES, loadInvoicePayText, PAY_LINES_MAX, saveInvoicePayText } from '@/lib/invoicePayLines'
import { removeWireFile, saveWireFile, useWireFile, wireFileViewUrl, WIRE_FILE_MAX_MB } from '@/lib/invoiceWireFile'
import { updateLedgerSettings, type LedgerState } from '@/lib/ledgerStore'
import { getSession } from '@/lib/staffStore'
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
  const [pay, setPay] = useState('')
  const [paySaved, setPaySaved] = useState('')
  useEffect(() => {
    if (!state.saves) return
    let live = true
    void loadInvoicePayText()
      .then((text) => {
        if (!live) return
        setPay(text)
        setPaySaved(text)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [state.saves])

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

  async function saveAll(p: Partial<LedgerSettings>) {
    const saved = await updateLedgerSettings(p)
    if (!saved.ok || pay.trim() === paySaved.trim()) return saved
    try {
      await saveInvoicePayText(pay, getSession()?.name ?? 'Staff')
      setPaySaved(pay)
      return saved
    } catch (e) {
      return { ok: false as const, message: `How clients pay you did not save. ${e instanceof Error ? e.message : ''}` }
    }
  }

  return (
    <details className="lgr-glass lgr-card lgr-details">
      <summary>
        <span>
          Settings
          <small>The investor, how clients pay you, and how close an operator’s invoice must be to the quote.</small>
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
      <label className="lgr-field mt-4">
        <span>How clients pay you (printed on every invoice)</span>
        <textarea
          className="lgr-input lgr-input--area"
          rows={4}
          maxLength={PAY_LINES_MAX}
          value={pay}
          placeholder={DEFAULT_PAY_LINES.join('\n')}
          onChange={(e) => setPay(e.target.value)}
        />
        <small className="lgr-meta">Your bank details for ACH, or where to mail a check. Left empty, the invoice says something close to what you see here in grey.</small>
      </label>
      <WireInstructions state={state} />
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
              p ? saveAll(p) : { ok: false, message: 'Check the numbers: percentages are 0 to 100.' },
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

/** The PDF that goes out with every invoice email. Saved on its own, the moment it is picked. */
function WireInstructions({ state }: { state: LedgerState }) {
  const file = useWireFile(state.saves)
  const action = useAction()
  const by = getSession()?.name ?? 'Staff'
  const added = file?.addedAt ? new Date(file.addedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''
  return (
    <div className="lgr-field mt-4">
      <span>Wire instructions (attached to every invoice email)</span>
      <div className="lgr-meta" data-testid="wire-file">
        {file ? `${file.name}${added ? ` · added ${added}` : ''}${file.addedBy ? ` by ${file.addedBy}` : ''}` : 'None yet. Pick your PDF and it goes out with every invoice from then on.'}
      </div>
      <div className="lgr-row-btns">
        <label className={`lgr-btn ${file ? '' : 'lgr-btn--gold'} ${!state.can_edit || action.busy ? 'pointer-events-none opacity-40' : 'cursor-pointer'}`}>
          {action.busy ? 'Saving…' : file ? 'Replace' : 'Pick the PDF'}
          <input
            type="file"
            accept="application/pdf,.pdf"
            className="sr-only"
            disabled={!state.can_edit || action.busy}
            onChange={(e) => {
              const picked = e.target.files?.[0]
              e.target.value = ''
              if (!picked) return
              void action.run(async () => {
                try {
                  const saved = await saveWireFile(picked, by)
                  return { ok: true, message: `${saved.name} now goes out with every invoice.` }
                } catch (err) {
                  return { ok: false, message: err instanceof Error ? err.message : `Pick a PDF under ${WIRE_FILE_MAX_MB} MB.` }
                }
              })
            }}
          />
        </label>
        {file ? (
          <>
            <button
              type="button"
              className="lgr-btn"
              onClick={() => {
                const tab = window.open('', '_blank')
                void wireFileViewUrl(file)
                  .then((url) => {
                    if (tab) tab.location.href = url
                    else window.location.assign(url)
                  })
                  .catch(() => tab?.close())
              }}
            >
              View
            </button>
            <button
              type="button"
              className="lgr-btn"
              disabled={!state.can_edit || action.busy}
              onClick={() => {
                if (!window.confirm('Stop attaching the wire instructions to invoices?')) return
                void action.run(async () => {
                  try {
                    await removeWireFile(by)
                    return { ok: true, message: 'Invoices go out without wire instructions now.' }
                  } catch (err) {
                    return { ok: false, message: err instanceof Error ? err.message : 'That did not save.' }
                  }
                })
              }}
            >
              Stop attaching
            </button>
          </>
        ) : null}
      </div>
      <ResultNote result={action.result} />
    </div>
  )
}
