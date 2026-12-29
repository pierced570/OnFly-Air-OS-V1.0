/**
 * QuickBooks is off and the app is live: a booked trip is a draft until its
 * invoice really goes out, and an email that fails is said to have failed.
 * Everything here is made up.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({
  calls: [] as Array<{ fn: string; body: Record<string, unknown> }>,
  answer: { data: { id: 'mail-1' }, error: null } as { data: unknown; error: unknown },
}))

vi.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    functions: {
      invoke: async (fn: string, opts: { body: Record<string, unknown> }) => {
        net.calls.push({ fn, body: opts.body })
        return net.answer
      },
    },
    auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), getSession: async () => ({ data: { session: null } }) },
  },
}))
vi.mock('@/lib/db/client', () => ({ canPersist: () => false, db: () => ({}), safeQuery: async () => null }))

import { getFinancial } from '@/lib/financialsStore'
import { financialIdForTrip } from '@/lib/ensureFinancialFromTrip'
import { pdfText } from '@/lib/ledgerPdfText'
import { flightDay, officeDay } from '@/lib/ownInvoicePdf'
import { createInvoiceForTrip, createQuickDispatchTrip, getTrip, sendTripInvoiceEmail } from '@/lib/tripStore'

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
    notes: 'Larkspur quoted 5200, try to get 5000',
    legs: [{ origin_icao: 'KCAK', dest_icao: 'KMDW', date: '2030-01-05', repo_time: '1:00', live_leg_time: '1:20', pax: 0 }],
  } as never)
}

describe('the app’s own invoice', () => {
  beforeEach(() => {
    net.calls.length = 0
    net.answer = { data: { id: 'mail-1' }, error: null }
  })

  it('is a draft at booking: nothing sent, and Financials does not say invoiced', async () => {
    const trip = await book()
    await createInvoiceForTrip(trip.id, { skipEmail: true })
    expect(net.calls).toEqual([])
    expect(getTrip(trip.id)!.invoice).toMatchObject({ status: 'draft', url: '' })
    const fin = getFinancial(financialIdForTrip(trip.id))!
    expect(fin.qb_invoice_number ?? null).toBeNull()
    expect(fin.qb_invoice_id ?? null).toBeNull()
    expect(fin.bill_logged_in_qb).toBe(false)
  })

  it('goes out as a real PDF with no pay link, no operator and none of the desk’s notes', async () => {
    const trip = await book()
    await sendTripInvoiceEmail(trip.id, { to: ['ap@northwind.test'] })
    expect(net.calls).toHaveLength(1)
    const { fn, body } = net.calls[0]!
    expect(fn).toBe('send-invoice-email')
    expect(body.pay_url).toBeNull()
    // The tracking link is random letters and numbers: leave links out of the search.
    const words = `${String(body.html)} ${String(body.text)}`.replace(/https?:\/\/[^\s"<]+/g, '')
    expect(words.match(/mock|5,?200|5,?000|Larkspur|try to get|View and pay|\btax\b/gi)).toBeNull()
    const pdf = Uint8Array.from(atob(String(body.pdf_base64)), (c) => c.charCodeAt(0))
    const text = await pdfText(pdf.buffer as ArrayBuffer)
    expect(text).toContain('$6,400.00')
    expect(text).toContain('00042')
    expect(text).not.toMatch(/5200|5,200|5000|Larkspur/)
    expect(getTrip(trip.id)!.invoice?.status).toBe('sent')
    expect(getFinancial(financialIdForTrip(trip.id))!.qb_invoice_number).toBe('00042')
  })

  it('says so when the email does not go out, and stays a draft', async () => {
    const trip = await book()
    net.answer = { data: { error: 'Resend failed', detail: 'domain not verified' }, error: null }
    await expect(sendTripInvoiceEmail(trip.id, { to: ['ap@northwind.test'] })).rejects.toThrow(/did not go out.*domain not verified/)
    expect(getTrip(trip.id)!.invoice?.status).toBe('draft')
    expect(getTrip(trip.id)!.events.some((e) => e.kind === 'invoice_emailed')).toBe(false)
    expect(getFinancial(financialIdForTrip(trip.id))!.qb_invoice_number ?? null).toBeNull()
  })

  it('dates the flight and the invoice by the local day, not the UTC one', () => {
    // 9:07 in the evening in Akron is already tomorrow in UTC.
    const air = { type: 'air_leg', est_start: '2030-01-06T02:07:00Z', from: { tz: 'America/New_York' } }
    expect(flightDay({ eta_chain: [air] } as never, null)).toBe('2030-01-05')
    expect(flightDay({ eta_chain: [air] } as never, '2030-02-01')).toBe('2030-02-01')
    expect(flightDay({ eta_chain: [] }, null)).toBeNull()
    expect(officeDay('2030-01-06T02:07:00Z')).toBe('2030-01-05')
  })
})
