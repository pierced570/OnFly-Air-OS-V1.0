import { describe, expect, it, vi } from 'vitest'
import type { EmailMessage } from '@/adapters/email'
import { sendClientForm, type ClientFormSendDeps } from './clientFormSend'

const answers = {
  company: 'Northfield MRO',
  contact: 'Dana Example',
  email: 'dana@northfield.test',
  phone: '(555) 010-0142',
  invoiceEmail: '',
  notes: '',
}

function deps(over: Partial<ClientFormSendDeps> = {}) {
  const rows: Array<Record<string, unknown>> = []
  const local: Array<Record<string, unknown>> = []
  const mail: EmailMessage[] = []
  const d: ClientFormSendDeps = {
    canPersist: () => true,
    isDev: false,
    newId: () => '11111111-2222-4333-8444-555555555555',
    insert: async (row) => {
      rows.push(row)
      return 'ok'
    },
    keepLocal: (row) => {
      local.push(row)
      return true
    },
    tellDispatch: async (msg) => {
      mail.push(msg)
    },
    now: () => new Date('2026-12-28T06:00:00Z'),
    ...over,
  }
  return { d, rows, local, mail }
}

const settle = () => new Promise((r) => setTimeout(r, 0))

describe('sending the new client form', () => {
  it('puts it on file, then tells dispatch', async () => {
    const t = deps()
    expect(await sendClientForm(answers, t.d)).toEqual({ ok: true, where: 'database' })
    await settle()
    expect(t.rows).toHaveLength(1)
    expect(t.rows[0]).not.toHaveProperty('status')
    expect(t.mail[0]).toMatchObject({ subject: 'New client sign-up: Northfield MRO', reply_to: 'dana@northfield.test' })
    expect(t.local).toEqual([])
  })

  it('still counts as sent when the email to dispatch fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const t = deps({ tellDispatch: async () => Promise.reject(new Error('mail down')) })
    expect(await sendClientForm(answers, t.d)).toEqual({ ok: true, where: 'database' })
    await settle()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('never says it was sent when the live database did not take it', async () => {
    for (const reason of ['failed', 'full'] as const) {
      const t = deps({ insert: async () => reason })
      expect(await sendClientForm(answers, t.d)).toEqual({ ok: false, reason })
      await settle()
      expect(t.mail).toEqual([])
      expect(t.local).toEqual([])
    }
  })

  it('keeps it in this browser only where there is no database', async () => {
    const t = deps({ canPersist: () => false })
    expect(await sendClientForm(answers, t.d)).toEqual({ ok: true, where: 'browser' })
    expect(t.local[0]).toMatchObject({ status: 'pending', created_at: '2026-12-28T06:00:00.000Z' })
    expect(t.mail).toEqual([])
  })
})
