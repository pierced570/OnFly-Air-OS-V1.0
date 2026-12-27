/**
 * /airports/:code — everything the operator finder knows about one airport:
 * who sits there, what is flown through it, the tips about it, and what an
 * operator has said is ready there right now.
 *
 * Tracking shows where a plane has been, never that it is available.
 * Staff only (it sits behind the staff gate like every non-public route) and
 * lazily loaded — the operator packs it reads never reach a client, operator
 * or public page. Nothing here calls, texts or emails anyone.
 */

import { useMemo, useState, useSyncExternalStore } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import '@/styles/operator-finder.css'
import { AirportLoadingPanel } from '@/components/ground/AirportLoadingPanel'
import { TeamNotesPanel } from '@/components/notes/TeamNotes'
import { buildAirportPage } from '@/domain/airportPage'
import { statusTier } from '@/domain/operatorDirectory'
import { operatorContact } from '@/domain/operatorFinder'
import { CONTRACT_RUN } from '@/domain/operatorIntelPack'
import { formatHourEt } from '@/domain/operatorRoutes'
import {
  finderIntelVersion,
  getPlaceLookup,
  getRoutes,
  getTips,
  listReady,
  subscribeFinderIntel,
} from '@/lib/finderIntelStore'
import {
  getCallListInfo,
  getCallSummaries,
  getFinderIndex,
  operatorFinderVersion,
  subscribeOperatorFinder,
} from '@/lib/operatorFinderStore'
import {
  ActivityMeter,
  AddTipBox,
  AirportLink,
  ReadyNowAdd,
  ReadyRow,
  TipRow,
  TrackingNote,
  useNowIso,
} from '@/pages/network/finder/FinderIntel'
import { STATUS_TONE, airportHref, telHref } from '@/pages/network/finder/finderUi'

const SITTERS_PAGE = 12
const ROUTES_PAGE = 10
const TIPS_PAGE = 6

