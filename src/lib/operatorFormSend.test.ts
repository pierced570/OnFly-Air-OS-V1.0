import { describe, expect, it } from 'vitest'
import { validateOperatorForm, type OperatorFormAnswers } from '@/domain/operatorForm'
import {
  planFormFiles,
  sendOperatorForm,
  type OperatorFormSendDeps,
  type PickedFile,
} from './operatorFormSend'

// Made-up data only.
const ID = '11111111-2222-4333-8444-555555555555'

function answers(): OperatorFormAnswers {
  const r = validateOperatorForm({ company: 'Zulu Test Charter', phoneDispatch: '555 010 0100' })
  if (!r.ok) throw new Error('draft should be valid')
  return r.value
}

function file(name: string, type: string, size = 10): File {
  return new File([new Uint8Array(size)], name, { type })
}

function pick(kind: PickedFile['kind'], name: string, type: string, size = 10): PickedFile {
  return { kind, file: file(name, type, size) }
}

type Log = {
  uploads: Array<{ path: string; type: string }>
  inserted: Array<Record<string, unknown>>
  kept: Array<Record<string, unknown>>
  progress: string[]
}

function world(over: Partial<OperatorFormSendDeps> = {}): { deps: OperatorFormSendDeps; log: Log } {
  const log: Log = { uploads: [], inserted: [], kept: [], progress: [] }
  const deps: OperatorFormSendDeps = {
    canPersist: () => true,
    isDev: false,
    newId: () => ID,
    upload: async (path, _file, type) => {
      log.uploads.push({ path, type })
      return true
    },
    insert: async (row) => {
      log.inserted.push(row)
      return 'ok'
    },
    keepLocal: (row) => {
      log.kept.push(row)
      return true
    },
    readAsDataUrl: async () => 'data:application/octet-stream;base64,AAAA',
    now: () => new Date('2026-12-20T15:04:00Z'),
    ...over,
  }
  return { deps, log }
}

describe('operator form: which files go up', () => {
  it('names each file after the form, its kind and its number', () => {
    const planned = planFormFiles(ID, [
      pick('insurance', 'coi.pdf', 'application/pdf'),
      pick('d085', 'page1.jpg', 'image/jpeg'),
      pick('d085', 'IMG_2.HEIC', ''),
    ])
    expect(planned.map((p) => p.entry.path)).toEqual([
      `${ID}/insurance-1.pdf`,
      `${ID}/d085-1.jpg`,
      `${ID}/d085-2.heic`,
    ])
    expect(planned[2]!.entry.type).toBe('image/heic')
    expect(planned.every((p) => p.entry.arrived === false)).toBe(true)
  })

  it('leaves out files that cannot be sent, and more than four of a kind', () => {
    const planned = planFormFiles(ID, [
      pick('insurance', 'virus.exe', 'application/x-msdownload'),
      pick('insurance', 'page.html', 'text/html'),
      pick('insurance', 'empty.pdf', 'application/pdf', 0),
      ...[1, 2, 3, 4, 5, 6].map((n) => pick('d085', `p${n}.png`, 'image/png')),
    ])
    expect(planned.map((p) => p.entry.path)).toEqual([1, 2, 3, 4].map((n) => `${ID}/d085-${n}.png`))
  })
})

