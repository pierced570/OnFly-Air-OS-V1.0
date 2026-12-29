/**
 * "How to pay" on the invoices the app writes: what the owner typed in
 * Financials → Settings, kept in the shared staff settings. Only staff with
 * Financials can change it (migration 0068); any signed-in dispatcher's
 * invoice carries it.
 */

import { BRAND_PHONE } from '@/domain/brand'
import { wireNote } from '@/domain/invoiceEmail'
import { ONFLY_INFO_BCC } from '@/domain/onflyEmails'
import { canPersist, db } from '@/lib/db/client'

const KEY = 'invoice_pay_lines'
export const PAY_LINES_MAX = 600

/** Said when nothing has been typed yet: true, and it gets the client to us. */
export const DEFAULT_PAY_LINES = [
  'Pay by ACH or check, the way you have paid OnFly Air before.',
  `For our bank details, or any question, write to ${ONFLY_INFO_BCC} or call ${BRAND_PHONE}.`,
]

/** The same, once the wire instructions PDF goes out with the invoice. */
const DEFAULT_WITH_WIRE = [
  'Pay by wire, ACH or check.',
  `For ACH details, or any question, write to ${ONFLY_INFO_BCC} or call ${BRAND_PHONE}.`,
]

export function payLinesOf(text: string | null | undefined, wireAttached = false): string[] {
  const typed = (text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (!wireAttached) return typed.length ? typed : DEFAULT_PAY_LINES
  return [...(typed.length ? typed : DEFAULT_WITH_WIRE), wireNote()]
}

/** What was typed, or "" when nothing was. Throws when it cannot be read. */
export async function loadInvoicePayText(): Promise<string> {
  if (!canPersist()) return ''
  const { data, error } = await db().from('staff_settings').select('value').eq('key', KEY).maybeSingle()
  if (error) throw new Error(error.message)
  const text = (data?.value as { text?: unknown } | null)?.text
  return typeof text === 'string' ? text : ''
}

export async function saveInvoicePayText(text: string, by: string): Promise<void> {
  if (!canPersist()) throw new Error('Sign in with a code first.')
  const { error } = await db()
    .from('staff_settings')
    .upsert(
      {
        key: KEY,
        value: { text: text.trim().slice(0, PAY_LINES_MAX) },
        updated_by: by,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'key' },
    )
  if (error) throw new Error(error.message)
}

/** The lines to print. An invoice still goes out when the setting cannot be read. */
export async function invoicePayLines(wireAttached = false): Promise<string[]> {
  try {
    return payLinesOf(await loadInvoicePayText(), wireAttached)
  } catch (e) {
    console.warn('[invoice] could not read how clients pay', e)
    return payLinesOf(null, wireAttached)
  }
}
