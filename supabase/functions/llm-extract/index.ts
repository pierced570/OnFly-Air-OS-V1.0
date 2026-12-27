/**
 * LLM helpers — Anthropic Claude (preferred) with optional OpenAI fallback.
 * Secrets: ANTHROPIC_API_KEY (preferred), OPENAI_API_KEY (legacy fallback)
 * Optional: ANTHROPIC_MODEL (default claude-sonnet-5-6)
 *
 * Modes: extract_trip, plain_english, extract_d085 (all take `text`), and
 * extract_invoice (takes `text`, a `file`, or both; see ./invoice.ts, which
 * has its own default model for when ANTHROPIC_MODEL is not set).
 *
 * Deploy: npm run deploy:vendors
 */

import { extractInvoice, type InvoiceRequest } from './invoice.ts'

/** Used when ANTHROPIC_MODEL is not set, or names a model that no longer exists. */
const DEFAULT_MODEL = 'claude-sonnet-5-6'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
}

type Body = {
  mode: 'extract_trip' | 'plain_english' | 'extract_d085'
  text: string
  context?: string
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }
  try {
    if (req.method !== 'POST') return json({ error: 'POST required' }, 405)
    if (!req.headers.get('Authorization')) {
      return json({ error: 'Missing Authorization' }, 401)
    }

    const anthropicKey = Deno.env.get('ANTHROPIC_API_KEY')
    const openaiKey = Deno.env.get('OPENAI_API_KEY')
    if (!anthropicKey && !openaiKey) {
      return json({ error: 'ANTHROPIC_API_KEY not configured' }, 500)
    }

    const body = (await req.json()) as Body | InvoiceRequest
    if (body.mode === 'extract_invoice') {
      const out = await extractInvoice(body, {
        anthropic: anthropicKey
          ? { apiKey: anthropicKey, model: Deno.env.get('ANTHROPIC_MODEL') }
          : null,
        openaiJson: openaiKey
          ? (system, user) => openaiChat(openaiKey, system, user, true)
          : null,
        fetch: (url, init) => fetch(url, init),
      })
      return json(out.body, out.status)
    }
    const text = String(body.text ?? '').trim()
    if (!text) return json({ error: 'text required' }, 400)
    const mode = body.mode ?? 'extract_trip'

    const complete = anthropicKey
      ? (system: string, user: string, jsonMode: boolean) =>
          anthropicChat(anthropicKey, system, user, jsonMode)
      : (system: string, user: string, jsonMode: boolean) =>
          openaiChat(openaiKey!, system, user, jsonMode)

    if (mode === 'plain_english') {
      const out = await complete(
        'You rewrite aviation NOTAMs and weather notes into short plain English for charter dispatchers. No fluff. Keep numbers and ICAOs.',
        body.context ? `Context: ${body.context}\n\nText:\n${text}` : text,
        false,
      )
      return json({ text: out, provider: anthropicKey ? 'anthropic' : 'openai' })
    }

    if (mode === 'extract_d085') {
      const raw = await complete(
        `Extract aircraft from an FAA D085 / ops specs listing.
Return JSON: { "aircraft": [ { "tail": "N123AB", "type_name": "King Air 200" } ] }
Rules: US N-numbers only; type_name = make/model as written; skip duplicates; omit rows without a tail.
Reply JSON only.`,
        text.slice(0, 20000),
        true,
      )
      let parsed: { aircraft?: unknown }
      try {
        parsed = JSON.parse(raw)
      } catch {
        const m = raw.match(/\{[\s\S]*\}/)
        parsed = m ? JSON.parse(m[0]) : { aircraft: [] }
      }
      const aircraft = Array.isArray(parsed.aircraft)
        ? parsed.aircraft
            .map((row) => {
              const r = row as { tail?: string; type_name?: string; type?: string }
              return {
                tail: String(r.tail ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''),
                type_name: String(r.type_name ?? r.type ?? '').trim(),
              }
            })
            .filter((r) => r.tail.startsWith('N'))
        : []
      return json({
        aircraft,
        provider: anthropicKey ? 'anthropic' : 'openai',
      })
    }

    const raw = await complete(
      `Extract a charter/air-freight trip request as JSON with keys:
client_name, pieces_text, origin_text, destination_text, stop_texts (string[]|null), ready_local, deadline_local,
hazmat (boolean), asap (boolean), pax_count (number|null), payload_kind ("cargo"|"pax"|"both"),
notes.
Rules: origin_text/destination_text keep IATA or ICAO when written (e.g. CVG, HPN, KCAK).
Treat en-dash/em-dash/hyphen lanes like "CVG – HPN" as origin→destination.
Multi-stop narrative (Pickup GSP / then in CVG / drop off in MHT) → stop_texts=["GSP","CVG","MHT"] in order, origin_text=first, destination_text=last.
Defaults: one-way unless round-trip/return is said; asap=true and assume today unless a clock time or day is noted (ASAP/AOG/hot also → asap=true).
Do NOT extract PO numbers or reposition/repo times.
Techs/engineers/mechanics → pax_count (not cargo). e.g. "2 Techs + Parts" → pax_count=2, pieces_text omit or only real cargo dims, payload_kind="pax" (or "both" if cargo dims present).
If tools/tooling mentioned → pieces_text="standard tooling 1 piece 12x12x12 @ 50", payload_kind cargo or both with pax.
client_name = company on first line when obvious (e.g. PSA) — do not treat the client name as an airport stop.
Use null/omit when unknown. ready_local/deadline_local as local ISO-like strings if present. Reply JSON only.`,
      text.slice(0, 12000),
      true,
    )
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(raw)
    } catch {
      const m = raw.match(/\{[\s\S]*\}/)
      parsed = m ? JSON.parse(m[0]) : { notes: 'parse_failed', raw_model: raw }
    }
    return json({
      ...parsed,
      raw: text,
      provider: anthropicKey ? 'anthropic' : 'openai',
    })
  } catch (e) {
    console.error('[llm-extract]', e)
    return json(
      { error: e instanceof Error ? e.message : String(e) },
      500,
    )
  }
})