describe('operator form: sending', () => {
  it('uploads the files, then adds one row, and never asks for a status', async () => {
    const { deps, log } = world()
    const result = await sendOperatorForm(
      answers(),
      [pick('insurance', 'coi.pdf', 'application/pdf'), pick('d085', 'd085.png', 'image/png')],
      (line) => log.progress.push(line),
      deps,
    )
    expect(result).toEqual({ ok: true, where: 'database', id: ID, missing: [] })
    expect(log.uploads).toEqual([
      { path: `${ID}/insurance-1.pdf`, type: 'application/pdf' },
      { path: `${ID}/d085-1.png`, type: 'image/png' },
    ])
    expect(log.inserted).toHaveLength(1)
    const row = log.inserted[0]!
    expect(row.id).toBe(ID)
    expect(row.company_name).toBe('Zulu Test Charter')
    for (const key of ['status', 'operator_id', 'reviewed_by', 'created_at']) expect(row).not.toHaveProperty(key)
    expect((row.files as Array<{ arrived: boolean }>).map((f) => f.arrived)).toEqual([true, true])
    expect(log.kept).toEqual([])
    expect(log.progress).toEqual(['Sending file 1 of 2', 'Sending file 2 of 2', 'Sending'])
  })

  it('says which file did not arrive, and still sends the answers', async () => {
    const { deps, log } = world({ upload: async (path) => !path.includes('d085') })
    const result = await sendOperatorForm(
      answers(),
      [pick('insurance', 'coi.pdf', 'application/pdf'), pick('d085', 'd085.png', 'image/png')],
      undefined,
      deps,
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.where).toBe('database')
    expect(result.missing.map((f) => f.kind)).toEqual(['d085'])
    expect((log.inserted[0]!.files as Array<{ arrived: boolean }>).map((f) => f.arrived)).toEqual([true, false])
  })

  it('never says sent on the live site when the database did not take it', async () => {
    const failed = world({ insert: async () => 'failed' })
    expect(await sendOperatorForm(answers(), [], undefined, failed.deps)).toEqual({ ok: false, reason: 'failed' })
    expect(failed.log.kept).toEqual([])

    const full = world({ insert: async () => 'full' })
    expect(await sendOperatorForm(answers(), [], undefined, full.deps)).toEqual({ ok: false, reason: 'full' })
    expect(full.log.kept).toEqual([])
  })

  it('keeps the form in this browser when there is no database at all', async () => {
    const { deps, log } = world({ canPersist: () => false })
    const result = await sendOperatorForm(
      answers(),
      [pick('insurance', 'coi.pdf', 'application/pdf')],
      undefined,
      deps,
    )
    expect(result).toEqual({ ok: true, where: 'browser', id: ID, missing: [] })
    expect(log.uploads).toEqual([])
    expect(log.inserted).toEqual([])
    expect(log.kept).toHaveLength(1)
    const row = log.kept[0]!
    expect(row.status).toBe('pending')
    expect(row.created_at).toBe('2026-12-20T15:04:00.000Z')
    // The copy kept here is labelled with the type the form worked out, not what the browser said.
    expect(row.files).toEqual([
      {
        kind: 'insurance',
        path: `${ID}/insurance-1.pdf`,
        name: 'coi.pdf',
        type: 'application/pdf',
        size: 10,
        arrived: true,
        dataUrl: 'data:application/pdf;base64,AAAA',
      },
    ])
  })

  it('on a developer machine, falls back to this browser when the table is not there yet', async () => {
    const { deps, log } = world({ isDev: true, insert: async () => 'failed' })
    const result = await sendOperatorForm(answers(), [], undefined, deps)
    expect(result).toEqual({ ok: true, where: 'browser', id: ID, missing: [] })
    expect(log.kept).toHaveLength(1)
  })

  it('lists a file as not kept when it is too big for browser storage', async () => {
    const { deps, log } = world({ canPersist: () => false })
    const result = await sendOperatorForm(
      answers(),
      [pick('d085', 'big.pdf', 'application/pdf', 700 * 1024)],
      undefined,
      deps,
    )
    expect(result.ok && result.missing.map((f) => f.name)).toEqual(['big.pdf'])
    expect((log.kept[0]!.files as Array<Record<string, unknown>>)[0]).not.toHaveProperty('dataUrl')
  })

  it('says so when nothing could be kept at all', async () => {
    const { deps } = world({ canPersist: () => false, keepLocal: () => false })
    expect(await sendOperatorForm(answers(), [], undefined, deps)).toEqual({ ok: false, reason: 'failed' })
  })
})
