/**
 * The `extract_invoice` mode of the llm-extract edge function, run against a
 * made-up network. Nothing here leaves the machine. Names, numbers and keys
 * are invented.
 */

import { describe, expect, it } from 'vitest'
import {
  INVOICE_DEFAULT_MODEL,
  INVOICE_FILE_MAX_BYTES,
  INVOICE_IMAGE_MAX_BYTES,
  INVOICE_PROMPT,
  extractInvoice,
  invoiceFields,
  type InvoiceDeps,
} from '../../../supabase/functions/llm-extract/invoice.ts'
import { INVOICE_FILE_MAX_BYTES as APP_FILE_MAX, INVOICE_IMAGE_MAX_BYTES as APP_IMAGE_MAX } from './invoiceAssist'

type Call = { url: string; headers: Record<string, string>; body: Record<string, unknown> }

const GOOD_REPLY = {
  operator_name: 'Acme Air Charter LLC',
  po_text: 'ZQ-77001',
  tail: 'N123ZQ',
  invoice_number: 'INV-0077',
  amount_cents: 500_000,
  due_date: '2030-07-01',
}

const message = (text: string, stop_reason = 'end_turn') => ({
  status: 200,
  json: { stop_reason, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }] },
})

/** A stand-in for the Anthropic API: answers in order, records what it was sent. */
function network(...answers: { status: number; json: unknown }[]) {
  const calls: Call[] = []
  const fetchFn: InvoiceDeps['fetch'] = async (url, init) => {
    calls.push({
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
    })
    const answer = answers[Math.min(calls.length, answers.length) - 1]!
    return new Response(JSON.stringify(answer.json), { status: answer.status })
  }
  return { calls, fetchFn }
}

const withAnthropic = (fetchFn: InvoiceDeps['fetch'], model?: string): InvoiceDeps => ({
  anthropic: { apiKey: 'test-key', model },
  openaiJson: null,
  fetch: fetchFn,
})

/** Base64 for this many bytes, without building the bytes. */
const base64OfSize = (bytes: number) => 'AAAA'.repeat(Math.ceil(bytes / 3))

const JPEG = { content_type: 'image/jpeg', data: 'AQID' }
const PDF = { content_type: 'application/pdf', data: 'JVBERi0x' }

function userContent(call: Call): Record<string, unknown>[] {
  const messages = call.body.messages as { role: string; content: Record<string, unknown>[] }[]
  expect(messages).toHaveLength(1)
  expect(messages[0]!.role).toBe('user')
  return messages[0]!.content
}

