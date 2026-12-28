/**
 * The one next step for a trip, as buttons.
 *
 * Steps that change where the trip stands go through the trip store's
 * `safeTransitionTrip`, the same call the older buttons make. Steps that open
 * a tool (send the paperwork, plan the loading, price the quotes) are handed
 * back to the screen, which opens the right panel.
 */

import { useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import { isLoadingPlanRequiredError } from '@/domain/loadingPlan'
import type { TripStep, TripStepKind } from '@/domain/tripGlance'
import { portalTrackingUrlForTrip } from '@/lib/etaSheetSender'
import {
  createInvoiceForTrip,
  flushPersistTrip,
  getTrip,
  safeTransitionTrip,
} from '@/lib/tripStore'
import { STEP_QUIET, stepPrimaryClass } from './TripGlance'

/** Steps this file carries out itself; every other step is opened by the screen. */
const RUN_HERE: ReadonlySet<TripStepKind> = new Set<TripStepKind>([
  'start_tracking',
  'open_tracking',
  'mark_delivered',
  'create_invoice',
  'mark_invoiced',
  'close',
])

export function useTripSteps(
  tripId: string | null | undefined,
  /** Open the tool for a step that is not a state change. */
  onOpen: (kind: TripStepKind) => void,
) {
  const [busy, setBusy] = useState<TripStepKind | null>(null)
  const [error, setError] = useState<string | null>(null)

  const run = useCallback(
    (kind: TripStepKind) => {
      if (!tripId) return
      if (!RUN_HERE.has(kind)) {
        setError(null)
        onOpen(kind)
        return
      }
      const trip = getTrip(tripId)
      if (!trip || busy) return
      setError(null)

      if (kind === 'open_tracking') {
        // The client's tracking page, in a new tab. The link is made on the
        // tap, not while the card is drawn, so no link is minted unasked.
        window.open(portalTrackingUrlForTrip(trip.id), '_blank', 'noopener,noreferrer')
        return
      }

      if (kind === 'create_invoice') {
        setBusy(kind)
        // Drafts the invoice only. Nothing is emailed from here.
        void createInvoiceForTrip(trip.id, { skipEmail: true })
          .catch((e) => setError(e instanceof Error ? e.message : String(e)))
          .finally(() => setBusy(null))
        return
      }

      if (kind === 'mark_delivered') {
        const ok = window.confirm(
          `Log this trip as complete?\n\n${trip.lane}\n\nMoves it out of Live tracking and drafts the invoice.`,
        )
        if (!ok) return
      }

      try {
        if (kind === 'start_tracking') {
          safeTransitionTrip(trip.id, 'in_progress', 'dispatcher', {
            reason: 'desk_start_live_tracking',
          })
          // Flush ETA nodes so the tracking page can load straight away.
          void flushPersistTrip(trip.id)
        } else if (kind === 'mark_delivered') {
          safeTransitionTrip(trip.id, 'delivered', 'dispatcher', { via: 'desk_log_complete' })
        } else if (kind === 'mark_invoiced') {
          safeTransitionTrip(trip.id, 'invoiced', 'dispatcher')
        } else {
          safeTransitionTrip(trip.id, 'closed', 'dispatcher')
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
        // The trip store refused: a heavy piece still has no loading plan.
        if (isLoadingPlanRequiredError(e)) onOpen('plan_loading')
      }
    },
    [tripId, busy, onOpen],
  )

  return { run, busy, error, clearError: () => setError(null) }
}

/** A step that goes to another screen instead of acting here. */
export type StepLink = { to: string }

function StepButton({
  step,
  rank,
  paired,
  busy,
  disabled,
  label,
  link,
  onRun,
}: {
  step: TripStep
  rank: 'primary' | 'secondary'
  /** The primary button has a quiet action beside it. */
  paired?: boolean
  busy: boolean
  disabled?: boolean
  label?: string
  link?: StepLink | null
  onRun: (kind: TripStepKind) => void
}) {
  const className = rank === 'primary' ? stepPrimaryClass(Boolean(paired)) : STEP_QUIET
  const testId = `trip-step-${rank}`
  const text = label ?? step.label
  if (link) {
    return (
      <Link to={link.to} className={className} data-testid={testId} data-step={step.kind}>
        {text} →
      </Link>
    )
  }
  return (
    <button
      type="button"
      className={className}
      disabled={busy || disabled}
      data-testid={testId}
      data-step={step.kind}
      onClick={() => onRun(step.kind)}
    >
      {busy ? 'Working…' : text}
    </button>
  )
}

/** The primary button and, at most, one quiet action beside it. */
export function TripStepButtons({
  primary,
  secondary,
  busy,
  onRun,
  linkFor,
  labelFor,
}: {
  primary: TripStep | null
  secondary: TripStep | null
  busy: TripStepKind | null
  onRun: (kind: TripStepKind) => void
  /** A step that goes somewhere else instead of acting here. */
  linkFor?: (kind: TripStepKind) => StepLink | null
  /** Different words for a step, e.g. "Close compare" while the tool is open. */
  labelFor?: (step: TripStep) => string | undefined
}) {
  if (!primary) {
    return <span className="text-sm text-muted">Nothing left to do on this trip.</span>
  }
  return (
    <>
      <StepButton
        step={primary}
        rank="primary"
        paired={secondary != null}
        busy={busy === primary.kind}
        disabled={busy != null}
        label={labelFor?.(primary)}
        link={linkFor?.(primary.kind)}
        onRun={onRun}
      />
      {secondary ? (
        <StepButton
          step={secondary}
          rank="secondary"
          busy={busy === secondary.kind}
          disabled={busy != null}
          label={labelFor?.(secondary)}
          link={linkFor?.(secondary.kind)}
          onRun={onRun}
        />
      ) : null}
    </>
  )
}
