/**
 * Financials → "Changes" on a trip, folded: who changed what, when, from what
 * to what. Read from the ledger's own log when it is opened.
 */

import { useEffect, useState } from 'react'
import { groupChanges, type ChangeSource, type TripChange } from '@/domain/ledger'
import { loadTripChanges } from '@/lib/ledgerStore'

const OTHER_SOURCES: Record<Exclude<ChangeSource, 'hand'>, string> = {
  booking: 'From the trip page',
  import: 'Brought in with a sheet',
  invoice: 'From the operator’s invoice',
}

function when(at: string): string {
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function TripChanges({ id, version }: { id: string; version: unknown }) {
  const [open, setOpen] = useState(false)
  const [changes, setChanges] = useState<TripChange[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  // `version` is the trip as the sheet has it: read the log again after a change.
  useEffect(() => {
    if (!open) return
    let live = true
    void loadTripChanges(id).then((r) => {
      if (!live) return
      setProblem(r.ok ? null : r.message)
      if (r.ok) setChanges(r.changes)
    })
    return () => {
      live = false
    }
  }, [open, id, version])

  return (
    <details className="lgr-glass lgr-card lgr-details" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Changes</summary>
      {problem ? <div className="lgr-notice lgr-notice--bad">{problem}</div> : null}
      {!problem && !changes ? <div className="lgr-meta">Loading…</div> : null}
      {changes?.length === 0 ? <div className="lgr-meta">Nothing has been changed.</div> : null}
      {changes?.length ? (
        <ol className="lgr-changes">
          {groupChanges(changes).map((g) => (
            <li key={g.key}>
              <div className="lgr-meta">
                {when(g.at)} · {g.source === 'hand' ? g.who : OTHER_SOURCES[g.source]}
              </div>
              {g.changes.map((c) => (
                <div key={c.key} className="lgr-change">
                  <span>{c.what}</span>
                  {c.note ? <span className="v">{c.note}</span> : null}
                  {c.from != null || c.to != null ? (
                    <span className="v">
                      {c.from != null ? <s>{c.from}</s> : null}
                      {c.from != null && c.to != null ? ' ' : null}
                      {c.to ?? (c.from != null ? '(blank)' : null)}
                    </span>
                  ) : null}
                </div>
              ))}
            </li>
          ))}
        </ol>
      ) : null}
    </details>
  )
}
