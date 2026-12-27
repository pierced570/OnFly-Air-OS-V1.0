/**
 * Aircraft guide — every aircraft type we meet, with a picture, its door and
 * cabin sizes, a to-scale door drawing, and a fit checker at the top: type a
 * piece once and every card says fits / tight / does not fit.
 */
import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import '@/styles/aircraft-visuals.css'
import {
  AIRCRAFT_PROFILES,
  CLASS_PROFILES,
  classRenderPath,
  CONFIDENCE_LABEL,
  doorSizeLine,
  type AircraftProfile,
  type Confidence,
} from '@/domain/aircraftProfiles'
import {
  checkFit,
  FIT_LABEL,
  largestBoxLine,
  PERSON_WITH_BAG_LB,
  pieceFromInputs,
  type FitResult,
  type FitStatus,
} from '@/domain/cargoFit'
import { AIRCRAFT_CLASSES, CLASS_SHORT, type AircraftClass } from '@/domain/operatorDirectory'
import {
  AircraftClassRender,
  AircraftPicture,
  CabinPlanDiagram,
  DoorFitDiagram,
  FitStatusLine,
  FitStrip,
} from '@/components/aircraft'

const CONFIDENCE_SHORT: Record<Confidence, string> = {
  published: 'Published',
  typical: 'Typical',
  estimate: 'Estimate',
}

/** Types first, then the class stand-in, class by class. */
const GUIDE_ORDER: AircraftProfile[] = AIRCRAFT_CLASSES.flatMap((cls) => [
  ...AIRCRAFT_PROFILES.filter((p) => p.cls === cls),
  ...CLASS_PROFILES.filter((p) => p.cls === cls),
])

function matches(p: AircraftProfile, q: string): boolean {
  if (!q) return true
  const text = q.toLowerCase()
  return (
    p.name.toLowerCase().includes(text) ||
    p.typeCodes.some((c) => c.toLowerCase().includes(text)) ||
    p.match.some((re) => re.test(text))
  )
}

const lb = (n: number) => n.toLocaleString('en-US')

function GuideCard({
  profile,
  result,
  people,
  showPlan,
  piece,
}: {
  profile: AircraftProfile
  result: FitResult | null
  people: number
  showPlan: boolean
  piece: ReturnType<typeof pieceFromInputs>
}) {
  const { cabin, door, altDoor } = profile
  return (
    <article className="acv-glass acv-card">
      <div className="acv-card__head">
        <div style={{ minWidth: 0 }}>
          <h3 className="acv-card__name">{profile.name}</h3>
          <div className="acv-card__sub">
            {profile.classLevel ? 'Used when the exact type is not known' : profile.cls}
            {' · '}
            {profile.seats > 0 ? `${profile.seats} seats` : 'freighter'}
            {profile.typeCodes.length > 0 ? (
              <>
                {' · '}
                <span className="acv-mono">{profile.typeCodes.slice(0, 3).join(' ')}</span>
              </>
            ) : null}
          </div>
        </div>
        <span className={`acv-chip acv-chip--${profile.confidence}`} title={CONFIDENCE_LABEL[profile.confidence]}>
          {CONFIDENCE_SHORT[profile.confidence]}
        </span>
      </div>

      <AircraftPicture profile={profile} />

      {result ? <FitStatusLine result={result} /> : null}

      <DoorFitDiagram profile={profile} result={result} statusLine={false} />

      <dl className="acv-facts">
        <div>
          <dt>Door</dt>
          <dd>
            {doorSizeLine(door)}
            <small>{door.label} · wide × high</small>
          </dd>
        </div>
        <div>
          <dt>Cabin</dt>
          <dd>
            {cabin.lengthIn} × {cabin.widthIn} × {cabin.heightIn} in
            <small>long × wide × high</small>
          </dd>
        </div>
        <div>
          <dt>Largest box</dt>
          <dd>
            {largestBoxLine(profile)}
            <small>straight in, upright</small>
          </dd>
        </div>
        <div>
          <dt>Typical payload</dt>
          <dd>
            {lb(profile.payloadLb)} lb
            <small>
              with fuel for about 300 NM
              {profile.payloadConfidence === 'estimate' ? ' · estimate' : ''}
            </small>
          </dd>
        </div>
        {altDoor ? (
          <div className="wide">
            <dt>Wider door on some</dt>
            <dd>
              {doorSizeLine(altDoor)}
              <small>
                {altDoor.label} — {altDoor.when}
              </small>
            </dd>
          </div>
        ) : null}
      </dl>

      {profile.note ? <div className="acv-note">{profile.note}</div> : null}

      {showPlan ? <CabinPlanDiagram profile={profile} piece={piece} people={people} result={result} /> : null}

      <details className="acv-src">
        <summary>Where these numbers come from</summary>
        <p>
          <b>{CONFIDENCE_LABEL[profile.confidence]}.</b> {profile.source}
        </p>
        <p>
          Payload is a planning figure ({CONFIDENCE_SHORT[profile.payloadConfidence].toLowerCase()}). The operator has
          the final word on their own aircraft.
        </p>
      </details>
    </article>
  )
}

