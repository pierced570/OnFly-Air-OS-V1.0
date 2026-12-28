/**
 * The trip record — one trip, readable at a glance.
 *
 * Top: who and where, the few facts, the one next step, where it stands and
 * the money. Everything else is a short list of folded rows; opening a row
 * shows the same panel as before. Nothing is removed — it is one tap away.
 */

import { Link, useParams } from 'react-router-dom'
import { finderHref } from '@/domain/networkHub'
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { clearAwbFlag, tripNeedsAwb } from '@/lib/awbFlagFlow'
import {
  createInvoiceForTrip,
  getTrip,
  listTripsStable,
  safeTransitionTrip,
  subscribeTrips,
} from '@/lib/tripStore'
import { BookedTripActionsPanel } from '@/components/BookedTripActionsPanel'
import { LiveTrackingCardActions } from '@/components/LiveTrackingCardActions'
import { LoadingPlanCard } from '@/components/ground/LoadingPlanCard'
import { VanOptions } from '@/components/ground/VanOptions'
import { isLoadingPlanRequiredError, loadingEndAirports } from '@/domain/loadingPlan'
import { clientRuleChips } from '@/lib/clientStore'
import { canTransition } from '@/domain/stateMachine'
import { tripMoveNeedsSecondTap, tripMoveWords } from '@/domain/tripStateWords'
import { exclusiveDrawerForTrip } from '@/domain/dispatchCenter'
import { EtaSheetPanel } from '@/components/EtaSheetPanel'
import { RateAskPanel } from '@/components/RateAskPanel'
import { listRateAsksForTrip, rateAskVersion, subscribeRateAsks } from '@/lib/rateAskStore'
import { ParticipantsPanel } from '@/components/ParticipantsPanel'
import { ProofOfDeliveryCard } from '@/components/ProofOfDeliveryCard'
import { TripThreadPanel } from '@/components/TripThreadPanel'
import { PortalTripChat } from '@/components/PortalTripChat'
import { SubmittedQuotesHistory } from '@/components/SubmittedQuotesHistory'
import { TeamNotesPanel } from '@/components/notes/TeamNotes'
import { listSubmittedQuotes } from '@/domain/offerRecipients'
import { listProofsOfDelivery } from '@/domain/proofOfDelivery'
import { noteCountLabel } from '@/domain/teamNotes'
import {
  countWords,
  documentsLine,
  loadingLine,
  messagesLine,
  type TripStepKind,
} from '@/domain/tripGlance'
import {
  acknowledgeCheckpoint,
  listCheckpoints,
  scheduleCheckpointsForTrip,
  subscribeCheckpoints,
} from '@/lib/checkpointStore'
import { refreshPortalChat } from '@/lib/portalChatNotify'
import { countNotes, subscribeTeamNotes, teamNotesVersion } from '@/lib/teamNotesStore'
import { tripGlanceView } from '@/lib/tripGlanceView'
import { useGroundQuotesAllowed } from '@/lib/useBrokerAuthority'
import { FoldSection, useFolds } from '@/components/trip/FoldSection'
import {
  TripFacts,
  TripGlanceHeader,
  TripStandingAndMoney,
  TripStepRow,
} from '@/components/trip/TripGlance'
import { TripStepButtons, useTripSteps, type StepLink } from '@/components/trip/TripSteps'

const FRAME = 'rounded-lg border border-border bg-surface p-4'
const SOURCING = ['draft', 'routed', 'quoted_estimated', 'offers_out', 'quoted_hard']
const CHAT_POLL_MS = 8000

export default function TripPage() {
  const { id } = useParams()
  // A fresh record per trip: rows opened on one trip do not stay open on the next.
  return <TripRecord key={id ?? ''} id={id} />
}

