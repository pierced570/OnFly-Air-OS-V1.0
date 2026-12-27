/**
 * Forklifts at one airport — who has one, how sure we are, and how to reach
 * them. Staff can add someone or correct a row; what they type is kept and a
 * refresh of the starter list never overwrites it.
 *
 * Internal only. Nothing here calls, texts or emails anyone: the phone button
 * opens the dispatcher's own dialler.
 */

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  FORKLIFT_STATUSES,
  FORKLIFT_STATUS_LABEL,
  FORKLIFT_STATUS_TONE,
  airportForkliftSummary,
  forkliftSpecLine,
  type AirportForklift,
  type AirportForkliftView,
  type ForkliftStatus,
} from '@/domain/airportForklifts'
import { GeneratedPictureTile } from '@/components/GeneratedPictureTile'
import { lookupAirport } from '@/domain/airports'
import { LOADING_FORKLIFT_PICTURE } from '@/domain/generatedPictures'
import {
  addForklift,
  airportForkliftPackState,
  forkliftAirportCode,
  getAirportForkliftRevision,
  listForkliftsAt,
  loadAirportForklifts,
  removeForklift,
  saveForklift,
  subscribeAirportForklifts,
} from '@/lib/airportForkliftStore'
import { ForkliftRule, LoadingCallScript } from './LoadingCallScript'
import { ForkliftIcon, PhoneIcon, formatDay, telHref } from './groundUi'
import '@/styles/ground.css'

const STATUS_SHORT: Record<ForkliftStatus, string> = {
  called: 'Yes — called',
  listed: 'Listed',
  ask: 'Ask',
}

function toneClass(status: ForkliftStatus): string {
  const tone = FORKLIFT_STATUS_TONE[status]
  return tone === 'green' ? 'gnd-chip gnd-chip--green' : tone === 'gold' ? 'gnd-chip gnd-chip--gold' : 'gnd-chip'
}

type Draft = {
  name: string
  phone: string
  contact: string
  status: ForkliftStatus
  hours: string
  fee: string
  capacityLb: string
  forkLengthIn: string
  afterHoursOperator: string
  found: string
}

function draftFrom(row: AirportForklift | null): Draft {
  return {
    name: row?.name ?? '',
    phone: row?.phone ?? '',
    contact: row?.contact ?? '',
    status: row?.status ?? 'ask',
    hours: row?.hours ?? '',
    fee: row?.fee ?? '',
    capacityLb: row?.capacityLb != null ? String(row.capacityLb) : '',
    forkLengthIn: row?.forkLengthIn != null ? String(row.forkLengthIn) : '',
    afterHoursOperator: row?.afterHoursOperator ?? '',
    found: row?.found ?? '',
  }
}

function num(text: string): number | null {
  const n = Number(text.replace(/[,\s]/g, ''))
  return Number.isFinite(n) && n > 0 ? n : null
}

