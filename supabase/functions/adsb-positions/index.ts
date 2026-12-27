/**
 * Aircraft positions for the app.
 *
 * Default source is the free open-data feed (adsb.lol, ODbL): no per-request
 * charge, a daily allowance enforced in feed/adsbFeedService.ts. FlightAware
 * AeroAPI and RapidAPI ADSBX stay available but are only used when
 * ADSB_PAID_PROVIDER names them, so no paid lookups happen by accident. The
 * older ADSB_PROVIDER secret (left over from the FlightAware set-up) is ignored
 * on purpose: going back to a paid source has to be a fresh, deliberate choice.
 *
 * Actions (POST JSON):
 *   positions  { tails }            live positions; asks the feed at most once a minute per tail
 *   seed       { tails }            last remembered positions only (free feed: never asks upstream)
 *   fleet      { center?, radiusNm?, refresh? }  last-seen directory aircraft, for the finder
 *   usage      {}                   requests used in the last 24 h and what is left
 *   tick       {}                   background beat: watched tails + nationwide sweep when due
 *   alert_set / alert_clear { tail } watch a dispatched tail while no screen is open
 *
 * Secrets (never VITE_*):
 *   ADSB_PAID_PROVIDER       unset = free feed (default) | flightaware | adsbx
 *   ADSBLOL_API_KEY          optional free key from adsb.lol; raises the daily allowance
 *   ADSB_DAILY_BUDGET        optional; requests per 24 h (default 450, use ~950 with a key)
 *   ADSB_MIN_INTERVAL_S      optional; per-tail floor in seconds (default 60)
 *   ADSB_SWEEP_INTERVAL_S    optional; nationwide sweep cadence (default 300)
 *   FLIGHTAWARE_AEROAPI_KEY  only read when ADSB_PAID_PROVIDER=flightaware
 *   ADSB_ALERT_WEBHOOK_URL   FlightAware alerts only
 *   ADSB_RAPIDAPI_KEY        only read when ADSB_PAID_PROVIDER=adsbx
 *
 * Deploy: npx supabase functions deploy adsb-positions --project-ref <ref>
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1'
import { FEED_ATTRIBUTION, FEED_SOURCE } from './feed/adsbFeed.ts'
import {
  DEFAULT_FEED_CONFIG,
  feedFleet,
  feedPositions,
  feedSeed,
  feedSetWatch,
  feedTick,
  feedUsage,
  type FeedDeps,
} from './feed/adsbFeedService.ts'
import { isDirectoryTail } from './feed/directoryTails.ts'
import { createFeedStore, feedFetch } from './feed/store.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
}

const FA_BASE = 'https://aeroapi.flightaware.com/aeroapi'
const RAPID_HOST = 'adsbexchange-com1.p.rapidapi.com'

type Ac = {
  lat?: number
  lon?: number
  alt_baro?: number | string
  gs?: number
  r?: string
  seen?: number
  seen_pos?: number
}

type FaAirportRef = {
  code?: string | null
  code_icao?: string | null
  timezone?: string | null
  city?: string | null
  name?: string | null
}

type FaFlight = {
  ident?: string
  registration?: string
  fa_flight_id?: string
  aircraft_type?: string | null
  progress_percent?: number | null
  actual_off?: string | null
  actual_on?: string | null
  estimated_off?: string | null
  estimated_on?: string | null
  scheduled_off?: string | null
  scheduled_on?: string | null
  scheduled_out?: string | null
  scheduled_in?: string | null
  last_position?: {
    latitude?: number
    longitude?: number
    altitude?: number | null
    groundspeed?: number | null
    timestamp?: string
  } | null
  status?: string
  /** AeroAPI: flight restricted from public viewing (LADD / owner block). */
  blocked?: boolean
  origin?: FaAirportRef | null
  destination?: FaAirportRef | null
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }
  try {
    if (req.method !== 'POST') return json({ error: 'POST required' }, 405)
    if (!req.headers.get('Authorization')) {
      return json({ error: 'Missing Authorization' }, 401)
    }

    const body = (await req.json().catch(() => ({}))) as {
      action?: string
      tails?: string[]
      tail?: string
      liveLock?: boolean
      center?: { lat?: number; lon?: number } | null
      radiusNm?: number | null
      refresh?: boolean
    }
    const action = String(body.action ?? 'positions').toLowerCase()

    if (providerName() === 'adsblol') {
      try {
        return json(await handleFeed(action, body))
      } catch (e) {
        // Right after a cold start the database can reject the function's own
        // token as "issued at future" (clocks a moment apart). Once more, a
        // beat later, is enough; anything else is a real error.
        if (!/issued at future/i.test(e instanceof Error ? e.message : String(e))) throw e
        await new Promise((r) => setTimeout(r, 900))
        return json(await handleFeed(action, body))
      }
    }
    if (action === 'fleet' || action === 'usage' || action === 'tick') {
      // Paid providers are looked up per tail only; there is no fleet picture.
      return json({ fleet: [], provider: providerName(), unsupported: true })
    }

    if (action === 'alert_set' || action === 'alert_clear') {
      const tail = String(body.tail ?? '')
        .trim()
        .toUpperCase()
      if (!tail) return json({ ok: false, error: 'tail required' }, 400)
      return json(await handleAlert(tail, action === 'alert_set'))
    }

    const tails = (body.tails ?? [])
      .map((t) => String(t).trim().toUpperCase())
      .filter(Boolean)
      .slice(0, 40)
    if (!tails.length) {
      return json({ positions: [], provider: providerName() })
    }

    const provider = providerName()
    const positions =
      provider === 'flightaware'
        ? await seedOrPositionsFa(
            tails,
            action === 'seed',
            body.liveLock === true,
          )
        : await positionsRapid(tails)

    return json({ positions, provider })
  } catch (e) {
    console.error('[adsb-positions]', e)
    return json(
      { error: e instanceof Error ? e.message : String(e) },
      500,
    )
  }
})

