/**
 * Which client this browser's portal is open for.
 * (New clients come in through the /client form: see clientFormSend.ts.)
 */

import { getClient, type ClientProfile } from '@/lib/clientStore'

const PORTAL_CLIENT_KEY = 'onfly.portal.client_id'

export function getPortalClientId(): string | null {
  if (typeof localStorage === 'undefined') return null
  try {
    return localStorage.getItem(PORTAL_CLIENT_KEY)
  } catch {
    return null
  }
}

export function setPortalClientId(id: string): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(PORTAL_CLIENT_KEY, id)
  } catch {
    /* ignore */
  }
}

export function getPortalClient(): ClientProfile | undefined {
  const id = getPortalClientId()
  return id ? getClient(id) : undefined
}

export function clearPortalClient(): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.removeItem(PORTAL_CLIENT_KEY)
  } catch {
    /* ignore */
  }
}
