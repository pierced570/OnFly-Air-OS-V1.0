/**
 * The wire instructions PDF that goes out with every invoice email. Picked once
 * in Financials → Settings and kept in the private "invoice-files" bucket, never
 * in the code: any signed-in dispatcher's invoice can carry it, only staff with
 * Financials can put one there or swap it (migration 0069).
 */

import { useEffect, useState } from 'react'
import { bytesToBase64 } from '@/domain/invoicePdf'
import { canPersist, db } from '@/lib/db/client'
import { sanitizeFileName } from '@/lib/storage'

const KEY = 'invoice_wire_file'
const BUCKET = 'invoice-files'
export const WIRE_FILE_MAX_MB = 3

export type WireFile = { path: string; name: string; addedAt: string; addedBy: string }
export type InvoiceAttachment = { filename: string; base64: string }

const listeners = new Set<() => void>()

/** The file on hand, or null when none was picked. Throws when that cannot be read. */
export async function loadWireFile(): Promise<WireFile | null> {
  if (!canPersist()) return null
  const { data, error } = await db().from('staff_settings').select('value').eq('key', KEY).maybeSingle()
  if (error) throw new Error(error.message)
  const v = data?.value as Partial<WireFile> | null | undefined
  if (!v?.path || !v.name) return null
  return { path: v.path, name: v.name, addedAt: v.addedAt ?? '', addedBy: v.addedBy ?? '' }
}

async function saveSetting(value: WireFile | Record<string, never>, by: string): Promise<void> {
  const { error } = await db()
    .from('staff_settings')
    .upsert({ key: KEY, value, updated_by: by, updated_at: new Date().toISOString() }, { onConflict: 'key' })
  if (error) throw new Error(error.message)
  for (const l of listeners) l()
}

export async function saveWireFile(file: File, by: string): Promise<WireFile> {
  if (!canPersist()) throw new Error('Sign in with a code first.')
  if (file.size > WIRE_FILE_MAX_MB * 1024 * 1024) throw new Error(`That file is over ${WIRE_FILE_MAX_MB} MB.`)
  const start = new TextDecoder('latin1').decode(await file.slice(0, 5).arrayBuffer())
  if (start !== '%PDF-') throw new Error('That is not a PDF. Pick the wire instructions as a PDF.')
  const path = `wire/${crypto.randomUUID()}.pdf`
  const { error } = await db().storage.from(BUCKET).upload(path, file, { contentType: 'application/pdf', upsert: false })
  if (error) throw new Error(error.message)
  const base = sanitizeFileName(file.name).replace(/\.pdf$/i, '') || 'OnFly_Air_Wire_Instructions'
  const saved: WireFile = { path, name: `${base}.pdf`, addedAt: new Date().toISOString(), addedBy: by }
  await saveSetting(saved, by)
  return saved
}

/** Stop sending it. The old file stays in private storage. */
export async function removeWireFile(by: string): Promise<void> {
  if (!canPersist()) throw new Error('Sign in with a code first.')
  await saveSetting({}, by)
}

async function fileBytes(file: WireFile): Promise<Uint8Array> {
  const { data, error } = await db().storage.from(BUCKET).download(file.path)
  if (error || !data) throw new Error(error?.message ?? 'no file')
  return new Uint8Array(await data.arrayBuffer())
}

/** An address to look at the file with, good until the page closes. */
export async function wireFileViewUrl(file: WireFile): Promise<string> {
  const bytes = await fileBytes(file)
  return URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }))
}

/**
 * The file ready to attach, or null when none was picked. One that was picked
 * but will not open stops the send: the email would promise a file it lacks.
 */
export async function wireAttachment(): Promise<InvoiceAttachment | null> {
  try {
    const file = await loadWireFile()
    return file ? { filename: file.name, base64: bytesToBase64(await fileBytes(file)) } : null
  } catch (e) {
    console.warn('[invoice] wire instructions could not be opened', e)
    throw new Error('The wire instructions PDF would not open, so nothing was sent. Try again in a minute.')
  }
}

/** undefined while loading, null when there is none. */
export function useWireFile(on = true): WireFile | null | undefined {
  const [file, setFile] = useState<WireFile | null | undefined>(undefined)
  useEffect(() => {
    if (!on) return
    let live = true
    const read = () =>
      void loadWireFile()
        .then((f) => live && setFile(f))
        .catch(() => undefined)
    read()
    listeners.add(read)
    return () => {
      live = false
      listeners.delete(read)
    }
  }, [on])
  return file
}