async function anthropicChat(
  apiKey: string,
  system: string,
  user: string,
  jsonMode: boolean,
): Promise<string> {
  const override = Deno.env.get('ANTHROPIC_MODEL')?.trim()
  const ask = (model: string) =>
    fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model,
        // Current models always think first, and thinking shares this budget.
        max_tokens: 8000,
        system: jsonMode
          ? `${system}\n\nRespond with a single JSON object only.`
          : system,
        messages: [{ role: 'user', content: user }],
      }),
    })
  let res = await ask(override || DEFAULT_MODEL)
  // The model named in ANTHROPIC_MODEL is gone (retired, or mistyped): use the
  // built-in one instead of failing every read.
  if (override && override !== DEFAULT_MODEL && res.status === 404) {
    res = await ask(DEFAULT_MODEL)
  }
  const payload = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(
      (payload as { error?: { message?: string } })?.error?.message ??
        `Anthropic HTTP ${res.status}`,
    )
  }
  const blocks = (payload as { content?: { type?: string; text?: string }[] })
    .content ?? []
  return blocks
    .filter((b) => b.type === 'text' && b.text)
    .map((b) => b.text!)
    .join('\n')
}

async function openaiChat(
  apiKey: string,
  system: string,
  user: string,
  jsonMode: boolean,
): Promise<string> {
  const model = Deno.env.get('OPENAI_MODEL') ?? 'gpt-4o-mini'
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
    }),
  })
  const payload = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(
      (payload as { error?: { message?: string } })?.error?.message ??
        `OpenAI HTTP ${res.status}`,
    )
  }
  return String(
    (payload as { choices?: { message?: { content?: string } }[] })
      ?.choices?.[0]?.message?.content ?? '',
  )
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