/**
 * The free feed unless a paid provider is named outright. A FlightAware key
 * sitting in the secrets is NOT enough to switch it on.
 */
function providerName(): 'adsblol' | 'flightaware' | 'adsbx' {
  const forced = (Deno.env.get('ADSB_PAID_PROVIDER') ?? '').trim().toLowerCase()
  if (forced === 'adsbx') return 'adsbx'
  if (forced === 'flightaware') return 'flightaware'
  return 'adsblol'
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const n = Number(Deno.env.get(name))
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function feedDeps(): FeedDeps {
  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!url || !service) throw new Error('Supabase env missing')
  const sb = createClient(url, service, { auth: { persistSession: false } })
  const hasKey = Boolean(Deno.env.get('ADSBLOL_API_KEY')?.trim())
  return {
    store: createFeedStore(sb),
    fetchJson: feedFetch,
    now: () => Date.now(),
    config: {
      ...DEFAULT_FEED_CONFIG,
      dailyBudget: envInt('ADSB_DAILY_BUDGET', hasKey ? 950 : 450, 10, 400_000),
      minIntervalS: envInt('ADSB_MIN_INTERVAL_S', 60, 20, 3600),
      sweepIntervalS: envInt('ADSB_SWEEP_INTERVAL_S', 300, 120, 86_400),
      isDirectoryTail,
    },
  }
}

