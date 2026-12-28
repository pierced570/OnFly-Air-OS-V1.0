/**
 * One trip at a glance — the pieces the Dispatch cards and the trip record
 * both put at the top: who and where, the few facts, the one next step,
 * where it stands, and the money.
 *
 * Staff only. The money block and the operator's name never go on a client
 * screen.
 */

import type { ReactNode } from 'react'
import { moneyWords } from '@/domain/tripGlance'
import type { TripGlanceView } from '@/lib/tripGlanceView'

// ---------------------------------------------------------------------------
// Header — client, route, code, state
// ---------------------------------------------------------------------------

export function TripGlanceHeader({
  view,
  size = 'page',
  chips,
  aside,
}: {
  view: TripGlanceView
  /** The trip record gets the larger route; a Dispatch card the smaller one. */
  size?: 'page' | 'card'
  /** Extra flags for the header line (forklift, courier, AWB, client rules). */
  chips?: ReactNode
  /** Right-hand corner: links such as "Trip record" and "Delete". */
  aside?: ReactNode
}) {
  const { route } = view
  const Title = size === 'page' ? 'h1' : 'div'
  return (
    <div className="min-w-0">
      {/* Who, the trip code and the state. The corner links only narrow this line. */}
      <div className="flex items-start justify-between gap-x-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span
            className={[
              'min-w-0 truncate font-semibold text-cream',
              size === 'page' ? 'text-base' : 'text-sm',
            ].join(' ')}
            data-testid="trip-client"
          >
            {view.clientName}
          </span>
          <span className="avionic shrink-0 rounded bg-gold px-1.5 py-0.5 text-[11px] font-bold tracking-wide text-ink">
            {view.code}
          </span>
          <span
            className="shrink-0 rounded-full border border-gold/45 bg-gold/10 px-2 py-0.5 text-[11px] font-medium text-gold"
            data-testid="trip-state"
          >
            {view.stateWords}
          </span>
        </div>
        {aside ? <div className="-my-1.5 flex shrink-0 items-center">{aside}</div> : null}
      </div>
      {/* Where from and to, big; the PO and any flags trail it. */}
      <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <Title
          className={[
            'avionic flex items-baseline gap-x-2 whitespace-nowrap font-semibold leading-tight text-cream',
            size === 'page' ? 'text-3xl' : 'text-2xl',
          ].join(' ')}
          data-testid="trip-route"
        >
          {route.from && route.to ? (
            <>
              <span>{route.from}</span>
              <span aria-hidden className="text-gold">
                →
              </span>
              <span className="sr-only">to</span>
              <span>{route.to}</span>
            </>
          ) : (
            <span className="whitespace-normal text-xl">{route.raw || 'Route not set'}</span>
          )}
        </Title>
        {route.note || view.po || chips ? (
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {route.note ? <span className="text-xs text-muted">{route.note}</span> : null}
            {view.po ? <span className="avionic shrink-0 text-[11px] text-muted">PO {view.po}</span> : null}
            {chips}
          </div>
        ) : null}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Facts row — when, what is moving, aircraft, operator
// ---------------------------------------------------------------------------

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-medium uppercase tracking-wider text-muted">{label}</dt>
      <dd className="mt-0.5 min-w-0 break-words text-sm leading-snug text-cream">{children}</dd>
    </div>
  )
}

export function TripFacts({ view }: { view: TripGlanceView }) {
  const { carrier } = view
  return (
    <dl
      className={[
        'grid grid-cols-2 gap-x-4 gap-y-2.5',
        view.ground ? 'sm:grid-cols-3' : 'sm:grid-cols-4',
      ].join(' ')}
      data-testid="trip-facts"
    >
      <Fact label="When">
        {view.when.ready}
        {view.when.due ? <span className="block text-xs text-muted">{view.when.due}</span> : null}
      </Fact>
      <Fact label="Moving">{view.moving}</Fact>
      {view.ground ? null : (
        <Fact label="Aircraft">
          {carrier.aircraftType || carrier.tail ? (
            <>
              {carrier.aircraftType}
              {carrier.tail ? (
                <span className={carrier.aircraftType ? 'avionic block text-xs text-muted' : 'avionic'}>
                  {carrier.tail}
                </span>
              ) : null}
            </>
          ) : (
            <span className="text-muted">Not picked yet</span>
          )}
        </Fact>
      )}
      <Fact label={view.vendorLabel}>
        {carrier.operator ? (
          <>
            <span className="text-gold">{carrier.operator}</span>
            {view.operatorCall ? (
              <a
                href={view.operatorCall.href}
                className="avionic mt-0.5 block text-xs text-cream underline decoration-gold/50 underline-offset-2 hover:text-gold"
                data-testid="trip-operator-call"
                aria-label={`Call ${carrier.operator} at ${view.operatorCall.display}`}
              >
                Call {view.operatorCall.display}
              </a>
            ) : (
              <span className="block text-xs text-muted">No phone on file</span>
            )}
          </>
        ) : (
          <span className="text-muted">{view.asked ?? 'Not picked yet'}</span>
        )}
      </Fact>
    </dl>
  )
}

// ---------------------------------------------------------------------------
// The one next step
// ---------------------------------------------------------------------------