describe('extract_invoice: what is sent', () => {
  it('sends a photo as an image block, ahead of the question', async () => {
    const net = network(message(JSON.stringify(GOOD_REPLY)))
    const out = await extractInvoice({ mode: 'extract_invoice', file: JPEG }, withAnthropic(net.fetchFn))
    expect(out).toEqual({ status: 200, body: { invoice: GOOD_REPLY, provider: 'anthropic' } })
    expect(net.calls).toHaveLength(1)
    const call = net.calls[0]!
    expect(call.url).toBe('https://api.anthropic.com/v1/messages')
    expect(call.headers['x-api-key']).toBe('test-key')
    expect(call.headers['anthropic-version']).toBe('2026-10-21')
    expect(call.body.system).toBe(INVOICE_PROMPT)
    const content = userContent(call)
    expect(content).toHaveLength(2)
    expect(content[0]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: 'AQID' },
    })
    expect(content[1]!.type).toBe('text')
  })

  it('sends a PDF as a document block', async () => {
    const net = network(message(JSON.stringify(GOOD_REPLY)))
    await extractInvoice({ mode: 'extract_invoice', file: PDF }, withAnthropic(net.fetchFn))
    expect(userContent(net.calls[0]!)[0]).toEqual({
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0x' },
    })
  })

  it('sends text on its own, and alongside a file when both are given', async () => {
    const net = network(message(JSON.stringify(GOOD_REPLY)))
    await extractInvoice({ mode: 'extract_invoice', text: ' PO Number: ZQ-77001 ' }, withAnthropic(net.fetchFn))
    const textOnly = userContent(net.calls[0]!)
    expect(textOnly).toHaveLength(1)
    expect(String(textOnly[0]!.text)).toContain('<invoice_text>\nPO Number: ZQ-77001\n</invoice_text>')

    await extractInvoice({ mode: 'extract_invoice', text: 'Sent from the ramp', file: JPEG }, withAnthropic(net.fetchFn))
    const both = userContent(net.calls[1]!)
    expect(both.map((block) => block.type)).toEqual(['image', 'text'])
    expect(String(both[1]!.text)).toContain('Sent from the ramp')
  })

  it('tidies the stated type and cuts very long text', async () => {
    const net = network(message(JSON.stringify(GOOD_REPLY)))
    await extractInvoice(
      { mode: 'extract_invoice', text: 'x'.repeat(30_000), file: { content_type: 'IMAGE/JPG; charset=binary', data: 'AQID' } },
      withAnthropic(net.fetchFn),
    )
    const content = userContent(net.calls[0]!)
    expect((content[0]!.source as { media_type: string }).media_type).toBe('image/jpeg')
    expect(String(content[1]!.text).length).toBeLessThan(21_000)
  })

  it('uses its own model and settings when ANTHROPIC_MODEL is not set', async () => {
    const net = network(message(JSON.stringify(GOOD_REPLY)))
    await extractInvoice({ mode: 'extract_invoice', file: JPEG }, withAnthropic(net.fetchFn, '  '))
    const call = net.calls[0]!
    expect(call.body.model).toBe(INVOICE_DEFAULT_MODEL)
    expect(call.body.max_tokens).toBeGreaterThanOrEqual(16_000)
    expect(call.body.fallbacks).toBe('default')
    expect(call.headers['anthropic-beta']).toBe('server-side-fallback-2026-07-01')
    expect(call.body.output_config).toEqual({ effort: 'medium' })
    // Nothing the current API version turns down.
    for (const gone of ['temperature', 'top_p', 'top_k', 'thinking']) expect(call.body).not.toHaveProperty(gone)
  })

  it('keeps the ANTHROPIC_MODEL override, and sends that model the plain request', async () => {
    const net = network(message(JSON.stringify(GOOD_REPLY)))
    await extractInvoice({ mode: 'extract_invoice', file: PDF }, withAnthropic(net.fetchFn, ' made-up-model-1 '))
    const call = net.calls[0]!
    expect(call.body.model).toBe('made-up-model-1')
    expect(Object.keys(call.body).sort()).toEqual(['max_tokens', 'messages', 'model', 'system'])
    expect(call.headers).not.toHaveProperty('anthropic-beta')
  })

  it('reads with its own model when the one named in ANTHROPIC_MODEL no longer exists', async () => {
    const net = network(
      { status: 404, json: { error: { message: 'model: made-up-model-1 was not found' } } },
      message(JSON.stringify(GOOD_REPLY)),
    )
    const out = await extractInvoice({ mode: 'extract_invoice', file: PDF }, withAnthropic(net.fetchFn, 'made-up-model-1'))
    expect(out.status).toBe(200)
    expect(net.calls.map((c) => c.body.model)).toEqual(['made-up-model-1', INVOICE_DEFAULT_MODEL])
    expect(net.calls[1]!.body.fallbacks).toBe('default')
  })

  it('asks again without its extra settings when they are what was turned down', async () => {
    const net = network(
      { status: 400, json: { error: { message: 'fallbacks: not available' } } },
      message(JSON.stringify(GOOD_REPLY)),
    )
    const out = await extractInvoice({ mode: 'extract_invoice', file: JPEG }, withAnthropic(net.fetchFn))
    expect(out.status).toBe(200)
    expect(net.calls).toHaveLength(2)
    expect(net.calls[1]!.body).not.toHaveProperty('fallbacks')
    expect(net.calls[1]!.body).not.toHaveProperty('output_config')
    expect(net.calls[1]!.headers).not.toHaveProperty('anthropic-beta')
    expect(net.calls[1]!.body.model).toBe(INVOICE_DEFAULT_MODEL)
  })
})

