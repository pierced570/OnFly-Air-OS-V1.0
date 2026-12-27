/**
 * "Freight broker authority confirmed" — a staff setting, off by default.
 *
 * Stored like the other staff settings: this browser first, then a
 * best-effort copy to the database so the whole desk (and the client portal,
 * which can only ask one yes/no question) agree. Until the database side
 * exists the setting lives in the browser it was set in, and every customer
 * surface stays on the safe side: off.
 */

import { useEffect, useSyncExternalStore } from 'react'
import {
  BROKER_AUTHORITY_OFF,
  groundQuotesAllowed,
  normalizeBrokerAuthority,
  type BrokerAuthority,
} from '@/domain/brokerAuthority'
import { getSession } from '@/lib/staffStore'

const STORAGE_KEY = 'onfly.brokerAuthority.v1'
const SETTING_KEY = 'freight_broker_authority'

const listeners = new Set<() => void>()
let cached: BrokerAuthority = loadLocal()
let remoteAsked = false

function loadLocal(): BrokerAuthority {
  try {
    if (typeof localStorage === 'undefined') return BROKER_AUTHORITY_OFF
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? normalizeBrokerAuthority(JSON.parse(raw)) : BROKER_AUTHORITY_OFF
  } catch {
    return BROKER_AUTHORITY_OFF
  }
}

function persistLocal(): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cached))
  } catch {
    /* ignore quota */
  }
}

function bump(): void {
  for (const l of listeners) l()
}

export function subscribeBrokerAuthority(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function getBrokerAuthority(): BrokerAuthority {
  return cached
}

/** May ground transport be shown to customers right now? */
export function groundQuotesAllowedNow(): boolean {
  return groundQuotesAllowed(cached)
}

/** Staff flip the switch. Stamps who and when (UTC). */
export function setBrokerAuthorityConfirmed(confirmed: boolean): BrokerAuthority {
  cached = {
    confirmed,
    by: getSession()?.name ?? 'Staff',
    at: new Date().toISOString(),
  }
  persistLocal()
  bump()
  void flushToDb()
  return cached
}

async function flushToDb(): Promise<void> {
  try {
    const { supabase, isSupabaseConfigured } = await import('@/lib/supabase')
    if (!isSupabaseConfigured || !supabase) return
    const { error } = await supabase.from('staff_settings').upsert(
      {
        key: SETTING_KEY,
        value: { confirmed: cached.confirmed },
        updated_by: cached.by,
        updated_at: cached.at,
      },
      { onConflict: 'key' },
    )
    if (error) console.warn('[broker_authority] persist skipped:', error.message)
  } catch (e) {
    console.warn('[broker_authority] persist failed', e)
  }
}

/**
 * Ask the database the one yes/no question. Safe for the client portal: the
 * function returns a single boolean and nothing else. Any failure leaves the
 * local answer alone (off unless this browser turned it on).
 */
export async function hydrateBrokerAuthority(): Promise<void> {
  if (remoteAsked) return
  remoteAsked = true
  try {
    const { supabase, isSupabaseConfigured } = await import('@/lib/supabase')
    if (!isSupabaseConfigured || !supabase) return
    const { data, error } = await supabase.rpc('freight_broker_authority_confirmed')
    if (error || typeof data !== 'boolean') return
    if (data === cached.confirmed) return
    cached = { confirmed: data, by: cached.by, at: cached.at }
    persistLocal()
    bump()
  } catch {
    /* stay on the local answer */
  }
}

/** Live value for a component; asks the database once per page load. */
export function useGroundQuotesAllowed(): boolean {
  const authority = useSyncExternalStore(subscribeBrokerAuthority, getBrokerAuthority, getBrokerAuthority)
  useEffect(() => {
    void hydrateBrokerAuthority()
  }, [])
  return groundQuotesAllowed(authority)
}

export function useBrokerAuthority(): BrokerAuthority {
  return useSyncExternalStore(subscribeBrokerAuthority, getBrokerAuthority, getBrokerAuthority)
}

export function __resetBrokerAuthorityForTests(): void {
  cached = BROKER_AUTHORITY_OFF
  remoteAsked = false
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* ignore */
  }
  bump()
}