export default function AirportPage() {
  const { code: raw = '' } = useParams()
  const navigate = useNavigate()
  const finderVersion = useSyncExternalStore(subscribeOperatorFinder, operatorFinderVersion, operatorFinderVersion)
  const intelVersion = useSyncExternalStore(subscribeFinderIntel, finderIntelVersion, finderIntelVersion)
  const now = useNowIso()
  const [showHidden, setShowHidden] = useState(false)
  const [tool, setTool] = useState<'tip' | 'ready' | null>(null)
  const [jump, setJump] = useState('')
  const [more, setMore] = useState({ sitters: SITTERS_PAGE, routes: ROUTES_PAGE, tips: TIPS_PAGE })

  const index = getFinderIndex()
  const lookup = getPlaceLookup()
  const page = useMemo(
    () => {
      void finderVersion
      void intelVersion
      return buildAirportPage(raw, { index, lookup, tips: getTips(), routes: getRoutes(), ready: listReady(), now, showHidden })
    },
    [raw, index, lookup, now, showHidden, finderVersion, intelVersion],
  )
  const { place } = page
  const code = place?.code ?? page.code
  const callLists = getCallListInfo(place?.icao || null)
  const calls = getCallSummaries()
  const maxPlanes = Math.max(1, ...page.sitters.map((s) => s.sleeps.length + s.sits.length))
  const finderFrom = place?.icao || code

  function go(e: React.FormEvent) {
    e.preventDefault()
    const next = jump.trim().toUpperCase()
    if (!next) return
    setJump('')
    setMore({ sitters: SITTERS_PAGE, routes: ROUTES_PAGE, tips: TIPS_PAGE })
    navigate(airportHref(lookup(next)?.code ?? next))
  }

  return (
    <div className="opf opf-airport" data-airport={code}>
      <header className="opf-aph">
        <div>
          <Link className="opf-link" to="/network?tab=finder">
            Who to call
          </Link>
          <h1>
            <span className="opf-mono code">{code}</span>
            <span className="name">{place ? `${place.name}${place.state ? `, ${place.state}` : ''}` : 'Not an airport we know'}</span>
          </h1>
          <div className="opf-flags">
            <span className="opf-chip opf-chip--gold">
              {page.counts.operators} operator{page.counts.operators === 1 ? '' : 's'} sit here
            </span>
            <span className="opf-chip">{page.counts.sleeping} planes sleep here</span>
            {page.counts.sitting > 0 && <span className="opf-chip">{page.counts.sitting} also sit</span>}
            <span className="opf-chip">
              {page.tips.length} tip{page.tips.length === 1 ? '' : 's'}
            </span>
            <span className="opf-chip">
              {page.routes.length} route{page.routes.length === 1 ? '' : 's'}
            </span>
            {page.ready.length > 0 && <span className="opf-chip opf-chip--green">{page.ready.length} ready now</span>}
          </div>
        </div>
        <form className="opf-jump" onSubmit={go}>
          <input className="opf-input opf-mono" value={jump} onChange={(e) => setJump(e.target.value)} placeholder="Another airport" aria-label="Open another airport by code" />
          <button type="submit" className="opf-btn">
            Open
          </button>
        </form>
      </header>

      <div className="opf-tools">
        <span className="opf-toolbtns">
          <Link className="opf-btn opf-btn--gold" to={`/network?tab=finder&from=${encodeURIComponent(finderFrom)}`}>
            Who to call from {code}
          </Link>
          <Link className="opf-btn" to={`/network?tab=couriers&at=${encodeURIComponent(finderFrom)}`}>
            Ground at {code}
          </Link>
        </span>
        <span className="opf-toolbtns">
          <button type="button" className={`opf-btn ${tool === 'tip' ? 'opf-btn--gold' : ''}`} aria-expanded={tool === 'tip'} onClick={() => setTool(tool === 'tip' ? null : 'tip')}>
            Add a tip
          </button>
          <button type="button" className={`opf-btn ${tool === 'ready' ? 'opf-btn--gold' : ''}`} aria-expanded={tool === 'ready'} onClick={() => setTool(tool === 'ready' ? null : 'ready')}>
            Add ready now
          </button>
        </span>
      </div>
      {tool === 'tip' && <AddTipBox hint={`Castle often has a Caravan at ${code}`} />}
      {tool === 'ready' && <ReadyNowAdd defaultAirport={code} />}

      {/* ---- Ready now ---- */}
      <section className="opf-glass opf-sec" aria-label="Ready now here">
        <h2>Ready now at {code}</h2>
        {page.ready.length === 0 ? (
          <p className="opf-sub">Nobody has said anything is ready here in the last 24 hours.</p>
        ) : (
          page.ready.map((r) => <ReadyRow key={r.id} ready={r} now={now} onRemove />)
        )}
      </section>

      {/* ---- What the desk has written down about this airport ---- */}
      <TeamNotesPanel kind="airport" subjectKey={finderFrom} about={code} />

      {/* Forklifts and loading help at this airport. Hidden while it has nothing to show. */}
      <div data-slot="airport-loading">
        <AirportLoadingPanel airportCode={finderFrom} />
      </div>

      {/* ---- Who sits here ---- */}
      <section className="opf-glass opf-sec" aria-label="Who sits here">
        <div className="opf-sechead">
          <h2>Who sits here</h2>
          {(page.hiddenSitters > 0 || showHidden) && (
            <label className="opf-switch">
              <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} />
              Show hidden{page.hiddenSitters ? ` (${page.hiddenSitters} likely VIP)` : ''}
            </label>
          )}
        </div>
        {page.sitters.length === 0 ? (
          <p className="opf-sub">
            Flight tracking did not see any operator's plane sleep or sit here in the 30 days. Not seen does not mean nobody is here.
          </p>
        ) : (
          <div className="opf-sitters">
            {page.sitters.slice(0, more.sitters).map((s) => {
              const op = s.operator
              const contact = operatorContact(op, callLists.get(op.key) ?? null, calls.get(op.key) ?? null)
              const href = contact.phone ? telHref(contact.phone) : null
              const planes = s.sleeps.length + s.sits.length
              return (
                <div className="opf-sitter" key={op.key} data-operator={op.key}>
                  <div className="who">
                    <Link className="name" to={`/network?tab=finder&view=lookup&q=${encodeURIComponent(op.displayName)}`}>
                      {op.displayName}
                    </Link>
                    <span className={`opf-chip opf-chip--${STATUS_TONE[op.status]}`}>{statusTier(op.status) === 3 ? 'New lead' : op.status}</span>
                    {s.tracked && <span className="opf-chip opf-chip--gold">Their main base</span>}
                  </div>
                  <div className="bar" aria-hidden="true">
                    <i style={{ width: `${Math.max(6, (s.sleeps.length / maxPlanes) * 100)}%` }} className="sleep" />
                    <i style={{ width: `${(s.sits.length / maxPlanes) * 100}%` }} className="sit" />
                  </div>
                  <div className="what">
                    <b>
                      {s.sleeps.length ? `${s.sleeps.length} sleep${s.sleeps.length === 1 ? 's' : ''} here` : ''}
                      {s.sleeps.length && s.sits.length ? ' · ' : ''}
                      {s.sits.length ? `${s.sits.length} also sit${s.sits.length === 1 ? 's' : ''}` : ''}
                      {!planes && s.planeDays != null ? `${s.planeDays} plane-days in 30` : ''}
                      {!planes && s.planeDays == null ? 'Most of their tracked time' : ''}
                    </b>
                    <span className="opf-tail">
                      {' '}
                      {[...s.sleeps.map((a) => `${a.tail} ${a.model}`), ...s.sits.map((x) => `${x.aircraft.tail} ${x.aircraft.model} (${x.pct}%)`)].slice(0, 5).join(' · ')}
                      {planes > 5 ? ` · +${planes - 5}` : ''}
                    </span>
                  </div>
                  <div className="act">
                    <ActivityMeter level={op.activity} hours={op.hours30d} seen={op.tailsSeen30d} />
                  </div>
                  {href ? (
                    <a className="opf-call opf-call--sm" href={href} aria-label={`Call ${op.displayName} at ${contact.phone}`}>
                      {contact.phone}
                    </a>
                  ) : (
                    <span className="opf-sub">No phone on file</span>
                  )}
                </div>
              )
            })}
            {page.sitters.length > more.sitters && (
              <button type="button" className="opf-btn" style={{ justifySelf: 'start' }} onClick={() => setMore((m) => ({ ...m, sitters: m.sitters + SITTERS_PAGE }))}>
                Show {Math.min(SITTERS_PAGE, page.sitters.length - more.sitters)} more
              </button>
            )}
          </div>
        )}
        <p className="opf-sub">A name here is a lead until its insurance and certificate are approved.</p>
      </section>

      {/* ---- Tips ---- */}
      <section className="opf-glass opf-sec" aria-label="Tips about this airport">
        <h2>What the old hands know</h2>
        {page.tips.length === 0 ? (
          <p className="opf-sub">No tips about {code} yet. Add one in plain words.</p>
        ) : (
          <>
            {page.tips.slice(0, more.tips).map((t) => (
              <TipRow key={t.tip.id} view={t} now={now} showOperator showAirport={false} />
            ))}
            {page.tips.length > more.tips && (
              <button type="button" className="opf-btn" style={{ justifySelf: 'start' }} onClick={() => setMore((m) => ({ ...m, tips: m.tips + 20 }))}>
                Show {Math.min(20, page.tips.length - more.tips)} more
              </button>
            )}
          </>
        )}
      </section>

      {/* ---- Routes ---- */}
      <section className="opf-glass opf-sec" aria-label="Routes through this airport">
        <h2>Flown through here · last 30 days</h2>
        {page.routes.length === 0 ? (
          <p className="opf-sub">No repeated route through {code} in the tracking.</p>
        ) : (
          <div className="opf-routes">
            {page.routes.slice(0, more.routes).map((r) => (
              <div className="opf-route" key={`${r.route.operatorKey}:${r.route.a}:${r.route.b}`}>
                <span className="leg opf-mono">
                  {code} – <AirportLink code={r.other?.code ?? r.otherCode} />
                </span>
                <span className="days" title={`${r.route.daysFlown} of 30 days`}>
                  <i style={{ width: `${Math.min(100, (r.route.daysFlown / 30) * 100)}%` }} className={r.route.pattern === CONTRACT_RUN ? 'run' : ''} />
                </span>
                <span className="txt">
                  <b>{r.operator?.displayName ?? r.route.operatorKey}</b>
                  <span className="opf-mute">
                    {' '}
                    · {r.other ? `${r.other.name}${r.other.state ? `, ${r.other.state}` : ''} · ` : ''}
                    {r.route.daysFlown} of 30 days
                    {r.route.startHourEt >= 0 ? ` · usually from ${formatHourEt(r.route.startHourEt)}` : ''} · {r.route.tails.length}
                    {r.route.tails.length >= 8 ? '+' : ''} plane{r.route.tails.length === 1 ? '' : 's'}
                  </span>
                </span>
                {r.route.pattern === CONTRACT_RUN && <span className="opf-chip opf-chip--attn">Contract run</span>}
              </div>
            ))}
            {page.routes.length > more.routes && (
              <button type="button" className="opf-btn" style={{ justifySelf: 'start' }} onClick={() => setMore((m) => ({ ...m, routes: m.routes + 20 }))}>
                Show {Math.min(20, page.routes.length - more.routes)} more
              </button>
            )}
          </div>
        )}
      </section>

      <TrackingNote />
    </div>
  )
}
