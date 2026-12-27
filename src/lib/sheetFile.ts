/**
 * Reads a sheet file a signed-in person chose in the app: a csv as it is, or
 * the financials csv inside the zip Lovable's Financials page exports.
 * The file never leaves the browser.
 */

import { detectExportKind } from '@/domain/lovableImport/detect'
import { parseCsvRows } from '@/domain/lovableImport/util'

export async function readSheetFile(file: File): Promise<string> {
  if (!/\.zip$/i.test(file.name)) return file.text()
  const { default: JSZip } = await import('jszip')
  const zip = await JSZip.loadAsync(await file.arrayBuffer())
  let first: string | null = null
  for (const entry of Object.values(zip.files)) {
    if (entry.dir || !/\.csv$/i.test(entry.name)) continue
    const text = await entry.async('string')
    if (detectExportKind(parseCsvRows(text)[0] ?? []) === 'financials') return text
    first ??= text
  }
  return first ?? ''
}