// On a phone the buttons share the width instead of trailing off the edge:
// the quiet action and "More" sit side by side under the primary button.
// The type sizes carry "!" so a button and a link in the same row match (the
// app's base button rule would otherwise make the button inherit its size).
const STEP_BASE =
  'inline-flex min-h-11 items-center justify-center rounded-lg py-1 text-center text-sm! leading-tight! disabled:opacity-50 max-sm:min-w-0 max-sm:flex-1'
export const STEP_PRIMARY = `${STEP_BASE} bg-gold px-4 font-semibold! text-ink hover:bg-gold-lt`
export const STEP_QUIET = `${STEP_BASE} border border-border px-3.5 font-medium! text-cream hover:border-gold/50 hover:text-gold max-sm:basis-[40%]`

/** The primary button's classes. With a quiet action beside it, it takes its own line on a phone. */
export function stepPrimaryClass(hasSecondary: boolean): string {
  return hasSecondary ? `${STEP_PRIMARY} max-sm:basis-full` : STEP_PRIMARY
}

/** The row that holds the primary button, the one quiet action and "More". */
export function TripStepRow({ children, more }: { children: ReactNode; more?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="trip-next">
      {children}
      {more ? <div className="ml-auto shrink-0">{more}</div> : null}
    </div>
  )
}

export function MoreToggle({
  open,
  onToggle,
  flagged,
  label = 'More',
}: {
  open: boolean
  onToggle: () => void
  /** A folded section below needs attention. */
  flagged?: boolean
  label?: string
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      data-testid="trip-more"
      className={[
        'inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 text-sm! font-medium!',
        open
          ? 'border-gold/50 bg-gold/10 text-gold'
          : 'border-border text-muted hover:border-gold/40 hover:text-cream',
      ].join(' ')}
    >
      {flagged && !open ? (
        <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-gold" data-testid="trip-more-flag" />
      ) : null}
      {open ? 'Less' : label}
      <span aria-hidden className="text-xs">
        {open ? '▴' : '▾'}
      </span>
    </button>
  )
}

// ---------------------------------------------------------------------------
// Where it stands — a thin line of dots, the current step named
// ---------------------------------------------------------------------------

export function TripStandingStrip({ view }: { view: TripGlanceView }) {
  const { standing } = view
  if (standing.off) {
    return (
      <div className="flex items-center gap-2 text-xs" data-testid="trip-standing">
        <span className="text-muted">Where it stands</span>
        <span className="rounded-full border border-late/50 bg-late/10 px-2 py-0.5 font-medium text-late">
          {standing.label} · off the line
        </span>
      </div>
    )
  }
  const last = standing.steps.length - 1
  return (
    <div className="flex min-w-0 items-center gap-3" data-testid="trip-standing">
      <span className="hidden shrink-0 text-xs text-muted sm:inline">Where it stands</span>
      <ol
        className="flex min-w-0 flex-1 items-center"
        aria-label={`Step ${standing.index + 1} of ${standing.steps.length}: ${standing.label}`}
      >
        {standing.steps.map((name, i) => {
          const reached = i <= standing.index
          const current = i === standing.index
          return (
            <li key={name} className={['flex items-center', i < last ? 'flex-1' : ''].join(' ')} title={name}>
              <span
                className={[
                  'block shrink-0 rounded-full',
                  current
                    ? 'h-2.5 w-2.5 bg-gold ring-2 ring-gold/30'
                    : reached
                      ? 'h-2 w-2 bg-gold/70'
                      : 'h-2 w-2 border border-border bg-transparent',
                ].join(' ')}
              />
              {i < last ? (
                <span
                  className={['mx-1 block h-px flex-1', i < standing.index ? 'bg-gold/60' : 'bg-border'].join(' ')}
                />
              ) : null}
            </li>
          )
        })}
      </ol>
      <span className="shrink-0 text-xs font-medium text-gold" data-testid="trip-standing-label">
        {standing.label}
      </span>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Money — one small block, staff only
// ---------------------------------------------------------------------------

export function TripMoneyBlock({ view }: { view: TripGlanceView }) {
  const { money } = view
  const cell = 'min-w-0'
  const label = 'text-[10px] font-medium uppercase tracking-wider text-muted'
  return (
    <div
      className="grid grid-cols-3 gap-x-4 rounded-lg border border-border/70 bg-surface px-3 py-2"
      data-testid="trip-money"
      title="Staff only"
    >
      <div className={cell}>
        <div className={label}>Client price</div>
        <div className="avionic text-sm text-cream">{moneyWords(money.client)}</div>
      </div>
      <div className={cell}>
        <div className={label}>{view.ground ? 'Vendor cost' : 'Operator cost'}</div>
        <div className="avionic text-sm text-cream">{moneyWords(money.operator)}</div>
      </div>
      <div className={cell}>
        <div className={label}>Margin</div>
        <div className={['avionic text-sm', money.margin != null && money.margin < 0 ? 'text-late' : 'text-gold'].join(' ')}>
          {moneyWords(money.margin)}
        </div>
      </div>
    </div>
  )
}

/** The strip and the money, side by side where there is room. */
export function TripStandingAndMoney({ view }: { view: TripGlanceView }) {
  // No price yet (still looking for an operator) — the strip stands alone.
  if (view.money.client == null && view.money.operator == null) {
    return <TripStandingStrip view={view} />
  }
  return (
    <div className="grid min-w-0 items-center gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
      <TripStandingStrip view={view} />
      <TripMoneyBlock view={view} />
    </div>
  )
}
