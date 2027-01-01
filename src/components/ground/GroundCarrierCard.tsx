/**
 * One van or courier in the directory: who they are, how far, how to reach
 * them, what a call has filled in, and one tap to log how the call went.
 *
 * A carrier here is a lead until a person approves the courier row behind it.
 * Prices and notes are internal: they are never shown to a carrier or a
 * client. The phone and mail buttons open the dispatcher's own apps — nothing
 * is sent from here.
 */

import { useState } from 'react'
import { GeneratedPictureTile } from '@/components/GeneratedPictureTile'
import { carrierTypePictureName } from '@/domain/generatedPictures'
import { TeamNotesChip, TeamNotesPanel, TeamNotesPinned } from '@/components/notes/TeamNotes'
import {
  GROUND_CALL_RESULTS,
  GROUND_CALL_RESULT_LABEL,
  carrierTypeShort,
  formatLiability,
  groundListingPhone,
  listingAnswersAtNight,
  listingLiftgate,
  listingMinimum,
  listingRatePerMile,
  type GroundCallEntry,
  type GroundCallResult,
  type GroundCallSummary,
  type GroundCarrierFacts,
  type GroundListing,
  type RankedGroundListing,
  type YesNoUnknown,
} from '@/domain/groundCarriers'
import type { GroundVendor } from '@/domain/groundVendors'
import {
  addCarrierToCouriers,
  listGroundCalls,
  logGroundCall,
  removeGroundCall,
  updateGroundCall,
  updateGroundCarrierFacts,
} from '@/lib/groundCarrierStore'
import {
  ChevronIcon,
  MailIcon,
  PhoneIcon,
  YesNoUnknownToggle,
  formatAgo,
  formatDay,
  formatMoney,
  mailHref,
  milesText,
  telHref,
} from './groundUi'

type Fact = { label: string; value: string; known: boolean }

/** The ten things only a call can tell us — each one Unknown until someone asks. */
function callFacts(l: GroundListing): Fact[] {
  const f = l.facts
  const ynu = (label: string, v: YesNoUnknown): Fact => ({ label, value: v, known: v !== 'Unknown' })
  const numFact = (label: string, text: string): Fact => ({
    label,
    value: text || 'Unknown',
    known: text !== '',
  })
  const rate = listingRatePerMile(l)
  const min = listingMinimum(l)
  return [
    numFact('Van length', f.vanLengthFt != null ? `${f.vanLengthFt} ft` : ''),
    numFact('Max weight', f.maxWeightLb != null ? `${f.maxWeightLb.toLocaleString('en-US')} lb` : ''),
    ynu('Liftgate', listingLiftgate(l)),
    ynu('Pallet jack', f.palletJack),
    ynu('Team drivers', f.teamDrivers),
    numFact('Rate per mile', rate != null ? formatMoney(rate) : ''),
    numFact('Minimum', min != null ? formatMoney(min) : ''),
    numFact('Cargo insurance', f.cargoInsurance != null ? formatLiability(f.cargoInsurance) : ''),
    ynu('Ramp badge', f.rampBadge),
    ynu('Answers at night', listingAnswersAtNight(l)),
  ]
}

function statusChip(l: GroundListing): { text: string; cls: string } {
  if (l.status === 'approved') return { text: 'Approved', cls: 'gnd-chip gnd-chip--green' }
  if (l.status === 'declined') return { text: 'Declined', cls: 'gnd-chip gnd-chip--red' }
  if (l.status === 'want') return { text: 'Wanted — not approved', cls: 'gnd-chip gnd-chip--gold' }
  return {
    text: l.source === 'file' ? 'Lead — not approved' : 'New — not approved',
    cls: 'gnd-chip',
  }
}

const PHONE_SOURCE_TEXT: Record<string, string> = {
  confirmed: 'Confirmed number',
  couriers: 'From your couriers',
  'web, not confirmed': 'From the web — not confirmed',
}

function NumberFact(props: {
  label: string
  value: number | null
  unit: string
  onSave: (v: number | null) => void
}) {
  const [text, setText] = useState(props.value != null ? String(props.value) : '')
  return (
    <label className="gnd-field">
      <span>
        {props.label} ({props.unit})
      </span>
      <input
        className="gnd-input"
        value={text}
        inputMode="decimal"
        placeholder="Unknown"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const n = Number(text.replace(/[$,\s]/g, ''))
          const next = text.trim() !== '' && Number.isFinite(n) && n > 0 ? n : null
          if (next !== props.value) props.onSave(next)
          if (next == null) setText('')
        }}
      />
    </label>
  )
}

