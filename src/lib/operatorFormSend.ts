/**
 * Sending an operator form from the public page (/onboard).
 *
 * The page runs with the public key and no sign-in. All it may do is add one
 * row and add that row's files (database update 0059). It can never read a
 * form back, so nothing here asks for the row after writing it.
 *
 * Files go first, then the row, so the row says which files arrived.
 *
 * When the database cannot take the form:
 *   - on a build with no database at all, or a developer's own machine, the
 *     form is kept in this browser so the rest of the flow can be tried, and
 *     the page says so;
 *   - on the live site the page says plainly that it did not send. It never
 *     says "sent" for a form nobody will see.
 */

import {
  OPERATOR_FORM_LIMITS,
  cleanFileName,
  operatorFormFilePath,
  operatorFormFileProblem,
  operatorFormFileType,
  operatorFormInsertRow,
  type OperatorFormAnswers,
  type OperatorFormFile,
  type OperatorFormFileKind,
} from '@/domain/operatorForm'
import { canPersist, db } from '@/lib/db/client'

export const OPERATOR_FORM_BUCKET = 'operator-form'

/** Forms kept in this browser when there is no database to take them. */
export const LOCAL_FORMS_KEY = 'onfly.operatorForms.local.v1'

/** The biggest file kept inside browser storage. Bigger ones are listed without the file. */
const LOCAL_FILE_BYTES = 600 * 1024

export type PickedFile = { kind: OperatorFormFileKind; file: File }

export type OperatorFormSendResult =
  | {
      ok: true
      /** 'database': staff can see it. 'browser': kept on this device only (no database here). */
      where: 'database' | 'browser'
      id: string
      /** Files that did not arrive. The sender is asked to email them. */
      missing: OperatorFormFile[]
    }
  | { ok: false; reason: 'full' | 'failed' }

export type OperatorFormSendDeps = {
  /** True when a database is set up for this build. */
  canPersist: () => boolean
  /** True on a developer's machine. */
  isDev: boolean
  newId: () => string
  upload: (path: string, file: File, contentType: string) => Promise<boolean>
  /** 'ok', 'full' when today's limit is reached, or 'failed'. */
  insert: (row: Record<string, unknown>) => Promise<'ok' | 'full' | 'failed'>
  keepLocal: (row: Record<string, unknown>) => boolean
  readAsDataUrl: (file: File) => Promise<string | null>
  now: () => Date
}

function newUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // Old browsers: the same shape from random bytes.
  const b = new Uint8Array(16)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(b)
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256)
  b[6] = (b[6]! & 0x0f) | 0x40
  b[8] = (b[8]! & 0x3f) | 0x80
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

async function uploadToBucket(path: string, file: File, contentType: string): Promise<boolean> {
  try {
    const { error } = await db().storage.from(OPERATOR_FORM_BUCKET).upload(path, file, {
      // Never replace: the public key may only add.
      upsert: false,
      contentType,
      cacheControl: '0',
    })
    if (error) console.warn('[operator form] file did not upload:', error.message)
    return !error
  } catch (e) {
    console.warn('[operator form] file did not upload:', e)
    return false
  }
}

async function insertRow(row: Record<string, unknown>): Promise<'ok' | 'full' | 'failed'> {
  try {
    // No .select(): the public key cannot read the row back.
    const { error } = await db().from('operator_form_submissions').insert(row)
    if (!error) return 'ok'
    console.warn('[operator form] not saved:', error.message)
    // The table turns a row away with a row-level-security error when today's
    // limit is reached. Anything else is a real failure.
    return error.code === '42501' && /row-level security/i.test(error.message) ? 'full' : 'failed'
  } catch (e) {
    console.warn('[operator form] not saved:', e)
    return 'failed'
  }
}

