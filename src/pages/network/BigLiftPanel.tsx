/**
 * Cargo only (the old Big lift tab): operators that fly freight and not
 * people, split by aircraft size into big, medium and small.
 *
 * A load form, one search box, and a card per carrier with tap-to-call, an
 * email draft filled from the form, what they said last, whether the load
 * looks like it goes (only where the carrier sheet gives a door size or a max
 * load — otherwise "ask"), and one tap to log how the call went. Under the
 * cards, the cargo companies from the FAA directory, each a row that opens in
 * Who to call.
 *
 * Staff only, loaded on demand from the Network hub. Nothing on this screen
 * calls, texts or emails anyone, and a carrier's price never leaves it.
 */
import { useMemo, useState, useSyncExternalStore } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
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
  CARGO_SIZES,
  cargoCompanies,
  cargoSizesOf,
  filterCargoCompanies,
  parseCargoSize,
  type CargoCompany,
  type CargoSize,
} from '@/domain/cargoOnly'
import { telHref } from '@/domain/operatorForm'
import {
  bigLiftVersion,
  clearBigLiftLoad,
  getBigLiftCards,
  getBigLiftLoad,
  setBigLiftLoad,
  subscribeBigLift,
} from '@/lib/bigLiftStore'
import {
  getFinderIndex,
  operatorFinderVersion,
  subscribeOperatorFinder,
} from '@/lib/operatorFinderStore'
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

/** A cargo company from the FAA directory. Its notes and calls live in Who to call. */
function CompanyRow({ company }: { company: CargoCompany }) {
  const tel = telHref(company.phone)
  return (
    <div className="opf-glass opf-hit co-row" data-testid="cargo-company">
      <span className="body">
        <span className="t">{company.name}</span>
        <span className="s" style={{ display: 'block' }}>
          {[company.fleet, company.base].filter(Boolean).join(' · ')}
        </span>
        {company.often.length ? (
          <span className="s" style={{ display: 'block' }}>
            Often seen at {company.often.join(', ')}
          </span>
        ) : null}
      </span>
      {tel ? (
        <a className="bl-btn opf-mono" href={tel} aria-label={`Call ${company.name} at ${company.phone}`}>
          {company.phone}
        </a>
      ) : null}
      <Link className="bl-btn" to={`/network?tab=finder&view=lookup&q=${encodeURIComponent(company.name)}`}>
        Open
      </Link>
    </div>
  )
}

export default function BigLiftPanel() {
  const [params, setParams] = useSearchParams()
  const version = useSyncExternalStore(subscribeBigLift, bigLiftVersion, bigLiftVersion)
  const session = useSyncExternalStore(subscribeStaff, getSession, getSession)
  const finderVersion = useSyncExternalStore(subscribeOperatorFinder, operatorFinderVersion, operatorFinderVersion)
  const q = params.get('q') ?? ''
  const size = parseCargoSize(params.get('size'))

  function setQuery(next: string) {
    const p = new URLSearchParams(params)
    p.set('tab', 'biglift')
    if (next) p.set('q', next)
    else p.delete('q')
    setParams(p, { replace: true })
  }

  function setSize(next: CargoSize | null) {
    const p = new URLSearchParams(params)
    p.set('tab', 'biglift')
    if (next) p.set('size', next)
    else p.delete('size')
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

  // `finderVersion` changes when a person marks a company cargo only in Who to call.
  const companies = useMemo(() => cargoCompanies(getFinderIndex().operators, cards), [cards, finderVersion])

  const matchedCards = useMemo(() => {
    const matched = filterBigLift(q, cards)
    return pieces.length > 0 ? orderByFit(matched, fits) : matched
  }, [q, cards, pieces.length, fits])
  const matchedCompanies = useMemo(() => filterCargoCompanies(q, companies), [q, companies])
  const inSize = (sizes: CargoSize[], want: CargoSize | null) => !want || sizes.includes(want)
  const shown = matchedCards.filter((c) => inSize(cargoSizesOf(c.aircraft), size))
  const shownCompanies = matchedCompanies.filter((c) => inSize(c.sizes, size))
  const countOf = (want: CargoSize | null) =>
    matchedCards.filter((c) => inSize(cargoSizesOf(c.aircraft), want)).length +
    matchedCompanies.filter((c) => inSize(c.sizes, want)).length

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
  const [formOpen, setFormOpen] = useState(false)
  const cardLoad = { line: hasLoad ? loadLine(summary) : '', pickup: load.pickup, dropoff: load.dropoff }

  const counts = { fits: 0, tight: 0, no: 0, ask: 0 }
  if (pieces.length > 0) for (const c of shown) counts[fits.get(c.key)?.status ?? 'ask']++

  const carriers = (
    <>
      <div className="bl-listhead">
        <h3 className="bl-h">
          {shown.length + shownCompanies.length} {size ? `${size} ` : ''}cargo operators{q ? ` match “${q}”` : ''}
        </h3>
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

      {shown.length + shownCompanies.length === 0 ? (
        <div className="opf-glass" style={{ padding: 18 }}>
          <p className="opf-sub" style={{ margin: 0 }}>
            Nobody matches{q ? ` “${q}”` : ''}. Try another size, an aircraft such as DC-9 or Falcon, or a name.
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

      {shownCompanies.length > 0 && (
        <section className="co-more" aria-label="More cargo companies">
          <h3 className="bl-h">{shown.length ? 'More cargo companies' : 'Cargo companies'}</h3>
          <div className="opf-list">
            {shownCompanies.map((c) => (
              <CompanyRow key={c.key} company={c} />
            ))}
          </div>
          <p className="opf-sub">
            From the FAA list. To add one, mark it Cargo only in Who to call. Seen at is where planes have been, not
            where one is free.
          </p>
        </section>
      )}
    </>
  )

  return (
    <div className="opf acv bl" data-version={version}>
      <div>
        <h2 style={{ margin: 0, font: '600 22px/1.2 var(--ofa-font)', letterSpacing: '-.01em' }}>Cargo only</h2>
        <p className="opf-sub" style={{ marginTop: 4 }}>
          Operators that fly freight, not people · internal only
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
          placeholder="Search: DC-9, Falcon, a name"
          aria-label="Search cargo operators by aircraft, name or person"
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

      <div className="co-sizes" role="group" aria-label="Aircraft size">
        {[{ id: null, label: 'All', example: '' }, ...CARGO_SIZES].map((s) => (
          <button
            key={s.label}
            type="button"
            className={size === s.id ? 'co-size is-on' : 'co-size'}
            aria-pressed={size === s.id}
            onClick={() => setSize(s.id)}
            data-testid={`cargo-size-${s.id ?? 'all'}`}
          >
            <b>
              {s.label} <span className="n">{countOf(s.id)}</span>
            </b>
            <small>{s.example || 'Every size'}</small>
          </button>
        ))}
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