async function handleFeed(
  action: string,
  body: {
    tails?: string[]
    tail?: string
    center?: { lat?: number; lon?: number } | null
    radiusNm?: number | null
    refresh?: boolean
  },
) {
  const deps = feedDeps()
  const tails = (body.tails ?? []).map((t) => String(t))
  switch (action) {
    case 'alert_set':
    case 'alert_clear': {
      const tail = String(body.tail ?? '').trim()
      if (!tail) return { ok: false, error: 'tail required' }
      return await feedSetWatch(deps, tail, action === 'alert_set')
    }
    case 'seed':
      return await feedSeed(deps, tails)
    case 'fleet': {
      const lat = Number(body.center?.lat)
      const lon = Number(body.center?.lon)
      const res = await feedFleet(deps, {
        center: Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null,
        radiusNm: body.radiusNm == null ? null : Number(body.radiusNm),
        refresh: body.refresh === true,
      })
      return { ...res, provider: FEED_SOURCE, attribution: FEED_ATTRIBUTION }
    }
    case 'usage':
      return await feedUsage(deps)
    case 'tick': {
      const res = await feedTick(deps)
      // Housekeeping rides along; a failure here must not fail the beat.
      await deps.store.claimSlot('prune', 24 * 3600).then(async (due) => {
        if (!due) return
        const url = Deno.env.get('SUPABASE_URL') ?? ''
        const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
        const sb = createClient(url, service, { auth: { persistSession: false } })
        await sb.rpc('adsb_prune_feed_calls')
      }).catch((e) => console.error('[adsb-feed] prune failed', e))
      return { ok: true, ...res, provider: FEED_SOURCE }
    }
    default:
      return await feedPositions(deps, tails)
  }
}

function faKey(): string | null {
  return Deno.env.get('FLIGHTAWARE_AEROAPI_KEY')?.trim() || null
}

async function seedOrPositionsFa(
  tails: string[],
  seed: boolean,
  liveLock = false,
) {
  const key = faKey()
  if (!key) {
    return tails.map((t) => ({
      ...noData(t),
      error: 'FLIGHTAWARE_AEROAPI_KEY not configured',
    }))
  }
  const out = []
  for (const tail of tails) {
    out.push(await fetchFaTail(key, tail, seed, liveLock))
  }
  return out
}

function isUsRegistration(tail: string): boolean {
  return /^N[0-9A-Z]+$/i.test(tail)
}

function mapFaFlightSnapshot(f: FaFlight) {
  const originIcao = airportCode(f.origin)
  const destIcao = airportCode(f.destination)
  return {
    id: String(f.fa_flight_id || `${f.ident ?? ''}-${f.scheduled_off ?? f.actual_off ?? ''}`),
    status: f.status ?? null,
    originIcao,
    destIcao,
    originCity: f.origin?.city ?? f.origin?.name ?? null,
    destCity: f.destination?.city ?? f.destination?.name ?? null,
    originTz: f.origin?.timezone ?? null,
    destTz: f.destination?.timezone ?? null,
    actualOff: f.actual_off ?? null,
    actualOn: f.actual_on ?? null,
    estimatedOff: f.estimated_off ?? null,
    estimatedOn: f.estimated_on ?? null,
    scheduledOff: f.scheduled_off ?? f.scheduled_out ?? null,
    scheduledOn: f.scheduled_on ?? f.scheduled_in ?? null,
    progressPct:
      typeof f.progress_percent === 'number' ? f.progress_percent : null,
    aircraftType: f.aircraft_type ?? null,
  }
}

async function fetchFaFlightList(key: string, tail: string): Promise<FaFlight[]> {
  const q = isUsRegistration(tail)
    ? '?max_pages=1&ident_type=registration'
    : '?max_pages=1'
  const url = `${FA_BASE}/flights/${encodeURIComponent(tail)}${q}`
  const res = await fetch(url, {
    headers: { 'x-apikey': key, Accept: 'application/json' },
  })
  if (res.status === 401 || res.status === 403) {
    throw new Error('FlightAware auth failed — check AeroAPI key / tier')
  }
  if (!res.ok) return []
  const data = (await res.json().catch(() => ({}))) as { flights?: FaFlight[] }
  return data.flights ?? []
}

/** Keep in sync with src/domain/adsbFreshness.ts pickFaFlightForTrack. */
function faFlightLooksAirborne(f: FaFlight): boolean {
  const s = String(f.status ?? '').toLowerCase()
  return (
    s.includes('en route') ||
    s.includes('airborne') ||
    s.includes('taxi') ||
    (Boolean(f.actual_off) && !f.actual_on)
  )
}

