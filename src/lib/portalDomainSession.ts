/**
 * Portal sign-in with no backend (local dev and tests): a work email on the
 * list in this browser signs in straight away. The live site never uses this;
 * it emails a code instead (src/lib/portalSignIn.ts).
 */

import {
  resolveAllClientIdsByPortalEmail,
  type PortalDomainClient,
} from '@/domain/portalDomains'
import type { PortalSession } from '@/domain/portalAuth'
import { setPortalClientId, clearPortalClient } from '@/lib/clientOnboardStore'
import { listClients, sameClientId } from '@/lib/clientStore'
import { isSupabaseConfigured } from '@/lib/supabase'
import { listTripsStable } from '@/lib/tripStore'

const DOMAIN_SESSION_KEY = 'onfly.portal.domain_session'

export type PortalDomainSessionStored = {
  email: string
  clientId: string
}

function readStored(): PortalDomainSessionStored | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(DOMAIN_SESSION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as PortalDomainSessionStored
    if (
      typeof parsed?.email !== 'string' ||
      !parsed.email.includes('@') ||
      typeof parsed?.clientId !== 'string' ||
      !parsed.clientId
    ) {
      return null
    }
    return {
      email: parsed.email.trim().toLowerCase(),
      clientId: parsed.clientId,
    }
  } catch {
    return null
  }
}

function writeStored(session: PortalDomainSessionStored): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(DOMAIN_SESSION_KEY, JSON.stringify(session))
  } catch {
    /* ignore */
  }
}

export function clearPortalDomainSession(): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.removeItem(DOMAIN_SESSION_KEY)
  } catch {
    /* ignore */
  }
}

export function readPortalDomainSession(): PortalSession | null {
  const stored = readStored()
  if (!stored) return null
  return {
    userId: `domain:${stored.email}`,
    email: stored.email,
    clientId: stored.clientId,
  }
}

function clientsHere(): PortalDomainClient[] {
  return listClients().map((c) => ({
    id: c.id,
    name: c.name,
    email: c.email,
    invoice_email: c.invoice_email,
    contacts: c.contacts.map((x) => ({ email: x.email })),
    profile: {
      allowed_email_domains: c.profile.allowed_email_domains ?? null,
      portal_people_only: c.profile.portal_people_only ?? null,
      website: c.profile.website ?? null,
      bases: c.profile.bases?.map((b) => ({
        emails: b.emails,
        supervisor_emails: b.supervisor_emails,
        stores_emails: b.stores_emails,
      })),
    },
  }))
}

/** On several companies: the one with a trip going, else the first. */
function pickPortalClientId(ids: string[]): string {
  if (ids.length < 2) return ids[0]!
  const open = listTripsStable().filter((t) => !['closed', 'lost', 'cancelled'].includes(t.state))
  return ids.find((id) => open.some((t) => sameClientId(t.client_id, id))) ?? ids[0]!
}

/**
 * Sign in with a work email.
 * Routes to the matching client when the address (or its domain) is verified.
 * Optional `expectedClientId` locks login to a company portal link (`/portal/c/:slug`).
 */
export async function signInPortalByWorkEmail(
  email: string,
  opts?: { expectedClientId?: string | null },
): Promise<PortalSession> {
  const addr = email.trim().toLowerCase()
  if (!addr.includes('@')) {
    throw new Error('Enter a work email')
  }

  if (isSupabaseConfigured) throw new Error('Sign in with the code from your email')
  let candidateIds = resolveAllClientIdsByPortalEmail(addr, clientsHere())
  if (!candidateIds.length) {
    throw new Error(
      'This email is not verified for portal access. Contact OnFly if you need access.',
    )
  }

  const expected = (opts?.expectedClientId ?? '').trim()
  if (expected) {
    const allowed = candidateIds.filter((id) => sameClientId(id, expected))
    if (!allowed.length) {
      throw new Error(
        'That email is not on this company portal. Use your company work email, or open the general portal login.',
      )
    }
    candidateIds = allowed
  }

  const clientId = pickPortalClientId(candidateIds)
  const stored: PortalDomainSessionStored = { email: addr, clientId }
  writeStored(stored)
  setPortalClientId(clientId)

  return {
    userId: `domain:${addr}`,
    email: addr,
    clientId,
  }
}

/** Drop domain session + portal client id (called from endPortalSession). */
export function endPortalDomainSession(): void {
  clearPortalDomainSession()
  clearPortalClient()
}
