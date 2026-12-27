/**
 * One big-lift carrier: what they fly, who to call, tap-to-call, the email
 * draft, what they said last, whether the load looks like it goes, and one
 * tap to log how the call or reply went.
 *
 * Internal only. Nothing here contacts a carrier: the phone buttons open the
 * person's own dialer and the email opens in their own mail app. A price
 * logged here is never shown or sent to another carrier.
 */
import { useState } from 'react'
import { GeneratedPictureTile } from '@/components/GeneratedPictureTile'
import { freighterPictureFor } from '@/domain/generatedPictures'
import { TeamNotesFold, TeamNotesPinned } from '@/components/notes/TeamNotes'
import {
  bigLiftFitRows,
  bigLiftMailto,
  bigLiftShortName,
  type BigLiftCallEntry,
  type BigLiftCard,
  type BigLiftEmail,
  type BigLiftFit,
} from '@/domain/bigLift'
import { CALL_RESULTS, CALL_RESULT_LABEL, type CallResult } from '@/domain/operatorFinder'
import {
  confirmBigLiftPhone,
  listBigLiftCalls,
  logBigLiftCall,
  removeBigLiftCall,
  setBigLiftPhone,
  unconfirmBigLiftPhone,
  updateBigLiftCall,
} from '@/lib/bigLiftStore'
import { formatAgo, formatMoney } from '@/pages/network/finder/finderUi'
import { DoorPicture } from '@/pages/network/biglift/LoadPictures'

function PhoneIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M6.6 3.5h2.6l1.3 4-1.9 1.6a12.5 12.5 0 0 0 6.3 6.3l1.6-1.9 4 1.3v2.6a2 2 0 0 1-2.2 2A16.8 16.8 0 0 1 4.6 5.7a2 2 0 0 1 2-2.2Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function MailIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3" y="5.5" width="18" height="13" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
      <path d="m4 7.5 8 6 8-6" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  )
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

function entryLine(c: BigLiftCallEntry) {
  return (
    <>
      <b>
        {CALL_RESULT_LABEL[c.result]}
        {c.price != null ? <span className="money"> {formatMoney(c.price)}</span> : null}
      </b>
      <span className="meta">
        {' '}
        · {c.by} · {formatAgo(c.at)}
      </span>
    </>
  )
}

export type CardLoad = {
  /** "3 pieces, 12,400 lb, longest 312 in", or '' when the form is empty. */
  line: string
  pickup: string
  dropoff: string
}

type Props = {
  card: BigLiftCard
  fit: BigLiftFit | null
  email: BigLiftEmail
  /** What the form still needs before the draft is worth sending. */
  emailGaps: string[]
  load: CardLoad
}

