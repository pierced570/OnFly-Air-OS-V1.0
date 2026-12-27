/**
 * Portal session — domain work-email sign-in (no magic link) + optional Supabase session.
 * Guest track memory + portal client id clear together on sign-out so
 * home ↔ track ↔ login stay one loop.
 */

import { clearPortalGuestTrack } from '@/lib/portalGuestTrack'
import {
  endPortalDomainSession,
  readPortalDomainSession,
} from '@/lib/portalDomainSession'
import { supabase, isSupabaseConfigured } from '@/lib/supabase'
import {
  mapPortalTripRow,
  portalEmailFromUser,
  type PortalSession,
  type PortalTripCard,
} from '@/domain/portalAuth'

export async function getPortalAuthSession(): Promise<PortalSession | null> {
  const domain = readPortalDomainSession()
  if (domain?.clientId) return domain

  if (!isSupabaseConfigured || !supabase) return null
  const { data } = await supabase.auth.getSession()
  const user = data.session?.user
  if (!user) return null
  const email = portalEmailFromUser(user)
  const linked = await ensurePortalUserLinked()
  return {
    userId: user.id,
    email,
    clientId: linked?.client_id ?? null,
  }
}

/**
 * Live portal auth — fires on Supabase session changes (legacy OTP exchange, refresh, sign-out).
 * Domain sign-in updates session via setSession on the landing form.
 */
export function subscribePortalAuth(
  onChange: (session: PortalSession | null) => void,
): () => void {
  if (!isSupabaseConfigured || !supabase) {
    return () => {}
  }
  const {
    data: { subscription },
  } = supabase.auth.onAuthStateChange((event, authSession) => {
    // INITIAL_SESSION is covered by getPortalAuthSession on mount.
    if (event === 'INITIAL_SESSION') return
    void (async () => {
      // Prefer an active domain session over a bare Supabase auth row.
      const domain = readPortalDomainSession()
      if (domain?.clientId) {
        onChange(domain)
        return
      }
      if (!authSession?.user) {
        onChange(null)
        return
      }
      const email = portalEmailFromUser(authSession.user)
      const linked = await ensurePortalUserLinked()
      onChange({
        userId: authSession.user.id,
        email,
        clientId: linked?.client_id ?? null,
      })
    })()
  })
  return () => subscription.unsubscribe()
}

export async function ensurePortalUserLinked(): Promise<{
  client_id: string
  contact_email: string
} | null> {
  if (!isSupabaseConfigured || !supabase) return null
  const { data, error } = await supabase.rpc('link_portal_user')
  if (error) {
    console.warn('[portal] link_portal_user', error.message)
    return null
  }
  if (!data || typeof data !== 'object') return null
  const row = data as { client_id?: string; contact_email?: string }
  if (!row.client_id) return null
  return {
    client_id: String(row.client_id),
    contact_email: String(row.contact_email ?? ''),
  }
}

/** Active trips for the signed-in portal client (RLS-scoped when authenticated). */
export async function listPortalTripsForSession(): Promise<PortalTripCard[]> {
  if (!isSupabaseConfigured || !supabase) return []
  const domain = readPortalDomainSession()
  if (domain?.email) {
    // Domain sign-in has no auth.uid — RLS cannot scope portal_trips.
    // SECURITY DEFINER RPC verifies the work email, then returns safe cards
    // for authorized companies and client-facing participant matches.
    const { data, error } = await supabase.rpc('portal_trips_for_work_email', {
      p_email: domain.email,
    })
    if (error) {
      console.warn('[portal] portal_trips_for_work_email', error.message)
      return []
    }
    return ((data ?? []) as Record<string, unknown>[]).map((r) =>
      mapPortalTripRow(r),
    )
  }
  await ensurePortalUserLinked()
  const { data, error } = await supabase
    .from('portal_trips')
    .select(
      'id,ref,state,lane_label,payload_summary,ready_label,updated_at,po_number,code',
    )
    .not('state', 'in', '("closed","lost","cancelled")')
    .order('ref', { ascending: false })
    .limit(50)
  if (error) {
    console.warn('[portal] portal_trips', error.message)
    return []
  }
  return (data ?? []).map((r) => mapPortalTripRow(r as Record<string, unknown>))
}

/**
 * Past trips for the signed-in portal client (delivered / invoiced / closed…).
 * Powers History — POs + invoices hub. Never returns cost/margin/operator.
 */
export async function listPortalHistoryForSession(): Promise<PortalTripCard[]> {
  if (!isSupabaseConfigured || !supabase) return []
  const domain = readPortalDomainSession()
  if (domain?.email) {
    const { data, error } = await supabase.rpc(
      'portal_trip_history_for_work_email',
      { p_email: domain.email },
    )
    if (error) {
      console.warn('[portal] portal_trip_history_for_work_email', error.message)
      return []
    }
    return ((data ?? []) as Record<string, unknown>[]).map((r) =>
      mapPortalTripRow(r),
    )
  }
  await ensurePortalUserLinked()
  const { data, error } = await supabase
    .from('portal_trips')
    .select(
      'id,ref,state,lane_label,payload_summary,ready_label,updated_at,po_number,code',
    )
    .in('state', ['delivered', 'invoiced', 'closed', 'lost', 'cancelled'])
    .order('ref', { ascending: false })
    .limit(100)
  if (error) {
    console.warn('[portal] portal_trips.history', error.message)
    return []
  }
  return (data ?? []).map((r) => mapPortalTripRow(r as Record<string, unknown>))
}

export async function signOutPortal(): Promise<void> {
  if (!supabase) return
  // This device only: a staff member signed in elsewhere stays signed in.
  await supabase.auth.signOut({ scope: 'local' })
}

/** Sign out and drop guest track + domain/local portal client so landing shows again. */
export async function endPortalSession(): Promise<void> {
  await signOutPortal()
  endPortalDomainSession()
  clearPortalGuestTrack()
}

/** After a company link succeeds, drop guest memory — company list is source of truth. */
export function promotePortalGuestToSignedIn(): void {
  clearPortalGuestTrack()
}

export { signInPortalByWorkEmail } from '@/lib/portalDomainSession'
