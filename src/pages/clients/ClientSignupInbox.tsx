/**
 * Clients page: new clients who filled in the public form (/client), waiting
 * for a person to put them on the client list.
 *
 * Takes no room when nothing is waiting. Everything shown came from outside,
 * so it is drawn as plain text only.
 */

import { useMemo, useState, useSyncExternalStore } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { pendingClientSignups, type ClientSignup } from '@/domain/clientForm'
import { suggestClientsForSignup } from '@/domain/clientSignupFiling'
import { telHref } from '@/domain/operatorForm'
import { fileClientSignup, previewClientFiling, type ClientFilingTarget } from '@/lib/clientSignupFile'
import {
  getClientSignups,
  setClientSignupStatus,
  subscribeClientSignups,
} from '@/lib/clientSignupStore'
import type { ClientProfile } from '@/lib/clientStore'

const caption = 'block text-xs font-medium uppercase tracking-wider text-muted'
const quietButton =
  'min-h-11 rounded-md border border-border px-4 py-2 text-sm text-cream hover:border-gold/40 disabled:opacity-60'

/** When it was sent, in the reader's own time zone. */
function sentWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function ClientSignupInbox(props: {
  clients: ClientProfile[]
  onFiled: (clientId: string) => void
}) {
  const snap = useSyncExternalStore(subscribeClientSignups, getClientSignups, getClientSignups)
  const loc = useLocation()
  const [openId, setOpenId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const waiting = pendingClientSignups(snap.rows)
  const dismissed = snap.rows.filter((r) => r.status === 'dismissed')

  if (snap.source === 'signed_out') {
    return (
      <p className="text-xs text-muted" data-testid="client-signup-signed-out">
        New client sign-ups show here once you{' '}
        <Link
          to={`/staff/sign-in?next=${encodeURIComponent(`${loc.pathname}${loc.search}`)}`}
          className="font-medium text-gold underline underline-offset-2"
        >
          sign in with a code
        </Link>
        .
      </p>
    )
  }
  if (snap.source === 'not_ready') {
    return (
      <p className="text-xs text-late" role="status" data-testid="client-signup-not-ready">
        New client sign-ups could not be read just now. Reload to try again.
      </p>
    )
  }
  if (!waiting.length && !notice && !dismissed.length) return null

  return (
    <section
      className={
        waiting.length || notice
          ? 'space-y-3 rounded-lg border border-gold/40 bg-surface p-3'
          : 'px-1'
      }
      data-testid="client-signup-inbox"
    >
      {waiting.length ? (
        <h2 className="flex items-center gap-2 text-base font-semibold text-cream">
          New client sign-ups
          <span
            className="rounded-full bg-gold px-2 py-0.5 text-xs font-semibold text-ink"
            data-testid="client-signup-count"
          >
            {waiting.length}
          </span>
        </h2>
      ) : null}

      {notice ? (
        <p
          className="rounded-md border border-onplan/50 bg-onplan/10 px-3 py-2 text-sm text-cream"
          role="status"
          data-testid="client-signup-notice"
        >
          {notice}
        </p>
      ) : null}

      {waiting.length ? (
        <ul className="space-y-2">
          {waiting.map((signup) => (
            <li
              key={signup.id}
              className="rounded-lg border border-border bg-ink/40"
              data-testid="client-signup-card"
            >
              <button
                type="button"
                className="flex min-h-11 w-full items-start justify-between gap-3 px-3 py-2.5 text-left"
                aria-expanded={openId === signup.id}
                onClick={() => setOpenId(openId === signup.id ? null : signup.id)}
              >
                <span className="min-w-0">
                  <span className="block break-words text-sm font-semibold text-cream">
                    {signup.company}
                  </span>
                  <span className="mt-0.5 block text-xs text-muted">
                    {signup.contact} · sent {sentWhen(signup.sentAt)}
                    {snap.localIds.has(signup.id) ? ' · this browser only' : ''}
                  </span>
                </span>
                <span className="shrink-0 pt-0.5 text-xs text-gold">
                  {openId === signup.id ? 'Close' : 'Open'}
                </span>
              </button>
              {openId === signup.id ? (
                <SignupDetail
                  signup={signup}
                  clients={props.clients}
                  onDone={(text, clientId) => {
                    setOpenId(null)
                    setNotice(text)
                    if (clientId) props.onFiled(clientId)
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {dismissed.length ? (
        <details className="text-xs text-muted">
          <summary className="min-h-11 cursor-pointer py-3">
            Dismissed sign-ups ({dismissed.length})
          </summary>
          <ul className="space-y-1">
            {dismissed.map((signup) => (
              <li key={signup.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words text-cream">
                  {signup.company}
                  <span className="text-muted"> · sent {sentWhen(signup.sentAt)}</span>
                </span>
                <button
                  type="button"
                  className="min-h-11 text-gold underline underline-offset-2"
                  onClick={() => void setClientSignupStatus(signup.id, 'pending', null)}
                >
                  Bring back
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  )
}

function SignupDetail(props: {
  signup: ClientSignup
  clients: ClientProfile[]
  onDone: (notice: string, clientId?: string) => void
}) {
  const { signup } = props
  const suggestions = useMemo(
    () => suggestClientsForSignup(signup, props.clients),
    [signup, props.clients],
  )
  const [target, setTarget] = useState<ClientFilingTarget>(
    suggestions[0] ? { kind: 'existing', clientId: suggestions[0].client.id } : { kind: 'new' },
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const plan = previewClientFiling(signup, target)
  const picked =
    target.kind === 'existing' ? props.clients.find((c) => c.id === target.clientId) : undefined
  const tel = telHref(signup.phone)

  async function run(work: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not save. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const add = () =>
    run(async () => {
      const result = await fileClientSignup(signup, target)
      if (!result.ok) {
        setError(result.message)
        return
      }
      props.onDone(
        result.marked
          ? `${signup.company} is on the client list${result.clientName === signup.company ? '' : ` under ${result.clientName}`}.`
          : `${result.clientName} is on the client list, but the sign-up could not be marked as done. Dismiss it so it is not added twice.`,
        result.clientId,
      )
    })

  const dismiss = () =>
    run(async () => {
      if (await setClientSignupStatus(signup.id, 'dismissed', null)) {
        props.onDone(`${signup.company}: sign-up dismissed. It is kept under Dismissed sign-ups.`)
      } else setError('That did not save. Try again.')
    })

  const choice = (on: boolean) =>
    `flex min-h-11 w-full items-center gap-2 rounded-md border px-3 py-2 text-left text-sm text-cream ${
      on ? 'border-gold bg-gold/10' : 'border-border hover:border-gold/40'
    }`
  const dot = (on: boolean) =>
    `h-3.5 w-3.5 shrink-0 rounded-full border ${on ? 'border-gold bg-gold' : 'border-muted'}`

  return (
    <div className="space-y-3 border-t border-border px-3 py-3 text-sm text-cream">
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="min-w-0">
          <dt className={caption}>Phone</dt>
          <dd className="mt-0.5">
            {tel ? (
              <a href={tel} className="text-gold underline underline-offset-2">
                {signup.phone}
              </a>
            ) : (
              signup.phone
            )}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className={caption}>Email</dt>
          <dd className="mt-0.5 break-all">{signup.email}</dd>
        </div>
        <div className="min-w-0">
          <dt className={caption}>Invoices to</dt>
          <dd className="mt-0.5 break-all">{signup.invoiceEmail || 'Same email'}</dd>
        </div>
      </dl>
      {signup.notes ? (
        <div data-testid="client-signup-note">
          <div className={caption}>Their note</div>
          <p className="mt-0.5 whitespace-pre-line break-words">{signup.notes}</p>
          <p className="mt-1 text-xs text-muted">
            If this is an aircraft or crew rule, set it under the client&apos;s rules after adding them.
          </p>
        </div>
      ) : null}

      {suggestions.length ? (
        <div role="radiogroup" aria-label="Which client" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {suggestions.map(({ client, why }) => {
            const on = target.kind === 'existing' && target.clientId === client.id
            return (
              <button
                key={client.id}
                type="button"
                role="radio"
                aria-checked={on}
                className={choice(on)}
                onClick={() => setTarget({ kind: 'existing', clientId: client.id })}
                data-testid="client-signup-target-existing"
              >
                <span className={dot(on)} />
                <span className="min-w-0 break-words">
                  {client.name}
                  <span className="block text-xs text-muted">Already a client. {why}</span>
                </span>
              </button>
            )
          })}
          <button
            type="button"
            role="radio"
            aria-checked={target.kind === 'new'}
            className={choice(target.kind === 'new')}
            onClick={() => setTarget({ kind: 'new' })}
            data-testid="client-signup-target-new"
          >
            <span className={dot(target.kind === 'new')} />
            <span className="min-w-0 break-words">
              Add as a new client
              <span className="block text-xs text-muted">{signup.company}</span>
            </span>
          </button>
        </div>
      ) : null}

      <div data-testid="client-signup-plan">
        <div className={caption}>What this does</div>
        <ul className="mt-1 list-disc space-y-0.5 pl-5">
          {plan.changes.map((c) => (
            <li key={c} className="break-words">
              {c}
            </li>
          ))}
          {plan.leftAlone.map((c) => (
            <li key={c} className="break-words text-muted">
              {c}
            </li>
          ))}
        </ul>
      </div>

      {plan.warning ? (
        <p
          className="rounded-md border border-late/60 bg-late/10 px-3 py-2"
          role="alert"
          data-testid="client-signup-warning"
        >
          {plan.warning}
        </p>
      ) : null}
      {error ? (
        <p className="text-late" role="alert">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="min-h-11 rounded-md bg-gold px-4 py-2 text-sm font-semibold text-ink hover:bg-gold-lt disabled:opacity-60"
          disabled={busy}
          onClick={() => void add()}
          data-testid="client-signup-add"
        >
          {busy ? 'Saving…' : picked ? `Add to ${picked.name}` : 'Add to client list'}
        </button>
        <button
          type="button"
          className={quietButton}
          disabled={busy}
          onClick={() => void dismiss()}
          data-testid="client-signup-dismiss"
        >
          Dismiss
        </button>
      </div>
    </div>
  )
}