function pickFaFlight(
  flights: FaFlight[],
  seed: boolean,
  nowMs = Date.now(),
): FaFlight | undefined {
  if (!flights.length) return undefined
  const active = flights.find((f) => faFlightLooksAirborne(f))
  if (active) return active
  const recentlyArrived = flights.find((f) => {
    const on = f.actual_on ? Date.parse(f.actual_on) : NaN
    return Number.isFinite(on) && nowMs - on < 6 * 60 * 60 * 1000
  })
  if (recentlyArrived) return recentlyArrived
  if (!seed) {
    const withFix = flights.find(
      (f) => Boolean(f.last_position?.timestamp) || Boolean(f.actual_on),
    )
    if (!withFix) return undefined
    const ts = withFix.last_position?.timestamp || withFix.actual_on
    const t = ts ? Date.parse(ts) : NaN
    if (Number.isFinite(t) && nowMs - t < 6 * 60 * 60 * 1000) return withFix
    return undefined
  }
  return (
    flights.find(
      (f) =>
        Boolean(f.actual_on || f.actual_off || f.last_position?.timestamp),
    ) ?? flights[0]
  )
}

function positionAgeMs(timestamp: string | null | undefined, nowMs: number): number {
  if (!timestamp) return Number.POSITIVE_INFINITY
  const t = Date.parse(timestamp)
  return Number.isFinite(t) ? Math.max(0, nowMs - t) : Number.POSITIVE_INFINITY
}

async function fetchFaAirborneSearch(
  key: string,
  tail: string,
): Promise<FaFlight | null> {
  const q = encodeURIComponent(`-identOrReg ${tail}`)
  const res = await fetch(
    `${FA_BASE}/flights/search?query=${q}&max_pages=1`,
    { headers: { 'x-apikey': key, Accept: 'application/json' } },
  )
  if (!res.ok) return null
  const data = (await res.json().catch(() => ({}))) as { flights?: FaFlight[] }
  return data.flights?.[0] ?? null
}

