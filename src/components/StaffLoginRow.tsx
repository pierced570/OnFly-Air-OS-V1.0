/**
 * One person's sign-in, on Staff access: the email they sign in with, whether
 * they have set a password yet, and a way to sign them out of every device.
 */

import { useState } from 'react'
import { setStaffLoginEmail, signOutEverywhere, type StaffLoginInfo } from '@/lib/staffPassword'

export function StaffLoginRow({
  staffId,
  name,
  info,
  onChanged,
}: {
  staffId: string
  name: string
  info: StaffLoginInfo | undefined
  onChanged: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null)

  async function run(what: () => Promise<void>, done: string) {
    setBusy(true)
    setSaid(null)
    try {
      await what()
      setSaid({ ok: true, text: done })
      setEditing(false)
      onChanged()
    } catch (e) {
      setSaid({ ok: false, text: e instanceof Error ? e.message : 'That did not save.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-2 text-xs" data-testid={`login-${staffId}`}>
      {editing ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void run(() => setStaffLoginEmail(staffId, email), `${name.split(' ')[0]} can now sign in with that email.`)
          }}
        >
          <input
            type="email"
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@company.com"
            aria-label={`Sign-in email for ${name}`}
            className="min-h-11 min-w-0 flex-1 rounded-md border border-border bg-ink px-3 text-base text-cream sm:min-h-9 sm:text-sm"
          />
          <button type="submit" disabled={busy || !email.includes('@')} className="min-h-11 rounded-md bg-gold px-3 font-medium text-ink disabled:opacity-40 sm:min-h-9">
            {busy ? 'Saving…' : 'Save'}
          </button>
          <button type="button" className="min-h-11 px-2 text-muted hover:text-cream sm:min-h-9" onClick={() => setEditing(false)}>
            Cancel
          </button>
          {info?.hasPassword ? <p className="w-full text-muted">A new email means they set a new password too.</p> : null}
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className={info ? 'text-cream/85' : 'text-gold'}>
            {info ? `${info.email} · ${info.hasPassword ? `password set · ${info.devices} ${info.devices === 1 ? 'device' : 'devices'}` : 'has not set a password yet'}` : 'No sign-in email yet'}
          </span>
          <button
            type="button"
            className="min-h-8 text-gold underline underline-offset-2"
            onClick={() => {
              setEmail(info?.email ?? '')
              setSaid(null)
              setEditing(true)
            }}
          >
            {info ? 'Change' : 'Add email'}
          </button>
          {info?.hasPassword ? (
            <button
              type="button"
              disabled={busy}
              className="min-h-8 text-muted underline underline-offset-2 hover:text-late"
              onClick={() => {
                if (!window.confirm(`Sign ${name} out of every phone and computer?`)) return
                void run(() => signOutEverywhere(staffId), `${name.split(' ')[0]} is signed out everywhere, within the hour.`)
              }}
            >
              Sign out everywhere
            </button>
          ) : null}
        </div>
      )}
      {said ? <p className={said.ok ? 'mt-1 text-onplan' : 'mt-1 text-late'}>{said.text}</p> : null}
    </div>
  )
}
