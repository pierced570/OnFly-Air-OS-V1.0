/**
 * A referrer's payout details and W-9s, for the one block that shows them.
 *
 * Connected to a database → read from it when the block opens, and kept only
 * by that block. Not connected → kept in this tab's memory until the page
 * reloads. Never in browser storage, the console, an error message, a CSV or
 * any other screen: nothing here is published for other code to subscribe to.
 *
 * Staff without the Financials section are turned away here as well as in the
 * database.
 */

import { cleanFileName, operatorFormFileProblem, operatorFormFileType } from '@/domain/operatorForm'
import type { ReferralPerson } from '@/domain/referrals'
import { cleanPayout, type PayoutDetails, type SavedPayout, type W9File } from '@/domain/referrerPayout'
import { canPersist } from '@/lib/db/client'
import type { PayoutProblem, PayoutResult } from '@/lib/db/referrerPayoutDb'
import { getSession, sessionCan } from '@/lib/staffStore'

export type { PayoutProblem, PayoutResult }

export type PayoutOnFile = { payout: SavedPayout | null; w9s: W9File[] }

/** False on a build with no database: details last until the page reloads. */
export function payoutIsSaved(): boolean {
  return canPersist()
}

const memory = new Map<string, PayoutOnFile>()
const memoryFiles = new Map<string, string>()

const TURNED_AWAY = { ok: false, problem: 'no_access' } as const

function inMemory(referrerId: string): PayoutOnFile {
  return memory.get(referrerId) ?? { payout: null, w9s: [] }
}

export async function loadPayout(referrerId: string): Promise<PayoutResult<PayoutOnFile>> {
  if (!sessionCan('financials')) return TURNED_AWAY
  if (!canPersist()) return { ok: true, value: inMemory(referrerId) }
  const { fetchPayout } = await import('@/lib/db/referrerPayoutDb')
  return fetchPayout(referrerId)
}

/**
 * A referrer added a moment ago may not have reached the shared list yet, and
 * these rows hang off it. Send them up once and try again.
 */
async function onceListed<T>(
  person: ReferralPerson,
  write: () => Promise<PayoutResult<T>>,
): Promise<PayoutResult<T>> {
  const first = await write()
  if (first.ok || first.problem !== 'not_listed') return first
  const { persistReferrer } = await import('@/lib/db/referrersDb')
  return (await persistReferrer(person)) ? write() : first
}

export async function savePayout(
  person: ReferralPerson,
  input: PayoutDetails,
): Promise<PayoutResult<SavedPayout>> {
  if (!sessionCan('financials')) return TURNED_AWAY
  const details = cleanPayout(input)
  if (!canPersist()) {
    const payout: SavedPayout = {
      ...details,
      updated_at: new Date().toISOString(),
      updated_by_name: getSession()?.name ?? '',
    }
    memory.set(person.id, { ...inMemory(person.id), payout })
    return { ok: true, value: payout }
  }
  const { writePayout } = await import('@/lib/db/referrerPayoutDb')
  return onceListed(person, () => writePayout(person.id, details))
}

/** Add a W-9. Earlier copies stay on file. */
export async function addW9(
  person: ReferralPerson,
  file: File,
  receivedOn: string,
): Promise<PayoutResult<W9File>> {
  if (!sessionCan('financials')) return TURNED_AWAY
  const type = operatorFormFileType(file)
  if (!type || operatorFormFileProblem(file)) return { ok: false, problem: 'failed' }
  const base = { file_name: cleanFileName(file.name), mime_type: type, received_on: receivedOn }
  if (!canPersist()) {
    const w9: W9File = {
      ...base,
      id: crypto.randomUUID(),
      uploaded_at: new Date().toISOString(),
      uploaded_by_name: getSession()?.name ?? '',
    }
    // The type is one we take, whatever the picked file claims to be.
    memoryFiles.set(w9.id, URL.createObjectURL(file.slice(0, file.size, type)))
    const now = inMemory(person.id)
    memory.set(person.id, { ...now, w9s: [w9, ...now.w9s] })
    return { ok: true, value: w9 }
  }
  const { writeW9 } = await import('@/lib/db/referrerPayoutDb')
  // A new name for each try: a file that went up without its row is never reused.
  return onceListed(person, () => writeW9(person.id, { ...base, id: crypto.randomUUID(), file }))
}

/** A short-lived link to look at one W-9. */
export async function openW9(w9: W9File): Promise<PayoutResult<string>> {
  if (!sessionCan('financials')) return TURNED_AWAY
  if (!canPersist()) {
    const url = memoryFiles.get(w9.id)
    return url ? { ok: true, value: url } : { ok: false, problem: 'failed' }
  }
  const { w9Link } = await import('@/lib/db/referrerPayoutDb')
  return w9Link(w9)
}

export function __resetPayoutForTests(): void {
  memory.clear()
  memoryFiles.clear()
}
