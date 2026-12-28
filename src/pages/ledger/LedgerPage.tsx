/**
 * Financials — one sheet, one line per trip.
 *
 * The page opens straight onto the trips table. Above it sits the short "To
 * pay" list, and a folded section for operator invoices (add one by hand, or
 * have them arrive from email). Tapping a trip opens its side panel, where
 * the money, the tax line and the two pay states live and where a person
 * edits the trip. Deleted trips and "Settings" sit folded at the foot.
 *
 * QuickBooks is off: nothing on this page reads from it or writes to it.
 */

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import '@/styles/ledger.css'
import {
  importOldSheetToLive,
  importSheetFileToLive,
  oldSheetTripCount,
  refreshLedger,
  relockTrips,
  type LedgerState,
} from '@/lib/ledgerStore'
import { readSheetFile } from '@/lib/sheetFile'
import { DeletedTrips } from '@/pages/ledger/DeleteTrips'
import { InvoiceInbox, invoicesWaiting } from '@/pages/ledger/InvoiceInbox'
import { SheetRules } from '@/pages/ledger/SheetRules'
import { SheetTable } from '@/pages/ledger/SheetTable'
import { ToPay } from '@/pages/ledger/ToPay'
import { NewTrip, TripDetail } from '@/pages/ledger/TripDetail'
import { EditsOff, useLedger, useSheetRows } from '@/pages/ledger/ledgerUi'

/** `?trip=new` opens the boxes for a trip added by hand. */
const NEW_TRIP = 'new'

/** "Import": the two ways to bring a sheet in, tucked away. */
function ImportMenu({ state }: { state: LedgerState }) {
  const sheetInput = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLDetailsElement>(null)
  const live = state.mode === 'live'
  const oldCount = oldSheetTripCount()
  // The old sheet goes in once, into an empty list. After that only new trips are added.
  const canBringOld = live && state.bundles.length + state.deleted.length === 0 && oldCount > 0

  const close = () => {
    if (box.current) box.current.open = false
  }

  // A fresh copy of the sheet, chosen by the signed-in person. It is read in the browser.
  const onSheetFile = useCallback(async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    let text = ''
    try {
      text = await readSheetFile(file)
    } catch {
      text = ''
    }
    await importSheetFileToLive(text)
  }, [])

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
        {canBringOld ? (
          <button
            type="button"
            className="lgr-btn lgr-btn--gold"
            disabled={state.busy}
            onClick={() => {
              close()
              void importOldSheetToLive()
            }}
          >
            Bring in the old sheet ({oldCount} trips)
          </button>
        ) : null}
        <button
          type="button"
          className="lgr-btn"
          disabled={!live || state.busy}
          onClick={() => {
            close()
            sheetInput.current?.click()
          }}
        >
          Bring in a fresh sheet
        </button>
        <p className="lgr-meta" style={{ margin: 0 }}>
          Choose the file from the old app’s Financials export. Only trips that are not here yet are added; a trip
          already here is never changed.
        </p>
        <input
          ref={sheetInput}
          type="file"
          accept=".csv,.zip,text/csv,application/zip"
          style={{ display: 'none' }}
          onChange={(e) => void onSheetFile(e)}
        />
      </div>
    </details>
  )
}

export default function LedgerPage() {
  const state = useLedger()
  const { rows, weightsReady } = useSheetRows(state)
  const [params, setParams] = useSearchParams()
  const openId = params.get('trip')
  const open = openId ? (rows.find((r) => r.id === openId) ?? null) : null
  const [inboxOpen, setInboxOpen] = useState(false)

  const setTrip = useCallback(
    (id: string | null) => {
      setParams((prev) => {
        const p = new URLSearchParams(prev)
        // Links from before the tabs went away still land on the sheet.
        p.delete('tab')
        if (id) p.set('trip', id)
        else p.delete('trip')
        return p
      })
    },
    [setParams],
  )
  const openTrip = useCallback((id: string) => setTrip(id), [setTrip])
  const closeTrip = useCallback(() => setTrip(null), [setTrip])
  const canAdd = state.can_edit && state.edits_ready
  useEffect(() => relockTrips, [])

  const waiting = invoicesWaiting(state)
  const loading = state.mode === 'loading' && state.bundles.length === 0

  return (
    <div className="lgr lgr--wide">
      <header className="lgr-head">
        <div style={{ minWidth: 0 }}>
          <h1 className="lgr-h1">Financials</h1>
          <p className="lgr-sub">One line per trip. Tap a trip to see its money and mark it invoiced or paid.</p>
        </div>
        <div className="lgr-head-side">
          <span className="lgr-quiet" title="Nothing on this page reads from QuickBooks or writes to it.">
            QuickBooks: off
          </span>
          <ImportMenu state={state} />
          {canAdd ? (
            <button type="button" className="lgr-btn" onClick={() => setTrip(NEW_TRIP)}>
              Add trip
            </button>
          ) : null}
        </div>
      </header>

      {state.notice ? (
        <div className={`lgr-notice ${state.mode === 'error' ? 'lgr-notice--bad' : ''}`} role="status">
          <span>
            {state.notice}{' '}
            {state.mode === 'error' ? (
              <button type="button" className="lgr-link lgr-link--tap" onClick={() => void refreshLedger()}>
                Try again
              </button>
            ) : null}
          </span>
          {state.mode === 'signed_out' ? (
            <Link className="lgr-btn lgr-btn--gold" to={`/staff/sign-in?next=${encodeURIComponent('/financials')}`}>
              Sign in with a code
            </Link>
          ) : null}
        </div>
      ) : null}
      {state.error && state.mode !== 'error' ? (
        <div className="lgr-notice lgr-notice--bad" role="alert">
          <span>{state.error}</span>
        </div>
      ) : null}

      {state.can_edit && !state.edits_ready ? <EditsOff /> : null}

      {loading ? null : <ToPay state={state} rows={rows} onOpenTrip={openTrip} />}

      <details
        className="lgr-glass lgr-card lgr-details"
        open={inboxOpen}
        onToggle={(e) => setInboxOpen(e.currentTarget.open)}
      >
        <summary>
          <span>
            Invoices from operators
            <small>Add one by hand, or have them arrive from email.</small>
          </span>
          {waiting > 0 ? <span className="lgr-chip lgr-chip--gold">{waiting} waiting</span> : null}
        </summary>
        {/* Built only when opened: the mailbox check does not run for a folded section. */}
        {inboxOpen ? (
          <div className="lgr-fold">
            <InvoiceInbox state={state} rows={rows} onOpenTrip={openTrip} />
          </div>
        ) : null}
      </details>

      <SheetTable state={state} rows={rows} weightsReady={weightsReady} loading={loading} onOpen={openTrip} />

      <DeletedTrips state={state} />

      {loading ? null : <SheetRules state={state} />}

      {open ? (
        <TripDetail key={open.id} state={state} row={open} weightsReady={weightsReady} onClose={closeTrip} />
      ) : openId === NEW_TRIP && canAdd ? (
        <NewTrip state={state} weightsReady={weightsReady} onSaved={openTrip} onClose={closeTrip} />
      ) : null}
    </div>
  )
}
