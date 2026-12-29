/** A trip → the app's own invoice PDF, ready to attach to an email. */

import { DateTime } from 'luxon'
import { BRAND_PHONE } from '@/domain/brand'
import { buildInvoicePdf, bytesToBase64 } from '@/domain/invoicePdf'
import { ONFLY_INFO_BCC } from '@/domain/onflyEmails'
import { dueDateIso } from '@/domain/qbInvoice'
import type { ClientProfile } from '@/lib/clientStore'
import { invoicePayLines } from '@/lib/invoicePayLines'
import type { InvoiceTripFacts } from '@/lib/invoiceTripFacts'
import { loadWireFile } from '@/lib/invoiceWireFile'
import type { TripStoreRow } from '@/lib/tripStore'

/** OnFly's own day, so an invoice sent on a Tuesday evening is dated Tuesday. */
export function officeDay(iso: string = new Date().toISOString()): string {
  return DateTime.fromISO(iso, { zone: 'utc' }).setZone('America/New_York').toISODate() ?? iso.slice(0, 10)
}

/** The day it flies, by the clock at the airport it leaves from. */
export function flightDay(trip: Pick<TripStoreRow, 'eta_chain'>, typed: string | null): string | null {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(typed ?? '')?.[0]
  if (day) return day
  const air = trip.eta_chain.find((l) => l.type === 'air_leg')
  if (!air?.est_start) return null
  return DateTime.fromISO(air.est_start, { zone: 'utc' }).setZone(air.from.tz || 'America/New_York').toISODate()
}

function billingLines(client: ClientProfile | undefined): string | null {
  const a = client?.profile.billing_address
  if (!a) return null
  const town = [a.city, [a.state, a.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')
  return [a.street, town].filter((l) => l?.trim()).join('\n') || null
}

export async function ownInvoicePdfBase64(input: {
  trip: TripStoreRow
  facts: InvoiceTripFacts
  client: ClientProfile | undefined
  poNumber: string
  invoiceEmail: string
  /** The wire instructions PDF goes out in the same email. */
  wireAttached?: boolean
}): Promise<string> {
  const { trip, facts, client } = input
  // The day it first went out in the books stays the invoice date when it is sent again.
  const sentBefore = trip.events.find((e) => e.kind === 'invoice_emailed')?.at
  const invoiceDate = officeDay(sentBefore)
  return bytesToBase64(
    buildInvoicePdf({
      poNumber: input.poNumber,
      invoiceDate,
      dueDate: dueDateIso(invoiceDate, facts.payTerms),
      payTerms: facts.payTerms,
      clientName: facts.clientName,
      billingAddress: billingLines(client),
      invoiceEmail: input.invoiceEmail,
      vendorNumber: trip.vendor_number ?? client?.profile.vendor_number ?? null,
      route: facts.lane,
      flightDate: flightDay(trip, facts.flightDate),
      aircraftType: facts.aircraftType,
      tailLines: facts.tailLines,
      detailLines: facts.extraNotes ? [facts.extraNotes] : [],
      amountUsd: facts.amountUsd,
      payLines: await invoicePayLines(input.wireAttached),
      phone: BRAND_PHONE,
      email: ONFLY_INFO_BCC,
    }),
  )
}

/** The invoice as the client would get it, to look at first. Nothing is saved or sent. */
export async function previewInvoicePdf(input: { tripId: string; poNumber: string; to: string }): Promise<string> {
  const [{ getTrip }, { getClient }, { invoiceTripFacts }] = await Promise.all([
    import('@/lib/tripStore'),
    import('@/lib/clientStore'),
    import('@/lib/invoiceTripFacts'),
  ])
  const trip = getTrip(input.tripId)
  if (!trip) throw new Error('That trip was not found.')
  const client = trip.client_id ? getClient(trip.client_id) : undefined
  const facts = invoiceTripFacts(trip, {
    poNumber: input.poNumber,
    clientName: trip.quick?.client_name ?? client?.name ?? 'Client',
  })
  if (!(facts.amountUsd > 0)) throw new Error('Type the client price on this trip first.')
  const wireAttached = Boolean(await loadWireFile().catch(() => null))
  const b64 = await ownInvoicePdfBase64({
    trip,
    facts,
    client,
    poNumber: input.poNumber,
    invoiceEmail: input.to,
    wireAttached,
  })
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  return URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
}
