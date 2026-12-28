/**
 * Which external doors are live vs still waiting on vendor wiring.
 */

import {
  isLiveCommsConfigured,
  isRealCommsEnabled,
} from '@/adapters/comms'
import { isLiveEmailConfigured, isRealEmailEnabled } from '@/adapters/email'
import { isRealLlmEnabled } from '@/adapters/llm'
import { isRealMapsEnabled } from '@/adapters/maps'
import { isRealAdsbEnabled } from '@/adapters/adsb'
import { isRealQbEnabled } from '@/adapters/accounting'
import { adapterMode } from '@/adapters/types'
import { isSupabaseConfigured } from '@/lib/supabase'

export type AdapterDoorStatus = {
  id: string
  label: string
  state: 'live' | 'mock' | 'blocked'
  detail: string
}

export function listAdapterDoorStatus(): AdapterDoorStatus[] {
  const mapbox = Boolean(
    (import.meta.env.VITE_MAPBOX_TOKEN as string | undefined)?.trim(),
  )
  const wx = adapterMode('VITE_WX_ADAPTER', 'real') === 'real'

  return [
    {
      id: 'supabase',
      label: 'Supabase',
      state: isSupabaseConfigured ? 'live' : 'blocked',
      detail: isSupabaseConfigured
        ? 'URL + anon key'
        : 'Set VITE_SUPABASE_URL / ANON_KEY',
    },
    {
      id: 'email',
      label: 'Email (Resend)',
      state: isLiveEmailConfigured()
        ? 'live'
        : isRealEmailEnabled()
          ? 'blocked'
          : 'mock',
      detail: isLiveEmailConfigured()
        ? 'send-email edge'
        : 'Needs Supabase + RESEND_API_KEY secret',
    },
    {
      id: 'maps',
      label: 'Maps (Mapbox)',
      state: isRealMapsEnabled() && mapbox ? 'live' : mapbox ? 'mock' : 'blocked',
      detail:
        isRealMapsEnabled() && mapbox
          ? 'Directions live'
          : 'VITE_MAPBOX_TOKEN + VITE_MAPS_ADAPTER=real',
    },
    {
      id: 'llm',
      label: 'LLM (Claude)',
      state:
        isRealLlmEnabled() && isSupabaseConfigured
          ? 'live'
          : isRealLlmEnabled()
            ? 'blocked'
            : 'mock',
      detail:
        isRealLlmEnabled() && isSupabaseConfigured
          ? 'llm-extract · D085 + intake'
          : 'ANTHROPIC_API_KEY on edge + VITE_LLM_ADAPTER=real',
    },
    {
      id: 'wx',
      label: 'WX METAR/TAF',
      state: wx ? 'live' : 'mock',
      detail: wx
        ? 'aviationweather.gov · VFR/MVFR/IFR/LIFR'
        : 'VITE_WX_ADAPTER=real',
    },
    {
      id: 'adsb',
      label: 'Aircraft tracking (adsb.lol open feed)',
      state: isRealAdsbEnabled() && isSupabaseConfigured
        ? 'live'
        : isRealAdsbEnabled()
          ? 'blocked'
          : 'mock',
      detail: isRealAdsbEnabled() && isSupabaseConfigured
        ? 'Free open-data feed (adsb.lol, ODbL) through adsb-positions — no charge per request. Daily allowance of about 450 requests; a free adsb.lol key (ADSBLOL_API_KEY edge secret) raises it to about 950. Each live tail is asked once a minute at most; the whole directory is swept about every 5 minutes. Positions say where an aircraft was seen, never that it is available.'
        : isRealAdsbEnabled()
          ? 'Set VITE_SUPABASE_* and deploy adsb-positions. No key is needed: the free feed is the default. A free adsb.lol key (ADSBLOL_API_KEY) raises the daily allowance.'
          : 'Mock — no live positions. VITE_ADSB_ADAPTER=real turns on the free open-data feed (adsb.lol, ODbL): no charge per request, daily allowance of about 450 requests, more with a free key.',
    },
    {
      id: 'comms',
      label: 'SMS + desk ring (RingCentral)',
      state: isLiveCommsConfigured()
        ? 'live'
        : isRealCommsEnabled()
          ? 'blocked'
          : 'mock',
      detail: isLiveCommsConfigured()
        ? 'send-sms + ring-desk · RINGCENTRAL_* secrets'
        : isRealCommsEnabled()
          ? 'Set VITE_SUPABASE_* + deploy send-sms / ring-desk with RC JWT'
          : 'Deploy send-sms + ring-desk + RINGCENTRAL_* secrets; set VITE_COMMS_ADAPTER=real',
    },
    {
      id: 'qb',
      label: 'QuickBooks',
      state: isRealQbEnabled() && isSupabaseConfigured
        ? 'live'
        : isRealQbEnabled()
          ? 'blocked'
          : 'mock',
      detail:
        isRealQbEnabled() && isSupabaseConfigured
          ? 'quickbooks-api · OAuth + branded Resend PDF'
          : 'Switched off on purpose. Nothing in this app talks to QuickBooks until the owner says to start posting.',
    },
  ]
}
