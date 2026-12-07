/**
 * Build and download Financials ZIP: ledger CSV + vendor_bills + missing bills.
 */

import JSZip from 'jszip'
import type { ComputedFinancial } from '@/domain/financials'
import {
  buildFinancialBillSlots,
  buildFinancialsLedgerCsv,
  buildMissingBillsCsv,
  guessBillExtension,
} from '@/domain/financialsExport'

async function fetchBillBlob(
  url: string,
): Promise<{ blob: Blob; ext: string } | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const blob = await res.blob()
    const ext = guessBillExtension(url, res.headers.get('content-type'))
    return { blob, ext }
  } catch {
    return null
  }
}

export type FinancialsZipResult = {
  filename: string
  downloadedBills: number
  missingBills: number
  failedDownloads: number
}

export async function downloadFinancialsZip(
  rows: ComputedFinancial[],
): Promise<FinancialsZipResult> {
  const zip = new JSZip()
  const slots = buildFinancialBillSlots(rows)
  zip.file('financials_ledger.csv', buildFinancialsLedgerCsv(rows))

  const bills = zip.folder('vendor_bills')
  let downloadedBills = 0
  let failedDownloads = 0
  const missingRows = [...slots.filter((s) => s.missing)]

  for (const slot of slots) {
    if (!slot.bill_url || !bills) continue
    let got: { blob: Blob; ext: string } | null = null
    for (let attempt = 0; attempt < 3; attempt++) {
      got = await fetchBillBlob(slot.bill_url)
      if (got) break
    }
    if (!got) {
      failedDownloads += 1
      missingRows.push({
        ...slot,
        missing: true,
      })
      continue
    }
    bills.file(`${slot.file_stem}.${got.ext}`, got.blob)
    downloadedBills += 1
  }

  // Dedupe missing by stem for the report
  const seen = new Set<string>()
  const uniqueMissing = missingRows.filter((s) => {
    const key = `${s.record_id}:${s.file_stem}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  zip.file('MISSING_BILLS.csv', buildMissingBillsCsv(uniqueMissing))

  const blob = await zip.generateAsync({ type: 'blob' })
  const stamp = new Date().toISOString().slice(0, 10)
  const filename = `ofa_financials_${stamp}.zip`
  const href = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = href
  a.download = filename
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(href)

  return {
    filename,
    downloadedBills,
    missingBills: uniqueMissing.length,
    failedDownloads,
  }
}
