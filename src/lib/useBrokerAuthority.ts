/**
 * React hooks over the freight broker authority setting. Kept apart from the
 * store so non-React code (the trip store, email builders) can read the
 * setting without pulling React in.
 */

import { useEffect, useSyncExternalStore } from 'react'
import { groundQuotesAllowed, type BrokerAuthority } from '@/domain/brokerAuthority'
import {
  getBrokerAuthority,
  hydrateBrokerAuthority,
  subscribeBrokerAuthority,
} from '@/lib/brokerAuthorityStore'

/** Is the switch on (ground-only jobs may be shown too)? Asks the database once per page load. */
export function useGroundQuotesAllowed(): boolean {
  const authority = useSyncExternalStore(subscribeBrokerAuthority, getBrokerAuthority, getBrokerAuthority)
  useEffect(() => {
    void hydrateBrokerAuthority()
  }, [])
  return groundQuotesAllowed(authority)
}

export function useBrokerAuthority(): BrokerAuthority {
  const authority = useSyncExternalStore(subscribeBrokerAuthority, getBrokerAuthority, getBrokerAuthority)
  useEffect(() => {
    void hydrateBrokerAuthority()
  }, [])
  return authority
}
