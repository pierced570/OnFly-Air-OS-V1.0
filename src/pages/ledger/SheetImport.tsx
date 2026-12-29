/**
 * "Import": choose the old app's Financials export, see what it would add,
 * then add it. The file is read in the browser and nothing is saved until the
 * button on the card is pressed.
 */

import { useCallback, useRef, useState, type ChangeEvent } from 'react'
import { formatCents } from '@/domain/ledger'
import {
  planSheetImport,
  runSheetImport,
  type LedgerState,
  type SheetImport,
} from '@/lib/ledgerStore'
import { readSheetFile } from '@/lib/sheetFile'

const trips = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'trip' : 'trips'}`
const bills = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'bill' : 'bills'}`

/** What is about to be added, in the numbers a person can check against the old sheet. */
export function SheetImportCard({
  plan,
  busy,
  onAdd,
  onCancel,
}: {
  plan: SheetImport
  busy: boolean
  onAdd: () => void
  onCancel: () => void
}) {
  const price = plan.add.reduce((s, b) => s + (b.invoice?.amount_cents ?? 0), 0)
  const cost = plan.add.reduce(
    (s, b) => s + b.assignments.reduce((t, a) => t + (a.final_cost_cents ?? a.quoted_cost_cents), 0),
    0,
  )
  const unpaid = plan.add.filter((b) => b.invoice && !b.events.some((e) => e.kind === 'client_payment'))
  const owed = unpaid.reduce((s, b) => s + (b.invoice?.amount_cents ?? 0), 0)
  const nothing = plan.add.length === 0 && plan.bills.length === 0
  const parts = [plan.add.length ? trips(plan.add.length) : null, plan.bills.length ? bills(plan.bills.length) : null]
  const line = (label: string, value: string, hint?: string) => (
    <div className="lgr-line">
      <span className="l">
        {label}
        {hint ? <small>{hint}</small> : null}
      </span>
      <span className="r">{value}</span>
    </div>
  )
  return (
    <section className="lgr-glass lgr-card" aria-label="What this file would add">
      <h3>
        {nothing ? 'Everything in this file is already here' : 'Ready to bring in'}
        <small>{nothing ? 'There is nothing to add.' : 'Nothing is saved until you press Add.'}</small>
      </h3>
      {nothing ? null : (
        <div className="lgr-rows">
          {line(
            'Trips to add',
            plan.add.length.toLocaleString('en-US'),
            plan.already ? `${trips(plan.already)} already here stay as they are` : undefined,
          )}
          {line(
            'Operator bills to attach',
            plan.bills.length.toLocaleString('en-US'),
            plan.bills_already ? `${bills(plan.bills_already)} already here` : undefined,
          )}
          {plan.add.length ? (
            <>
              {line('Client price', formatCents(price))}
              {line('Operator cost', formatCents(cost))}
              {line('Margin', formatCents(price - cost))}
              {line('Not paid by the client yet', formatCents(owed), trips(unpaid.length))}
            </>
          ) : null}
        </div>
      )}
      {plan.bills_missing ? (
        <p className="lgr-meta" style={{ margin: 0 }}>
          The sheet names {bills(plan.bills_missing)} that this file does not hold. Choose the zip from the export to
          bring them too.
        </p>
      ) : null}
      {plan.po_taken ? (
        <p className="lgr-meta" style={{ margin: 0 }}>
          {trips(plan.po_taken)} left out: their PO is already on another trip here.
        </p>
      ) : null}
      <div className="lgr-row-btns">
        {nothing ? null : (
          <button type="button" className="lgr-btn lgr-btn--gold" disabled={busy} onClick={onAdd}>
            {busy ? 'Adding…' : `Add ${parts.filter(Boolean).join(' and ')}`}
          </button>
        )}
        <button type="button" className="lgr-btn" disabled={busy} onClick={onCancel}>
          {nothing ? 'Close' : 'Cancel'}
        </button>
      </div>
    </section>
  )
}

/** The file waiting on the "Add" button, and what the buttons do. */
export function useSheetImport() {
  const [plan, setPlan] = useState<SheetImport | null>(null)
  const choose = useCallback(async (file: File) => {
    const sheet = await readSheetFile(file).catch(() => ({
      text: '',
      files: new Set<string>(),
      open: async () => null,
    }))
    setPlan(planSheetImport(sheet))
  }, [])
  const add = useCallback(async () => {
    if (!plan) return
    const out = await runSheetImport(plan)
    // Saved, or saved in part: either way the card has said its piece.
    if (!out.error) setPlan(null)
  }, [plan])
  return { plan, choose, add, cancel: useCallback(() => setPlan(null), []) }
}

/** The "Import" menu, tucked away. */
export function ImportMenu({ state, onFile }: { state: LedgerState; onFile: (file: File) => void }) {
  const sheetInput = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLDetailsElement>(null)
  const live = state.mode === 'live'

  const close = () => {
    if (box.current) box.current.open = false
  }
  const onSheetFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) onFile(file)
  }

  return (
    <details className="lgr-menu" ref={box}>
      <summary className="lgr-btn">Import</summary>
      <div className="lgr-menu-pop lgr-glass">
        {!live ? (
          <p className="lgr-meta" style={{ margin: 0 }}>
            {state.mode === 'demo'
              ? 'These are sample trips. A sheet can be brought in once the app is connected to its database.'
              : 'Sign in with a code to bring a sheet in.'}
          </p>
        ) : null}
        <button
          type="button"
          className="lgr-btn lgr-btn--gold"
          disabled={!live || state.busy}
          onClick={() => {
            close()
            sheetInput.current?.click()
          }}
        >
          Choose the Lovable file
        </button>
        <p className="lgr-meta" style={{ margin: 0 }}>
          The zip from Lovable’s Financials export: trips and operator bills together. You see what it holds before
          anything is saved.
        </p>
        <input
          ref={sheetInput}
          type="file"
          accept=".csv,.zip,text/csv,application/zip"
          style={{ display: 'none' }}
          onChange={onSheetFile}
        />
      </div>
    </details>
  )
}
