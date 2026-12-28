/**
 * What a tap on the fleet map opens: one company, one aircraft, or the list of
 * companies inside a count bubble. Everything is named in words; colour is
 * only ever a second cue. The phone button opens the dispatcher's own phone.
 */

import type { ReactNode } from 'react'
import type { MapCompany } from '@/domain/fleetMap'
import { liveStatusText } from '@/domain/liveFleet'
import { AIRCRAFT_CLASSES, CLASS_SHORT, statusTier } from '@/domain/operatorDirectory'
import type { MapDot } from '@/domain/operatorFinder'
import { OUR_LIST_ONLY } from '@/domain/ourOperators'
import { ClassSwatch } from '@/pages/network/finder/OperatorCard'
import { STATUS_TONE, telHref } from '@/pages/network/finder/finderUi'

function Shell({ label, onClose, children }: { label: string; onClose?: () => void; children: ReactNode }) {
  return (
    <section className="opf-mapcard" aria-label={label} data-testid="map-card">
      {onClose && (
        <button type="button" className="opf-mapcard-x" aria-label="Close" onClick={onClose}>
          ×
        </button>
      )}
      {children}
    </section>
  )
}

function CallButton({ phone, name }: { phone: string; name: string }) {
  const href = phone ? telHref(phone) : null
  if (!phone) return <p className="opf-sub">No phone on file yet.</p>
  if (!href) return <p className="opf-mono">{phone}</p>
  return (
    <a className="opf-btn opf-btn--gold opf-mapcall" href={href} aria-label={`Call ${name}, ${phone}`}>
      Call {phone}
    </a>
  )
}

function StatusChip({ company }: { company: MapCompany }) {
  if (company.ourId) return <span className="opf-chip opf-chip--gold">On our operator list</span>
  return (
    <span className={`opf-chip opf-chip--${STATUS_TONE[company.status]}`}>
      {statusTier(company.status) === 3 ? 'New lead' : company.status}
    </span>
  )
}

export function CompanyCard({
  company,
  onOpen,
  onClose,
}: {
  company: MapCompany
  onOpen: (c: MapCompany) => void
  /** Absent while the pointer only rests on the company. */
  onClose?: () => void
}) {
  const classes = AIRCRAFT_CLASSES.filter((c) => company.classCounts[c])
  return (
    <Shell label={company.name} onClose={onClose}>
      <div className="t">{company.name}</div>
      {company.certificateName && <div className="opf-sub">on {company.certificateName}</div>}
      <div className="opf-sub">
        {company.base || 'Base not on file'}
        {company.base && !company.baseConfirmed ? ' · base not confirmed' : ''}
      </div>
      <div>
        <StatusChip company={company} />
      </div>
      {classes.length > 0 ? (
        <ul className="opf-mapfleet" aria-label="Fleet by class">
          {classes.map((c) => (
            <li key={c}>
              <ClassSwatch cls={c} />
              <b>{company.classCounts[c]}</b> {CLASS_SHORT[c]}
            </li>
          ))}
        </ul>
      ) : (
        <p className="opf-sub">{company.ourId ? `${OUR_LIST_ONLY}.` : 'No aircraft on file.'}</p>
      )}
      <CallButton phone={company.phone} name={company.name} />
      <button type="button" className="opf-link" onClick={() => onOpen(company)}>
        Open full card
      </button>
    </Shell>
  )
}

export function AircraftCard({
  dot,
  phone,
  nowMs,
  watched,
  onWatch,
  onOpen,
  onClose,
}: {
  dot: MapDot
  phone: string
  nowMs: number
  watched: boolean
  onWatch: (dot: MapDot) => void
  onOpen: (tail: string) => void
  onClose: () => void
}) {
  return (
    <Shell label={dot.tail} onClose={onClose}>
      <div className="t opf-mono">{dot.tail}</div>
      <div className="opf-mapline">
        <ClassSwatch cls={dot.cls} /> {dot.model || 'Type not on file'} · {CLASS_SHORT[dot.cls]}
      </div>
      <div className="opf-sub">{dot.operatorName}</div>
      <div className="opf-sub">
        {dot.live
          ? `Last seen: ${lowerFirst(liveStatusText({ ...dot.live, nearestAirport: dot.live.airport }, nowMs))}`
          : 'Not seen in the last 24 hours. Shown at its company’s base.'}
      </div>
      <CallButton phone={phone} name={dot.operatorName} />
      <div className="opf-maplinks">
        <button type="button" className="opf-link" onClick={() => onOpen(dot.tail)}>
          Open full card
        </button>
        {!watched && (
          <button type="button" className="opf-link" onClick={() => onWatch(dot)}>
            Watch this aircraft
          </button>
        )}
      </div>
    </Shell>
  )
}

function lowerFirst(s: string): string {
  return s.replace(/^Last seen /, '').replace(/^[A-Z]/, (c) => c.toLowerCase())
}

/** The companies inside a count bubble, so a far-out tap already gives names. */
export function CompanyGroup({
  companies,
  onPick,
  onClose,
}: {
  companies: MapCompany[]
  onPick: (c: MapCompany) => void
  onClose: () => void
}) {
  return (
    <Shell label="Companies here" onClose={onClose}>
      <div className="t">{companies.length} companies here</div>
      <div className="opf-mapgroup">
        {companies.map((c) => (
          <button key={c.key} type="button" onClick={() => onPick(c)}>
            <span className={`opf-mapsq ${c.known ? 'is-known' : ''}`} aria-hidden="true" />
            <span>
              <b>{c.name}</b>
              <span className="opf-sub">
                {c.base}
                {c.aircraft ? ` · ${c.aircraft} aircraft` : ''}
                {c.known ? '' : ' · new lead'}
              </span>
            </span>
          </button>
        ))}
      </div>
    </Shell>
  )
}
