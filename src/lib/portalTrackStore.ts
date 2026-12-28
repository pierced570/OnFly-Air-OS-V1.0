/**
 * Portal track magic links — session Map + localStorage (mock/demo) +
 * durable Supabase portal_track_tokens.
 */

import { canPersist, db, safeQuery } from '@/lib/db/client'

export type PortalTrackRow = {
  token: string
  tripId: string
  email: string
  createdAt: string
}

const STORAGE_KEY = 'onfly.portal.trackTokens.v1'
const byToken = new Map<string, PortalTrackRow>()

function readStored(): PortalTrackRow[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const rows = JSON.parse(raw) as PortalTrackRow[]
    if (!Array.isArray(rows)) return []
    return rows.filter(
      (r) => r && typeof r.token === 'string' && typeof r.tripId === 'string',
    )
  } catch {
    return []
  }
}

function writeStored(): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...byToken.values()]))
  } catch {
    /* private mode */
  }
}

function remember(row: PortalTrackRow): void {
  byToken.set(row.token, row)
  writeStored()
}

function hydrateFromStorage(): void {
  if (byToken.size) return
  for (const row of readStored()) byToken.set(row.token, row)
}

hydrateFromStorage()

export function createPortalTrackToken(opts: {
  tripId: string
  email: string
}): string {
  const email = opts.email.trim().toLowerCase()
  hydrateFromStorage()
  // One link per trip and recipient in this browser. Asking again gives the
  // same link back, so opening a trip over and over does not store a new
  // token each time. The save below is an upsert, so repeating it is safe
  // and still covers a first save that did not get through.
  let token = ''
  for (const row of byToken.values()) {
    if (row.tripId === opts.tripId && row.email === email) {
      token = row.token
      break
    }
  }
  if (!token) {
    token = crypto.randomUUID().replace(/-/g, '')
    remember({
      token,
      tripId: opts.tripId,
      email,
      createdAt: new Date().toISOString(),
    })
  }
  void import('@/lib/db/persistTrip').then((m) =>
    m.persistPortalTrackToken({
      token,
      tripId: opts.tripId,
      email,
    }),
  )
  return token
}

export function getPortalTrackTripId(token: string): string | null {
  hydrateFromStorage()
  return byToken.get(token)?.tripId ?? null
}

export function getPortalTrackRow(token: string): PortalTrackRow | null {
  hydrateFromStorage()
  return byToken.get(token) ?? null
}

/** Resolve token from session, local demo storage, or Supabase (survives refresh). */
export async function resolvePortalTrackTripId(
  token: string,
): Promise<string | null> {
  const local = getPortalTrackTripId(token)
  if (local) return local
  if (!canPersist() || !token.trim()) return null

  const row = await safeQuery<{ trip_id: string }>('portal_track_tokens', () =>
    db()
      .from('portal_track_tokens')
      .select('trip_id')
      .eq('token', token)
      .maybeSingle(),
  )
  if (row && typeof row === 'object' && 'trip_id' in row) {
    const tripId = String(row.trip_id)
    remember({
      token,
      tripId,
      email: '',
      createdAt: new Date().toISOString(),
    })
    return tripId
  }

  // SECURITY DEFINER fallback when token table RLS differs
  const viaRpc = await safeQuery<{ id: string }[]>('portal_trip_by_token', () =>
    db().rpc('portal_trip_by_token', { p_token: token }),
  )
  if (Array.isArray(viaRpc) && viaRpc[0]?.id) {
    const tripId = String(viaRpc[0].id)
    remember({
      token,
      tripId,
      email: '',
      createdAt: new Date().toISOString(),
    })
    return tripId
  }
  return null
}
