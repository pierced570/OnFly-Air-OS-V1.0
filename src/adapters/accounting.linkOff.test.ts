/**
 * Guard for the owner's switch: while QUICKBOOKS_LINK_ON is false the app
 * must never reach the QuickBooks server functions, even when the build
 * settings ask for the real adapter.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.fn()

vi.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: { functions: { invoke: (...args: unknown[]) => invoke(...args) } },
}))

import {
  QUICKBOOKS_LINK_ON,
  createAccountingAdapter,
  isRealQbEnabled,
} from '@/adapters/accounting'

afterEach(() => {
  vi.unstubAllEnvs()
  invoke.mockReset()
})

describe('QuickBooks link switched off', () => {
  it('is off', () => {
    expect(QUICKBOOKS_LINK_ON).toBe(false)
  })

  it.each(['VITE_QB_ADAPTER', 'VITE_ACCOUNTING_PROVIDER'])(
    'ignores %s=real and stays on the stand-in',
    async (key) => {
      vi.stubEnv(key, 'real')
      expect(isRealQbEnabled()).toBe(false)

      const acct = createAccountingAdapter()
      const status = await acct.getConnectionStatus()
      expect(status.connected).toBe(false)

      await acct.getDashboardStats()
      const customerId = await acct.ensureCustomer('Made Up Client')
      expect(customerId.startsWith('mock-')).toBe(true)
      await acct.invoiceStatus('mock-inv-1')
      await acct.getLastPoNumeric('Made Up Client')

      expect(invoke).not.toHaveBeenCalled()
    },
  )
})
