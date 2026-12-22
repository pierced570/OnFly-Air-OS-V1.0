/**
 * Approved-desk send lists. Quick Dispatch stores the addresses the
 * dispatcher typed; those stay on the trip even when the client row
 * is missing after a reload.
 */

export type BookedEmailSelection = {
  to: string[]
  cc: string[]
  bcc: string[]
}

function uniqEmails(emails: Array<string | null | undefined>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of emails) {
    const email = String(raw ?? '')
      .trim()
      .toLowerCase()
    if (!email.includes('@') || seen.has(email)) continue
    seen.add(email)
    out.push(email)
  }
  return out
}

/** Invoice To/CC: directory defaults plus the addresses saved on the trip. */
export function bookedInvoiceSelection(opts: {
  directoryTo?: string[]
  invoiceEmail?: string | null
  ccEmails?: string[]
  bcc?: string[]
}): BookedEmailSelection {
  const to = uniqEmails([...(opts.directoryTo ?? []), opts.invoiceEmail])
  const cc = uniqEmails(opts.ccEmails ?? []).filter((email) => !to.includes(email))
  return {
    to,
    cc,
    bcc: uniqEmails(opts.bcc ?? []),
  }
}

/** ETA To: tracker defaults plus the addresses saved on the trip. */
export function bookedTrackerSelection(opts: {
  directoryTo?: string[]
  etaEmails?: string[]
}): BookedEmailSelection {
  return {
    to: uniqEmails([...(opts.directoryTo ?? []), ...(opts.etaEmails ?? [])]),
    cc: [],
    bcc: [],
  }
}

/**
 * Client key for a booked trip. Prefer the trip row, then the Quick
 * Dispatch copy saved in session meta.
 */
export function bookedTripClientKey(trip: {
  client_id?: string | null
  quick?: { client_id?: string | null } | null
}): string | undefined {
  const fromTrip = trip.client_id?.trim()
  if (fromTrip) return fromTrip
  const fromQuick = trip.quick?.client_id?.trim()
  return fromQuick || undefined
}
