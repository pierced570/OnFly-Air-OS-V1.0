/**
 * Sample fleet picture for demos and screen checks — never real-time.
 *
 * Built from one real recorded feed reply (`src/fixtures/adsb_feed_sample.json`),
 * replayed as if it had been taken at `nowMs`. The reply is a single look, so it
 * holds no landings; the aircraft that were on the ground are given a landing
 * time, and the one on short final is marked "probably landed", so every wording
 * a dispatcher can meet is visible. Screens that show it must label it
 * "Sample data". It is only ever returned when the sample switch is on.
 *
 * Pure TypeScript.
 */

import {
  FEED_ATTRIBUTION,
  FEED_SOURCE,
  applySighting,
  parseFeedResponse,
  stateToFleetTuple,
  type FeedResponseRaw,
  type FleetTuple,
  type TailState,
} from '@/domain/adsbFeed'
import type { FeedUsage } from '@/domain/adsbFeedService'

/** Shown wherever sample rows are on screen. */
export const SAMPLE_LABEL = 'Sample data'

/** How long ago each sample ground aircraft "landed", in minutes, in turn. */
const SAMPLE_LANDED_MIN_AGO = [35, 70, 190]
/** The sample's short-final aircraft went quiet this long ago. */
const SAMPLE_QUIET_MIN = 14

const iso = (ms: number) => new Date(ms).toISOString()

/**
 * The recorded reply as fleet rows, in the same compact shape the server sends.
 */
export function sampleFleetTuples(raw: FeedResponseRaw, nowMs: number): FleetTuple[] {
  const { sightings } = parseFeedResponse({ ...raw, now: nowMs }, nowMs)
  const out: FleetTuple[] = []
  let ground = 0
  let finalUsed = false
  for (const s of [...sightings].sort((a, b) => a.tail.localeCompare(b.tail))) {
    let state: TailState = applySighting(null, s, iso(nowMs))
    if (s.onGround) {
      const minAgo = SAMPLE_LANDED_MIN_AGO[ground % SAMPLE_LANDED_MIN_AGO.length]!
      ground++
      state = {
        ...state,
        landingAt: iso(nowMs - minAgo * 60_000),
        landingLat: s.lat,
        landingLon: s.lon,
        landingGapS: 60,
        landingInferred: false,
      }
    } else if (!finalUsed && s.altFt < 1500 && (s.vertRateFpm ?? 0) < -300) {
      // Low and descending in the recording: show it as gone quiet on final.
      finalUsed = true
      const quietAt = iso(nowMs - SAMPLE_QUIET_MIN * 60_000)
      state = {
        ...state,
        seenAt: quietAt,
        missingSince: iso(nowMs - (SAMPLE_QUIET_MIN - 1) * 60_000),
        landingAt: quietAt,
        landingLat: s.lat,
        landingLon: s.lon,
        landingGapS: 6 * 60,
        landingInferred: true,
      }
    }
    const tuple = stateToFleetTuple(state, nowMs)
    if (tuple) out.push(tuple)
  }
  return out
}

/** Usage figures to go with the sample (also sample, also labelled). */
export function sampleFeedUsage(nowMs: number): FeedUsage {
  return {
    provider: FEED_SOURCE,
    attribution: FEED_ATTRIBUTION,
    used24h: 138,
    budget: 450,
    feedRemaining: null,
    feedLimit: null,
    blockedUntil: null,
    lastSweepAt: iso(nowMs - 2 * 60_000),
    sweepIntervalS: 300,
  }
}
