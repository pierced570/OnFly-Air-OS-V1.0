/**
 * Operator home in dev mode (no Supabase): the same safe view, cut from the
 * in-memory trips. Loaded on demand by `operatorHomeStore.ts` so the live
 * operator pages never pull the trip store onto an operator's phone.
 */

import {
  OPERATOR_INVOICE_DOC_KIND,
  operatorInvoiceMeta,
  toOperatorSafeTrips,
  type OperatorInvoiceValue,
  type OperatorSafeTrip,
} from '@/domain/operatorStatement'
import { listAllRateAsks } from '@/lib/rateAskStore'
import {
  flushPersistTrip,
  listTrips,
  mutateTrip,
  type TripDocument,
} from '@/lib/tripStore'

/** Largest file kept inline in dev mode, where there is no file storage. */
const INLINE_FILE_MAX_BYTES = 300 * 1024

export function localOperatorTrips(operatorName: string): OperatorSafeTrip[] {
  return toOperatorSafeTrips(listTrips(), operatorName, listAllRateAsks())
}

function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('Could not read that file.'))
    reader.readAsDataURL(file)
  })
}

export type LocalInvoiceResult = { ok: true } | { ok: false; reason: string }

/** File the invoice on the trip as a document of kind `operator_invoice`. */
export async function storeLocalOperatorInvoice(input: {
  operatorName: string
  tripId: string
  file: File
  value: OperatorInvoiceValue
}): Promise<LocalInvoiceResult> {
  const { operatorName, tripId, file, value } = input
  const mine = toOperatorSafeTrips(listTrips(), operatorName).find(
    (t) => t.id === tripId && t.booked,
  )
  if (!mine) return { ok: false, reason: 'That job is not on your list.' }

  let url = `local:${file.name}`
  if (file.size <= INLINE_FILE_MAX_BYTES) {
    try {
      url = await fileToDataUrl(file)
    } catch {
      /* keep the name only */
    }
  }
  const now = new Date().toISOString()
  // `operator_invoice` and `meta` are read by the finance inbox; the shared
  // TripDocument type does not list them yet.
  const doc = {
    id: crypto.randomUUID(),
    at: now,
    kind: OPERATOR_INVOICE_DOC_KIND,
    title: `Invoice ${value.invoice_number} · ${operatorName}`,
    url,
    meta: operatorInvoiceMeta({ operatorName, value, fileName: file.name }),
  }
  mutateTrip(tripId, (t) => {
    t.documents.push(doc as unknown as TripDocument)
    t.events.push({
      at: now,
      actor: operatorName,
      kind: 'operator_invoice_received',
      payload: {
        operator_name: operatorName,
        invoice_number: value.invoice_number,
        amount: value.amount,
        due_date: value.due_date,
      },
    })
  })
  await flushPersistTrip(tripId)
  return { ok: true }
}
