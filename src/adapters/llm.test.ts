/**
 * The invoice side of the LLM adapter: what is sent to the edge function,
 * how its reply is read, and what the mock does. Supabase is a stand-in, so
 * nothing goes over the network. Names and numbers are invented.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_PARSED_INVOICE } from '@/domain/ledger'
import {
  ClaudeLlmAdapter,
  MockLlmAdapter,
  blobToBase64,
  createLlmAdapter,
  operatorInvoiceFromResponse,
} from './llm'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: { functions: { invoke } },
}))

const FIELDS = {
  operator_name: 'Acme Air Charter LLC',
  po_text: 'ZQ-77001',
  tail: 'N123ZQ',
  invoice_number: 'INV-0077',
  amount_cents: 500_000,
  due_date: '2030-07-01',
}

function bytes(length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i += 1) out[i] = (i * 31 + 7) % 256
  return out
}

beforeEach(() => {
  invoke.mockReset()
})

describe('operatorInvoiceFromResponse', () => {
  it('reads the six fields out of a reply', () => {
    expect(operatorInvoiceFromResponse({ invoice: FIELDS, provider: 'anthropic' })).toEqual(FIELDS)
  })

  it('keeps blanks blank', () => {
    const invoice = { ...EMPTY_PARSED_INVOICE, po_text: 'ZQ-77001' }
    expect(operatorInvoiceFromResponse({ invoice, provider: 'openai' })).toEqual(invoice)
  })

  it('checks each field, whatever the reply says', () => {
    expect(
      operatorInvoiceFromResponse({
        invoice: { operator_name: 'n/a', po_text: 'TBD', tail: 'King Air', amount_cents: 12.5, due_date: 'soon', extra: 1 },
      }),
    ).toEqual(EMPTY_PARSED_INVOICE)
  })

  it('reads a reply with no invoice in it as all blank', () => {
    for (const reply of [null, undefined, 'ok', {}, { invoice: null }, { invoice: 'PO 77001' }, { provider: 'anthropic' }]) {
      expect(operatorInvoiceFromResponse(reply)).toEqual(EMPTY_PARSED_INVOICE)
    }
    // An older function that does not know the mode answers with a trip.
    expect(operatorInvoiceFromResponse({ client_name: 'Acme', raw: 'PO 77001', provider: 'anthropic' })).toEqual(
      EMPTY_PARSED_INVOICE,
    )
  })

  it('throws what the function reported', () => {
    expect(() => operatorInvoiceFromResponse({ error: 'This file is too big to read.' })).toThrow(
      'This file is too big to read.',
    )
  })
})

describe('blobToBase64', () => {
  it('matches the plain encoding at every slice edge', async () => {
    for (const length of [0, 1, 2, 3, 4, 24_575, 24_576, 24_577, 49_152, 100_001]) {
      const data = bytes(length)
      expect(await blobToBase64(new Blob([data]))).toBe(Buffer.from(data).toString('base64'))
    }
  })

  it('handles a file of several megabytes without overflowing the stack', async () => {
    const data = bytes(5 * 1024 * 1024 + 1)
    const encoded = await blobToBase64(new Blob([data]))
    expect(encoded.length).toBe(Math.ceil(data.length / 3) * 4)
    expect(encoded).not.toMatch(/\s/)
    expect(Buffer.from(encoded, 'base64').equals(Buffer.from(data))).toBe(true)
  })
})

describe('MockLlmAdapter', () => {
  it('never makes up invoice fields', async () => {
    const mock = new MockLlmAdapter()
    expect(await mock.extractOperatorInvoice('PO Number: ZQ-77001\nTotal Due: $5,000.00')).toEqual(EMPTY_PARSED_INVOICE)
    expect(
      await mock.extractOperatorInvoiceFile(new Blob([bytes(10)], { type: 'image/jpeg' }), 'photo.jpg'),
    ).toEqual(EMPTY_PARSED_INVOICE)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('is what tests and the demo get', () => {
    expect(createLlmAdapter()).toBeInstanceOf(MockLlmAdapter)
  })
})

describe('ClaudeLlmAdapter: invoices', () => {
  it('sends invoice text to the function and reads the reply', async () => {
    invoke.mockResolvedValue({ data: { invoice: FIELDS, provider: 'anthropic' }, error: null })
    const read = await new ClaudeLlmAdapter().extractOperatorInvoice('PO Number: ZQ-77001')
    expect(read).toEqual(FIELDS)
    expect(invoke).toHaveBeenCalledExactlyOnceWith('llm-extract', {
      body: { mode: 'extract_invoice', text: 'PO Number: ZQ-77001' },
    })
  })

  it('sends a photo as base64 with its type', async () => {
    invoke.mockResolvedValue({ data: { invoice: FIELDS, provider: 'anthropic' }, error: null })
    const photo = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' })
    expect(await new ClaudeLlmAdapter().extractOperatorInvoiceFile(photo, 'photo.jpg')).toEqual(FIELDS)
    expect(invoke).toHaveBeenCalledExactlyOnceWith('llm-extract', {
      body: { mode: 'extract_invoice', file: { content_type: 'image/jpeg', data: 'AQID' } },
    })
  })

  it('works out the type from the file name when the file does not say', async () => {
    invoke.mockResolvedValue({ data: { invoice: FIELDS }, error: null })
    await new ClaudeLlmAdapter().extractOperatorInvoiceFile(new Blob([new Uint8Array([1, 2, 3])]), 'Scan 0042.PDF')
    expect(invoke.mock.calls[0]![1].body.file.content_type).toBe('application/pdf')
  })

  it('does not send a file it cannot read or one that is too big', async () => {
    const adapter = new ClaudeLlmAdapter()
    await expect(
      adapter.extractOperatorInvoiceFile(new Blob([bytes(10)], { type: 'image/heic' }), 'IMG_0001.HEIC'),
    ).rejects.toThrow(/PDF/)
    // Only the size is looked at: the bytes are never read.
    const huge = { type: 'application/pdf', size: 8 * 1024 * 1024 + 1 } as Blob
    await expect(adapter.extractOperatorInvoiceFile(huge, 'big.pdf')).rejects.toThrow(/too big/)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('throws the reason the function gave, not a bare status', async () => {
    invoke.mockResolvedValue({
      data: null,
      error: {
        message: 'Edge Function returned a non-2xx status code',
        context: { json: async () => ({ error: 'Reading a photo or a scanned PDF needs ANTHROPIC_API_KEY.' }) },
      },
    })
    await expect(
      new ClaudeLlmAdapter().extractOperatorInvoiceFile(new Blob([bytes(3)], { type: 'image/png' }), 'p.png'),
    ).rejects.toThrow('Reading a photo or a scanned PDF needs ANTHROPIC_API_KEY.')
  })
})
