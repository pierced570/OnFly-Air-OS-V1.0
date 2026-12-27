/**
 * Ground tab pieces for carrier self sign-up:
 *  - the review card shown when the tab opens with ?signup=… (the link in the
 *    sign-up email), with Add to directory / Dismiss;
 *  - the "Copy sign-up link" button a dispatcher uses to text the form out.
 *
 * The ?signup= value is untrusted. It is decoded and re-validated by the
 * domain module, rendered as plain text only, and nothing is saved until a
 * dispatcher presses Add.
 */

import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  GROUND_JOIN_PATH,
  decodeGroundSignup,
  groundSignupBiggestPieceLine,
  groundSignupFleetLine,
  groundSignupHoursLine,
  groundSignupInsuranceLine,
  groundSignupRatesLine,
  sameGroundCarrier,
} from '@/domain/groundSignup'
import { groundTelHref, vendorStatusLabel } from '@/domain/groundVendors'
import { absoluteAppUrl } from '@/lib/appUrl'
import { resolveGroundHomeBase, type GroundCourier } from '@/lib/groundCourierStore'
import { addGroundSignupToDirectory } from '@/lib/groundSignupDirectory'
import '@/styles/ground-join.css'

type Added = { name: string; updated: boolean; near: string | null }

export function GroundSignupReview(props: {
  vendors: GroundCourier[]
  /** Dispatcher asked to see the ranking at this airport. */
  onShowNear: (icao: string) => void
}) {
  const [params, setParams] = useSearchParams()
  const raw = params.get('signup')
  const decoded = useMemo(() => (raw == null ? null : decodeGroundSignup(raw)), [raw])
  const [added, setAdded] = useState<Added | null>(null)
  const [error, setError] = useState<string | null>(null)

  function clearParam() {
    const next = new URLSearchParams(params)
    next.delete('signup')
    setParams(next, { replace: true })
  }

  if (added) {
    return (
      <section
        className="g-panel g-panel--dense gj-review"
        role="status"
        data-testid="ground-signup-added"
      >
        <div>
          <h3 className="g-kicker">{added.updated ? 'Directory updated' : 'Added to the directory'}</h3>
          <p className="g-body" style={{ marginTop: 4, fontSize: 13.5 }}>
            {added.updated
              ? `${added.name} was already listed. The sign-up filled in what was missing; status and anything dispatch typed were kept.`
              : `${added.name} is listed as New, not approved. Insurance is as the carrier stated and not verified — ask for the certificate before the first load.`}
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
    )
  }

  if (raw == null || decoded == null) return null

  if (!decoded.ok) {
    return (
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
          <button
            type="button"
            className="g-pill"
            onClick={clearParam}
            data-testid="ground-signup-dismiss"
          >
            Dismiss
          </button>
        </div>
      </section>
    )
  }

  const s = decoded.value
  const match = props.vendors.find((v) => sameGroundCarrier(s, v))
  const base = resolveGroundHomeBase(s.home)
  const tel = groundTelHref(s.phone)
  const or = (text: string) => text || 'Not given'

  function add() {
    try {
      const res = addGroundSignupToDirectory(s)
      setAdded({ name: res.vendor.name, updated: res.updated, near: res.near_icao })
      setError(null)
      clearParam()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <section className="g-panel g-panel--dense gj-review" data-testid="ground-signup-review">
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <h3 className="g-kicker" style={{ marginRight: 'auto' }}>
          New carrier sign-up
        </h3>
        <span className="g-chip g-chip--attn">Not approved</span>
        <span className="g-chip g-chip--attn">Insurance not verified</span>
      </div>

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

      {match ? (
        <p className="g-body" style={{ margin: 0, fontSize: 13.5 }} data-testid="ground-signup-match">
          Already in the directory as {match.name} ({vendorStatusLabel(match.status)}). Adding
          fills in what is missing and keeps its status and anything dispatch typed.
        </p>
      ) : null}
      {error ? (
        <p className="gj-err" role="alert">
          {error}
        </p>
      ) : null}

      <div className="gj-review-actions">
        <button type="button" className="g-btn g-btn--sm" onClick={add} data-testid="ground-signup-add">
          {match ? 'Update directory entry' : 'Add to directory'}
        </button>
        <button
          type="button"
          className="g-pill"
          onClick={clearParam}
          data-testid="ground-signup-dismiss"
        >
          Dismiss
        </button>
      </div>
    </section>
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
