/**
 * Big lift — who to call when the freight is too big for the usual aircraft.
 *
 * A load form, one search box, and a card per carrier with tap-to-call, an
 * email draft filled from the form, what they said last, whether the load
 * looks like it goes (only where the carrier sheet gives a door size or a max
 * load — otherwise "ask"), and one tap to log how the call went.
 *
 * Staff only, loaded on demand from the Network hub. Nothing on this screen
 * calls, texts or emails anyone, and a carrier's price never leaves it.
 */
import { useMemo, useState, useSyncExternalStore } from 'react'
import { useSearchParams } from 'react-router-dom'
import '@/styles/operator-finder.css'
import '@/styles/aircraft-visuals.css'
import '@/styles/big-lift.css'
import { lookupAirport } from '@/domain/airports'
import {
  bigLiftEmailDraft,
  bigLiftFit,
  emailGaps,
  filterBigLift,
  inchesLine,
  loadLine,
  orderByFit,
  piecesFromDraft,
  readyLine,
  summarizeLoad,
  type BigLiftEmailLoad,
  type BigLiftFit,
} from '@/domain/bigLift'
import { BRAND_PHONE } from '@/domain/brand'
import {
  bigLiftVersion,
  clearBigLiftLoad,
  getBigLiftCards,
  getBigLiftLoad,
  setBigLiftLoad,
  subscribeBigLift,
} from '@/lib/bigLiftStore'
import { getSession, subscribeStaff } from '@/lib/staffStore'
import { CarrierCard } from '@/pages/network/biglift/CarrierCard'
import { LoadForm, type Place } from '@/pages/network/biglift/LoadForm'
import { LoadPicture } from '@/pages/network/biglift/LoadPictures'

function placeOf(code: string): Place | null {
  const c = code.trim().toUpperCase()
  if (!c) return null
  const a = lookupAirport(c)
  if (!a) return { line: c, code: c, tz: null }
  const where = a.state ? `${a.city}, ${a.state}` : a.city || a.name
  return { line: `${where} (${a.icao})`, code: a.iata || a.icao, tz: a.tz || null }
}

const tzOf = (code: string) => placeOf(code)?.tz ?? null

