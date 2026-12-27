/**
 * Shared trip SMS/ops thread — messages between dispatch, crew, ground, FBO.
 * Same source of truth as TripPage (tripStore.thread).
 */

import { useEffect, useRef, useState } from 'react'
import {
  postThreadMessage,
  type TripStoreRow,
} from '@/lib/tripStore'
import { getSession } from '@/lib/staffStore'

type Props = {
  trip: TripStoreRow
  /** Taller pane for the Chat workspace */
  tall?: boolean
  /** Optional label override */
  title?: string
}

export function TripThreadPanel({
  trip,
  tall = false,
  title = 'Trip thread',
}: Props) {
  const [body, setBody] = useState('')
  const bottomRef = useRef<HTMLDivElement | null>(null)

  // Follow new messages, but never move the page when the trip first opens.
  const seen = useRef({ id: trip.id, count: trip.thread.length })
  useEffect(() => {
    const prev = seen.current
    seen.current = { id: trip.id, count: trip.thread.length }
    if (prev.id !== trip.id || trip.thread.length <= prev.count) return
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [trip.thread.length, trip.id])

  const dispatcherName = getSession()?.name?.trim() || 'OnFly Dispatch'

  function postAsDispatch() {
    const text = body.trim()
    if (!text) return
    postThreadMessage(trip.id, {
      from: dispatcherName,
      channel: 'web',
      body: text,
    })
    setBody('')
  }

  const maxH = tall ? 'max-h-[min(28rem,50vh)]' : 'max-h-48'

  return (
    <section className="flex min-h-0 flex-col rounded-lg border border-border bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-xs uppercase tracking-wider text-muted">{title}</h2>
          <p className="mt-1 text-[11px] text-muted">
            Text thread for crew, drivers, FBO and dispatch. Clients are never on it;
            they use their tracking page.
          </p>
        </div>
        {trip.thread_number && !trip.thread_disbanded_at ? (
          <div className="avionic rounded border border-gold/40 bg-gold/10 px-2 py-1 text-xs text-gold">
            {trip.thread_number}
          </div>
        ) : trip.thread_disbanded_at ? (
          <div className="rounded border border-border px-2 py-1 text-xs text-muted">
            Disbanded
          </div>
        ) : (
          <div className="rounded border border-border px-2 py-1 text-xs text-muted">
            No text number yet
          </div>
        )}
      </div>

      <ul className={`mt-3 space-y-2 overflow-y-auto ${maxH}`}>
        {trip.thread.length === 0 && (
          <li className="text-sm text-muted">No messages yet — say hello.</li>
        )}
        {trip.thread.map((m) => {
          const isDispatch =
            /dispatch|onfly/i.test(m.from) || m.channel === 'web'
          return (
            <li
              key={m.id}
              className={[
                'rounded-md border px-3 py-2 text-sm',
                isDispatch
                  ? 'ml-4 border-gold/30 bg-gold/5'
                  : 'mr-4 border-border bg-ink/40',
              ].join(' ')}
            >
              <div className="flex flex-wrap gap-2 text-[10px] text-muted">
                <span className="avionic">
                  {new Date(m.at).toISOString().slice(11, 19)}Z
                </span>
                <span className="font-medium text-cream/80">{m.from}</span>
                <span className="uppercase tracking-wider">{m.channel}</span>
                {m.parsed_kind && (
                  <span className="text-gold">parsed: {m.parsed_kind}</span>
                )}
              </div>
              <p className="mt-1 whitespace-pre-wrap text-cream">{m.body}</p>
            </li>
          )
        })}
        <div ref={bottomRef} />
      </ul>

      <div className="mt-3 flex gap-2 border-t border-border pt-3">
        <input
          className="min-w-0 flex-1 rounded border border-border bg-ink px-3 py-2 text-sm text-cream"
          placeholder="Message · wheels up / arrived / delivered…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              postAsDispatch()
            }
          }}
          disabled={Boolean(trip.thread_disbanded_at)}
        />
        <button
          type="button"
          className="rounded bg-gold px-3 py-2 text-sm font-medium text-ink disabled:opacity-40"
          disabled={!body.trim() || Boolean(trip.thread_disbanded_at)}
          onClick={postAsDispatch}
        >
          Send
        </button>
      </div>
    </section>
  )
}
