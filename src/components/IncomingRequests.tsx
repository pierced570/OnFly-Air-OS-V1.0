/**
 * A client asked for a firm price and nobody has it yet: shown on top of every
 * desk screen, with a sound, until someone taps "Take it". The first one wins.
 */

import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { newJobHref } from '@/domain/newJob'
import { chimeMuted, setChimeMuted, startChime, stopChime } from '@/lib/deskChime'
import { takeRequest, useRequestInbox } from '@/lib/requestInbox'

function ago(iso: string, now: number): string {
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000))
  return min < 1 ? 'just now' : min < 60 ? `${min} min ago` : `${Math.round(min / 60)} hr ago`
}

export function IncomingRequests() {
  const waiting = useRequestInbox().filter((r) => r.kind === 'firm' && r.status === 'new')
  const nav = useNavigate()
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [muted, setMuted] = useState(chimeMuted)
  const [now, setNow] = useState(() => Date.now())
  const ringing = waiting.length > 0 && !muted

  useEffect(() => {
    if (!ringing) return
    startChime()
    return stopChime
  }, [ringing])

  useEffect(() => {
    if (!waiting.length) return
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(id)
  }, [waiting.length])

  useEffect(() => {
    if (!note) return
    const id = window.setTimeout(() => setNote(null), 8000)
    return () => window.clearTimeout(id)
  }, [note])

  if (!waiting.length && !note) return null
  return (
    <div className="shrink-0 border-b border-gold/50 bg-gold/15 text-cream" role="alert" data-testid="incoming-requests">
      {waiting.slice(0, 3).map((r) => (
        <div key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-gold/20 px-4 py-2.5 last:border-b-0 sm:px-6">
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-gold">
              New request · {ago(r.firmAt ?? r.createdAt, now)}
            </div>
            <div className="truncate text-base font-semibold">
              {[r.clientName || r.email || 'Client', r.lane].filter(Boolean).join(' · ')}
            </div>
            {r.summary ? <div className="truncate text-xs text-cream/75">{r.summary}</div> : null}
          </div>
          <button
            type="button"
            disabled={busy !== null}
            data-testid="take-request"
            className="min-h-11 shrink-0 rounded-md bg-gold px-5 text-sm font-semibold text-ink hover:bg-gold-lt disabled:opacity-50"
            onClick={() => {
              setBusy(r.id)
              setNote(null)
              void takeRequest(r.id)
                .then((res) => {
                  if (res.ok) nav(newJobHref({ requestId: r.id }))
                  else setNote(res.message)
                })
                .catch((e) => setNote(e instanceof Error ? e.message : 'That did not go through. Try again.'))
                .finally(() => setBusy(null))
            }}
          >
            {busy === r.id ? 'Taking…' : 'Take it'}
          </button>
        </div>
      ))}
      <div className="flex items-center justify-between gap-3 px-4 pb-1.5 text-xs text-cream/75 sm:px-6">
        <span data-testid="incoming-note">{note ?? (waiting.length > 3 ? `${waiting.length - 3} more waiting in Dispatch` : '')}</span>
        {waiting.length ? (
          <button
            type="button"
            className="min-h-8 underline underline-offset-2"
            onClick={() => {
              setChimeMuted(!muted)
              setMuted(!muted)
            }}
          >
            {muted ? 'Turn sound on' : 'Mute on this device'}
          </button>
        ) : null}
      </div>
    </div>
  )
}