export default function BigLiftPanel() {
  const [params, setParams] = useSearchParams()
  const version = useSyncExternalStore(subscribeBigLift, bigLiftVersion, bigLiftVersion)
  const session = useSyncExternalStore(subscribeStaff, getSession, getSession)
  const q = params.get('q') ?? ''

  function setQuery(next: string) {
    const p = new URLSearchParams(params)
    p.set('tab', 'biglift')
    if (next) p.set('q', next)
    else p.delete('q')
    setParams(p, { replace: true })
  }

  const cards = getBigLiftCards()
  const load = getBigLiftLoad()
  const pieces = useMemo(() => piecesFromDraft(load), [load])
  const summary = useMemo(() => summarizeLoad(load), [load])
  const pickup = useMemo(() => placeOf(load.pickup), [load.pickup])
  const dropoff = useMemo(() => placeOf(load.dropoff), [load.dropoff])

  const fits = useMemo(() => {
    const out = new Map<string, BigLiftFit | null>()
    for (const c of cards) out.set(c.key, bigLiftFit(c, pieces))
    return out
    // `version` covers a pack swap; cards is rebuilt whenever staff fields change.
  }, [cards, pieces])

  const shown = useMemo(() => {
    const matched = filterBigLift(q, cards)
    return pieces.length > 0 ? orderByFit(matched, fits) : matched
  }, [q, cards, pieces.length, fits])

  const emailLoad: BigLiftEmailLoad = useMemo(
    () => ({
      pieces,
      pickupLine: pickup?.line ?? '',
      dropoffLine: dropoff?.line ?? '',
      pickupCode: pickup?.code ?? '',
      dropoffCode: dropoff?.code ?? '',
      readyLine: readyLine(load.readyUtc, pickup?.tz ?? null),
    }),
    [pieces, pickup, dropoff, load.readyUtc],
  )
  const gaps = useMemo(() => emailGaps(emailLoad), [emailLoad])
  const sender = { name: session?.name ?? 'OnFly Air dispatch', company: 'OnFly Air', phone: BRAND_PHONE }

  const hasLoad = summary.sizedCount > 0 || summary.totalWeightLb > 0
  // The form starts open on an empty load and folded once there is one, so the carriers are in reach.
  const [formOpen, setFormOpen] = useState(() => !hasLoad)
  const cardLoad = { line: hasLoad ? loadLine(summary) : '', pickup: load.pickup, dropoff: load.dropoff }

  const counts = { fits: 0, tight: 0, no: 0, ask: 0 }
  if (pieces.length > 0) for (const c of shown) counts[fits.get(c.key)?.status ?? 'ask']++

  const carriers = (
    <>
      <div className="bl-listhead">
        <h3 className="bl-h">{q ? `${shown.length} of ${cards.length} carriers match “${q}”` : `${cards.length} carriers`}</h3>
        {pieces.length > 0 && shown.length > 0 && (
          <span className="opf-sub">
            {[
              counts.fits ? `${counts.fits} fit` : '',
              counts.tight ? `${counts.tight} tight` : '',
              counts.ask ? `${counts.ask} to ask` : '',
              counts.no ? `${counts.no} do not fit` : '',
            ]
              .filter(Boolean)
              .join(' · ')}{' '}
            · checked only against a door size or max load on the carrier sheet
          </span>
        )}
      </div>

      {shown.length === 0 ? (
        <div className="opf-glass" style={{ padding: 18 }}>
          <p className="opf-sub" style={{ margin: 0 }}>
            No carrier matches “{q}”. Try an aircraft type such as 747, C-130, DC-9 or Shorts, or a name.
          </p>
        </div>
      ) : (
        <div className="bl-list">
          {shown.map((card) => (
            <CarrierCard
              key={card.key}
              card={card}
              fit={fits.get(card.key) ?? null}
              email={bigLiftEmailDraft(card, emailLoad, sender)}
              emailGaps={gaps}
              load={cardLoad}
            />
          ))}
        </div>
      )}
    </>
  )

  return (
    <div className="opf acv bl" data-version={version}>
      <div>
        <h2 style={{ margin: 0, font: '600 22px/1.2 var(--ofa-font)', letterSpacing: '-.01em' }}>Big lift</h2>
        <p className="opf-sub" style={{ marginTop: 4 }}>
          {cards.length} carriers for freight too big for the usual aircraft · internal only
        </p>
      </div>

      <div className="bl-search" role="search">
        <input
          className="opf-input"
          type="text"
          role="searchbox"
          inputMode="search"
          enterKeyHint="search"
          value={q}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search — C-130, 747, a name"
          aria-label="Search big-lift carriers by aircraft, operator or person"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
        />
        {q && (
          <button type="button" className="bl-search__clear" aria-label="Clear the search" onClick={() => setQuery('')}>
            ×
          </button>
        )}
      </div>

      {/* While searching, the matches sit straight under the box. */}
      {q ? carriers : null}

      {formOpen ? (
        <LoadForm
          load={load}
          pickup={pickup}
          tzOf={tzOf}
          onChange={setBigLiftLoad}
          onClear={clearBigLiftLoad}
          onDone={() => setFormOpen(false)}
        />
      ) : null}

      {hasLoad ? (
        <section className="opf-glass bl-strip" aria-label="Load summary">
          <div className="bl-strip__main">
            <div className="bl-stats">
              <div className="bl-stat">
                <span className="k">Pieces</span>
                <span className="v">{summary.pieceCount}</span>
              </div>
              <div className="bl-stat">
                <span className="k">Total weight</span>
                <span className="v">
                  {summary.totalWeightLb > 0 ? `${Math.round(summary.totalWeightLb).toLocaleString('en-US')} lb` : '—'}
                  {summary.weightMissing > 0 ? <small> · {summary.weightMissing} not weighed</small> : null}
                </span>
              </div>
              <div className="bl-stat">
                <span className="k">Longest piece</span>
                <span className="v">
                  {summary.longestIn != null ? inchesLine(summary.longestIn) : '—'}
                  {summary.longestIn != null && summary.pieceCount > 1 ? <small> · piece {summary.longestPiece}</small> : null}
                </span>
              </div>
              {summary.heaviestLb != null && summary.pieceCount > 1 && (
                <div className="bl-stat">
                  <span className="k">Heaviest piece</span>
                  <span className="v">{Math.round(summary.heaviestLb).toLocaleString('en-US')} lb</span>
                </div>
              )}
            </div>
            {(pickup || dropoff || emailLoad.readyLine) && (
              <div className="bl-strip__route">
                <span className="opf-mono">
                  {pickup?.code || '—'} <span className="arrow">→</span> {dropoff?.code || '—'}
                </span>
                {emailLoad.readyLine ? <span> · ready {emailLoad.readyLine}</span> : null}
              </div>
            )}
            {!formOpen && (
              <button type="button" className="bl-btn" onClick={() => setFormOpen(true)}>
                Change the load
              </button>
            )}
          </div>
          <LoadPicture pieces={pieces} />
        </section>
      ) : !formOpen ? (
        <button type="button" className="bl-btn bl-btn--wide" onClick={() => setFormOpen(true)}>
          Add a load to see who it fits
        </button>
      ) : null}

      {q ? null : carriers}
    </div>
  )
}
