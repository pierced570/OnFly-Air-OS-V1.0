/**
 * Freight lanes — the sales list. Lanes that had repeat freight flights in the
 * last 30 days: how often, who flew it, a likely shipper and receiver (guesses,
 * and labelled as guesses), and an opening question for a person to ask.
 *
 * Each lane gets an owner, a next step, a due day, a status and notes, saved
 * in this browser and shared with the team when the database copy is reachable.
 *
 * Staff only, loaded on demand from the Leads page — kept away from booking.
 * Nothing on this screen calls, texts or emails anyone.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import '@/styles/operator-finder.css'
import '@/styles/big-lift.css'
import {
  FREIGHT_LANES,
  FREIGHT_LEAD_GUESS_NOTE,
  FREIGHT_LEAD_RULE,
  FREIGHT_LEAD_STATUSES,
  FREIGHT_LEAD_STATUS_LABEL,
  SURENESS_LABEL,
  countByStatus,
  filterFreightLeads,
  joinFreightLeads,
  laneCodes,
  lanePlaces,
  laneSureness,
  type FreightLeadFilter,
  type FreightLeadRow,
  type FreightLeadStatus,
} from '@/domain/freightLeads'
import {
  freightLeadSync,
  getFreightTracking,
  saveFreightLead,
  subscribeFreightLeads,
  syncFreightLeads,
} from '@/lib/freightLeadStore'
import { listStaff, subscribeStaff } from '@/lib/staffStore'
import { formatAgo } from '@/pages/network/finder/finderUi'

type StatusFilter = NonNullable<FreightLeadFilter['status']>

const STATUS_FILTERS: StatusFilter[] = ['open', 'new', 'working', 'won', 'dropped', 'all']

function dayLabel(day: string): string {
  const d = new Date(`${day}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return day
  return d.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' })
}

function ShieldIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 3 5 6v5.5c0 4.2 2.9 7.9 7 9.5 4.1-1.6 7-5.3 7-9.5V6l-7-3Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M12 8.5v4.5M12 16h.01" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

/**
 * A text box that follows the saved value until the person types, and takes
 * the saved value again when it changes underneath (a save, or the team copy).
 */
function useDraft(saved: string): [string, (v: string) => void] {
  const [base, setBase] = useState(saved)
  const [draft, setDraft] = useState(saved)
  if (saved !== base) {
    setBase(saved)
    setDraft(saved)
  }
  return [draft, setDraft]
}

