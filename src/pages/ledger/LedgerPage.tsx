/**
 * Money — the trip ledger. One record per trip drives everything: statuses
 * come from facts, operator invoices flow through an intake, and a check
 * shows where the ledger and QuickBooks disagree.
 *
 * People touch two things here: the exceptions queue and the funding choice.
 */

import { useCallback, useMemo, useRef, type ChangeEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import '@/styles/ledger.css'
import { vendorsNeedingW9 } from '@/domain/ledger'
import {
  importOldSheetToLive,
  importSheetFileToLive,
  oldSheetTripCount,
  refreshLedger,
} from '@/lib/ledgerStore'
import { readSheetFile } from '@/lib/sheetFile'
import { CashTab } from '@/pages/ledger/CashTab'
import { CheckTab } from '@/pages/ledger/CheckTab'
import { ExceptionsTab } from '@/pages/ledger/ExceptionsTab'
import { TripDetail } from '@/pages/ledger/TripDetail'
import { TripsTab } from '@/pages/ledger/TripsTab'
import { useLedger, useTripRows } from '@/pages/ledger/ledgerUi'

type TabId = 'trips' | 'exceptions' | 'cash' | 'check'
const TABS: Array<{ id: TabId; label: string }> = [
  { id: 'trips', label: 'Trips' },
  { id: 'exceptions', label: 'Exceptions' },
  { id: 'cash', label: 'Cash' },
  { id: 'check', label: 'Check' },
]

function isTab(value: string | null): value is TabId {
  return TABS.some((t) => t.id === value)
}

export default function LedgerPage() {
  const state = useLedger()
  const rows = useTripRows(state)
  const [params, setParams] = useSearchParams()
  const tabParam = params.get('tab')
  const tab: TabId = isTab(tabParam) ? tabParam : 'trips'
  const openId = params.get('trip')
  const open = openId ? (rows.find((r) => r.id === openId) ?? null) : null

  const go = useCallback(
    (next: { tab?: TabId; trip?: string | null }) => {
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev)
          if (next.tab) p.set('tab', next.tab)
          if (next.trip === null) p.delete('trip')
          else if (next.trip) p.set('trip', next.trip)
          return p
        },
        { replace: next.trip === undefined },
      )
    },
    [setParams],
  )
  const openTrip = useCallback((id: string) => go({ trip: id }), [go])
  const closeTrip = useCallback(() => go({ trip: null }), [go])

  // A fresh copy of the sheet, chosen by the signed-in person. It is read in the browser.
  const sheetInput = useRef<HTMLInputElement>(null)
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

  const waiting = state.inbox.filter((i) => i.status === 'new').length
  // Operators with no W-9 on file. They sit in the exceptions queue too.
  const w9 = useMemo(
    () => (state.w9_ready ? vendorsNeedingW9(state.bundles, state.vendor_tax) : []),
    [state.w9_ready, state.bundles, state.vendor_tax],
  )
  const exceptions = waiting + w9.length
  const counts: Record<TabId, number | null> = {
    trips: null,
    exceptions,
    cash: null,
    check: state.findings.length || null,
  }

  return (
    <div className="lgr">
      <header className="lgr-head">
        <div style={{ minWidth: 0 }}>
          <div className="lgr-kicker">Money</div>
          <h1 className="lgr-h1">Trip ledger</h1>
          <p className="lgr-sub">
            One record per trip. Statuses come from documents and QuickBooks, never from a typed box.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
          {state.mode === 'live' ? (
            <>
              <button
                type="button"
                className="lgr-link lgr-link--tap"
                disabled={state.busy}
                title="Choose the file from Lovable's Financials export. Only trips not here yet are added."
                onClick={() => sheetInput.current?.click()}
              >
                Bring in a fresh sheet
              </button>
              <input
                ref={sheetInput}
                type="file"
                accept=".csv,.zip,text/csv,application/zip"
                style={{ display: 'none' }}
                onChange={(e) => void onSheetFile(e)}
              />
            </>
          ) : null}
          <Link className="lgr-link lgr-link--tap" to="/financials/sheet">
            Old sheet
          </Link>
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
            <Link
              className="lgr-btn lgr-btn--gold"
              to={`/staff/sign-in?next=${encodeURIComponent('/financials')}`}
            >
              Sign in with a code
            </Link>
          ) : null}
          {state.mode === 'live' && state.bundles.length === 0 && oldSheetTripCount() > 0 ? (
            <button
              type="button"
              className="lgr-btn lgr-btn--gold"
              disabled={state.busy}
              onClick={() => void importOldSheetToLive()}
            >
              Bring in the old sheet ({oldSheetTripCount()} trips)
            </button>
          ) : null}
        </div>
      ) : null}
      {state.error && state.mode !== 'error' ? (
        <div className="lgr-notice lgr-notice--bad" role="alert">
          <span>{state.error}</span>
        </div>
      ) : null}

      <nav className="lgr-tabs" aria-label="Ledger screens">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            className={tab === t.id ? 'is-on' : ''}
            aria-current={tab === t.id ? 'page' : undefined}
            onClick={() => go({ tab: t.id })}
          >
            {t.label}
            {counts[t.id] != null ? (
              <span className={`n ${t.id === 'exceptions' && exceptions > 0 ? 'is-hot' : ''}`}>{counts[t.id]}</span>
            ) : null}
          </button>
        ))}
      </nav>

      {state.mode === 'loading' && state.bundles.length === 0 ? (
        <div className="lgr-glass lgr-empty">Loading the ledger…</div>
      ) : tab === 'trips' ? (
        <TripsTab state={state} rows={rows} onOpen={openTrip} />
      ) : tab === 'exceptions' ? (
        <ExceptionsTab state={state} rows={rows} w9={w9} onOpenTrip={openTrip} onGoToCheck={() => go({ tab: 'check' })} />
      ) : tab === 'cash' ? (
        <CashTab state={state} onOpenTrip={openTrip} />
      ) : (
        <CheckTab state={state} onOpenTrip={openTrip} />
      )}

      {open ? <TripDetail state={state} row={open} onClose={closeTrip} /> : null}
    </div>
  )
}
