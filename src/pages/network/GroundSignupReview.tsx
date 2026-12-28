/**
 * Ground tab pieces for carrier self sign-up:
 *  - the sign-ups carriers have sent, kept on file (database update 0059),
 *    each with Add to directory / Dismiss;
 *  - the review card shown when the tab opens with ?signup=… (the link in the
 *    sign-up email), for a sign-up that is not in that list;
 *  - the "Copy sign-up link" button a dispatcher uses to text the form out.
 *
 * Every sign-up is untrusted, whether it came from the list or the link. It
 * is decoded and re-validated by the domain module, rendered as plain text
 * only, and nothing is added to the directory until a dispatcher presses Add.
 * Adding never approves a carrier.
 */

import { useMemo, useState, useSyncExternalStore } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import {
  GROUND_JOIN_PATH,
  decodeGroundSignup,
  groundSignupBiggestPieceLine,
  groundSignupFleetLine,
  groundSignupHoursLine,
  groundSignupInsuranceLine,
  groundSignupRatesLine,
  sameGroundCarrier,
  type GroundSignup,
} from '@/domain/groundSignup'
import { groundSignupForLink, groundSignupsToReview } from '@/domain/groundSignupOnFile'
import { groundTelHref, vendorStatusLabel } from '@/domain/groundVendors'
import { absoluteAppUrl } from '@/lib/appUrl'
import { resolveGroundHomeBase, type GroundCourier } from '@/lib/groundCourierStore'
import { addGroundSignupToDirectory } from '@/lib/groundSignupDirectory'
import {
  getGroundSignups,
  setGroundSignupStatus,
  subscribeGroundSignups,
} from '@/lib/groundSignupStore'
import '@/styles/ground-join.css'

type Added = { name: string; updated: boolean; near: string | null; note: string }