describe('extract_invoice: what is turned down before anything is sent', () => {
  const never = () => {
    const net = network(message('{}'))
    return { net, deps: withAnthropic(net.fetchFn) }
  }

  it('needs text or a file', async () => {
    const { net, deps } = never()
    for (const body of [{}, { text: '   ' }, { text: 42 }, { file: null }]) {
      const out = await extractInvoice({ mode: 'extract_invoice', ...body }, deps)
      expect(out.status).toBe(400)
    }
    expect(net.calls).toHaveLength(0)
  })

  it('refuses a kind of file it cannot read with a 415', async () => {
    const { net, deps } = never()
    for (const content_type of ['image/heic', 'image/tiff', 'text/plain', 'application/zip', '', undefined]) {
      const out = await extractInvoice({ mode: 'extract_invoice', file: { content_type, data: 'AQID' } }, deps)
      expect(out.status).toBe(415)
      expect((out.body as { error: string }).error).toMatch(/PDF/)
    }
    expect(net.calls).toHaveLength(0)
  })

  it('refuses a file over the limit with a 413', async () => {
    const { net, deps } = never()
    const bigPdf = await extractInvoice(
      { mode: 'extract_invoice', file: { content_type: 'application/pdf', data: base64OfSize(INVOICE_FILE_MAX_BYTES + 3) } },
      deps,
    )
    expect(bigPdf.status).toBe(413)
    expect((bigPdf.body as { error: string }).error).toMatch(/too big/)
    const bigPhoto = await extractInvoice(
      { mode: 'extract_invoice', file: { content_type: 'image/png', data: base64OfSize(INVOICE_IMAGE_MAX_BYTES + 3) } },
      deps,
    )
    expect(bigPhoto.status).toBe(413)
    expect(net.calls).toHaveLength(0)
  })

  it('takes a file right at the limit', async () => {
    const net = network(message(JSON.stringify(GOOD_REPLY)))
    const out = await extractInvoice(
      { mode: 'extract_invoice', file: { content_type: 'application/pdf', data: base64OfSize(INVOICE_FILE_MAX_BYTES - 2) } },
      withAnthropic(net.fetchFn),
    )
    expect(out.status).toBe(200)
  })

  it('refuses a file that is not base64 with a 400', async () => {
    const { net, deps } = never()
    for (const data of ['', 'not base64!', 'AQI', 'AQID\nAQID', 'data:image/jpeg;base64,AQID', 12345, '====']) {
      const out = await extractInvoice({ mode: 'extract_invoice', file: { content_type: 'image/jpeg', data } }, deps)
      expect(out.status).toBe(400)
    }
    for (const file of ['AQID', ['AQID'], 7]) {
      expect((await extractInvoice({ mode: 'extract_invoice', file }, deps)).status).toBe(400)
    }
    expect(net.calls).toHaveLength(0)
  })

  it('keeps the same limits as the app', () => {
    expect(INVOICE_FILE_MAX_BYTES).toBe(APP_FILE_MAX)
    expect(INVOICE_IMAGE_MAX_BYTES).toBe(APP_IMAGE_MAX)
  })
})

describe('extract_invoice: with only the OpenAI key', () => {
  const openaiOnly = (reply: string | Error) => {
    const asked: { system: string; user: string }[] = []
    const net = network(message('{}'))
    const deps: InvoiceDeps = {
      anthropic: null,
      openaiJson: async (system, user) => {
        asked.push({ system, user })
        if (reply instanceof Error) throw reply
        return reply
      },
      fetch: net.fetchFn,
    }
    return { asked, net, deps }
  }

  it('still reads invoice text', async () => {
    const { asked, net, deps } = openaiOnly(JSON.stringify(GOOD_REPLY))
    const out = await extractInvoice({ mode: 'extract_invoice', text: 'PO Number: ZQ-77001' }, deps)
    expect(out).toEqual({ status: 200, body: { invoice: GOOD_REPLY, provider: 'openai' } })
    expect(asked).toHaveLength(1)
    expect(asked[0]!.system).toBe(INVOICE_PROMPT)
    expect(asked[0]!.user).toContain('PO Number: ZQ-77001')
    expect(net.calls).toHaveLength(0)
  })

  it('says plainly that a file cannot be read', async () => {
    const { asked, net, deps } = openaiOnly(JSON.stringify(GOOD_REPLY))
    const out = await extractInvoice({ mode: 'extract_invoice', file: JPEG }, deps)
    expect(out.status).toBe(501)
    expect((out.body as { error: string }).error).toMatch(/ANTHROPIC_API_KEY/)
    // Even with text alongside: the file was the point.
    expect((await extractInvoice({ mode: 'extract_invoice', text: 'PO 77001', file: PDF }, deps)).status).toBe(501)
    expect(asked).toHaveLength(0)
    expect(net.calls).toHaveLength(0)
  })

  it('still checks the file first', async () => {
    const { deps } = openaiOnly('{}')
    const out = await extractInvoice({ mode: 'extract_invoice', file: { content_type: 'image/heic', data: 'AQID' } }, deps)
    expect(out.status).toBe(415)
  })

  it('reports a failed read without throwing', async () => {
    const { deps } = openaiOnly(new Error('quota used up'))
    const out = await extractInvoice({ mode: 'extract_invoice', text: 'PO 77001' }, deps)
    expect(out).toEqual({ status: 502, body: { error: expect.any(String), detail: 'quota used up' } })
  })

  it('says so when no key is set at all', async () => {
    const out = await extractInvoice(
      { mode: 'extract_invoice', text: 'PO 77001' },
      { anthropic: null, openaiJson: null, fetch: network(message('{}')).fetchFn },
    )
    expect(out.status).toBe(500)
  })
})