async function fetchFaTail(
  key: string,
  tail: string,
  seed: boolean,
  liveLock = false,
) {
  const nowMs = Date.now()
  let list: FaFlight[] = []
  try {
    list = await fetchFaFlightList(key, tail)
  } catch (e) {
    return {
      ...noData(tail),
      error: e instanceof Error ? e.message : String(e),
    }
  }

  let flight: FaFlight | null | undefined = pickFaFlight(list, seed, nowMs)

  // Portal open: currently airborne first (not a 14-day flights[0]).
  if (!flight && !seed && liveLock) {
    const air = await fetchFaAirborneSearch(key, tail)
    if (air) {
      flight = air
      if (
        !list.some(
          (f) => f.fa_flight_id && f.fa_flight_id === air.fa_flight_id,
        )
      ) {
        list = [air, ...list]
      }
    }
  }

  const flights = list.slice(0, 16).map(mapFaFlightSnapshot)

  // Seed fallback: last known historical flight when no recent board entry.
  if (!flight && seed && isUsRegistration(tail)) {
    flight = await fetchFaLastFlight(key, tail)
    if (flight) flights.unshift(mapFaFlightSnapshot(flight))
  }
  if (!flight) {
    // Empty board ≠ LADD. Do not call /aircraft/{ident}/blocked here — that
    // doubles AeroAPI spend on every seed for parked / idle tails. Blocked is
    // only set from flight.blocked when a flight object is returned.
    return { ...noData(tail), flights }
  }

  const airborneHint = faFlightLooksAirborne(flight)
  const flightBlocked = flight.blocked === true

  let lat = flight.last_position?.latitude
  let lon = flight.last_position?.longitude
  let alt = Number(flight.last_position?.altitude ?? 0) || 0
  let gs = Number(flight.last_position?.groundspeed ?? 0) || 0
  let seenAt = flight.last_position?.timestamp
    ? new Date(flight.last_position.timestamp).toISOString()
    : null
  const staleListPos = positionAgeMs(seenAt, nowMs) > 20 * 60 * 1000

  // Live lock: always refresh /position when we have a flight id.
  // List last_position is often a days-old completed hop.
  if (
    flight.fa_flight_id &&
    (!seed || airborneHint || lat == null || lon == null || staleListPos)
  ) {
    const live = await fetchFaFlightPosition(key, flight.fa_flight_id)
    if (live) {
      const liveAge = positionAgeMs(live.seenAt, nowMs)
      const listAge = positionAgeMs(seenAt, nowMs)
      if (lat == null || lon == null || liveAge <= listAge) {
        lat = live.lat
        lon = live.lon
        alt = live.alt
        gs = live.gs
        seenAt = live.seenAt
      }
    }
  }

  const arrivedStale =
    Boolean(flight.actual_on) &&
    positionAgeMs(seenAt, nowMs) > 20 * 60 * 1000

  // Parked / arrived: snap to dest (or origin) airport instead of a stale
  // en-route radar hit from the last completed hop.
  if ((lat == null || lon == null || arrivedStale) && (seed || arrivedStale || !airborneHint)) {
    const icao =
      airportCode(flight.destination) || airportCode(flight.origin)
    if (icao) {
      const ap = await fetchFaAirport(key, icao)
      if (ap) {
        lat = ap.lat
        lon = ap.lon
        alt = 0
        gs = 0
        seenAt =
          flight.actual_on ||
          flight.actual_off ||
          flight.estimated_on ||
          seenAt ||
          new Date().toISOString()
      }
    }
  }

  const originIcao = airportCode(flight.origin)
  const destinationIcao = airportCode(flight.destination)
  const takeoffIsActual = Boolean(flight.actual_off)
  const landingIsActual = Boolean(flight.actual_on)
  const lastTakeoffAt =
    flight.actual_off ?? flight.estimated_off ?? null
  const lastLandingAt =
    flight.actual_on ?? flight.estimated_on ?? null

  if (lat == null || lon == null) {
    // Missing fix (parked / old flight / API gap) is not LADD — only flight.blocked is.
    return {
      ...noData(tail),
      lastTakeoffAt,
      lastLandingAt,
      takeoffIsActual,
      landingIsActual,
      originIcao,
      destinationIcao,
      laddBlocked: flightBlocked,
      flights,
    }
  }

  const airborne =
    airborneHint || alt > 500 || gs > 50
  return {
    tail,
    lat,
    lon,
    alt,
    gs,
    seenAt: seenAt ?? new Date().toISOString(),
    // Even with a fix, honor AeroAPI blocked flag (rare for Standard keys).
    laddBlocked: flightBlocked,
    lastTakeoffAt,
    lastLandingAt,
    takeoffIsActual,
    landingIsActual,
    originIcao,
    destinationIcao,
    phase: airborne ? ('airborne' as const) : ('on_ground' as const),
    flights,
  }
}

function airportCode(ap?: FaAirportRef | null): string | null {
  const code = (ap?.code_icao || ap?.code || '').toUpperCase()
  return code || null
}

async function fetchFaLastFlight(
  key: string,
  tail: string,
): Promise<FaFlight | null> {
  const res = await fetch(
    `${FA_BASE}/history/aircraft/${encodeURIComponent(tail)}/last_flight`,
    { headers: { 'x-apikey': key, Accept: 'application/json' } },
  )
  if (!res.ok) return null
  const data = (await res.json().catch(() => ({}))) as { flights?: FaFlight[] }
  return data.flights?.[0] ?? null
}