/** When it was sent, in the reader's own time zone. */
function sentWhen(iso: string): string {
  const d = new Date(iso)
  if (!iso || Number.isNaN(d.getTime())) return ''
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/** Everything one sign-up says, as plain text. */
function SignupAnswers(props: { signup: GroundSignup; match: GroundCourier | undefined }) {
  const s = props.signup
  const base = resolveGroundHomeBase(s.home)
  const tel = groundTelHref(s.phone)
  const or = (text: string) => text || 'Not given'
  return (
    <>
      <dl>
        <dt>Who</dt>
        <dd data-testid="ground-signup-who">
          {s.company}
          {'\n'}Ask for {s.contact}
          {'\n'}
          {tel ? <a href={tel}>{s.phone}</a> : s.phone}
          {'\n'}
          {s.email}
        </dd>
        <dt>Vehicles</dt>
        <dd>
          {groundSignupFleetLine(s)}
          {'\n'}Liftgate {s.liftgate ? 'yes' : 'no'} · Forklift {s.forklift ? 'yes' : 'no'}
          {groundSignupBiggestPieceLine(s)
            ? '\nBiggest piece ' + groundSignupBiggestPieceLine(s)
            : ''}
        </dd>
        <dt>Base</dt>
        <dd>
          {s.home}
          {s.radiusMi != null ? ' · drives up to ' + s.radiusMi.toLocaleString('en-US') + ' miles' : ''}
          {'\n'}
          {base
            ? 'On the map as ' + (base.home_icao ? base.home_icao + ' — ' : '') + base.home_city
            : 'Not found on the map — it will be listed as typed and flagged until someone fixes it'}
        </dd>
        <dt>Hours</dt>
        <dd>{groundSignupHoursLine(s)}</dd>
        <dt>Rates</dt>
        <dd>{or(groundSignupRatesLine(s))}</dd>
        <dt>Insurance</dt>
        <dd>
          {or(groundSignupInsuranceLine(s))}
          {'\n'}As stated by the carrier. The expiry is not put on file until a certificate has
          been seen.
        </dd>
        <dt>Airports</dt>
        <dd>
          FBO ramp access {s.rampAccess ? 'yes' : 'no'} · Badges {s.badges || 'none given'}
        </dd>
        {s.notes ? (
          <>
            <dt>Their note</dt>
            <dd>{s.notes}</dd>
          </>
        ) : null}
      </dl>

      {props.match ? (
        <p className="g-body" style={{ margin: 0, fontSize: 13.5 }} data-testid="ground-signup-match">
          Already in the directory as {props.match.name} ({vendorStatusLabel(props.match.status)}).
          Adding fills in what is missing and keeps its status and anything dispatch typed.
        </p>
      ) : null}
    </>
  )
}

export function GroundSignupReview(props: {
  vendors: GroundCourier[]
  /** Dispatcher asked to see the ranking at this airport. */
  onShowNear: (icao: string) => void
}) {
  const [params, setParams] = useSearchParams()
  const loc = useLocation()
  const raw = params.get('signup')
  const decoded = useMemo(() => (raw == null ? null : decodeGroundSignup(raw)), [raw])
  const onFile = useSyncExternalStore(subscribeGroundSignups, getGroundSignups, getGroundSignups)
  const [added, setAdded] = useState<Added | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // undefined: the dispatcher has not opened or closed anything yet.
  const [openId, setOpenId] = useState<string | null | undefined>(undefined)

  const waiting = groundSignupsToReview(onFile.rows, props.vendors)
  // The email link and the list can point at the same sign-up: show it once, in the list, opened.
  const linked = groundSignupForLink(onFile.rows, raw)
  const linkedWaiting = linked && waiting.some((w) => w.row.id === linked.id) ? linked : undefined
  const open = openId === undefined ? (linkedWaiting?.id ?? null) : openId

  function clearParam() {
    if (!params.has('signup')) return
    const next = new URLSearchParams(params)
    next.delete('signup')
    setParams(next, { replace: true })
  }

  async function add(s: GroundSignup, storedId?: string) {
    setBusy(true)
    try {
      const res = addGroundSignupToDirectory(s)
      let note = ''
      const stored = storedId ?? linked?.id
      if (stored && !(await setGroundSignupStatus(stored, 'added'))) {
        note = ' The shared list could not be updated, so it may still show as new on other devices.'
      }
      setAdded({ name: res.vendor.name, updated: res.updated, near: res.near_icao, note })
      setError(null)
      setOpenId(null)
      if (!storedId || storedId === linked?.id) clearParam()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function dismiss(storedId: string) {
    setBusy(true)
    try {
      if (!(await setGroundSignupStatus(storedId, 'dismissed'))) {
        setError('That did not save. Try again.')
        return
      }
      setError(null)
      setOpenId(null)
      if (storedId === linked?.id) clearParam()
    } finally {
      setBusy(false)
    }
  }

  const fromLink =
    raw == null || decoded == null || linkedWaiting ? null : !decoded.ok ? (
      <section className="g-panel g-panel--dense gj-review" data-testid="ground-signup-bad">
        <div>
          <h3 className="g-kicker">Could not read this sign-up</h3>
          <p className="g-body" style={{ marginTop: 4, fontSize: 13.5 }}>
            {decoded.reason === 'incomplete'
              ? 'The link is missing answers we need. Nothing was added. Ask the carrier to fill in the form again.'
              : 'The link is cut off or was changed on the way. Nothing was added. Open it again from the original email, or ask the carrier to send the form again.'}
          </p>
        </div>
        <div className="gj-review-actions">
          <button type="button" className="g-pill" onClick={clearParam} data-testid="ground-signup-dismiss">
            Dismiss
          </button>
        </div>
      </section>
    ) : (
      <section className="g-panel g-panel--dense gj-review" data-testid="ground-signup-review">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <h3 className="g-kicker" style={{ marginRight: 'auto' }}>
            New carrier sign-up
          </h3>
          <span className="g-chip g-chip--attn">Not approved</span>
          <span className="g-chip g-chip--attn">Insurance not verified</span>
        </div>
        <SignupAnswers
          signup={decoded.value}
          match={props.vendors.find((v) => sameGroundCarrier(decoded.value, v))}
        />
        {error && open == null ? (
          <p className="gj-err" role="alert">
            {error}
          </p>
        ) : null}
        <div className="gj-review-actions">
          <button
            type="button"
            className="g-btn g-btn--sm"
            disabled={busy}
            onClick={() => void add(decoded.value)}
            data-testid="ground-signup-add"
          >
            {props.vendors.some((v) => sameGroundCarrier(decoded.value, v))
              ? 'Update directory entry'
              : 'Add to directory'}
          </button>
          <button type="button" className="g-pill" onClick={clearParam} data-testid="ground-signup-dismiss">
            Dismiss
          </button>
        </div>
      </section>
    )

  return (
    <>
      {added ? (
        <section className="g-panel g-panel--dense gj-review" role="status" data-testid="ground-signup-added">
          <div>
            <h3 className="g-kicker">{added.updated ? 'Directory updated' : 'Added to the directory'}</h3>
            <p className="g-body" style={{ marginTop: 4, fontSize: 13.5 }}>
              {added.updated
                ? `${added.name} was already listed. The sign-up filled in what was missing; status and anything dispatch typed were kept.`
                : `${added.name} is listed as New, not approved. Insurance is as the carrier stated and not verified — ask for the certificate before the first load.`}
              {added.note}
            </p>
          </div>
          <div className="gj-review-actions">
            {added.near ? (
              <button
                type="button"
                className="g-btn g-btn--sm"
                onClick={() => props.onShowNear(added.near!)}
                data-testid="ground-signup-near"
              >
                Show ranking near {added.near}
              </button>
            ) : null}
            <button type="button" className="g-pill" onClick={() => setAdded(null)}>
              Done
            </button>
          </div>
        </section>
      ) : null}

      {fromLink}

      {onFile.source === 'signed_out' ? (
        <p className="g-body" style={{ margin: 0, fontSize: 13.5 }} data-testid="ground-signups-signed-out">
          Carrier sign-ups are kept for staff only.{' '}
          <Link to={`/staff/sign-in?next=${encodeURIComponent(`${loc.pathname}${loc.search}`)}`}>
            <span className="gj-link" style={{ padding: 0 }}>
              Sign in with a code
            </span>
          </Link>{' '}
          to see them here.
        </p>
      ) : null}

      {waiting.length ? (
        <section className="g-panel g-panel--dense gj-review" data-testid="ground-signups">
          <h3 className="g-kicker">
            Carrier sign-ups
            <span className="gj-count" data-testid="ground-signups-count">
              {waiting.length}
            </span>
          </h3>
          <ul className="gj-signups">
            {waiting.map(({ row, why }) => {
              const s = row.signup
              const isOpen = open === row.id
              const match = props.vendors.find((v) => sameGroundCarrier(s, v))
              return (
                <li key={row.id} data-testid="ground-signup-item">
                  <button
                    type="button"
                    className="gj-signup-row"
                    aria-expanded={isOpen}
                    onClick={() => {
                      setError(null)
                      setOpenId(isOpen ? null : row.id)
                    }}
                    data-testid="ground-signup-row"
                  >
                    <span style={{ minWidth: 0 }}>
                      <strong>{s.company}</strong>
                      <small>
                        {[s.home, groundSignupFleetLine(s), sentWhen(row.sentAt) ? 'sent ' + sentWhen(row.sentAt) : '']
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    </span>
                    <span className="gj-signup-go">{isOpen ? 'Close' : 'Review'}</span>
                  </button>
                  {isOpen ? (
                    <div className="gj-signup-body" data-testid="ground-signup-review">
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                        <span className="g-chip g-chip--attn">Not approved</span>
                        <span className="g-chip g-chip--attn">Insurance not verified</span>
                        {onFile.localIds.has(row.id) ? <span className="g-chip">This browser only</span> : null}
                      </div>
                      {why === 'added_elsewhere' ? (
                        <p className="g-body" style={{ margin: 0, fontSize: 13.5 }}>
                          {row.reviewedByName ? `${row.reviewedByName} added` : 'Someone added'} this
                          carrier on another device. The directory is kept on each device, so it is
                          not on this one yet.
                        </p>
                      ) : null}
                      <SignupAnswers signup={s} match={match} />
                      {error ? (
                        <p className="gj-err" role="alert">
                          {error}
                        </p>
                      ) : null}
                      <div className="gj-review-actions">
                        <button
                          type="button"
                          className="g-btn g-btn--sm"
                          disabled={busy}
                          onClick={() => void add(s, row.id)}
                          data-testid="ground-signup-add"
                        >
                          {match ? 'Update directory entry' : 'Add to directory'}
                        </button>
                        {why === 'new' ? (
                          <button
                            type="button"
                            className="g-pill"
                            disabled={busy}
                            onClick={() => void dismiss(row.id)}
                            data-testid="ground-signup-dismiss"
                          >
                            Dismiss
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </section>
      ) : null}
    </>
  )
}

/** Copies the public sign-up link so a dispatcher can text it to a carrier. */
export function CopySignupLink() {
  const [state, setState] = useState<'idle' | 'copied' | 'manual'>('idle')
  const url = absoluteAppUrl(GROUND_JOIN_PATH)

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setState('copied')
    } catch {
      // Clipboard blocked (no permission, or not a secure page) — show the link to copy by hand.
      setState('manual')
    }
  }

  return (
    <>
      <button
        type="button"
        className="g-pill"
        onClick={() => void copy()}
        data-testid="ground-copy-signup-link"
      >
        {state === 'copied' ? 'Link copied' : 'Copy sign-up link'}
      </button>
      {state !== 'idle' ? (
        <p
          className="g-body"
          style={{ flexBasis: '100%', margin: 0, fontSize: 13 }}
          role="status"
          data-testid="ground-signup-link"
        >
          {state === 'copied'
            ? 'Copied. Text it to a carrier — they fill it in on their phone: '
            : 'Could not copy from here. Select this link and text it to a carrier: '}
          <span style={{ userSelect: 'all', color: 'var(--ofa-ink)', overflowWrap: 'anywhere' }}>
            {url}
          </span>
        </p>
      ) : null}
    </>
  )
}
