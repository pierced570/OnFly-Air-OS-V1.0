/**
 * Plain words for trip states — what a dispatcher reads on a button or a chip
 * instead of the internal state name. Pure TypeScript.
 */
import type { TripState } from '@/domain/stateMachine'

const STATE_WORDS: Record<TripState, string> = {
  draft: 'Draft',
  routed: 'Routed',
  quoted_estimated: 'Estimate sent',
  offers_out: 'Waiting on operators',
  quoted_hard: 'Firm quote sent',
  booked: 'Booked',
  in_progress: 'In progress',
  delivered: 'Delivered',
  invoiced: 'Invoiced',
  closed: 'Closed',
  lost: 'Lost',
  cancelled: 'Cancelled',
}

const MOVE_WORDS: Partial<Record<TripState, string>> = {
  in_progress: 'Start trip',
  delivered: 'Mark delivered',
  invoiced: 'Mark invoiced',
  closed: 'Close trip',
  cancelled: 'Cancel trip',
  lost: 'Mark lost',
}

/** States that end a trip early — worth a second tap before they happen. */
const NEEDS_SECOND_TAP: ReadonlySet<TripState> = new Set<TripState>(['cancelled', 'lost'])

/** "booked" → "Booked". Unknown states come back readable, never blank. */
export function tripStateWords(state: TripState | string): string {
  const known = STATE_WORDS[state as TripState]
  if (known) return known
  const text = String(state ?? '').replace(/_/g, ' ').trim()
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : 'Unknown'
}

/** The label on the button that moves a trip to `to`. */
export function tripMoveWords(to: TripState | string): string {
  return MOVE_WORDS[to as TripState] ?? `Move to ${tripStateWords(to).toLowerCase()}`
}

/** True when moving to `to` should ask for a second tap first. */
export function tripMoveNeedsSecondTap(to: TripState | string): boolean {
  return NEEDS_SECOND_TAP.has(to as TripState)
}
