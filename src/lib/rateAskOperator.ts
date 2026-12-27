/**
 * Rate ask — the operator's side: read one trip offer, answer yes or no.
 *
 * Kept apart from the dispatcher's flow on purpose. With Supabase, the page an
 * operator opens talks to two database functions and nothing else, so their
 * phone never loads the trip store, the operator directory or any desk code.
 * In dev (no Supabase) the same calls are answered from the in-memory trips,
 * loaded on demand.
 */

import {
  validateRateAskAnswer,
  type RateAskAnswerErrors,
  type RateAskOperatorView,
  type RateAskStatus,
} from '@/domain/rateAsk'
import { canPersist, db } from '@/lib/db/client'

const STATUSES: RateAskStatus[] = ['open', 'yes', 'no', 'won', 'covered', 'closed']

/** Read the JSON a rate-ask database function returns. Null when unusable. */
export function rateAskViewFromRpc(
  raw: unknown,
  token: string,
): RateAskOperatorView | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const rate = Number(r.rate)
  if (r.rate == null || !Number.isFinite(rate)) return null
  const status = String(r.status ?? 'open') as RateAskStatus
  const pos = r.answer_position_min == null ? null : Number(r.answer_position_min)
  return {
    token,
    trip_label: String(r.trip_label ?? 'Trip offer'),
    status: STATUSES.includes(status) ? status : 'open',
    route: String(r.route ?? ''),
    distance_nm: Number(r.distance_nm) || 0,
    flight_min: Number(r.flight_min) || 0,
    aircraft_class: String(r.aircraft_class ?? ''),
    when_label: String(r.when_label ?? ''),
    rate,
    answered_at: r.answered_at ? String(r.answered_at) : null,
    answer_tail: r.answer_tail ? String(r.answer_tail) : null,
    answer_position_min: pos != null && Number.isFinite(pos) ? pos : null,
  }
}

/**
 * What the operator sees on their link: this one trip offer, nothing about
 * the trip's other operators or the client.
 */
export async function loadRateAskView(
  token: string,
): Promise<RateAskOperatorView | null> {
  const t = token.trim()
  if (!t) return null
  if (canPersist()) {
    try {
      const { data, error } = await db().rpc('rate_ask_get', { p_token: t })
      if (error) {
        console.warn('[rate-ask] lookup failed', error.message)
        return null
      }
      return rateAskViewFromRpc(data, t)
    } catch (e) {
      console.warn('[rate-ask] lookup failed', e)
      return null
    }
  }
  const local = await import('@/lib/rateAskFlow')
  return local.localRateAskView(t)
}

export type RateAskAnswerResult =
  | { ok: true; view: RateAskOperatorView }
  | { ok: false; reason: string; errors?: RateAskAnswerErrors }

/** The operator's yes or no. Tail and time-to-pickup are optional. */
export async function answerRateAsk(
  token: string,
  input: {
    available: boolean
    tail?: string | null
    position_min?: number | string | null
  },
): Promise<RateAskAnswerResult> {
  const t = token.trim()
  const checked = validateRateAskAnswer(
    input.available ? { tail: input.tail, position_min: input.position_min } : {},
  )
  if (!checked.ok) {
    return { ok: false, reason: 'Check the details', errors: checked.errors }
  }

  if (canPersist()) {
    try {
      const { data, error } = await db().rpc('rate_ask_answer', {
        p_token: t,
        p_available: input.available,
        p_tail: checked.value.tail,
        p_position_min: checked.value.position_min,
      })
      const view = error ? null : rateAskViewFromRpc(data, t)
      if (!view) {
        return {
          ok: false,
          reason: 'Could not save your answer. Call OnFly dispatch.',
        }
      }
      return { ok: true, view }
    } catch {
      return { ok: false, reason: 'No connection. Try again, or call OnFly dispatch.' }
    }
  }

  const local = await import('@/lib/rateAskFlow')
  return local.answerRateAskLocally(t, {
    answer: input.available ? 'yes' : 'no',
    tail: checked.value.tail,
    position_min: checked.value.position_min,
  })
}
