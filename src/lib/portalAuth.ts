/**
 * Portal session: who the portal is open for in this browser.
 *
 * Live: a code emailed to the client (src/lib/portalSignIn.ts). With no
 * backend (local dev) there is nothing to check a code against, so a work
 * email on the built-in list signs in straight away.
 * Guest track memory and the portal client id clear together on sign-out so
 * home, track and login stay one loop.
 */

import { updateClient } from '@/lib/clientStore'
import { clearPortalGuestTrack } from '@/lib/portalGuestTrack'
import { endPortalDomainSession, readPortalDomainSession } from '@/lib/portalDomainSession'
import { getPortalClient } from '@/lib/clientOnboardStore'
import {
  endPortalSignIn,
  fetchPortalTrips,
  portalSignInMessage,
  readPortalSignIn,
  refreshPortalSignIn,
  sendPortalAccount,
  subscribePortalSignIn,
  type PortalAccountPatch,
} from '@/lib/portalSignIn'
import { isSupabaseConfigured } from '@/lib/supabase'
import { mapPortalTripRow, type PortalSession, type PortalTripCard } from '@/domain/portalAuth'

let checked = false

export async function getPortalAuthSession(): Promise<PortalSession | null> {
  if (!isSupabaseConfigured) return readPortalDomainSession()
  const session = readPortalSignIn()
  // Open at once; ask the server once per page load whether it still stands.
  if (session && !checked) {
    checked = true
    void refreshPortalSignIn()
  }
  return session
}

/** Told whenever someone signs in, signs out, or the server ends the sign-in. */
export function subscribePortalAuth(
  onChange: (session: PortalSession | null) => void,
): () => void {
  return isSupabaseConfigured ? subscribePortalSignIn(onChange) : () => {}
}

/** The company's trips that are still going. Never cost, margin or operator. */
export async function listPortalTripsForSession(): Promise<PortalTripCard[]> {
  return isSupabaseConfigured ? (await fetchPortalTrips('active')).map(mapPortalTripRow) : []
}

/** The company's past trips: delivered, invoiced, closed, lost or cancelled. */
export async function listPortalHistoryForSession(): Promise<PortalTripCard[]> {
  return isSupabaseConfigured ? (await fetchPortalTrips('history')).map(mapPortalTripRow) : []
}

/** Save account details where the desk sees them. Returns what went wrong, or null. */
export async function savePortalAccount(patch: PortalAccountPatch): Promise<string | null> {
  if (isSupabaseConfigured) {
    const reason = await sendPortalAccount(patch)
    if (!reason) return null
    return reason === 'signed_out'
      ? 'You have been signed out. Sign in again to save.'
      : portalSignInMessage({ ok: false, reason })
  }
  const client = getPortalClient()
  if (!client) return 'No company is linked to this email yet.'
  const { invoice_email, ...profile } = patch
  updateClient(client.id, { invoice_email, profile: { ...client.profile, ...profile } })
  return null
}

/**
 * Sign out of the portal on this device. A dispatcher signed in to the desk
 * in the same browser stays signed in.
 */
export async function endPortalSession(): Promise<void> {
  endPortalDomainSession()
  clearPortalGuestTrack()
  await endPortalSignIn()
}

/** After a company link succeeds, drop guest memory: the company list is the source of truth. */
export function promotePortalGuestToSignedIn(): void {
  clearPortalGuestTrack()
}

export { signInPortalByWorkEmail } from '@/lib/portalDomainSession'
