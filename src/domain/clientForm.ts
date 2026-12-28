/**
 * The new client form: the public /client page.
 *
 * Six boxes, four of them required: company, name, work email and phone, then
 * where invoices go and one box for anything else. That is what a first trip
 * needs. Everything else is asked on the job (route, weight, PO number) or
 * set by the desk on the client's record (pay terms, aircraft rules).
 *
 * What is sent waits on the Clients page until a person puts it on the client
 * list. Pure: no React, no database.
 */

import { cleanFormText, isDialablePhone, isEmailAddress } from '@/domain/operatorForm'

/** The public address of the form. */
export const CLIENT_FORM_PATH = '/client'

/** Where staff look at what came in. */
export const CLIENT_SIGNUPS_PATH = '/clients'

export const CLIENT_FORM_LIMITS = {
  company: 120,
  contact: 80,
  email: 160,
  phone: 32,
  notes: 1500,
} as const

/** What the form holds while it is being typed. Every box is a string. */
export type ClientFormDraft = {
  company: string
  contact: string
  email: string
  phone: string
  /** Blank means invoices go to the email above. */
  invoiceEmail: string
  notes: string
  /** Hidden from people. Whatever fills it in is a robot. */
  website: string
}

export function emptyClientFormDraft(): ClientFormDraft {
  return { company: '', contact: '', email: '', phone: '', invoiceEmail: '', notes: '', website: '' }
}

/** The clean answers. */
export type ClientFormAnswers = {
  company: string
  contact: string
  email: string
  phone: string
  /** '' when invoices go to the main email. */
  invoiceEmail: string
  notes: string
}

export type ClientSignupStatus = 'pending' | 'added' | 'dismissed'

export type ClientSignup = ClientFormAnswers & {
  id: string
  /** When it was sent, by the database's clock. */
  sentAt: string
  status: ClientSignupStatus
  /** The client the desk put it on. */
  clientId: string | null
  reviewedByName: string
  reviewedAt: string | null
}

// ---------------------------------------------------------------------------
// Checking what was typed
// ---------------------------------------------------------------------------

export type ClientFormErrors = Partial<Record<keyof ClientFormDraft, string>>

export type ClientFormResult =
  | { ok: true; value: ClientFormAnswers }
  | { ok: false; errors: ClientFormErrors }

export function validateClientForm(input: unknown): ClientFormResult {
  const r = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const L = CLIENT_FORM_LIMITS
  const errors: ClientFormErrors = {}

  const company = cleanFormText(r.company, L.company)
  if (company.length < 2) errors.company = 'Enter your company name.'

  const contact = cleanFormText(r.contact, L.contact)
  if (contact.length < 2) errors.contact = 'Enter your name.'

  const email = cleanFormText(r.email, L.email).toLowerCase()
  if (!isEmailAddress(email)) errors.email = 'Enter a full email address.'

  const phone = cleanFormText(r.phone, L.phone)
  if (!isDialablePhone(phone)) errors.phone = 'Enter this number with its area code.'

  const invoice = cleanFormText(r.invoiceEmail, L.email).toLowerCase()
  if (invoice && !isEmailAddress(invoice)) {
    errors.invoiceEmail = 'Enter a full email address, or leave this blank.'
  }

  if (Object.keys(errors).length) return { ok: false, errors }
  return {
    ok: true,
    value: {
      company,
      contact,
      email,
      phone,
      invoiceEmail: invoice === email ? '' : invoice,
      notes: cleanFormText(r.notes, L.notes, true),
    },
  }
}

// ---------------------------------------------------------------------------
// Stored rows
// ---------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** The row sent to the database. Only what the client filled in. */
export function clientSignupInsertRow(id: string, a: ClientFormAnswers): Record<string, unknown> {
  return {
    id,
    company_name: a.company,
    contact_name: a.contact,
    email: a.email,
    phone: a.phone,
    invoice_email: a.invoiceEmail || null,
    notes: a.notes || null,
  }
}

function isoInstant(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null
  const ms = Date.parse(v)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

/** A stored sign-up as the app uses it. Null for anything that is not one. */
export function normalizeClientSignupRow(raw: unknown): ClientSignup | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !UUID_RE.test(r.id)) return null
  const sentAt = isoInstant(r.created_at)
  if (!sentAt) return null
  const checked = validateClientForm({
    company: r.company_name,
    contact: r.contact_name,
    email: r.email,
    phone: r.phone,
    invoiceEmail: r.invoice_email ?? '',
    notes: r.notes ?? '',
  })
  if (!checked.ok) return null
  return {
    id: r.id,
    sentAt,
    ...checked.value,
    status: r.status === 'added' || r.status === 'dismissed' ? r.status : 'pending',
    clientId: typeof r.client_id === 'string' && r.client_id.trim() ? r.client_id.trim() : null,
    reviewedByName: cleanFormText(r.reviewed_by_name, 120),
    reviewedAt: isoInstant(r.reviewed_at),
  }
}

/** Newest first. */
export function sortClientSignups(rows: readonly ClientSignup[]): ClientSignup[] {
  return [...rows].sort((a, b) => b.sentAt.localeCompare(a.sentAt) || a.id.localeCompare(b.id))
}

export function pendingClientSignups(rows: readonly ClientSignup[]): ClientSignup[] {
  return sortClientSignups(rows.filter((r) => r.status === 'pending'))
}

// ---------------------------------------------------------------------------
// The note to the desk
// ---------------------------------------------------------------------------

export function clientSignupEmailSubject(a: ClientFormAnswers): string {
  return `New client sign-up: ${a.company}`
}

export function clientSignupEmailText(a: ClientFormAnswers, reviewUrl: string): string {
  return [
    `${a.company} filled in the client form.`,
    '',
    `Name: ${a.contact}`,
    `Email: ${a.email}`,
    `Phone: ${a.phone}`,
    `Invoices to: ${a.invoiceEmail || a.email}`,
    ...(a.notes ? ['', 'Their note:', a.notes] : []),
    '',
    `Put them on the client list: ${reviewUrl}`,
  ].join('\n')
}