function ForkliftForm(props: {
  icao: string
  row: AirportForkliftView | null
  onDone: () => void
}) {
  const [d, setD] = useState<Draft>(() => draftFrom(props.row))
  const [error, setError] = useState('')
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }))

  function save() {
    const fields = {
      name: d.name.trim(),
      phone: d.phone.trim(),
      contact: d.contact.trim(),
      status: d.status,
      hours: d.hours.trim(),
      fee: d.fee.trim(),
      capacityLb: num(d.capacityLb),
      forkLengthIn: num(d.forkLengthIn),
      afterHoursOperator: d.afterHoursOperator.trim(),
      found: d.found.trim(),
    }
    try {
      if (!fields.name) throw new Error('Who has the forklift? Add a name.')
      if (props.row) saveForklift(props.row, fields)
      else addForklift(props.icao, fields)
      props.onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="gnd-section" style={{ padding: '12px 0 4px' }} data-testid="forklift-form">
      <div className="gnd-grid2">
        <label className="gnd-field full">
          <span>Who has it</span>
          <input
            className="gnd-input"
            value={d.name}
            onChange={(e) => set('name', e.target.value)}
            placeholder="FBO, cargo handler or airport office"
            data-testid="forklift-name"
          />
        </label>
        <div className="gnd-field full">
          <span>How sure are we</span>
          <div className="gnd-seg" role="group" aria-label="Forklift status">
            {FORKLIFT_STATUSES.map((s) => (
              <button
                key={s}
                type="button"
                className={d.status === s ? 'is-on' : ''}
                aria-pressed={d.status === s}
                onClick={() => set('status', s)}
                title={FORKLIFT_STATUS_LABEL[s]}
                data-testid={`forklift-status-${s}`}
              >
                {STATUS_SHORT[s]}
              </button>
            ))}
          </div>
          <span className="gnd-sub" style={{ textTransform: 'none', letterSpacing: 0 }}>
            {d.status === 'called'
              ? 'You rang them and they said yes. Your name and today are saved with it.'
              : d.status === 'listed'
                ? 'Their own site or fee sheet says so. Nobody has called.'
                : 'Not known yet. Call and ask.'}
          </span>
        </div>
        <label className="gnd-field">
          <span>Phone</span>
          <input
            className="gnd-input"
            value={d.phone}
            onChange={(e) => set('phone', e.target.value)}
            inputMode="tel"
            autoComplete="off"
          />
        </label>
        <label className="gnd-field">
          <span>Ask for</span>
          <input className="gnd-input" value={d.contact} onChange={(e) => set('contact', e.target.value)} />
        </label>
        <label className="gnd-field">
          <span>Lifts (lb)</span>
          <input
            className="gnd-input"
            value={d.capacityLb}
            onChange={(e) => set('capacityLb', e.target.value)}
            inputMode="numeric"
            placeholder="Unknown"
          />
        </label>
        <label className="gnd-field">
          <span>Fork length (in)</span>
          <input
            className="gnd-input"
            value={d.forkLengthIn}
            onChange={(e) => set('forkLengthIn', e.target.value)}
            inputMode="numeric"
            placeholder="Unknown"
          />
        </label>
        <label className="gnd-field">
          <span>Hours</span>
          <input className="gnd-input" value={d.hours} onChange={(e) => set('hours', e.target.value)} />
        </label>
        <label className="gnd-field">
          <span>Fee</span>
          <input className="gnd-input" value={d.fee} onChange={(e) => set('fee', e.target.value)} />
        </label>
        <label className="gnd-field full">
          <span>Who drives it after hours</span>
          <input
            className="gnd-input"
            value={d.afterHoursOperator}
            onChange={(e) => set('afterHoursOperator', e.target.value)}
          />
        </label>
        <label className="gnd-field full">
          <span>Notes</span>
          <textarea className="gnd-input" value={d.found} onChange={(e) => set('found', e.target.value)} />
        </label>
      </div>
      {error ? (
        <div className="gnd-banner gnd-banner--stop" role="alert">
          {error}
        </div>
      ) : null}
      <div className="gnd-row">
        <button type="button" className="gnd-btn gnd-btn--solid" onClick={save} data-testid="forklift-save">
          Save
        </button>
        <button type="button" className="gnd-btn" onClick={props.onDone}>
          Cancel
        </button>
        {props.row ? (
          <button
            type="button"
            className="gnd-link"
            style={{ marginLeft: 'auto' }}
            onClick={() => {
              if (window.confirm(`Take ${props.row!.name} off ${props.icao}? It is hidden, not deleted.`)) {
                removeForklift(props.row!)
                props.onDone()
              }
            }}
          >
            Not here — hide it
          </button>
        ) : null}
      </div>
    </div>
  )
}