export function readLocalForms(): unknown[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const parsed: unknown = JSON.parse(localStorage.getItem(LOCAL_FORMS_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function writeLocalForms(rows: unknown[]): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    localStorage.setItem(LOCAL_FORMS_KEY, JSON.stringify(rows))
    return true
  } catch {
    return false
  }
}

function keepLocal(row: Record<string, unknown>): boolean {
  const rows = readLocalForms()
  if (writeLocalForms([...rows, row])) return true
  // Most likely the files were too big for browser storage: keep the answers.
  const files = Array.isArray(row.files) ? row.files : []
  const light = {
    ...row,
    files: files.map((f) => {
      const { dataUrl: _dropped, ...rest } = f as Record<string, unknown>
      return { ...rest, arrived: false }
    }),
  }
  return writeLocalForms([...rows, light])
}

function readAsDataUrl(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const reader = new FileReader()
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
      reader.onerror = () => resolve(null)
      reader.readAsDataURL(file)
    } catch {
      resolve(null)
    }
  })
}

const liveDeps: OperatorFormSendDeps = {
  canPersist,
  isDev: Boolean(import.meta.env.DEV),
  newId: newUuid,
  upload: uploadToBucket,
  insert: insertRow,
  keepLocal,
  readAsDataUrl,
  now: () => new Date(),
}

/**
 * The files of one form in the order they will be stored, with the ones that
 * cannot be sent left out. At most four of each kind.
 */
export function planFormFiles(
  id: string,
  picked: readonly PickedFile[],
): Array<{ entry: OperatorFormFile; file: File }> {
  const out: Array<{ entry: OperatorFormFile; file: File }> = []
  const count: Record<string, number> = {}
  for (const { kind, file } of picked) {
    if (operatorFormFileProblem(file)) continue
    const type = operatorFormFileType(file)
    if (!type) continue
    const n = (count[kind] ?? 0) + 1
    if (n > OPERATOR_FORM_LIMITS.filesPerKind) continue
    const path = operatorFormFilePath(id, kind, n, type)
    if (!path) continue
    count[kind] = n
    out.push({
      entry: { kind, path, name: cleanFileName(file.name), type, size: file.size, arrived: false },
      file,
    })
  }
  return out
}

/**
 * Send one checked form with its files. `onProgress` gets a short line to
 * show while files are going up.
 */
export async function sendOperatorForm(
  answers: OperatorFormAnswers,
  picked: readonly PickedFile[],
  onProgress?: (line: string) => void,
  deps: OperatorFormSendDeps = liveDeps,
): Promise<OperatorFormSendResult> {
  const id = deps.newId()
  const planned = planFormFiles(id, picked)

  if (deps.canPersist()) {
    const files: OperatorFormFile[] = []
    for (let i = 0; i < planned.length; i++) {
      const { entry, file } = planned[i]!
      onProgress?.(`Sending file ${i + 1} of ${planned.length}`)
      const arrived = await deps.upload(entry.path, file, entry.type)
      files.push({ ...entry, arrived })
    }
    onProgress?.('Sending')
    const saved = await deps.insert(operatorFormInsertRow(id, answers, files))
    if (saved === 'ok') {
      return { ok: true, where: 'database', id, missing: files.filter((f) => !f.arrived) }
    }
    // The live site never pretends: a form the database did not take was not sent.
    if (!deps.isDev) return { ok: false, reason: saved }
  }

  // No database here (or a developer's machine without the table yet): keep
  // the form in this browser so the staff side can still be tried.
  const files: Array<OperatorFormFile> = []
  for (const { entry, file } of planned) {
    const dataUrl = file.size <= LOCAL_FILE_BYTES ? await deps.readAsDataUrl(file) : null
    const usable = dataUrl && dataUrl.startsWith('data:') ? dataUrl.replace(/^data:[^;,]*/, `data:${entry.type}`) : null
    files.push(usable ? { ...entry, arrived: true, dataUrl: usable } : { ...entry, arrived: false })
  }
  const row = {
    ...operatorFormInsertRow(id, answers, files),
    files,
    created_at: deps.now().toISOString(),
    status: 'pending',
  }
  if (!deps.keepLocal(row)) return { ok: false, reason: 'failed' }
  return { ok: true, where: 'browser', id, missing: files.filter((f) => !f.arrived) }
}