function TripRecord({ id }: { id: string | undefined }) {
  useSyncExternalStore(subscribeTrips, listTripsStable, listTripsStable)
  useSyncExternalStore(subscribeRateAsks, rateAskVersion, rateAskVersion)
  useSyncExternalStore(subscribeTeamNotes, teamNotesVersion, teamNotesVersion)
  const allChecks = useSyncExternalStore(
    subscribeCheckpoints,
    listCheckpoints,
    listCheckpoints,
  )
  const groundOk = useGroundQuotesAllowed()
  const trip = id ? getTrip(id) : null
  const [invoiceBusy, setInvoiceBusy] = useState(false)
  // Loading plan: why a release was refused, and a nudge to open the plan card.
  const [loadBlock, setLoadBlock] = useState<string | null>(null)
  // Cancelling or losing a trip takes a second tap.
  const [confirmMove, setConfirmMove] = useState<string | null>(null)
  useEffect(() => {
    if (!confirmMove) return
    // The second tap has a few seconds; after that the button goes back.
    const id = setTimeout(() => setConfirmMove(null), 6000)
    return () => clearTimeout(id)
  }, [confirmMove])
  const [planOpen, setPlanOpen] = useState(0)
  const { isOpen, toggleFold, openFold } = useFolds()
  const tripChecks = useMemo(
    () =>
      allChecks.filter(
        (c) =>
          c.trip_id === id &&
          (c.status === 'scheduled' || c.status === 'fired'),
      ),
    [allChecks, id],
  )

  const ruleChips = useMemo(
    () => (trip?.client_id ? clientRuleChips(trip.client_id) : []),
    [trip?.client_id],
  )

  // The chat panel keeps itself fresh from the first time it is opened (it
  // stays loaded when folded again). Until then, look for new client messages
  // here so the Messages row can flag them.
  const [chatOpened, setChatOpened] = useState(false)
  if (isOpen('messages') && !chatOpened) setChatOpened(true)
  const tripId = trip?.id
  useEffect(() => {
    if (!tripId || chatOpened) return
    let stopped = false
    const tick = () => {
      if (!stopped) void refreshPortalChat({ tripId }).catch(() => {})
    }
    tick()
    const timer = window.setInterval(tick, CHAT_POLL_MS)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [tripId, chatOpened])

  const openStep = useCallback(
    (kind: TripStepKind) => {
      if (kind === 'send_paperwork') openFold('send')
      if (kind === 'plan_loading') {
        openFold('loading')
        setPlanOpen((n) => n + 1)
      }
    },
    [openFold],
  )
  const steps = useTripSteps(tripId, openStep)

  if (!trip) {
    return (
      <div className="p-8">
        <h1 className="text-xl text-cream">Trip not found</h1>
        <p className="mt-2 text-sm text-muted">
          Open a trip from Dispatch center, or create one with{' '}
          <Link className="text-gold" to="/dispatch?tool=quick">
            New job
          </Link>
          .
        </p>
        <Link to="/dispatch" className="mt-4 inline-block text-sm text-gold">
          ← Dispatch center
        </Link>
      </div>
    )
  }

  const q = trip.quick
  const view = tripGlanceView(trip, { groundQuotesAllowed: groundOk })
  // Active trips link straight to their stage on Dispatch (offers, quotes,
  // approved, tracking) — the trip record is never a dead end.
  const deskStage = exclusiveDrawerForTrip(trip)
  // First flown leg — fills in the operator finder from this trip.
  const finderLeg = trip.legs.find((l) => l.origin && l.dest) ?? null
  const nextStates = (
    ['in_progress', 'delivered', 'invoiced', 'closed', 'cancelled', 'lost'] as const
  ).filter((to) => canTransition(trip.state, to))
  // Heavy pieces need a loading plan at both ends before the job goes out.
  const loadGate = view.loading
  const showLoadingPlan =
    trip.state === 'booked' ||
    trip.state === 'in_progress' ||
    (loadGate.required && !['lost', 'cancelled', 'closed'].includes(trip.state))
  const groundEnds = loadingEndAirports({
    legs: q?.legs,
    roundtrip: q?.roundtrip,
    lane: trip.lane,
  })
  const showVans = view.ground && Boolean(groundEnds.pickup) && ['booked', 'in_progress'].includes(trip.state)
  const quoteHistory = listSubmittedQuotes(trip.offers, {
    // After book, only the winning operator stays on the waterfall.
    includeStoodDown: !['booked', 'in_progress', 'delivered', 'invoiced', 'closed'].includes(
      trip.state,
    ),
  })
  // Yes-or-no at a set rate: while the trip still needs an aircraft, and
  // whenever an ask is already out.
  const rateAsks = listRateAsksForTrip(trip.id).length
  const showRateAsk = rateAsks > 0 || SOURCING.includes(trip.state)

  // One line for each folded row.
  const messages = messagesLine({ chat: trip.portal_chat, thread: trip.thread })
  const documents = documentsLine({
    state: trip.state,
    documents: trip.documents.length,
    proofs: listProofsOfDelivery(trip).filter((p) => !p.legacy).length,
  })
  const loading = loadingLine(loadGate)
  const loadingFlag = ['booked', 'in_progress'].includes(trip.state) ? loading.flag : null
  const noteCount = countNotes('trip', trip.id)
  const invoiceSent = trip.events.some((e) => e.kind === 'invoice_emailed')
  const etaSent = trip.events.some((e) => e.kind === 'eta_sheet_sent')
  const lastEvent = trip.events[trip.events.length - 1]

  // Sourcing steps are worked on the trip's Dispatch card; link straight to the tool.
  const dispatchCard = deskStage
    ? `/dispatch?drawer=${deskStage}&focus=${encodeURIComponent(trip.id)}`
    : '/dispatch'
  const linkFor = (kind: TripStepKind): StepLink | null => {
    switch (kind) {
      case 'find_operator':
      case 'approve':
        return { to: dispatchCard }
      case 'send_offers':
        return { to: `${dispatchCard}&add=1` }
      case 'add_quote':
      case 'price_quotes':
        return { to: `${dispatchCard}&compare=1` }
      default:
        return null
    }
  }

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-4xl flex-col gap-4 p-4 sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
        <Link to="/dispatch" className="tap text-gold hover:text-gold-lt">
          ← Dispatch center
        </Link>
        <span className="text-muted">
          Trip record · T-<span className="avionic">{trip.ref}</span>
        </span>
      </div>

      <section className="flex min-w-0 flex-col gap-4 rounded-xl border border-border/70 bg-surface-2 p-4" data-testid="trip-glance">
        <TripGlanceHeader
          view={view}
          chips={ruleChips.map((c) => (
            <span
              key={c}
              className="rounded border border-gold/30 px-2 py-0.5 text-[11px] text-gold"
            >
              {c}
            </span>
          ))}
        />
        <TripFacts view={view} />
        <TripStepRow>
          <TripStepButtons
            primary={view.next.primary}
            secondary={view.next.secondary}
            busy={steps.busy}
            onRun={steps.run}
            linkFor={linkFor}
          />
        </TripStepRow>
        {steps.error ? (
          <p className="text-sm text-late" role="alert" data-testid="trip-step-error">
            {steps.error}
          </p>
        ) : null}
        <TripStandingAndMoney view={view} />
      </section>

      {tripNeedsAwb(trip) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gold/40 bg-gold/10 px-4 py-3">
          <div>
            <div className="text-sm font-medium text-gold">AWB needed</div>
            <p className="mt-0.5 text-xs text-cream/90">
              International cargo — create a House Air Waybill for this trip.
            </p>
          </div>
          <button
            type="button"
            className="min-h-10 rounded-md bg-gold px-3 py-2 text-xs font-medium text-ink"
            onClick={() => clearAwbFlag(trip.id)}
          >
            Mark AWB created
          </button>
        </div>
      )}

      {loadBlock && !loadGate.ok ? (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-late/50 bg-late/10 px-4 py-3"
          role="alert"
          data-testid="loading-block"
        >
          <p className="min-w-0 flex-1 text-sm text-cream">{loadBlock}</p>
          <button
            type="button"
            className="min-h-11 rounded-md bg-gold px-3 py-2 text-sm font-semibold text-ink"
            onClick={() => {
              openFold('loading')
              setPlanOpen((n) => n + 1)
            }}
            data-testid="loading-block-open"
          >
            Open the loading plan
          </button>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-col gap-2" data-testid="trip-folds">
        <FoldSection
          name="messages"
          title="Messages"
          summary={messages.summary}
          flag={messages.flag}
          open={isOpen('messages')}
          onToggle={() => toggleFold('messages')}
        >
          <PortalTripChat tripId={trip.id} variant="desk" />
          <TripThreadPanel trip={trip} />
        </FoldSection>

        {trip.state === 'booked' ? (
          <FoldSection
            name="send"
            title="Send invoice and ETA sheet"
            summary={
              view.sendsHeldReason
                ? 'On hold for this ground job'
                : `Invoice ${invoiceSent ? 'sent' : 'not sent'} · ETA sheet ${etaSent ? 'sent' : 'not sent'}`
            }
            open={isOpen('send')}
            onToggle={() => toggleFold('send')}
          >
            <section className={FRAME}>
              <BookedTripActionsPanel tripId={trip.id} parts="send" frame="plain" />
            </section>
          </FoldSection>
        ) : null}

        {trip.state === 'in_progress' ? (
          <FoldSection
            name="tracking"
            title="Live tracking tools"
            summary="Tracking page, client update, who to call"
            open={isOpen('tracking')}
            onToggle={() => toggleFold('tracking')}
          >
            <section className={FRAME}>
              <LiveTrackingCardActions tripId={trip.id} frame="plain" />
            </section>
          </FoldSection>
        ) : null}

        {showLoadingPlan ? (
          <FoldSection
            name="loading"
            title="Loading plan"
            summary={loading.summary}
            flag={loadingFlag}
            open={isOpen('loading')}
            onToggle={() => toggleFold('loading')}
          >
            <LoadingPlanCard trip={trip} openRequest={planOpen} />
          </FoldSection>
        ) : null}

        <FoldSection
          name="documents"
          title="Documents and proof of delivery"
          summary={documents.summary}
          flag={documents.flag}
          open={isOpen('documents')}
          onToggle={() => toggleFold('documents')}
        >
          <section className={FRAME}>
            <h2 className="text-xs uppercase tracking-wider text-muted">Documents</h2>
            <ul className="mt-3 space-y-2 text-sm">
              {trip.documents.map((d) => (
                <li key={d.id} className="flex justify-between gap-2">
                  <span className="text-cream">{d.title}</span>
                  <span className="avionic text-xs text-muted">{d.kind}</span>
                </li>
              ))}
              {trip.documents.length === 0 && (
                <li className="text-muted">No documents yet.</li>
              )}
            </ul>
            <Link
              to={`/trips/${trip.id}/manifest`}
              className="mt-3 inline-flex min-h-11 items-center rounded-md border border-border px-3 py-2 text-xs text-cream hover:border-gold/40"
            >
              Open load manifest
            </Link>
            {trip.state === 'delivered' && !trip.invoice && (
              <button
                type="button"
                disabled={invoiceBusy}
                className="mt-3 min-h-11 rounded-md bg-gold px-3 py-2 text-xs font-medium text-ink"
                onClick={() => {
                  setInvoiceBusy(true)
                  void createInvoiceForTrip(trip.id, { skipEmail: true }).finally(() =>
                    setInvoiceBusy(false),
                  )
                }}
              >
                {invoiceBusy ? 'Creating…' : 'Create invoice'}
              </button>
            )}
            {trip.invoice && (
              <p className="mt-3 text-xs text-onplan">
                Invoice {trip.invoice.qb_invoice_id} · {trip.invoice.status} · $
                {trip.invoice.total.toLocaleString()}
              </p>
            )}
          </section>
          <ProofOfDeliveryCard trip={trip} />
        </FoldSection>

        <FoldSection
          name="times"
          title="Times and ETA sheet"
          summary={[
            view.when.due,
            countWords(trip.legs.length, 'job step', 'job steps', 'No job steps yet'),
            tripChecks.length ? countWords(tripChecks.length, 'check-in', 'check-ins', '') : null,
          ]
            .filter(Boolean)
            .join(' · ')}
          open={isOpen('times')}
          onToggle={() => toggleFold('times')}
        >
          <EtaSheetPanel trip={trip} />

          <section className={FRAME}>
            <h2 className="text-xs uppercase tracking-wider text-muted">Job steps</h2>
            {trip.legs.length === 0 ? (
              <p className="mt-3 text-sm text-muted">
                No job steps yet. They appear once an operator has the trip.
              </p>
            ) : (
              <ul className="mt-3 space-y-2">
                {trip.legs.map((leg) => (
                  <li
                    key={leg.id}
                    className="flex flex-wrap items-center justify-between gap-2 border-b border-border/40 pb-2 text-sm last:border-0"
                  >
                    <div>
                      <span className="text-muted">#{leg.seq}</span>{' '}
                      <span className="text-cream">{leg.label}</span>
                      <span className="ml-2 avionic text-xs text-muted">{leg.status}</span>
                      {leg.origin && leg.dest && (
                        <span className="ml-2 avionic text-xs text-muted">
                          {leg.origin}→{leg.dest}
                        </span>
                      )}
                    </div>
                    <Link
                      to={`/t/${leg.one_tap_token}`}
                      className="text-xs text-gold hover:text-gold-lt"
                      target="_blank"
                    >
                      One-tap →
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-lg border border-gold/30 bg-gold/5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs uppercase tracking-wider text-gold">
                Check-in timers
              </h2>
              {(trip.state === 'booked' || trip.state === 'in_progress') &&
                tripChecks.length === 0 && (
                  <button
                    type="button"
                    className="text-xs text-gold underline"
                    onClick={() => scheduleCheckpointsForTrip(trip.id)}
                  >
                    Schedule check-ins
                  </button>
                )}
            </div>
            <p className="mt-1 text-[11px] text-muted">
              Set when the trip starts: check on the aircraft 60 and 30 minutes before and at
              arrival, and on the truck 30 and 5 minutes before. A missed check-in shows on
              Dispatch. Nothing is texted on its own.
            </p>
            {tripChecks.length === 0 ? (
              <p className="mt-3 text-sm text-muted">No check-ins set yet.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {tripChecks.map((c) => (
                  <li
                    key={c.id}
                    className="flex flex-wrap items-start justify-between gap-2 border-b border-border/40 pb-2 text-sm last:border-0"
                  >
                    <div>
                      <span
                        className={
                          c.status === 'fired' ? 'text-late' : 'text-cream'
                        }
                      >
                        {c.title}
                      </span>
                      <div className="avionic text-[11px] text-muted">
                        {c.fire_at.slice(11, 16)}Z · {c.party} · {c.status}
                      </div>
                    </div>
                    <div className="flex gap-2">
                      {c.one_tap_token && (
                        <Link
                          to={`/t/${c.one_tap_token}`}
                          className="text-xs text-gold"
                        >
                          One-tap
                        </Link>
                      )}
                      {c.status === 'scheduled' && (
                        <button
                          type="button"
                          className="text-xs text-muted"
                          onClick={() => acknowledgeCheckpoint(c.id)}
                        >
                          Skip
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </FoldSection>

        {showRateAsk ? (
          <FoldSection
            name="rate"
            title="Ask operators for a rate"
            summary={rateAsks > 0 ? `${rateAsks} sent` : 'Yes or no at your rate'}
            open={isOpen('rate')}
            onToggle={() => toggleFold('rate')}
          >
            <section className="rounded-lg border border-border bg-surface px-2 pb-2 pt-1">
              <RateAskPanel tripId={trip.id} />
            </section>
          </FoldSection>
        ) : null}

        <FoldSection
          name="people"
          title="People on this trip"
          summary={countWords(trip.participants.length, 'person', 'people', 'Nobody added yet')}
          open={isOpen('people')}
          onToggle={() => toggleFold('people')}
        >
          <ParticipantsPanel trip={trip} />
        </FoldSection>

        <FoldSection
          name="notes"
          title="Team notes"
          summary={noteCountLabel(noteCount) || 'None yet · staff only'}
          open={isOpen('notes')}
          onToggle={() => toggleFold('notes')}
        >
          {/* Notes between dispatchers. Staff only — never shown to the client or the operator. */}
          <section className={FRAME}>
            <TeamNotesPanel kind="trip" subjectKey={trip.id} about="this trip" title="Team notes · staff only" frame="plain" />
          </section>
        </FoldSection>

        {showVans ? (
          <FoldSection
            name="vans"
            title="Vans for this job"
            summary={`From ${groundEnds.pickup}${groundEnds.drop ? ` to ${groundEnds.drop}` : ''}`}
            open={isOpen('vans')}
            onToggle={() => toggleFold('vans')}
          >
            <VanOptions pickupCode={groundEnds.pickup!} dropoffCode={groundEnds.drop} always />
          </FoldSection>
        ) : null}

        {quoteHistory.length > 0 ? (
          <FoldSection
            name="quotes"
            title="Operator quotes"
            summary={countWords(quoteHistory.length, 'quote', 'quotes', '')}
            open={isOpen('quotes')}
            onToggle={() => toggleFold('quotes')}
          >
            <section className={FRAME}>
              <SubmittedQuotesHistory rows={quoteHistory} />
            </section>
          </FoldSection>
        ) : null}

        {nextStates.length > 0 ? (
          <FoldSection
            name="moves"
            title="Change where this trip stands"
            summary={nextStates.map((to) => tripMoveWords(to)).join(' · ')}
            open={isOpen('moves')}
            onToggle={() => toggleFold('moves')}
          >
            <section className={FRAME}>
              <p className="text-xs text-muted">
                Move the trip by hand. Cancelling or marking it lost takes a second tap.
              </p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {nextStates.map((to) => (
                  <button
                    key={to}
                    type="button"
                    data-testid={'trip-move-' + to}
                    className={
                      confirmMove === to
                        ? 'min-h-11 rounded border border-late px-3 py-2 text-sm text-late'
                        : to === 'cancelled' || to === 'lost'
                          ? 'min-h-11 rounded border border-border px-3 py-2 text-sm text-muted hover:text-cream'
                          : 'min-h-11 rounded border border-gold/50 bg-gold/10 px-3 py-2 text-sm text-gold hover:bg-gold/20'
                    }
                    onClick={() => {
                      if (tripMoveNeedsSecondTap(to) && confirmMove !== to) {
                        setConfirmMove(to)
                        return
                      }
                      setConfirmMove(null)
                      try {
                        safeTransitionTrip(trip.id, to, 'dispatcher')
                        setLoadBlock(null)
                      } catch (e) {
                        // Illegal moves stay silent; a missing loading plan is explained.
                        if (isLoadingPlanRequiredError(e)) setLoadBlock(e.message)
                      }
                    }}
                  >
                    {confirmMove === to ? 'Tap again to confirm' : tripMoveWords(to)}
                  </button>
                ))}
              </div>
            </section>
          </FoldSection>
        ) : null}

        <FoldSection
          name="history"
          title="History"
          summary={
            lastEvent
              ? `${countWords(trip.events.length, 'event', 'events', '')} · last ${lastEvent.kind.replace(/_/g, ' ')}`
              : 'Nothing logged yet'
          }
          open={isOpen('history')}
          onToggle={() => toggleFold('history')}
        >
          <section className={FRAME}>
            <h2 className="text-xs uppercase tracking-wider text-muted">Event log</h2>
            <ul className="mt-3 space-y-2">
              {trip.events.map((e, i) => (
                <li
                  key={i}
                  className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border/50 pb-2 text-sm last:border-0"
                >
                  <span className="avionic text-xs text-muted">
                    {new Date(e.at).toISOString().replace('.000Z', 'Z')}
                  </span>
                  <span className="text-gold">{e.kind}</span>
                  <span className="text-muted">{e.actor}</span>
                </li>
              ))}
            </ul>
          </section>
        </FoldSection>
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {deskStage ? (
          <Link
            to={`/dispatch?drawer=${deskStage}&focus=${trip.id}`}
            className="tap text-gold hover:text-gold-lt"
          >
            Work this trip on Dispatch →
          </Link>
        ) : null}
        {finderLeg ? (
          <Link
            to={finderHref({
              from: finderLeg.origin,
              to: finderLeg.dest,
              people: trip.passengers?.length || undefined,
            })}
            className="tap text-gold hover:text-gold-lt"
          >
            Who to call for {finderLeg.origin} →
          </Link>
        ) : null}
        <Link to="/dispatch?tool=quick" className="tap text-muted hover:text-cream">
          New job
        </Link>
      </div>
    </div>
  )
}