export function CarrierCard({ card, fit, email, emailGaps, load }: Props) {
  const [quoting, setQuoting] = useState(false)
  const [price, setPrice] = useState('')
  const [note, setNote] = useState('')
  const [justLogged, setJustLogged] = useState<string | null>(null)
  const [addingNote, setAddingNote] = useState(false)
  const [showDraft, setShowDraft] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null)
  const [choosing, setChoosing] = useState(false)
  const [addingPhone, setAddingPhone] = useState(false)
  const [phoneText, setPhoneText] = useState('')

  const name = bigLiftShortName(card.operator)
  const nameNote = card.operator.match(/\(([^)]*)\)/)?.[1] ?? ''
  const calls = listBigLiftCalls(card.key)
  const latest = calls[0] ?? null
  const main = card.phones[0] ?? null
  const others = card.phones.slice(1)
  const confirmedPhone = card.phones.find((p) => p.confirmed) ?? null
  const staffPhone = card.phones.find((p) => p.fromStaff) ?? null

  function log(result: CallResult, extra?: { price?: number | null; note?: string }) {
    const entry = logBigLiftCall({
      key: card.key,
      result,
      pickup: load.pickup,
      dropoff: load.dropoff,
      load: load.line,
      ...extra,
    })
    setJustLogged(entry.id)
    setQuoting(false)
    setAddingNote(false)
    setPrice('')
    setNote('')
  }

  function saveQuote() {
    const n = Number(price.replace(/[^0-9.]/g, ''))
    log('quoted', { price: price.trim() && Number.isFinite(n) && n > 0 ? n : null, note })
  }

  const fitClass = fit ? `acv-is-${fit.status}` : ''

  return (
    <article className="opf-glass opf-card bl-card" data-carrier={card.key}>
      <div className="opf-head">
        <GeneratedPictureTile name={freighterPictureFor(card.aircraft)?.name} size="thumb" />
        <div className="opf-title">
          <div className="opf-name">{name}</div>
          <div className="opf-cert">
            {card.aircraft}
            {nameNote ? ` · ${nameNote}` : ''}
          </div>
        </div>
        {fit && (
          <div className="opf-chips">
            <span className={`bl-fitchip ${fitClass}`}>
              <span className="acv-dot" aria-hidden="true" />
              {fit.label}
            </span>
          </div>
        )}
      </div>

      <div className="bl-facts">
        <div className="wide">
          <span className="k">Who to call</span>
          <span className={card.whoToCall ? 'v' : 'v is-none'}>{card.whoToCall || 'Nobody named on the sheet'}</span>
        </div>
        <div>
          <span className="k">Seen flying · last 30 days</span>
          <span className={card.seenFlying30d ? 'v' : 'v is-none'}>{card.seenFlying30d || 'Not counted'}</span>
        </div>
        <div>
          <span className="k">Max load or door</span>
          <span className={card.limitText ? 'v' : 'v is-none'}>{card.limitText || 'Not on the sheet — ask'}</span>
        </div>
      </div>

      {/* ---- Call ---- */}
      <div className="bl-calls">
        {main?.href ? (
          <a className="opf-call" href={main.href} aria-label={`Call ${name} at ${main.number}`}>
            <PhoneIcon />
            {main.number}
            {main.label || main.fromStaff ? <small>{main.fromStaff ? 'typed in here' : main.label}</small> : null}
          </a>
        ) : main ? (
          <div className="bl-nophone">{main.text}</div>
        ) : (
          <div className="bl-nophone">No phone on the sheet</div>
        )}
        {others.map((p) =>
          p.href ? (
            <a key={p.digits} className="bl-call2" href={p.href} aria-label={`Call ${name} at ${p.number}${p.label ? `, ${p.label}` : ''}`}>
              <PhoneIcon />
              {p.number}
              {p.label ? <small>{p.label}</small> : null}
            </a>
          ) : (
            <div key={p.text} className="bl-nophone">
              {p.text}
            </div>
          ),
        )}

        <div className="bl-confirm">
          {card.phones.length === 0 ? null : confirmedPhone ? (
            <>
              <span className="opf-chip opf-chip--green">Phone confirmed</span>
              <span className="opf-sub">
                {confirmedPhone.number} · {confirmedPhone.confirmedBy}
                {confirmedPhone.confirmedAt ? ` · ${formatAgo(confirmedPhone.confirmedAt)}` : ''}
              </span>
              {confirmedPhone.confirmedAt ? (
                <button type="button" className="bl-link" onClick={() => unconfirmBigLiftPhone(card.key, confirmedPhone.digits)}>
                  Undo
                </button>
              ) : null}
            </>
          ) : (
            <>
              <span className="opf-chip opf-chip--attn">Phone not confirmed</span>
              <button
                type="button"
                className="bl-link"
                onClick={() => {
                  if (card.phones.length === 1 && main) confirmBigLiftPhone(card.key, main.digits)
                  else setChoosing((v) => !v)
                }}
              >
                Mark confirmed after a call
              </button>
              {choosing && (
                <div className="bl-choose">
                  <span className="opf-sub">Which number did you reach them on?</span>
                  {card.phones.map((p) => (
                    <button
                      key={p.digits}
                      type="button"
                      className="bl-btn"
                      onClick={() => {
                        confirmBigLiftPhone(card.key, p.digits)
                        setChoosing(false)
                      }}
                    >
                      {p.number}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
          {staffPhone ? (
            <button type="button" className="bl-link" onClick={() => setBigLiftPhone(card.key, '')}>
              Remove the number typed in here
            </button>
          ) : addingPhone ? (
            <form
              className="bl-inline"
              onSubmit={(e) => {
                e.preventDefault()
                if (phoneText.trim()) setBigLiftPhone(card.key, phoneText)
                setAddingPhone(false)
                setPhoneText('')
              }}
            >
              <input
                className="opf-input"
                autoFocus
                inputMode="tel"
                value={phoneText}
                onChange={(e) => setPhoneText(e.target.value)}
                placeholder="Phone number"
                aria-label={`Phone number for ${name}`}
              />
              <button type="submit" className="bl-btn">
                Save
              </button>
            </form>
          ) : (
            <button type="button" className="bl-link" onClick={() => setAddingPhone(true)}>
              {card.phones.length === 0 ? 'Add a phone' : 'Add another number'}
            </button>
          )}
        </div>
      </div>

      {/* ---- Email ---- */}
      <button type="button" className="bl-btn bl-btn--wide" aria-expanded={showDraft} onClick={() => setShowDraft((v) => !v)}>
        <MailIcon />
        {showDraft ? 'Hide the email draft' : card.emails.length > 0 ? `Email draft · ${card.emails.join(', ')}` : 'Message draft · no email on the sheet'}
      </button>
      {showDraft && (
        <div className="bl-draft">
          <div className="bl-draft__line">
            <span className="k">To </span>
            {email.to.length > 0 ? email.to.join(', ') : 'No email on the sheet — copy the message and send it another way'}
          </div>
          <div className="bl-draft__line">
            <span className="k">Subject </span>
            {email.subject}
          </div>
          <pre className="bl-draft__body">{email.body}</pre>
          {emailGaps.length > 0 && <div className="bl-warn">Before you send it, add {emailGaps.join(', ')}.</div>}
          <div className="bl-draft__actions">
            <a
              className="bl-btn bl-btn--gold"
              href={email.to.length > 0 && emailGaps.length === 0 ? bigLiftMailto(email) : undefined}
              aria-disabled={email.to.length === 0 || emailGaps.length > 0}
            >
              Open in mail app
            </a>
            <button
              type="button"
              className="bl-btn"
              disabled={emailGaps.length > 0}
              onClick={async () => setCopied((await copyText(email.body)) ? 'yes' : 'no')}
            >
              {copied === 'yes' ? 'Copied' : 'Copy message'}
            </button>
          </div>
          <p className="opf-sub" role="status">
            {copied === 'no'
              ? 'Could not copy here — press and hold the message to copy it.'
              : 'Nothing is sent from here. It opens in your own mail app, or copy it.'}
          </p>
        </div>
      )}

      {/* ---- Does the load look like it goes? ---- */}
      {fit && (
        <div className={`bl-fitpic ${fit.door ? 'has-pic' : ''}`}>
          <div className={`bl-fit ${fitClass}`} role="status" aria-label={`${fit.label}. ${fit.reason}`}>
            <div className="bl-fit__head">
              <span className="acv-dot" aria-hidden="true" />
              <b>{fit.label}</b>
              {fit.appliesTo ? <span className="bl-fit__for">their {fit.appliesTo} only</span> : null}
            </div>
            <ul className="bl-checks">
              {bigLiftFitRows(fit).map((row) => (
                <li key={row.text} className={`acv-is-${row.status}`}>
                  <span className="acv-dot" aria-hidden="true" />
                  <span>{row.text}</span>
                </li>
              ))}
            </ul>
          </div>
          {fit.door && <DoorPicture widthIn={fit.door.widthIn} heightIn={fit.door.heightIn} pass={fit.door.pass} status={fit.door.status} />}
        </div>
      )}

      {/* ---- What the sheet says ---- */}
      <div className="bl-answer">
        <div>
          <span className="k">Last answer{card.lastContact ? ` · ${card.lastContact}` : ''}</span>
          {card.lastResult || 'Nothing on the sheet'}
        </div>
        <div className="src">
          <span className="k">Contact from</span>
          {card.contactSource || 'Not recorded'}
        </div>
      </div>

      {/* ---- What staff logged ---- */}
      {latest && (
        <div className="bl-logged" role="status">
          <span className="k">{justLogged === latest.id ? 'Logged' : 'Last logged here'}</span>
          <div>{entryLine(latest)}</div>
          {latest.note ? <div>{latest.note}</div> : null}
          {latest.load ? <div className="meta">For: {latest.load}{latest.pickup ? ` · ${latest.pickup}${latest.dropoff ? ` to ${latest.dropoff}` : ''}` : ''}</div> : null}
          <div className="bl-logged__row">
            {/* One entry can always be taken back; with several, "History" lists them all with Remove. */}
            {(justLogged === latest.id || calls.length === 1) && (
              <button
                type="button"
                className="bl-link"
                onClick={() => {
                  removeBigLiftCall(latest.id)
                  setJustLogged(null)
                }}
              >
                {justLogged === latest.id ? 'Undo' : 'Remove'}
              </button>
            )}
            {!latest.note && !addingNote && (
              <button type="button" className="bl-link" onClick={() => setAddingNote(true)}>
                Add a note
              </button>
            )}
            {calls.length > 1 && (
              <button type="button" className="bl-link" aria-expanded={showHistory} onClick={() => setShowHistory((v) => !v)}>
                {showHistory ? 'Hide history' : `History · ${calls.length}`}
              </button>
            )}
          </div>
          {addingNote && (
            <form
              className="bl-inline"
              onSubmit={(e) => {
                e.preventDefault()
                updateBigLiftCall(latest.id, { note })
                setAddingNote(false)
                setNote('')
              }}
            >
              <input className="opf-input" autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="What did they say?" aria-label="Note" />
              <button type="submit" className="bl-btn">
                Save
              </button>
            </form>
          )}
          {showHistory && (
            <div className="bl-hist">
              {calls.map((c) => (
                <div className="row" key={c.id}>
                  <span>
                    {entryLine(c)}
                    {c.note ? <span className="meta"> · {c.note}</span> : null}
                  </span>
                  <button type="button" className="bl-link" onClick={() => removeBigLiftCall(c.id)}>
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ---- One tap after a call or reply ---- */}
      {quoting ? (
        <form
          className="bl-quote"
          onSubmit={(e) => {
            e.preventDefault()
            saveQuote()
          }}
        >
          <input
            className="opf-input opf-mono"
            autoFocus
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder="Their price $"
            aria-label="Quoted price"
          />
          <input className="opf-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note — aircraft, from where, what is included" aria-label="Note" />
          <div className="bl-quote__actions">
            <button type="submit" className="bl-btn bl-btn--gold">
              Save quote
            </button>
            <button type="button" className="bl-btn" onClick={() => setQuoting(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="bl-results" role="group" aria-label={`Log the call or reply from ${name}`}>
          {CALL_RESULTS.map((r) => (
            <button key={r} type="button" onClick={() => (r === 'quoted' ? setQuoting(true) : log(r))}>
              {CALL_RESULT_LABEL[r]}
            </button>
          ))}
        </div>
      )}

      <TeamNotesPinned kind="big_lift_carrier" subjectKey={card.key} />
      <TeamNotesFold kind="big_lift_carrier" subjectKey={card.key} about={name} />
    </article>
  )
}
