/**
 * A trip's card on the Dispatch center.
 *
 * Folded by default to who and where, the few facts and the one next step.
 * "More" opens the rest in place: where it stands, the money, and one row per
 * tool — each row opens the same panel the card used to show all at once.
 */

import { useCallback, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { BookedTripActionsPanel } from '@/components/BookedTripActionsPanel'
import { LiveTrackingCardActions } from '@/components/LiveTrackingCardActions'
import { NewWorkActions } from '@/components/NewWorkActions'
import { SubmittedQuotesHistory } from '@/components/SubmittedQuotesHistory'
import { LoadingPlanCard } from '@/components/ground/LoadingPlanCard'
import { finderHref } from '@/domain/networkHub'
import type { SubmittedQuoteRow } from '@/domain/offerRecipients'
import { countWords, loadingLine, type TripStepKind } from '@/domain/tripGlance'
import type { TripGlanceView } from '@/lib/tripGlanceView'
import type { TripStoreRow } from '@/lib/tripStore'
import { FoldSection, useFolds } from './FoldSection'
import {
  MoreToggle,
  TripFacts,
  TripGlanceHeader,
  TripStandingAndMoney,
  TripStepRow,
} from './TripGlance'
import { TripStepButtons, useTripSteps } from './TripSteps'

/** Header and facts row for one trip on a Dispatch card. */
export function TripCardTop({
  view,
  title,
  chips,
  recordHref,
  deletable,
  onDelete,
}: {
  view: TripGlanceView
  /** Spoken name of the card, for the Delete button. */
  title: string
  chips?: ReactNode
  /** Trip record (`/trips/:id`) — every tool for the trip, on one page. */
  recordHref?: string
  deletable?: boolean
  onDelete?: () => void
}) {
  return (
    <>
      <TripGlanceHeader
        view={view}
        size="card"
        chips={chips}
        aside={
          <>
            {recordHref ? (
              <Link
                to={recordHref}
                className="tap text-xs text-muted hover:text-gold"
                title="Open the full trip record"
              >
                Trip record →
              </Link>
            ) : null}
            {deletable && onDelete ? (
              <button
                type="button"
                aria-label={`Delete ${title}`}
                title="Delete"
                onClick={onDelete}
                className="tap text-xs! text-muted hover:text-late"
              >
                Delete
              </button>
            ) : null}
          </>
        }
      />
      <TripFacts view={view} />
    </>
  )
}

/** Everything under "More". Built the first time it opens, then kept. */
export function MorePanel({ open, children }: { open: boolean; children: ReactNode }) {
  const [built, setBuilt] = useState(open)
  if (open && !built) setBuilt(true)
  if (!built && !open) return null
  return (
    <div hidden={!open} className="min-w-0 space-y-2 border-t border-border/50 pt-3" data-testid="trip-more-panel">
      {children}
    </div>
  )
}

export type StageTripCardStage = 'requests' | 'approved' | 'tracking'

/**
 * Trip requests, Approved and Live tracking cards. (Trip offers and quotes
 * keep their own list — they share the same top and "More".)
 */
export function StageTripCard({
  trip,
  view,
  stage,
  title,
  chips,
  deletable,
  onDelete,
  quoteHistory,
}: {
  trip: TripStoreRow
  view: TripGlanceView
  stage: StageTripCardStage
  title: string
  chips?: ReactNode
  deletable?: boolean
  onDelete?: () => void
  /** Winning operator quote(s) on Approved / Live tracking. */
  quoteHistory?: SubmittedQuoteRow[]
}) {
  const [more, setMore] = useState(false)
  // Bumped to open the loading plan on the end that still needs one.
  const [planOpen, setPlanOpen] = useState(0)
  const { isOpen, toggleFold, openFold } = useFolds([], trip.id)

  const openStep = useCallback(
    (kind: TripStepKind) => {
      if (kind === 'send_paperwork') {
        setMore(true)
        openFold('send')
      }
      if (kind === 'plan_loading') {
        setMore(true)
        openFold('loading')
        setPlanOpen((n) => n + 1)
      }
    },
    [openFold],
  )
  const steps = useTripSteps(trip.id, openStep)

  const loading = loadingLine(view.loading)
  const invoiceSent = trip.events.some((e) => e.kind === 'invoice_emailed')
  const etaSent = trip.events.some((e) => e.kind === 'eta_sheet_sent')
  const finderLeg = trip.legs.find((l) => l.origin && l.dest) ?? null
  const flagged = stage === 'approved' && Boolean(loading.flag)
  const moreToggle = (
    <MoreToggle open={more} onToggle={() => setMore((v) => !v)} flagged={flagged} />
  )

  return (
    <div className="min-w-0 space-y-3">
      <TripCardTop
        view={view}
        title={title}
        chips={chips}
        recordHref={`/trips/${trip.id}`}
        deletable={deletable}
        onDelete={onDelete}
      />

      {stage === 'requests' ? (
        // New work has its own two buttons: Request quotes, or Award now.
        <div data-testid="trip-next">
          <NewWorkActions tripId={trip.id} showFinder={false} flush trailing={moreToggle} />
        </div>
      ) : (
        <TripStepRow more={moreToggle}>
          <TripStepButtons
            primary={view.next.primary}
            secondary={view.next.secondary}
            busy={steps.busy}
            onRun={steps.run}
          />
        </TripStepRow>
      )}
      {steps.error ? (
        <p className="text-sm text-late" role="alert" data-testid="trip-step-error">
          {steps.error}
        </p>
      ) : null}

      <MorePanel open={more}>
        <TripStandingAndMoney view={view} />

        {stage === 'requests' ? (
          <Link
            to={finderHref({
              from: view.route.from || finderLeg?.origin || undefined,
              to: view.route.to || finderLeg?.dest || undefined,
            })}
            className="tap text-sm font-medium text-gold hover:text-gold-lt"
          >
            Who to call →
          </Link>
        ) : null}

        {stage === 'approved' ? (
          <>
            <FoldSection
              name="send"
              scope={trip.id}
              tone="card"
              title="Send invoice and ETA sheet"
              summary={
                view.sendsHeldReason
                  ? 'On hold for this ground job'
                  : `Invoice ${invoiceSent ? 'sent' : 'not sent'} · ETA sheet ${etaSent ? 'sent' : 'not sent'}`
              }
              open={isOpen('send')}
              onToggle={() => toggleFold('send')}
            >
              <BookedTripActionsPanel tripId={trip.id} parts="send" frame="plain" />
            </FoldSection>
            <FoldSection
              name="loading"
              scope={trip.id}
              tone="card"
              title="Loading plan"
              summary={loading.summary}
              flag={loading.flag}
              open={isOpen('loading')}
              onToggle={() => toggleFold('loading')}
            >
              <LoadingPlanCard trip={trip} openRequest={planOpen} />
            </FoldSection>
          </>
        ) : null}

        {stage === 'tracking' ? <LiveTrackingCardActions tripId={trip.id} frame="plain" /> : null}

        {quoteHistory && quoteHistory.length > 0 ? (
          <FoldSection
            name="quotes"
            scope={trip.id}
            tone="card"
            title={quoteHistory.length === 1 ? 'Operator quote' : 'Operator quotes'}
            summary={
              quoteHistory.length === 1
                ? quoteHistory[0]!.operator_name
                : countWords(quoteHistory.length, 'quote', 'quotes', '')
            }
            open={isOpen('quotes')}
            onToggle={() => toggleFold('quotes')}
          >
            <SubmittedQuotesHistory rows={quoteHistory} />
          </FoldSection>
        ) : null}
      </MorePanel>
    </div>
  )
}
