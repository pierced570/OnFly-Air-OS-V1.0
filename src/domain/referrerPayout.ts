/**
 * How to pay a referrer, and the W-9 they sent.
 * Pure TypeScript. No React, no storage, no network.
 *
 * Bank account numbers: only `lib/referrerPayoutStore.ts` and the block that
 * shows them may use this. Nothing here goes into a log, a CSV, browser
 * storage or an error message.
 */

import { OPERATOR_FORM_FILE_TYPES } from '@/domain/operatorForm'

export type PayoutAccountType = '' | 'checking' | 'savings'
export type PayoutMethod = '' | 'ach' | 'wire' | 'check' | 'zelle' | 'other'

export const PAYOUT_ACCOUNT_TYPES: ReadonlyArray<{ id: PayoutAccountType; label: string }> = [
  { id: 'checking', label: 'Checking' },
  { id: 'savings', label: 'Savings' },
]

export const PAYOUT_METHODS: ReadonlyArray<{ id: PayoutMethod; label: string }> = [
  { id: 'ach', label: 'Bank transfer (ACH)' },
  { id: 'wire', label: 'Wire' },
  { id: 'check', label: 'Check' },
  { id: 'zelle', label: 'Zelle' },
  { id: 'other', label: 'Other' },
]

export type PayoutDetails = {
  payee_name: string
  bank_name: string
  account_type: PayoutAccountType
  routing_number: string
  account_number: string
  /** How they like to be paid. */
  pay_method: PayoutMethod
  note: string
}

export type SavedPayout = PayoutDetails & {
  updated_at: string
  /** Stamped by the database from the signed-in staff member. */
  updated_by_name: string
}

export type W9File = {
  id: string
  /** What the file was called when it was picked. */
  file_name: string
  mime_type: string
  /** yyyy-mm-dd the referrer sent it. */
  received_on: string
  uploaded_at: string
  uploaded_by_name: string
}

export function emptyPayout(): PayoutDetails {
  return {
    payee_name: '',
    bank_name: '',
    account_type: '',
    routing_number: '',
    account_number: '',
    pay_method: '',
    note: '',
  }
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/** Numbers are kept without the spaces and dashes people type between them. */
function digits(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/[\s-]+/g, '').slice(0, max) : ''
}

/** Trimmed, known values only, and never longer than the database takes. */
export function cleanPayout(input: Partial<Record<keyof PayoutDetails, unknown>>): PayoutDetails {
  return {
    payee_name: text(input.payee_name, 200),
    bank_name: text(input.bank_name, 200),
    account_type: PAYOUT_ACCOUNT_TYPES.find((t) => t.id === input.account_type)?.id ?? '',
    routing_number: digits(input.routing_number, 20),
    account_number: digits(input.account_number, 40),
    pay_method: PAYOUT_METHODS.find((m) => m.id === input.pay_method)?.id ?? '',
    note: text(input.note, 1000),
  }
}

/**
 * What looks wrong with a US routing number, in plain words, or '' when it is
 * fine or not filled in. Nine digits, and the last one is a check on the rest:
 * 3, 7, 1 times each digit in turn must add up to a multiple of ten.
 */
export function routingNumberProblem(raw: string): string {
  const n = digits(raw, 40)
  if (!n) return ''
  if (!/^\d{9}$/.test(n)) return 'A routing number has 9 digits.'
  const sum = [...n].reduce((s, d, i) => s + Number(d) * [3, 7, 1][i % 3]!, 0)
  return sum > 0 && sum % 10 === 0 ? '' : 'This routing number does not add up. Check it for a typo.'
}

/** "•••• 6789". A number of four or fewer shows nothing of itself. */
export function maskNumber(raw: string): string {
  const n = digits(raw, 40)
  if (!n) return ''
  return n.length > 4 ? `•••• ${n.slice(-4)}` : '••••'
}

/** The name a W-9 is stored under: its own id, so nothing about the person is in it. */
export function w9Path(id: string, mimeType: string): string | null {
  const ending = OPERATOR_FORM_FILE_TYPES[mimeType]
  return ending && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ? `${id}.${ending}` : null
}