export default function AircraftGuidePage() {
  const [params] = useSearchParams()
  const [length, setLength] = useState(params.get('l') ?? '')
  const [width, setWidth] = useState(params.get('w') ?? '')
  const [height, setHeight] = useState(params.get('h') ?? '')
  const [weight, setWeight] = useState(params.get('lb') ?? '')
  const [pax, setPax] = useState(params.get('pax') ?? '')
  const [keepUpright, setKeepUpright] = useState(params.get('up') === '1')
  const [query, setQuery] = useState('')
  const [cls, setCls] = useState<AircraftClass | 'all'>('all')
  const [only, setOnly] = useState<FitStatus | 'all'>('all')
  const [plans, setPlans] = useState<boolean | null>(null)

  const piece = useMemo(
    () => pieceFromInputs({ length, width, height, weight, keepUpright }),
    [length, width, height, weight, keepUpright],
  )
  const people = Math.max(0, Math.floor(Number.parseFloat(pax) || 0))
  const showPlan = plans ?? piece != null

  const rows = useMemo(
    () =>
      GUIDE_ORDER.filter((p) => (cls === 'all' || p.cls === cls) && matches(p, query.trim())).map((profile) => ({
        profile,
        result: checkFit(piece, profile, { people }),
      })),
    [cls, query, piece, people],
  )
  const tally = useMemo(() => {
    const t: Record<FitStatus, number> = { fits: 0, tight: 0, no: 0 }
    for (const r of rows) if (r.result) t[r.result.status] += 1
    return t
  }, [rows])
  const shown = rows.filter((r) => only === 'all' || !r.result || r.result.status === only)
  const sure = useMemo(() => {
    const t: Record<Confidence, number> = { published: 0, typical: 0, estimate: 0 }
    for (const p of AIRCRAFT_PROFILES) t[p.confidence] += 1
    return t
  }, [])

  const groups = AIRCRAFT_CLASSES.map((c) => ({ cls: c, items: shown.filter((r) => r.profile.cls === c) })).filter(
    (g) => g.items.length > 0,
  )

  return (
    <div className="acv acv-page p-4 sm:p-8">
      <header>
        <div className="acv-eyebrow">
          <Link className="acv-link" to="/network?tab=finder">
            Network
          </Link>{' '}
          / Reference
        </div>
        <h1 style={{ marginTop: 6 }}>Aircraft guide</h1>
        <p className="acv-lede">
          Door and cabin sizes for the {AIRCRAFT_PROFILES.length} aircraft types we meet. Type a piece once and every
          aircraft says whether it fits.
        </p>
      </header>

      <section className="acv-glass acv-checker" aria-label="Fit checker">
        <div className="acv-eyebrow">What are we moving?</div>
        <div className="acv-checker__row">
          <label className="acv-field">
            <span>Length in</span>
            <input className="acv-input" inputMode="decimal" value={length} onChange={(e) => setLength(e.target.value)} placeholder="48" />
          </label>
          <label className="acv-field">
            <span>Width in</span>
            <input className="acv-input" inputMode="decimal" value={width} onChange={(e) => setWidth(e.target.value)} placeholder="40" />
          </label>
          <label className="acv-field">
            <span>Height in</span>
            <input className="acv-input" inputMode="decimal" value={height} onChange={(e) => setHeight(e.target.value)} placeholder="36" />
          </label>
          <label className="acv-field">
            <span>Weight lb</span>
            <input className="acv-input" inputMode="decimal" value={weight} onChange={(e) => setWeight(e.target.value)} placeholder="400" />
          </label>
          <label className="acv-field">
            <span>People</span>
            <input className="acv-input" inputMode="numeric" value={pax} onChange={(e) => setPax(e.target.value)} placeholder="0" />
          </label>
          <label className="acv-check wide">
            <input type="checkbox" checked={keepUpright} onChange={(e) => setKeepUpright(e.target.checked)} />
            Keep upright (do not lay it on its side)
          </label>
        </div>
        {piece ? (
          <FitStrip piece={piece} people={people} guideLink={false} />
        ) : (
          <div className="acv-mute" style={{ font: '400 13px/1.45 var(--ofa-font)' }}>
            Enter length, width and height in inches to check every aircraft. Each person on board counts{' '}
            {PERSON_WITH_BAG_LB} lb against payload, bag included.
          </div>
        )}
      </section>

      <div className="acv-tools">
        <input
          className="acv-input"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Find a type — Navajo, PC-12, C208…"
          aria-label="Find an aircraft type"
        />
        <button type="button" className={`acv-pill${showPlan ? ' is-on' : ''}`} onClick={() => setPlans(!showPlan)}>
          Cabin from above
        </button>
      </div>

      <div className="acv-pills" role="group" aria-label="Aircraft class">
        <button type="button" className={`acv-pill${cls === 'all' ? ' is-on' : ''}`} onClick={() => setCls('all')}>
          All <span className="n">{GUIDE_ORDER.length}</span>
        </button>
        {AIRCRAFT_CLASSES.map((c) => (
          <button key={c} type="button" className={`acv-pill${cls === c ? ' is-on' : ''}`} onClick={() => setCls(c)}>
            {CLASS_SHORT[c]} <span className="n">{GUIDE_ORDER.filter((p) => p.cls === c).length}</span>
          </button>
        ))}
      </div>

      {piece ? (
        <div className="acv-pills" role="group" aria-label="Show by fit">
          <button type="button" className={`acv-pill${only === 'all' ? ' is-on' : ''}`} onClick={() => setOnly('all')}>
            Show all
          </button>
          {(['fits', 'tight', 'no'] as const).map((s) => (
            <button key={s} type="button" className={`acv-pill${only === s ? ' is-on' : ''}`} onClick={() => setOnly(s)}>
              {FIT_LABEL[s]} <span className="n">{tally[s]}</span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="acv-src" style={{ maxWidth: '78ch' }}>
        <span className="acv-chip acv-chip--published">Published {sure.published}</span> from a manufacturer or operator
        spec sheet. <span className="acv-chip acv-chip--typical">Typical {sure.typical}</span> commonly quoted, varies by
        variant. <span className="acv-chip acv-chip--estimate">Estimate {sure.estimate}</span> not confirmed — ask the
        operator before you promise anything.
      </div>

      {groups.length === 0 ? (
        <div className="acv-glass acv-empty">No aircraft match. Clear the search or pick another class.</div>
      ) : null}

      {groups.map((g) => (
        <section key={g.cls} aria-label={g.cls}>
          <div className="acv-classhead">
            <h2>{g.cls}</h2>
            <span className="acv-mute acv-mono" style={{ fontSize: 12 }}>
              {g.items.length}
            </span>
          </div>
          <div className="acv-grid" style={{ marginTop: 10 }}>
            {only === 'all' && !query.trim() ? <ClassRenderCard cls={g.cls} /> : null}
            {g.items.map(({ profile, result }) => (
              <GuideCard
                key={profile.id}
                profile={profile}
                result={result}
                people={people}
                showPlan={showPlan}
                piece={piece}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

/** The class picture, as the first card of a class that has one. */
function ClassRenderCard({ cls }: { cls: AircraftClass }) {
  if (!classRenderPath(cls)) return null
  return (
    <article className="acv-glass acv-card">
      <div className="acv-card__head">
        <div>
          <h3 className="acv-card__name">{cls}</h3>
          <div className="acv-card__sub">What a typical one looks like</div>
        </div>
      </div>
      <AircraftClassRender cls={cls} />
    </article>
  )
}
