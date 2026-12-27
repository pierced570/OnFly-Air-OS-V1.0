/**
 * Background beat for aircraft tracking. The database calls this every three
 * minutes (see schedule_adsb_tick in 0044_free_adsb_feed.sql); it asks
 * adsb-positions to look at watched tails and run the nationwide sweep when
 * it is due.
 *
 * Open on purpose (deploy with verify_jwt off) so the database can call it
 * without holding a key. That is safe: the work it triggers is rate-limited
 * and capped by the daily allowance inside adsb-positions, so calling this a
 * thousand times costs no more than calling it once.
 *
 * Deploy: npx supabase functions deploy adsb-tick --no-verify-jwt --project-ref <ref>
 */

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
  if (!url || !service) return json({ error: 'Supabase env missing' }, 500)

  try {
    const res = await fetch(`${url}/functions/v1/adsb-positions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${service}`,
        apikey: service,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'tick' }),
      signal: AbortSignal.timeout(50_000),
    })
    const data = await res.json().catch(() => ({}))
    return json(data, res.ok ? 200 : 502)
  } catch (e) {
    console.error('[adsb-tick]', e)
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
