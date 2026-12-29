/**
 * The wire instructions PDF: every invoice email carries it, says so, and does
 * not go out promising a file it could not open. Everything here is made up.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({
  settings: new Map<string, unknown>(),
  files: new Map<string, Blob>(),
  mails: [] as Array<Record<string, unknown>>,
  refuseFiles: false,
}))

vi.mock('@/lib/supabase', () => {
  const supabase = {
    from: () => ({
      select: () => ({
        eq: (_c: string, key: string) => ({
          maybeSingle: async () => ({ data: net.settings.has(key) ? { value: net.settings.get(key) } : null, error: null }),
        }),
      }),
      upsert: async (row: { key: string; value: unknown }) => {
        net.settings.set(row.key, row.value)
        return { error: null }
      },
    }),
    storage: {
      from: () => ({
        upload: async (path: string, file: Blob) => {
          net.files.set(path, file)
          return { error: null }
        },
        download: async (path: string) =>
          net.refuseFiles || !net.files.has(path)
            ? { data: null, error: { message: 'Object not found' } }
            : { data: net.files.get(path)!, error: null },
      }),
    },
    functions: {
      invoke: async (_fn: string, opts: { body: Record<string, unknown> }) => {
        net.mails.push(opts.body)
        return { data: { id: 'mail-1' }, error: null }
      },
    },
    auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), getSession: async () => ({ data: { session: null } }) },
  }
  return { isSupabaseConfigured: true, supabase }
})
vi.mock('@/lib/db/client', async () => {
  const { supabase } = await import('@/lib/supabase')
  return { canPersist: () => true, db: () => supabase, safeQuery: async () => null }
})
vi.mock('@/lib/db/persistTrip', () => ({
  persistTripSnapshot: async () => ({ ok: true }),
  syncTripTransition: async () => ({ ok: true }),
  persistPortalTrackToken: async () => ({ ok: true }),
}))
vi.mock('@/lib/db/persistFinancial', () => ({ persistFinancialRecord: async () => ({ ok: true }), financialDbIdentity: () => null }))

import { invoicePayLines, payLinesOf } from '@/lib/invoicePayLines'
import { loadWireFile, removeWireFile, saveWireFile, wireAttachment } from '@/lib/invoiceWireFile'
import { pdfText } from '@/lib/ledgerPdfText'
import { createQuickDispatchTrip, getTrip, sendTripInvoiceEmail } from '@/lib/tripStore'

const pdf = (name = 'My wire info.pdf') => new File(['%PDF-1.4 made up'], name, { type: 'application/pdf' })

function book() {
  return createQuickDispatchTrip({
    client_id: '',
    client_name: 'Northwind Test',
    po: '00042',
    timing: 'asap',
    roundtrip: false,
    cargo_only: true,
    operator_name: 'Larkspur Air',
    aircraft_type: 'King Air 200',
    tail: 'N100AA',
    vendor_cost: 5200,
    client_price: 6400,
    pay_terms: 'Net 30',
    invoice_email: 'ap@northwind.test',
    cc_emails: [],
    send_invoice: true,
    referred_by: '',
    notes: '',
    legs: [{ origin_icao: 'KCAK', dest_icao: 'KMDW', date: '2030-01-05', repo_time: '1:00', live_leg_time: '1:20', pax: 0 }],
  } as never)
}

const invoiceText = async (mail: Record<string, unknown>) =>
  pdfText(Uint8Array.from(atob(String(mail.pdf_base64)), (c) => c.charCodeAt(0)).buffer as ArrayBuffer)

describe('wire instructions on invoices', () => {
  beforeEach(() => {
    net.settings.clear()
    net.files.clear()
    net.mails.length = 0
    net.refuseFiles = false
  })

  it('takes a PDF and nothing else', async () => {
    await expect(saveWireFile(new File(['hello'], 'wire.pdf'), 'Test')).rejects.toThrow(/not a PDF/)
    expect(net.files.size).toBe(0)
    const saved = await saveWireFile(pdf(), 'Test')
    expect(saved.name).toBe('My_wire_info.pdf')
    expect(saved.path).toMatch(/^wire\/[A-Za-z0-9-]{1,80}\.pdf$/)
    expect(await loadWireFile()).toMatchObject({ name: 'My_wire_info.pdf', addedBy: 'Test' })
  })

  it('goes out with the invoice, and both the email and the invoice say so', async () => {
    await saveWireFile(pdf(), 'Test')
    const trip = await book()
    await sendTripInvoiceEmail(trip.id, { to: ['ap@northwind.test'] })
    const mail = net.mails.at(-1)!
    expect(mail.extra_attachments).toEqual([{ filename: 'My_wire_info.pdf', content: btoa('%PDF-1.4 made up') }])
    expect(String(mail.html)).toContain('Our wire instructions are attached as a separate PDF')
    expect(String(mail.text)).toContain('to confirm them before you send a wire')
    expect((await invoiceText(mail)).replace(/\s+/g, ' ')).toContain('Our wire instructions are attached as a separate PDF')
  })

  it('is not mentioned when there is none', async () => {
    const trip = await book()
    await sendTripInvoiceEmail(trip.id, { to: ['ap@northwind.test'] })
    const mail = net.mails.at(-1)!
    expect(mail.extra_attachments).toEqual([])
    expect(String(mail.html) + String(mail.text) + (await invoiceText(mail))).not.toMatch(/wire/i)
  })

  it('stops the send when the file will not open', async () => {
    await saveWireFile(pdf(), 'Test')
    net.refuseFiles = true
    const trip = await book()
    await expect(sendTripInvoiceEmail(trip.id, { to: ['ap@northwind.test'] })).rejects.toThrow(/nothing was sent/)
    expect(net.mails).toEqual([])
    expect(getTrip(trip.id)!.invoice?.status).toBe('draft')
  })

  it('can be taken off again', async () => {
    await saveWireFile(pdf(), 'Test')
    await removeWireFile('Test')
    expect(await loadWireFile()).toBeNull()
    expect(await wireAttachment()).toBeNull()
  })

  it('keeps what the owner typed and adds the wire line under it', async () => {
    expect(payLinesOf('Mail checks to 1 Test Way', true)).toEqual(['Mail checks to 1 Test Way', expect.stringContaining('wire instructions')])
    expect((await invoicePayLines(true))[0]).toBe('Pay by wire, ACH or check.')
    expect((await invoicePayLines()).join(' ')).not.toMatch(/wire/i)
  })
})
