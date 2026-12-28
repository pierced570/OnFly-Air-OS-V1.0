/**
 * Putting a new client sign-up on the client list: which client it may belong
 * to, and what filing it will write. Kept apart from clientForm.ts so the
 * public page does not carry the client directory code.
 *
 * Pure: no React, no database. A person always presses the button.
 */

import { domainFromEmail, isPublicEmailDomain } from '@/domain/clientBaseEmails'
import { clientDirectoryNamesMatch } from '@/domain/clientExportImport'
import type { ClientFormAnswers, ClientSignup } from '@/domain/clientForm'
import { phoneDigits } from '@/domain/operatorForm'
import { allRecognizedPortalDomains } from '@/domain/portalDomains'

/** The parts of a client record this needs. */
export type ClientOnRecord = {
  id: string
  name: string
  email?: string | null
  invoice_email?: string | null
  notes?: string | null
  contacts: Array<{ id: string; name: string; email: string; cell: string }>
  profile?: {
    front_desk_phone?: string
    website?: string
    allowed_email_domains?: string[]
    bases?: Array<{ emails?: string[]; supervisor_emails?: string[]; stores_emails?: string[] }>
  }
}

const same = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b) && a!.trim().toLowerCase() === b!.trim().toLowerCase()

export type ClientSuggestion<T> = { client: T; why: string }

/** Clients already on file that a sign-up may belong to, best first. A person picks. */
export function suggestClientsForSignup<T extends ClientOnRecord>(
  signup: ClientFormAnswers,
  clients: readonly T[],
  limit = 3,
): Array<ClientSuggestion<T>> {
  const domain = domainFromEmail(signup.email)
  const phone = phoneDigits(signup.phone)
  const scored: Array<{ client: T; why: string; score: number }> = []
  for (const client of clients) {
    if (client.contacts.some((c) => same(c.email, signup.email)) || same(client.email, signup.email)) {
      scored.push({ client, why: 'Same email', score: 4 })
    } else if (
      domain &&
      !isPublicEmailDomain(domain) &&
      allRecognizedPortalDomains(client).includes(domain)
    ) {
      scored.push({ client, why: `Same company email, @${domain}`, score: 3 })
    } else if (client.contacts.some((c) => c.cell && phoneDigits(c.cell) === phone)) {
      scored.push({ client, why: 'Same phone number', score: 3 })
    } else if (clientDirectoryNamesMatch(client.name, signup.company)) {
      scored.push({ client, why: 'Same name', score: 2 })
    }
  }
  return scored
    .sort((a, b) => b.score - a.score || a.client.name.localeCompare(b.client.name))
    .slice(0, limit)
    .map(({ client, why }) => ({ client, why }))
}

export type ClientFilingPlan = {
  /** What will be written, in plain words. */
  changes: string[]
  /** What the form says differently that stays as it is. */
  leftAlone: string[]
  /** Set when their email is from outside the client's own company addresses. */
  warning: string | null
  /** A contact to add, or null when that person is already on the client. */
  addContact: boolean
  /** The contact already there that only needs its phone number filled in. */
  fillCellOn: string | null
  /** A second contact for invoices. New clients only. */
  addInvoiceContact: boolean
  /** The invoice address to set, or null to leave it. */
  invoiceEmail: string | null
  frontDeskPhone: string | null
  /** Text to add to the client's notes, or null. */
  note: string | null
}

/** "From their sign-up, 2026-12-28: twin engine only" */
export function signupNote(signup: Pick<ClientSignup, 'notes' | 'sentAt'>): string | null {
  if (!signup.notes) return null
  return `From their sign-up, ${signup.sentAt.slice(0, 10)}: ${signup.notes}`
}

/**
 * What putting a sign-up on the client list will do. On a client already on
 * file it only adds or fills blanks: it never changes where invoices go.
 */
export function planClientFiling(signup: ClientSignup, client: ClientOnRecord | null): ClientFilingPlan {
  const note = signupNote(signup)
  const domain = domainFromEmail(signup.email)
  const companyDomain = domain && !isPublicEmailDomain(domain) ? domain : null
  const invoices = signup.invoiceEmail || signup.email

  if (!client) {
    return {
      changes: [
        `New client: ${signup.company}`,
        `Contact for quotes and tracking: ${signup.contact}, ${signup.email}, ${signup.phone}`,
        `Invoices go to ${invoices}`,
        'Pay terms: Net 30 until you change them',
        ...(note ? ['Their note goes in the client notes'] : []),
      ],
      leftAlone: [],
      warning: null,
      addContact: true,
      fillCellOn: null,
      addInvoiceContact: Boolean(signup.invoiceEmail),
      invoiceEmail: invoices,
      frontDeskPhone: signup.phone,
      note,
    }
  }

  const known = client.contacts.find((c) => same(c.email, signup.email))
  const changes: string[] = []
  const leftAlone: string[] = []
  let fillCellOn: string | null = null

  if (!known) {
    changes.push(`Adds a contact: ${signup.contact}, ${signup.email}, ${signup.phone}`)
  } else if (!known.cell) {
    fillCellOn = known.id
    changes.push(`Adds the phone number ${signup.phone} to ${known.name || known.email}`)
  } else {
    leftAlone.push(
      phoneDigits(known.cell) === phoneDigits(signup.phone)
        ? `${known.name || known.email} is already a contact`
        : `${known.name || known.email} is already a contact with ${known.cell}. The form says ${signup.phone}`,
    )
  }

  const invoiceNow = client.invoice_email?.trim() ?? ''
  const invoiceEmail = invoiceNow ? null : invoices
  if (invoiceEmail) changes.push(`Invoices go to ${invoiceEmail}`)
  else if (signup.invoiceEmail && !same(invoiceNow, signup.invoiceEmail)) {
    leftAlone.push(
      `Invoices keep going to ${invoiceNow}. The form says ${signup.invoiceEmail}: check by phone before changing it`,
    )
  }

  const frontDeskPhone = client.profile?.front_desk_phone ? null : signup.phone
  if (frontDeskPhone) changes.push(`Front desk phone: ${frontDeskPhone}`)

  const noteIsNew = note && !(client.notes ?? '').includes(note) ? note : null
  if (noteIsNew) changes.push('Adds their note to the client notes')

  // Anyone on the contact list can open the client's shipments in the portal.
  const outside = !known && !(companyDomain && allRecognizedPortalDomains(client).includes(companyDomain))
  return {
    changes,
    leftAlone,
    warning: outside
      ? `${signup.email} is not one of ${client.name}'s addresses on file. Adding this person lets them see ${client.name}'s shipments, so call ${client.name} on a number you already have first.`
      : null,
    addContact: !known,
    fillCellOn,
    addInvoiceContact: false,
    invoiceEmail,
    frontDeskPhone,
    note: noteIsNew,
  }
}