describe('extract_invoice: reading the reply', () => {
  const read = async (...answers: { status: number; json: unknown }[]) => {
    const net = network(...answers)
    const out = await extractInvoice({ mode: 'extract_invoice', file: JPEG }, withAnthropic(net.fetchFn, 'made-up-model-1'))
    return { out, net }
  }

  it('finds the fields inside a code fence or after a stray word', async () => {
    const fenced = await read(message('```json\n' + JSON.stringify(GOOD_REPLY) + '\n```'))
    expect(fenced.out.body).toEqual({ invoice: GOOD_REPLY, provider: 'anthropic' })
    const chatty = await read(message(`Here are the fields: ${JSON.stringify(GOOD_REPLY)}`))
    expect(chatty.out.status).toBe(200)
  })

  it('gives null for everything that is not printed', async () => {
    const { out } = await read(message('{"operator_name": null, "po_text": null, "tail": null, "invoice_number": null, "amount_cents": null, "due_date": null}'))
    expect(out).toEqual({
      status: 200,
      body: {
        invoice: { operator_name: null, po_text: null, tail: null, invoice_number: null, amount_cents: null, due_date: null },
        provider: 'anthropic',
      },
    })
  })

  it('returns only the six fields, each in the promised shape', () => {
    expect(
      invoiceFields({
        operator_name: '  Acme   Air Charter ',
        po_text: 77001,
        tail: 'n-123zq',
        invoice_number: 'N/A',
        amount_cents: 1234.56,
        due_date: '07/01/2030',
        notes: 'pay soon',
        confidence: 0.9,
      }),
    ).toEqual({
      operator_name: 'Acme Air Charter',
      po_text: '77001',
      tail: 'N123ZQ',
      invoice_number: null,
      amount_cents: null,
      due_date: null,
    })
    expect(invoiceFields({ amount_cents: '500000', due_date: '2030-02-30', tail: 'C-GZQX' })).toEqual({
      operator_name: null,
      po_text: null,
      tail: null,
      invoice_number: null,
      amount_cents: 500_000,
      due_date: null,
    })
  })

  it('checks why the model stopped before reading what it wrote', async () => {
    const refused = await read({ status: 200, json: { stop_reason: 'refusal', content: [] } })
    expect(refused.out.status).toBe(422)
    expect((refused.out.body as { error: string }).error).toMatch(/declined/)
    const cutOff = await read(message('{"operator_name": "Acme Air', 'max_tokens'))
    expect(cutOff.out.status).toBe(502)
    expect((cutOff.out.body as { error: string }).error).toMatch(/cut off/)
  })

  it('reports a reply that is not the fields', async () => {
    for (const text of ['', 'I could not read this.', '[1, 2, 3]', '{not json}']) {
      const { out } = await read(message(text))
      expect(out.status).toBe(502)
    }
  })

  it('passes on what went wrong upstream, in plain words', async () => {
    const gone = await read({ status: 404, json: { error: { message: 'model: made-up-model-1' } } })
    expect(gone.out.status).toBe(502)
    expect((gone.out.body as { error: string }).error).toMatch(/made-up-model-1.*ANTHROPIC_MODEL/)
    expect((gone.out.body as { detail?: string }).detail).toBe('model: made-up-model-1')

    expect((await read({ status: 400, json: { error: { message: 'Could not process image' } } })).out.status).toBe(422)
    expect((await read({ status: 413, json: {} })).out.status).toBe(413)
    expect((await read({ status: 429, json: {} })).out.status).toBe(503)
    expect((await read({ status: 529, json: {} })).out.status).toBe(503)
    expect((await read({ status: 401, json: { error: { message: 'invalid x-api-key' } } })).out.status).toBe(502)
    // A model named in ANTHROPIC_MODEL is asked once, never twice.
    expect((await read({ status: 400, json: {} })).net.calls).toHaveLength(1)
  })

  it('reports a network failure or a timeout without throwing', async () => {
    const down = await extractInvoice(
      { mode: 'extract_invoice', file: JPEG },
      withAnthropic(async () => {
        throw new TypeError('fetch failed')
      }),
    )
    expect(down).toEqual({ status: 502, body: { error: expect.any(String), detail: 'fetch failed' } })
    const slow = await extractInvoice(
      { mode: 'extract_invoice', file: JPEG },
      withAnthropic(async () => {
        throw new DOMException('The operation timed out.', 'TimeoutError')
      }),
    )
    expect(slow.status).toBe(504)
  })
})

describe('extract_invoice: the instructions', () => {
  it('says the things that keep a wrong value out of the ledger', () => {
    expect(INVOICE_PROMPT).toMatch(/Read only what is printed/)
    expect(INVOICE_PROMPT).toMatch(/Never guess or infer a PO number/)
    expect(INVOICE_PROMPT).toMatch(/total amount due, in cents as an integer/)
    expect(INVOICE_PROMPT).toMatch(/YYYY-MM-DD/)
    expect(INVOICE_PROMPT).toMatch(/US registration like N123AB/)
    expect(INVOICE_PROMPT).toMatch(/one JSON object only/)
    for (const key of Object.keys(GOOD_REPLY)) expect(INVOICE_PROMPT).toContain(`"${key}"`)
  })
})
