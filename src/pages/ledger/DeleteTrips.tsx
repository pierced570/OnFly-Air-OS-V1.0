/**
 * Financials → deleting trips and bringing them back. Deleting is a stamp:
 * the trip leaves the sheet and waits under "Deleted" at the foot of it.
 */

import { useEffect } from 'react'
import type { LedgerBundle } from '@/domain/ledger'
import { deleteTrips, restoreTrip, tripLock, type LedgerState } from '@/lib/ledgerStore'
import { ResultNote, formatDay, tripName, useAction } from '@/pages/ledger/ledgerUi'

const NAMED = 6

export function ConfirmDelete({
  trips,
  onDone,
  onClose,
}: {
  trips: LedgerBundle[]
  onDone: () => void
  onClose: () => void
}) {
  const action = useAction()
  const open = trips.filter((b) => !tripLock(b))
  const locked = trips.length - open.length
  const many = open.length !== 1

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return (
    <div className="lgr-scrim lgr-scrim--mid" onClick={onClose}>
      <div
        className="lgr-confirm lgr-rise"
        role="alertdialog"
        aria-modal="true"
        aria-label={many ? 'Delete trips' : 'Delete trip'}
        onClick={(e) => e.stopPropagation()}
      >
        {open.length ? (
          <>
            <h3>{many ? `Delete ${open.length} trips?` : 'Delete this trip?'}</h3>
            <ul>
              {open.slice(0, NAMED).map((b) => (
                <li key={b.trip.id}>{tripName(b)}</li>
              ))}
              {open.length > NAMED ? <li>and {open.length - NAMED} more</li> : null}
            </ul>
            <p className="lgr-meta">
              You can bring {many ? 'them' : 'it'} back from Deleted, at the bottom of the page.
              {locked ? ` ${locked} locked ${locked === 1 ? 'trip stays' : 'trips stay'}.` : ''}
            </p>
          </>
        ) : (
          <>
            <h3>{locked === 1 ? 'That trip is locked' : 'Those trips are locked'}</h3>
            <p className="lgr-meta">
              {trips[0] ? tripLock(trips[0])?.reason : ''} Open a trip and unlock it to delete it.
            </p>
          </>
        )}
        <ResultNote result={action.result && !action.result.ok ? action.result : null} />
        <div className="lgr-editbtns">
          {open.length ? (
            <button
              type="button"
              className="lgr-btn lgr-btn--danger"
              disabled={action.busy}
              onClick={() =>
                void action.run(() => deleteTrips(open.map((b) => b.trip.id))).then((r) => {
                  if (r.ok) onDone()
                })
              }
            >
              {action.busy ? 'Deleting…' : 'Delete'}
            </button>
          ) : null}
          <button type="button" className="lgr-btn" autoFocus onClick={onClose}>
            {open.length ? 'Keep' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  )
}

export function DeletedTrips({ state }: { state: LedgerState }) {
  const action = useAction()
  if (!state.deleted.length) return null
  const list = [...state.deleted].sort((a, b) => (b.trip.deleted_at ?? '').localeCompare(a.trip.deleted_at ?? ''))
  return (
    <details className="lgr-glass lgr-card lgr-details">
      <summary>Deleted ({list.length})</summary>
      <div className="lgr-rows">
        {list.map((b) => (
          <div key={b.trip.id} className="lgr-line lgr-line--tap">
            <div className="l">
              {tripName(b)}
              <small>
                {formatDay(b.trip.deleted_at)}
                {b.trip.deleted_by ? ` · ${b.trip.deleted_by}` : ''}
              </small>
            </div>
            <button
              type="button"
              className="lgr-btn"
              disabled={!state.can_edit || !state.edits_ready || action.busy}
              onClick={() => void action.run(() => restoreTrip(b.trip.id))}
            >
              Bring back
            </button>
          </div>
        ))}
      </div>
      <ResultNote result={action.result && !action.result.ok ? action.result : null} />
    </details>
  )
}