function LeadCard({ row, staff }: { row: FreightLeadRow; staff: ReturnType<typeof listStaff> }) {
  const { lane, tracking, overdue } = row
  const touched = !!tracking.updatedAt
  const [open, setOpen] = useState(false)
  const [nextStep, setNextStep] = useDraft(tracking.nextStep)
  const [notes, setNotes] = useDraft(tracking.notes)
  const sure = laneSureness(lane)
  const done = tracking.status === 'won' || tracking.status === 'dropped'
  const ownerKnown = !tracking.ownerId || staff.some((s) => s.id === tracking.ownerId)
  const fromPlaces = lanePlaces(lane.fromArea)
  const toPlaces = lanePlaces(lane.toArea)

  function setOwner(id: string) {
    const person = staff.find((s) => s.id === id)
    saveFreightLead(lane.key, { ownerId: person?.id ?? '', ownerName: person?.name ?? '' })
  }

  const summary = [
    tracking.ownerName ? `Owner ${tracking.ownerName}` : 'No owner yet',
    tracking.nextStep ? `Next: ${tracking.nextStep}` : '',
    tracking.dueDate ? `Due ${dayLabel(tracking.dueDate)}` : '',
  ].filter(Boolean)

  return (
    <article className={`opf-glass fl-card ${done ? 'is-done' : ''}`} data-lane={lane.key}>
      <div className="fl-head">
        <div className={`fl-pri is-${lane.priority}`} aria-label={`Priority ${lane.priority}`}>
          <b>{lane.priority}</b>
          <span>Priority</span>
        </div>
        <div className="fl-lane">
          <div className="fl-codes">
            {laneCodes(lane.fromArea)}
            <span className="arrow" aria-label="to">
              →
            </span>
            {laneCodes(lane.toArea)}
          </div>
          <div className="fl-places">
            {fromPlaces} to {toPlaces}
          </div>
        </div>
      </div>

      <div className="fl-nums">
        <div className="bl-stat">
          <span className="k">Flights · 30 days</span>
          <span className="v">{lane.flights30d ?? '—'}</span>
        </div>
        <div className="bl-stat">
          <span className="k">Days flown</span>
          <span className="v">{lane.daysFlown ?? '—'}</span>
        </div>
        <div className="bl-stat">
          <span className="k">Carriers</span>
          <span className="v">{lane.carrierCount ?? '—'}</span>
        </div>
      </div>

      <div>
        <div className="opf-eyebrow" style={{ marginBottom: 6 }}>
          Who flew it
        </div>
        <div className="fl-who">
          {lane.whoFlewIt.length === 0 ? (
            <span className="opf-sub">Not on the sheet</span>
          ) : (
            lane.whoFlewIt.map((w) => (
              <span key={w.name} className="opf-chip">
                {w.name}
                {w.flights != null ? <b>{w.flights}</b> : null}
              </span>
            ))
          )}
        </div>
      </div>

      <div className="fl-guess">
        <span className="fl-guess__tag">Guess — not confirmed</span>
        <div className="fl-pair">
          <div>
            <span className="k">Likely shipper</span>
            <span className={lane.likelyShipper ? 'v' : 'v is-none'}>{lane.likelyShipper || 'Not known'}</span>
          </div>
          <div>
            <span className="k">Likely receiver</span>
            <span className={lane.likelyReceiver ? 'v' : 'v is-none'}>{lane.likelyReceiver || 'Not known'}</span>
          </div>
        </div>
        {lane.why ? (
          <div className="fl-why">
            <span className="k">Why</span>
            <span className="v">{lane.why}</span>
          </div>
        ) : null}
        <div className="fl-sure">
          <b>How sure: {SURENESS_LABEL[sure]}</b>
          {lane.howSure && lane.howSure !== SURENESS_LABEL[sure] ? ` — ${lane.howSure}` : ''}
        </div>
      </div>

      {lane.ask ? (
        <div className="fl-script">
          <span className="k">Opening question to ask · nothing is sent</span>
          <q>{lane.ask}</q>
        </div>
      ) : null}

      <div className="fl-status" role="group" aria-label={`Status of ${laneCodes(lane.fromArea)} to ${laneCodes(lane.toArea)}`}>
        {FREIGHT_LEAD_STATUSES.map((s) => (
          <button
            key={s}
            type="button"
            className={tracking.status === s ? 'is-on' : ''}
            aria-pressed={tracking.status === s}
            onClick={() => {
              if (tracking.status !== s) saveFreightLead(lane.key, { status: s })
            }}
          >
            {FREIGHT_LEAD_STATUS_LABEL[s]}
          </button>
        ))}
      </div>

      <div className="fl-summary">
        {overdue && <span className="opf-chip opf-chip--red">Overdue</span>}
        {summary.map((s) => (
          <span key={s} className="opf-chip" style={{ whiteSpace: 'normal' }}>
            {s}
          </span>
        ))}
      </div>

      <button type="button" className="bl-btn bl-btn--wide" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Done' : 'Owner, next step, due day, notes'}
      </button>

      {open && (
        <div className="fl-form">
          <label className="opf-field">
            <span>Owner</span>
            <select className="opf-input" value={tracking.ownerId} onChange={(e) => setOwner(e.target.value)}>
              <option value="">Nobody yet</option>
              {!ownerKnown && <option value={tracking.ownerId}>{tracking.ownerName || 'Someone no longer on the roster'}</option>}
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="opf-field">
            <span>Due day (UTC)</span>
            <input
              className="opf-input"
              type="date"
              value={tracking.dueDate}
              onChange={(e) => saveFreightLead(lane.key, { dueDate: e.target.value })}
            />
          </label>
          <label className="opf-field full">
            <span>Next step</span>
            <input
              className="opf-input"
              value={nextStep}
              onChange={(e) => setNextStep(e.target.value)}
              onBlur={() => {
                if (nextStep.trim() !== tracking.nextStep) saveFreightLead(lane.key, { nextStep })
              }}
              placeholder="Who to ring and what to ask"
            />
          </label>
          <label className="opf-field full">
            <span>Notes</span>
            <textarea
              className="opf-input"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              onBlur={() => {
                if (notes.trim() !== tracking.notes) saveFreightLead(lane.key, { notes })
              }}
              placeholder="What you found out, who you spoke to"
            />
          </label>
        </div>
      )}

      {touched && (
        <div className="fl-saved" role="status">
          Saved · {tracking.updatedBy} · {formatAgo(tracking.updatedAt)}
        </div>
      )}
    </article>
  )
}