async function fetchFaFlightPosition(
  key: string,
  faFlightId: string,
): Promise<{
  lat: number
  lon: number
  alt: number
  gs: number
  seenAt: string
} | null> {
  const res = await fetch(
    `${FA_BASE}/flights/${encodeURIComponent(faFlightId)}/position`,
    { headers: { 'x-apikey': key, Accept: 'application/json' } },
  )
  if (!res.ok) return null
  const data = (await res.json().catch(() => ({}))) as {
    latitude?: number
    longitude?: number
    altitude?: number | null
    groundspeed?: number | null
    timestamp?: string
    last_position?: {
      latitude?: number
      longitude?: number
      altitude?: number | null
      groundspeed?: number | null
      timestamp?: string
    } | null
    waypoints?: number[]
  }
  const lp = data.last_position
  let lat = lp?.latitude ?? data.latitude
  let lon = lp?.longitude ?? data.longitude
  // Position payload sometimes only has waypoint polyline [lat,lon,...]
  if ((lat == null || lon == null) && Array.isArray(data.waypoints)) {
    const w = data.waypoints
    if (w.length >= 2) {
      // Prefer last pair
      const i = w.length - (w.length % 2 === 0 ? 2 : 3)
      const a = w[Math.max(0, i)]
      const b = w[Math.max(0, i) + 1]
      if (typeof a === 'number' && typeof b === 'number') {
        lat = a
        lon = b
      }
    }
  }
  if (lat == null || lon == null) return null
  return {
    lat,
    lon,
    alt: Number(lp?.altitude ?? data.altitude ?? 0) || 0,
    gs: Number(lp?.groundspeed ?? data.groundspeed ?? 0) || 0,
    seenAt: (lp?.timestamp || data.timestamp)
      ? new Date(String(lp?.timestamp || data.timestamp)).toISOString()
      : new Date().toISOString(),
  }
}

async function fetchFaAirport(
  key: string,
  icao: string,
): Promise<{ lat: number; lon: number } | null> {
  const res = await fetch(`${FA_BASE}/airports/${encodeURIComponent(icao)}`, {
    headers: { 'x-apikey': key, Accept: 'application/json' },
  })
  if (!res.ok) return null
  const data = (await res.json().catch(() => ({}))) as {
    latitude?: number
    longitude?: number
  }
  if (data.latitude == null || data.longitude == null) return null
  return { lat: data.latitude, lon: data.longitude }
}

async function handleAlert(tail: string, enable: boolean) {
  const key = faKey()
  if (!key) {
    return {
      ok: false,
      tail,
      enabled: enable,
      error: 'FLIGHTAWARE_AEROAPI_KEY not configured',
    }
  }

  if (!enable) {
    const existing = await findAlertId(key, tail)
    if (existing != null) {
      const del = await fetch(`${FA_BASE}/alerts/${existing}`, {
        method: 'DELETE',
        headers: { 'x-apikey': key },
      })
      if (!del.ok && del.status !== 404) {
        const text = await del.text().catch(() => '')
        return {
          ok: false,
          tail,
          enabled: false,
          error: `Delete alert failed: ${del.status} ${text}`,
        }
      }
    }
    return { ok: true, tail, enabled: false, alertId: null }
  }

  await ensureAlertEndpoint(key)

  const existing = await findAlertId(key, tail)
  if (existing != null) {
    return { ok: true, tail, enabled: true, alertId: String(existing) }
  }

  const res = await fetch(`${FA_BASE}/alerts`, {
    method: 'POST',
    headers: {
      'x-apikey': key,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      ident: tail,
      max_weekly: 200,
      events: {
        departure: true,
        arrival: true,
        cancelled: true,
        diverted: true,
        filed: false,
        out: false,
        off: true,
        on: true,
        in: false,
        hold_start: false,
        hold_end: false,
      },
    }),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    return {
      ok: false,
      tail,
      enabled: true,
      error: `Create alert failed: ${res.status} ${text}`,
    }
  }
  const created = (await res.json().catch(() => ({}))) as { id?: number }
  return {
    ok: true,
    tail,
    enabled: true,
    alertId: created.id != null ? String(created.id) : null,
  }
}