function ForkliftRow(props: { row: AirportForkliftView; icao: string }) {
  const { row } = props
  const [editing, setEditing] = useState(false)
  const href = telHref(row.phone)
  const spec = forkliftSpecLine(row)
  const facts: Array<[string, string]> = [
    ['Lifts', spec || 'Not known — ask'],
    ['Hours', row.hours || 'Not known — ask'],
    ['Fee', row.fee || 'Not known — ask'],
  ]
  if (row.afterHoursOperator) facts.push(['After hours', row.afterHoursOperator])
  if (row.contact) facts.push(['Ask for', row.contact])
  if (row.said) facts.push(['They say', row.said])
  if (row.confirmedOn) {
    facts.push(['Called', `${row.confirmedBy || 'Staff'} · ${formatDay(row.confirmedOn)}`])
  }

  return (
    <div className="gnd-lift" data-testid="forklift-row">
      <div className="gnd-lift-head">
        <span className="gnd-lift-name">{row.name}</span>
        <span className={toneClass(row.status)} title={FORKLIFT_STATUS_LABEL[row.status]} data-testid="forklift-chip">
          {FORKLIFT_STATUS_LABEL[row.status]}
        </span>
      </div>
      <dl className="gnd-kv">
        {facts.map(([k, v]) => (
          <div key={k} style={{ display: 'contents' }}>
            <dt>{k}</dt>
            <dd className={v.startsWith('Not known') ? 'gnd-mute' : ''}>{v}</dd>
          </div>
        ))}
      </dl>
      {row.found ? <div className="gnd-note">{row.found}</div> : null}
      <div className="gnd-row gnd-row--between">
        {href ? (
          <a className="gnd-call gnd-call--sm" href={href} data-testid="forklift-call">
            <PhoneIcon size={16} />
            {row.phone}
          </a>
        ) : (
          <span className="gnd-chip">No phone on file</span>
        )}
        <button type="button" className="gnd-link" onClick={() => setEditing((v) => !v)} data-testid="forklift-correct">
          {editing ? 'Close' : 'Correct'}
        </button>
      </div>
      {row.origin !== 'list' || row.source ? (
        <div className="gnd-sub">
          {row.origin === 'staff'
            ? `Updated by ${row.updatedBy || 'staff'}${row.updatedAt ? ` · ${formatDay(row.updatedAt)}` : ''}`
            : row.source
              ? `Source: ${row.source}`
              : 'From the FBO directory'}
        </div>
      ) : null}
      {editing ? <ForkliftForm icao={props.icao} row={row} onDone={() => setEditing(false)} /> : null}
    </div>
  )
}

export function AirportLoadingPanel(props: { airportCode: string }) {
  const icao = forkliftAirportCode(props.airportCode)
  const revision = useSyncExternalStore(
    subscribeAirportForklifts,
    getAirportForkliftRevision,
    getAirportForkliftRevision,
  )
  const [adding, setAdding] = useState(false)

  useEffect(() => {
    void loadAirportForklifts()
  }, [])

  const rows = useMemo(() => {
    void revision
    return listForkliftsAt(icao)
  }, [icao, revision])

  if (icao.length < 3) return null

  const airport = lookupAirport(icao)
  const state = airportForkliftPackState()
  const summary = airportForkliftSummary(rows)

  return (
    <section className="gnd gnd-glass gnd-section" data-testid="airport-loading-panel">
      <div className="gnd-van-head">
        <GeneratedPictureTile
          name={LOADING_FORKLIFT_PICTURE}
          size="thumb"
          fallback={
            <span className="gnd-van-ico">
              <ForkliftIcon size={22} />
            </span>
          }
        />
        <div className="gnd-van-title">
          <div className="gnd-eyebrow">Forklifts and loading</div>
          <h3 className="gnd-h">
            <span className="gnd-mono">{icao}</span>
            {airport ? ` · ${airport.city}${airport.state ? `, ${airport.state}` : ''}` : ''}
          </h3>
        </div>
        {summary.status !== 'none' ? (
          <span className={toneClass(summary.status)} data-testid="forklift-summary">
            {STATUS_SHORT[summary.status]}
          </span>
        ) : null}
      </div>

      {state === 'loading' || state === 'idle' ? (
        <div className="gnd-sub">Loading the list…</div>
      ) : rows.length === 0 ? (
        <div className="gnd-body" data-testid="forklift-empty">
          Nobody on file at <span className="gnd-mono">{icao}</span> yet. Ask the FBO, then add who you find.
        </div>
      ) : (
        <div>
          {rows.map((r) => (
            <ForkliftRow key={r.id} row={r} icao={icao} />
          ))}
        </div>
      )}
      {state === 'failed' ? (
        <div className="gnd-sub">The starter list did not load. Rows added here still show.</div>
      ) : null}

      {adding ? (
        <ForkliftForm icao={icao} row={null} onDone={() => setAdding(false)} />
      ) : (
        <button
          type="button"
          className="gnd-btn"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => setAdding(true)}
          data-testid="forklift-add"
        >
          Add someone at {icao}
        </button>
      )}

      <LoadingCallScript />
      <ForkliftRule />
    </section>
  )
}

export default AirportLoadingPanel
