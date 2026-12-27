/**
 * Server-side plumbing for the free aircraft feed: Postgres storage and the
 * HTTP call. The decisions live in adsbFeedService.ts (shared with the app).
 */

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1'
import type { TailState } from './adsbFeed.ts'
import {
  rowToState,
  stateToRow,
  type FeedFetch,
  type FeedLimits,
  type FeedStore,
  type SightingRow,
} from './adsbFeedService.ts'

const COLS =
  'tail,hex,type_code,flight,lat,lon,alt_ft,gs_kt,track_deg,vert_rate_fpm,on_ground,' +
  'seen_at,checked_at,missing_since,takeoff_at,takeoff_lat,takeoff_lon,takeoff_gap_s,' +
  'landing_at,landing_lat,landing_lon,landing_gap_s,landing_inferred,watch_until'

function must<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`)
  return res.data as T
}

export function createFeedStore(sb: SupabaseClient): FeedStore {
  const stateRow = async (key: string) => {
    const res = await sb
      .from('adsb_feed_state')
      .select('key,at,value')
      .eq('key', key)
      .maybeSingle()
    return must(res, `state ${key}`) as { at: string | null; value: unknown } | null
  }
  const putState = async (key: string, at: string | null, value: unknown = null) => {
    const res = await sb
      .from('adsb_feed_state')
      .upsert({ key, at, value }, { onConflict: 'key' })
    if (res.error) throw new Error(`state ${key}: ${res.error.message}`)
  }

  return {
    async claimTails(tails, minIntervalS) {
      if (!tails.length) return []
      const res = await sb.rpc('adsb_claim_tails', {
        p_tails: tails,
        p_min_interval_s: Math.round(minIntervalS),
      })
      return (must(res, 'claim tails') as SightingRow[]).map(rowToState)
    },

    async getTails(tails) {
      if (!tails.length) return []
      const res = await sb.from('aircraft_sightings').select(COLS).in('tail', tails)
      return (must(res, 'get tails') as unknown as SightingRow[]).map(rowToState)
    },

    async saveTails(states: TailState[]) {
      if (!states.length) return
      const now = new Date().toISOString()
      const rows = states.map((s) => ({ ...stateToRow(s), updated_at: now }))
      const res = await sb.from('aircraft_sightings').upsert(rows, { onConflict: 'tail' })
      if (res.error) throw new Error(`save tails: ${res.error.message}`)
    },

    async listWatch(nowIso) {
      const res = await sb
        .from('aircraft_sightings')
        .select('tail')
        .gt('watch_until', nowIso)
        .limit(200)
      return (must(res, 'list watch') as { tail: string }[]).map((r) => r.tail)
    },

    async setWatch(tail, untilIso) {
      const res = await sb
        .from('aircraft_sightings')
        .upsert({ tail, watch_until: untilIso }, { onConflict: 'tail' })
      if (res.error) throw new Error(`set watch: ${res.error.message}`)
    },

    async listAirborne(sinceIso) {
      const res = await sb
        .from('aircraft_sightings')
        .select(COLS)
        .eq('on_ground', false)
        .gte('seen_at', sinceIso)
        .limit(4000)
      return (must(res, 'list airborne') as unknown as SightingRow[]).map(rowToState)
    },

    async listFleet(q) {
      let query = sb
        .from('aircraft_sightings')
        .select(COLS)
        .gte('seen_at', q.sinceIso)
        .order('seen_at', { ascending: false })
        .limit(6000)
      if (q.box) {
        query = query
          .gte('lat', q.box.minLat)
          .lte('lat', q.box.maxLat)
          .gte('lon', q.box.minLon)
          .lte('lon', q.box.maxLon)
      }
      const res = await query
      return (must(res, 'list fleet') as unknown as SightingRow[]).map(rowToState)
    },

    async claimSlot(slot, minIntervalS) {
      const res = await sb.rpc('adsb_claim_slot', {
        p_slot: slot,
        p_min_interval_s: Math.round(minIntervalS),
      })
      return must(res, 'claim slot') === true
    },

    async getLimits(): Promise<FeedLimits> {
      const row = await stateRow('limits')
      const v = (row?.value ?? {}) as { remaining?: number | null; total?: number | null }
      return {
        remaining: typeof v.remaining === 'number' ? v.remaining : null,
        total: typeof v.total === 'number' ? v.total : null,
        at: row?.at ?? null,
      }
    },

    async setLimits(limits) {
      await putState('limits', limits.at, {
        remaining: limits.remaining,
        total: limits.total,
      })
    },

    async getBlockedUntil() {
      return (await stateRow('blocked'))?.at ?? null
    },

    async setBlockedUntil(iso) {
      await putState('blocked', iso)
    },

    async getLastSweepAt() {
      return (await stateRow('sweep_done'))?.at ?? null
    },

    async setLastSweepAt(iso) {
      await putState('sweep_done', iso)
    },

    async logCall(entry) {
      const res = await sb.from('adsb_feed_calls').insert({
        at: entry.at,
        kind: entry.kind,
        key: entry.key,
        ok: entry.ok,
        status: entry.status,
        count: entry.count,
      })
      // The log is the usage meter; a failed write must not hide a real call.
      if (res.error) console.error('[adsb-feed] call log failed', res.error.message)
    },

    async countCallsSince(iso) {
      const res = await sb
        .from('adsb_feed_calls')
        .select('id', { count: 'exact', head: true })
        .gte('at', iso)
      if (res.error) throw new Error(`count calls: ${res.error.message}`)
      return res.count ?? 0
    },
  }
}

function firstInt(header: string | null): number | null {
  if (!header) return null
  const m = header.match(/-?\d+/)
  return m ? Number(m[0]) : null
}

/**
 * One request to the feed. An optional key (secret ADSBLOL_API_KEY) raises the
 * daily allowance; without one the feed still answers, at its keyless limit.
 */
export const feedFetch: FeedFetch = async (url) => {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'dispatch-tracker/1.0',
  }
  const key = Deno.env.get('ADSBLOL_API_KEY')?.trim()
  if (key) headers['x-api-key'] = key

  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) })
  const ok = res.status >= 200 && res.status < 300
  const body = ok ? await res.json().catch(() => null) : null
  if (!ok) await res.body?.cancel().catch(() => undefined)
  return {
    status: res.status,
    body,
    retryAfterS: firstInt(res.headers.get('retry-after')),
    limitRemaining: firstInt(res.headers.get('x-ratelimit-remaining')),
    limitTotal: firstInt(res.headers.get('x-ratelimit-limit')),
  }
}