function Details(props: {
  listing: GroundListing
  onEditVendor?: (vendor: GroundVendor) => void
}) {
  const l = props.listing
  const f = l.facts
  const save = (patch: Partial<GroundCarrierFacts>) => updateGroundCarrierFacts(l.key, patch)
  const history = listGroundCalls(l.key)
  const [phone, setPhone] = useState(f.phone)
  const [notes, setNotes] = useState(f.notes)

  const ynuRow = (label: string, key: 'liftgate' | 'palletJack' | 'teamDrivers' | 'rampBadge' | 'answersAtNight') => (
    <div className="gnd-field" key={key}>
      <span>{label}</span>
      <YesNoUnknownToggle label={label} value={f[key]} onChange={(v) => save({ [key]: v })} />
    </div>
  )

  return (
    <div className="gnd-detail" data-testid="ground-card-details">
      <div>
        <h4>Ask on the call</h4>
        <div className="gnd-grid2">
          <NumberFact label="Van length" unit="ft" value={f.vanLengthFt} onSave={(v) => save({ vanLengthFt: v })} />
          <NumberFact label="Max weight" unit="lb" value={f.maxWeightLb} onSave={(v) => save({ maxWeightLb: v })} />
          {ynuRow('Liftgate', 'liftgate')}
          {ynuRow('Pallet jack', 'palletJack')}
          {ynuRow('Team drivers', 'teamDrivers')}
          {ynuRow('Ramp-access badge', 'rampBadge')}
          <NumberFact label="Rate per mile" unit="$" value={f.ratePerMile} onSave={(v) => save({ ratePerMile: v })} />
          <NumberFact label="Minimum" unit="$" value={f.minimum} onSave={(v) => save({ minimum: v })} />
          <NumberFact
            label="Cargo insurance"
            unit="$"
            value={f.cargoInsurance}
            onSave={(v) => save({ cargoInsurance: v })}
          />
          {ynuRow('Answers at night', 'answersAtNight')}
          <label className="gnd-field full">
            <span>Better phone number</span>
            <input
              className="gnd-input"
              value={phone}
              inputMode="tel"
              autoComplete="off"
              placeholder={l.phone || 'None on file'}
              onChange={(e) => setPhone(e.target.value)}
              onBlur={() => {
                if (phone.trim() !== f.phone) save({ phone: phone.trim(), phoneConfirmed: false })
              }}
            />
          </label>
          <div className="gnd-field full">
            <span>Did a person answer on this number?</span>
            <div className="gnd-seg" role="group" aria-label="Phone confirmed">
              <button
                type="button"
                className={f.phoneConfirmed ? 'is-on' : ''}
                aria-pressed={f.phoneConfirmed}
                onClick={() => save({ phoneConfirmed: true })}
                data-testid="ground-phone-confirm"
              >
                Yes — confirmed
              </button>
              <button
                type="button"
                className={!f.phoneConfirmed ? 'is-on' : ''}
                aria-pressed={!f.phoneConfirmed}
                onClick={() => save({ phoneConfirmed: false })}
              >
                Not yet
              </button>
            </div>
          </div>
          <label className="gnd-field full">
            <span>Notes</span>
            <textarea
              className="gnd-input"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              onBlur={() => {
                if (notes.trim() !== f.notes) save({ notes: notes.trim() })
              }}
            />
          </label>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <h4>Calls</h4>
          {history.length === 0 ? (
            <div className="gnd-sub">No calls logged yet.</div>
          ) : (
            <div className="gnd-hist">
              {history.slice(0, 8).map((c) => (
                <div className="row" key={c.id}>
                  <span>
                    <b>{GROUND_CALL_RESULT_LABEL[c.result]}</b>
                    {c.price != null ? ` · ${formatMoney(c.price)}` : ''}
                    {c.note ? ` · ${c.note}` : ''}
                    {c.pickup ? ` · ${c.pickup}${c.dropoff ? ` to ${c.dropoff}` : ''}` : ''}
                  </span>
                  <span className="gnd-mute" style={{ whiteSpace: 'nowrap' }}>
                    {c.by} · {formatAgo(c.at)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <TeamNotesPanel kind="ground_carrier" subjectKey={l.key} about={l.name} frame="plain" />

        <div>
          <h4>On file</h4>
          <dl className="gnd-kv">
            {l.website ? (
              <div style={{ display: 'contents' }}>
                <dt>Website</dt>
                <dd>
                  <a
                    className="gnd-link"
                    href={/^https?:\/\//i.test(l.website) ? l.website : `https://${l.website}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {l.website}
                  </a>
                </dd>
              </div>
            ) : null}
            {l.email ? (
              <div style={{ display: 'contents' }}>
                <dt>Email</dt>
                <dd>{l.email}</dd>
              </div>
            ) : null}
            {l.city ? (
              <div style={{ display: 'contents' }}>
                <dt>Based</dt>
                <dd>
                  {l.city}
                  {l.state ? `, ${l.state}` : ''}
                </dd>
              </div>
            ) : null}
            {l.fmcsaUpdated ? (
              <div style={{ display: 'contents' }}>
                <dt>Federal record</dt>
                <dd>Updated {formatDay(l.fmcsaUpdated)}</dd>
              </div>
            ) : null}
          </dl>
        </div>

        <div>
          <h4>Approval</h4>
          {l.vendor ? (
            <div className="gnd-row">
              <span className="gnd-sub" style={{ flex: '1 1 180px' }}>
                {l.status === 'approved'
                  ? 'Approved on your courier list.'
                  : 'On your courier list. Approve it there once you have seen their insurance.'}
              </span>
              {props.onEditVendor ? (
                <button
                  type="button"
                  className="gnd-btn"
                  onClick={() => props.onEditVendor!(l.vendor!)}
                  data-testid="ground-edit-courier"
                >
                  Open courier row
                </button>
              ) : null}
            </div>
          ) : (
            <div className="gnd-row">
              <span className="gnd-sub" style={{ flex: '1 1 180px' }}>
                A lead from the federal list, not an approved vendor. See their insurance certificate before
                any booking.
              </span>
              <button
                type="button"
                className="gnd-btn"
                onClick={() => {
                  const v = addCarrierToCouriers(l.key)
                  if (v && props.onEditVendor) props.onEditVendor(v)
                }}
                data-testid="ground-add-to-couriers"
              >
                Add to my couriers
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export function GroundCarrierCard(props: {
  ranked: RankedGroundListing
  rank: number
  /** "CAK" or "Akron, OH" — where the miles are measured from. '' when no pickup is typed. */
  originLabel: string
  dropoffLabel?: string
  calls?: GroundCallSummary
  onEditVendor?: (vendor: GroundVendor) => void
}) {
  const { ranked } = props
  const l = ranked.listing
  const [open, setOpen] = useState(false)
  const [quoteOpen, setQuoteOpen] = useState(false)
  const [price, setPrice] = useState('')
  const [note, setNote] = useState('')
  const [logged, setLogged] = useState<GroundCallEntry | null>(null)
  const [noteFor, setNoteFor] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const { phone, source } = groundListingPhone(l, props.calls)
  const tel = telHref(phone)
  const mail = mailHref(l.email)
  const facts = callFacts(l)
  const unknown = facts.filter((x) => !x.known).length
  const chip = statusChip(l)
  const cold = l.status === 'declined' || !l.active

  function log(result: GroundCallResult, extra?: { price?: number | null; note?: string }) {
    const entry = logGroundCall({
      carrierKey: l.key,
      result,
      price: extra?.price ?? null,
      note: extra?.note,
      pickup: props.originLabel || undefined,
      dropoff: props.dropoffLabel || undefined,
    })
    setLogged(entry)
    setQuoteOpen(false)
    setPrice('')
    setNote('')
  }

  const miles =
    ranked.miles != null && props.originLabel
      ? `${ranked.basis === 'rough' ? 'about ' : ''}${milesText(ranked.miles)} mi from ${props.originLabel}`
      : l.milesFromNearest != null && l.nearestIcao
        ? `${milesText(l.milesFromNearest)} mi from ${l.nearestIcao}`
        : 'Not placed yet'

  const fleet =
    l.trucks != null || l.drivers != null
      ? `${l.trucks ?? '—'} ${l.trucks === 1 ? 'vehicle' : 'vehicles'} · ${l.drivers ?? '—'} ${l.drivers === 1 ? 'driver' : 'drivers'}`
      : 'Not on file'

  return (
    <article
      className={['gnd-glass gnd-card', ranked.tier <= 1 ? 'is-top' : '', cold ? 'is-cold' : '']
        .filter(Boolean)
        .join(' ')}
      data-testid="ground-card"
      data-key={l.key}
    >
      <div className="gnd-head">
        <span className="gnd-rank">{props.rank}</span>
        <div className="gnd-title">
          <div className="gnd-name">{l.name}</div>
          {l.aka ? <div className="gnd-aka">Also known as {l.aka}</div> : null}
        </div>
        <GeneratedPictureTile name={carrierTypePictureName(l.type)} size="row" />
      </div>

      <div className="gnd-chips">
        <span className="gnd-chip">{carrierTypeShort(l.type) || 'Courier'}</span>
        {l.goodFirstCall ? <span className="gnd-chip gnd-chip--gold">Good first call</span> : null}
        <span className={chip.cls} data-testid="ground-card-status">
          {chip.text}
        </span>
        {l.hazmat ? <span className="gnd-chip gnd-chip--gold">Hazmat</span> : null}
        {!l.active ? <span className="gnd-chip gnd-chip--red">No longer listed</span> : null}
        <TeamNotesChip kind="ground_carrier" subjectKey={l.key} onOpen={() => setOpen(true)} />
        {ranked.notAskedYet.map((t) => (
          <span key={t} className="gnd-chip gnd-chip--gold">
            {t}
          </span>
        ))}
      </div>

      <div className="gnd-facts">
        <div>
          <span className="k">Distance</span>
          <span className="v" data-testid="ground-card-miles">
            {miles}
          </span>
        </div>
        <div>
          <span className="k">Fleet</span>
          <span className={l.trucks == null && l.drivers == null ? 'v is-unknown' : 'v'}>{fleet}</span>
        </div>
        <div>
          <span className="k">Liability on file</span>
          <span className={l.liability == null ? 'v is-unknown' : 'v'}>{formatLiability(l.liability)}</span>
        </div>
        <div>
          <span className="k">MC / DOT</span>
          <span className={l.mc || l.dot ? 'v gnd-mono' : 'v is-unknown'}>
            {[l.mc, l.dot ? `DOT ${l.dot}` : ''].filter(Boolean).join(' · ') || 'Not on file'}
          </span>
        </div>
      </div>

      <div className="gnd-callrow">
        {tel ? (
          <a className="gnd-call" href={tel} data-testid="ground-card-call">
            <PhoneIcon size={20} />
            {phone}
          </a>
        ) : (
          <button type="button" className="gnd-call gnd-call--none" onClick={() => setOpen(true)}>
            No phone on file — add one
          </button>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          {source ? (
            <span
              className={source === 'confirmed' ? 'gnd-chip gnd-chip--green' : 'gnd-chip'}
              style={{ alignSelf: 'flex-start' }}
              data-testid="ground-card-phone-source"
            >
              {PHONE_SOURCE_TEXT[source]}
            </span>
          ) : null}
          {l.email ? (
            <div className="gnd-row" style={{ gap: 6 }}>
              <button
                type="button"
                className="gnd-btn"
                onClick={() => {
                  void navigator.clipboard?.writeText(l.email).then(
                    () => {
                      setCopied(true)
                      window.setTimeout(() => setCopied(false), 1600)
                    },
                    () => undefined,
                  )
                }}
                title={l.email}
                data-testid="ground-card-copy-email"
              >
                <MailIcon size={16} />
                {copied ? 'Copied' : 'Copy email'}
              </button>
              {mail ? (
                <a className="gnd-btn" href={mail} data-testid="ground-card-open-mail">
                  Open mail
                </a>
              ) : null}
            </div>
          ) : (
            <span className="gnd-sub">No email on file</span>
          )}
        </div>
      </div>

      {logged ? (
        <div className="gnd-logged" data-testid="ground-card-logged">
          <span>
            Logged: {GROUND_CALL_RESULT_LABEL[logged.result]}
            {logged.price != null ? ` · ${formatMoney(logged.price)}` : ''} · {logged.by} ·{' '}
            {formatAgo(logged.at)}
          </span>
          <button
            type="button"
            className="gnd-link"
            onClick={() => {
              removeGroundCall(logged.id)
              setLogged(null)
              setNoteFor(null)
            }}
          >
            Undo
          </button>
          <button type="button" className="gnd-link" onClick={() => setNoteFor(logged.id)}>
            Add a note
          </button>
          <button
            type="button"
            className="gnd-link"
            onClick={() => {
              setLogged(null)
              setNoteFor(null)
            }}
          >
            Log another
          </button>
        </div>
      ) : (
        <div className="gnd-results" role="group" aria-label="How did the call go?">
          {GROUND_CALL_RESULTS.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => (r === 'quoted' ? setQuoteOpen((v) => !v) : log(r))}
              aria-pressed={r === 'quoted' ? quoteOpen : undefined}
              data-testid={`ground-result-${r}`}
            >
              {GROUND_CALL_RESULT_LABEL[r]}
            </button>
          ))}
        </div>
      )}

      {quoteOpen && !logged ? (
        <div className="gnd-quote">
          <input
            className="gnd-input"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            inputMode="decimal"
            placeholder="Their price $"
            aria-label="Their price in dollars"
            autoFocus
            data-testid="ground-quote-price"
          />
          <input
            className="gnd-input note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Note (optional)"
            aria-label="Note"
          />
          <button
            type="button"
            className="gnd-btn gnd-btn--solid"
            onClick={() => {
              const n = Number(price.replace(/[$,\s]/g, ''))
              log('quoted', { price: price.trim() && Number.isFinite(n) && n > 0 ? n : null, note })
            }}
            data-testid="ground-quote-save"
          >
            Save quote
          </button>
        </div>
      ) : null}

      {noteFor ? (
        <div className="gnd-quote" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
          <input
            className="gnd-input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What did they say?"
            aria-label="Call note"
            autoFocus
          />
          <button
            type="button"
            className="gnd-btn"
            onClick={() => {
              updateGroundCall(noteFor, { note })
              setLogged((x) => (x ? { ...x, note: note.trim() || undefined } : x))
              setNoteFor(null)
              setNote('')
            }}
          >
            Save note
          </button>
        </div>
      ) : null}

      {props.calls && !logged ? (
        <div className="gnd-sub" data-testid="ground-card-last-call">
          Last call: {GROUND_CALL_RESULT_LABEL[props.calls.last.result]}
          {props.calls.last.price != null ? ` · ${formatMoney(props.calls.last.price)}` : ''} ·{' '}
          {props.calls.last.by} · {formatAgo(props.calls.last.at)}
          {props.calls.total > 1 ? ` · ${props.calls.total} calls` : ''}
          {props.calls.noAnswerStreak >= 2 ? ` · no answer ${props.calls.noAnswerStreak} times in a row` : ''}
        </div>
      ) : null}

      <TeamNotesPinned kind="ground_carrier" subjectKey={l.key} />

      {l.facts.notes ? <div className="gnd-note">{l.facts.notes}</div> : null}

      <div className="gnd-scroll" aria-label="What a call still has to fill in">
        {facts.map((x) => (
          <span key={x.label} className={x.known ? 'gnd-chip gnd-chip--green' : 'gnd-chip'}>
            {x.label} · {x.value}
          </span>
        ))}
      </div>

      <div className="gnd-foot">
        <span className="gnd-sub" data-testid="ground-card-unknown">
          {unknown === 0
            ? 'All ten call facts filled in'
            : `${unknown} of ${facts.length} still unknown — ask on the call`}
        </span>
        <button
          type="button"
          className="gnd-btn"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          data-testid="ground-card-toggle"
        >
          {open ? 'Close' : 'Fill in'}
          <span style={{ display: 'inline-flex', transform: open ? 'rotate(90deg)' : undefined }}>
            <ChevronIcon size={14} />
          </span>
        </button>
      </div>

      {open ? <Details listing={l} onEditVendor={props.onEditVendor} /> : null}
    </article>
  )
}