export default function FreightLeadsPanel() {
  const tracking = useSyncExternalStore(subscribeFreightLeads, getFreightTracking, getFreightTracking)
  const sync = useSyncExternalStore(subscribeFreightLeads, freightLeadSync, freightLeadSync)
  const staffAll = useSyncExternalStore(subscribeStaff, listStaff, listStaff)
  const staff = useMemo(() => staffAll.filter((s) => s.active), [staffAll])

  const [status, setStatus] = useState<StatusFilter>('open')
  const [ownerId, setOwnerId] = useState('')
  const [query, setQuery] = useState('')

  useEffect(() => {
    void syncFreightLeads()
  }, [])

  const rows = useMemo(() => joinFreightLeads(FREIGHT_LANES, tracking), [tracking])
  const counts = useMemo(() => countByStatus(rows), [rows])
  const shown = useMemo(() => filterFreightLeads(rows, { status, ownerId, query }), [rows, status, ownerId, query])
  const overdue = rows.filter((r) => r.overdue).length

  const countFor = (f: StatusFilter) =>
    f === 'all' ? rows.length : f === 'open' ? counts.new + counts.working : counts[f as FreightLeadStatus]
  const labelFor = (f: StatusFilter) => (f === 'all' ? 'All' : f === 'open' ? 'Open' : FREIGHT_LEAD_STATUS_LABEL[f as FreightLeadStatus])

  return (
    <div className="opf fl">
      <div className="fl-rule" role="note">
        <ShieldIcon />
        <div>
          {FREIGHT_LEAD_RULE}
          <small>
            {FREIGHT_LEAD_GUESS_NOTE} Check before you rely on one. Nothing is sent from this screen.
          </small>
        </div>
      </div>

      <div className="fl-filters" role="group" aria-label="Filter the freight lanes">
        {STATUS_FILTERS.map((f) => (
          <button key={f} type="button" className={`fl-pill ${status === f ? 'is-on' : ''}`} aria-pressed={status === f} onClick={() => setStatus(f)}>
            {labelFor(f)}
            <span className="n">{countFor(f)}</span>
          </button>
        ))}
      </div>
      <div className="fl-filters">
        <select className="opf-input" value={ownerId} onChange={(e) => setOwnerId(e.target.value)} aria-label="Filter by owner">
          <option value="">Any owner</option>
          <option value="none">Nobody yet</option>
          {staff.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <input
          className="opf-input"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search lanes"
          aria-label="Search the freight lanes"
        />
      </div>

      <p className="opf-sub" style={{ margin: 0 }} role="status">
        {shown.length} of {rows.length} lanes
        {overdue > 0 ? ` · ${overdue} overdue` : ''} ·{' '}
        {sync === 'synced'
          ? 'Shared with the team.'
          : sync === 'local'
            ? 'Saved in this browser only — the team copy could not be reached.'
            : 'Saved in this browser only.'}
      </p>

      {shown.length === 0 ? (
        <div className="opf-glass" style={{ padding: 18 }}>
          <p className="opf-sub" style={{ margin: 0 }}>
            No lanes match. Try “All”, or clear the search.
          </p>
        </div>
      ) : (
        <div className="fl-list">
          {shown.map((row) => (
            <LeadCard key={row.lane.key} row={row} staff={staff} />
          ))}
        </div>
      )}
    </div>
  )
}
