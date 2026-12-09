/**
 * Minute cron fallback: ask Postgres to fire due checkpoints.
 * Prefer the pg_cron job in 0043_checkpoint_server_tick.sql — it does not
 * need this function or an open desk tab.
 *
 * Deploy: supabase functions deploy checkpoint-tick
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!url || !service) {
    return json({ error: 'Supabase env missing' }, 500)
  }

  const sb = createClient(url, service)
  const { data, error } = await sb.rpc('fire_due_checkpoints')
  if (error) {
    console.error('[checkpoint-tick]', error)
    return json({ error: error.message }, 500)
  }
  return json(data ?? { ok: true })
})

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
