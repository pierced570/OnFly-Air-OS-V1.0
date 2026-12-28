/**
 * Put a new client sign-up on the client list: a new client, or a contact on
 * one already there. Runs only when a person presses the button.
 *
 * It writes exactly what planClientFiling() showed them, then marks the
 * sign-up as added. It does not create a customer in QuickBooks and does not
 * contact the client.
 */

import type { ClientSignup } from '@/domain/clientForm'
import { planClientFiling, type ClientFilingPlan } from '@/domain/clientSignupFiling'
import { setClientSignupStatus } from '@/lib/clientSignupStore'
import {
  addClient,
  addClientContact,
  getClient,
  updateClient,
  updateClientContact,
} from '@/lib/clientStore'

export type ClientFilingTarget = { kind: 'new' } | { kind: 'existing'; clientId: string }

export type ClientFilingResult =
  | { ok: true; clientId: string; clientName: string; /** True when the sign-up itself was marked as added. */ marked: boolean }
  | { ok: false; message: string }

export function previewClientFiling(signup: ClientSignup, target: ClientFilingTarget): ClientFilingPlan {
  return planClientFiling(signup, target.kind === 'existing' ? (getClient(target.clientId) ?? null) : null)
}

export async function fileClientSignup(
  signup: ClientSignup,
  target: ClientFilingTarget,
  mark: typeof setClientSignupStatus = setClientSignupStatus,
): Promise<ClientFilingResult> {
  const existing = target.kind === 'existing' ? getClient(target.clientId) : undefined
  if (target.kind === 'existing' && !existing) {
    return { ok: false, message: 'That client is no longer on the list. Pick another, or add a new one.' }
  }
  const plan = planClientFiling(signup, existing ?? null)

  let id: string
  let name: string
  if (existing) {
    id = existing.id
    name = existing.name
    if (plan.addContact) addClientContact(id, signup.contact, signup.email, 'requester', signup.phone)
    if (plan.fillCellOn) updateClientContact(id, plan.fillCellOn, { cell: signup.phone })
    const patch = {
      ...(plan.invoiceEmail ? { invoice_email: plan.invoiceEmail } : {}),
      ...(plan.frontDeskPhone ? { profile: { front_desk_phone: plan.frontDeskPhone } } : {}),
      ...(plan.note ? { notes: [existing.notes.trim(), plan.note].filter(Boolean).join('\n') } : {}),
    }
    if (Object.keys(patch).length) updateClient(id, patch)
  } else {
    const client = addClient({
      name: signup.company,
      email: signup.email,
      invoice_email: plan.invoiceEmail ?? signup.email,
      notes: plan.note ?? '',
      contacts: [
        { name: signup.contact, email: signup.email, role: 'requester', cell: signup.phone },
        ...(plan.addInvoiceContact
          ? [{ name: 'Accounts payable', email: signup.invoiceEmail, role: 'ap' as const }]
          : []),
      ],
      profile: { front_desk_phone: signup.phone },
    })
    id = client.id
    name = client.name
  }

  const marked = await mark(signup.id, 'added', id)
  return { ok: true, clientId: id, clientName: name, marked }
}
