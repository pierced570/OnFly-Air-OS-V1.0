/**
 * Reads a sheet file a signed-in person chose in the app: a csv as it is, or
 * the zip Lovable's Financials page exports, with the csv and the operators'
 * bills inside. Everything is read in the browser.
 */

import { detectExportKind } from '@/domain/lovableImport/detect'
import { billBaseName } from '@/domain/lovableImport/sheetBills'
import { parseCsvRows } from '@/domain/lovableImport/util'

export type SheetFile = {
  /** The financials csv. Empty when the file does not hold one. */
  text: string
  /** The names of the other files in the zip. Empty for a plain csv. */
  files: Set<string>
  /** One of those files, by its own name. Null when the zip does not hold it. */
  open: (name: string) => Promise<Blob | null>
}

export async function readSheetFile(file: File): Promise<SheetFile> {
  if (!/\.zip$/i.test(file.name)) {
    return { text: await file.text(), files: new Set(), open: async () => null }
  }
  const { default: JSZip } = await import('jszip')
  const zip = await JSZip.loadAsync(await file.arrayBuffer())
  const entries = Object.values(zip.files).filter((e) => !e.dir)
  let text: string | null = null
  let first: string | null = null
  for (const entry of entries) {
    if (!/\.csv$/i.test(entry.name)) continue
    const csv = await entry.async('string')
    first ??= csv
    if (detectExportKind(parseCsvRows(csv)[0] ?? []) === 'financials') {
      text = csv
      break
    }
  }
  const bills = new Map(entries.filter((e) => !/\.csv$/i.test(e.name)).map((e) => [billBaseName(e.name), e]))
  return {
    text: text ?? first ?? '',
    files: new Set(bills.keys()),
    open: async (name) => (await bills.get(name)?.async('blob')) ?? null,
  }
}