async function ensureAlertEndpoint(key: string) {
  const webhook = Deno.env.get('ADSB_ALERT_WEBHOOK_URL')?.trim()
  if (!webhook) return
  const get = await fetch(`${FA_BASE}/alerts/endpoint`, {
    headers: { 'x-apikey': key, Accept: 'application/json' },
  })
  if (get.ok) {
    const cur = (await get.json().catch(() => ({}))) as {
      url?: string | null
    }
    if (cur.url === webhook) return
  }
  await fetch(`${FA_BASE}/alerts/endpoint`, {
    method: 'PUT',
    headers: {
      'x-apikey': key,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ url: webhook }),
  })
}

async function findAlertId(
  key: string,
  tail: string,
): Promise<number | null> {
  const res = await fetch(`${FA_BASE}/alerts?max_pages=5`, {
    headers: { 'x-apikey': key, Accept: 'application/json' },
  })
  if (!res.ok) return null
  const data = (await res.json().catch(() => ({}))) as {
    alerts?: Array<{ id?: number; ident?: string | null; user_ident?: string | null }>
  }
  const hit = (data.alerts ?? []).find((a) => {
    const idents = [a.ident, a.user_ident]
      .filter(Boolean)
      .map((s) => String(s).toUpperCase())
    return idents.includes(tail)
  })
  return hit?.id ?? null
}

async function positionsRapid(tails: string[]) {
  const apiKey = Deno.env.get('ADSB_RAPIDAPI_KEY')
  if (!apiKey) {
    return tails.map((t) => ({
      ...noData(t),
      error: 'ADSB_RAPIDAPI_KEY not configured',
    }))
  }
  const positions = []
  for (const tail of tails) {
    positions.push(await fetchRapidTail(apiKey, tail))
  }
  return positions
}

async function fetchRapidTail(apiKey: string, tail: string) {
  const reg = encodeURIComponent(tail.replace(/^N/i, 'N').toUpperCase())
  const url = `https://${RAPID_HOST}/v2/registration/${reg}/`
  const res = await fetch(url, {
    headers: {
      'X-RapidAPI-Key': apiKey,
      'X-RapidAPI-Host': RAPID_HOST,
    },
  })
  if (res.status === 403) {
    return {
      ...noData(tail),
      error: 'RapidAPI not subscribed to ADSBexchange-com1',
    }
  }
  if (!res.ok) return noData(tail)
  const data = (await res.json().catch(() => ({}))) as { ac?: Ac[] }
  const ac = data.ac?.[0]
  if (!ac || ac.lat == null || ac.lon == null) return noData(tail)
  const altRaw = ac.alt_baro
  const alt =
    typeof altRaw === 'number'
      ? altRaw
      : altRaw === 'ground'
        ? 0
        : Number(altRaw) || 0
  const gs = Number(ac.gs) || 0
  const seenSec = Number(ac.seen_pos ?? ac.seen ?? 0)
  const seenAt = new Date(Date.now() - Math.max(0, seenSec) * 1000).toISOString()
  const airborne = alt > 0 || gs > 50
  return {
    tail,
    lat: ac.lat,
    lon: ac.lon,
    alt,
    gs,
    seenAt,
    laddBlocked: false,
    lastTakeoffAt: null,
    lastLandingAt: null,
    phase: airborne ? ('airborne' as const) : ('on_ground' as const),
  }
}

function noData(tail: string) {
  return {
    tail,
    lat: 0,
    lon: 0,
    alt: 0,
    gs: 0,
    seenAt: new Date(0).toISOString(),
    // No fix / empty board ≠ LADD. Only AeroAPI `blocked` marks laddBlocked.
    laddBlocked: false,
    lastTakeoffAt: null,
    lastLandingAt: null,
    takeoffIsActual: false,
    landingIsActual: false,
    originIcao: null as string | null,
    destinationIcao: null as string | null,
    phase: 'no_data' as const,
  }
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
