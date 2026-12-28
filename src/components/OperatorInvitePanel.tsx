/**
 * Network hub → Add operator.
 *
 * The main path is one short form: copy its link, send it to the operator
 * yourself, and what they send back waits under Operator records. It asks
 * for phone numbers, insurance and the D085. No W-9 and no banking.
 *
 * The older emailed packet (/join/:token), which also asks for banking, is
 * still here, folded away, for anyone who needs it.
 */

import { useMemo, useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import { CopyOperatorFormLink } from '@/components/CopyOperatorFormLink'
import { OPERATOR_FORM_PATH, OPERATOR_RECORDS_PATH } from '@/domain/operatorForm'
import {
  isLiveEmailConfigured,
  isRealEmailEnabled,
} from '@/adapters/email'
import { absoluteAppUrl } from '@/lib/appUrl'
import {
  listOperatorInvites,
  subscribeOperatorInvites,
} from '@/lib/operatorInviteStore'
import {
  joinPacketUrl,
  renderShortNetworkInviteHtml,
  sendNetworkPacketInvite,
} from '@/lib/operatorNetworkInviteEmail'

const field =
  'mt-1 w-full rounded-md border border-border bg-ink px-3 py-2 text-sm text-cream outline-none focus:border-gold'
const label = 'block text-xs text-muted'

export function OperatorInvitePanel() {
  const live = isLiveEmailConfigured()
  const realFlag = isRealEmailEnabled()
  const invites = useSyncExternalStore(
    subscribeOperatorInvites,
    listOperatorInvites,
    listOperatorInvites,
  )
  const [to, setTo] = useState('')
  const [company, setCompany] = useState('')
  const [previewOpen, setPreviewOpen] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [lastUrl, setLastUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const previewHtml = useMemo(
    () =>
      renderShortNetworkInviteHtml({
        companyName: company || undefined,
        joinUrl: absoluteAppUrl('/join/preview-token'),
      }),
    [company],
  )

  async function send() {
    setBusy(true)
    setStatus(null)
    try {
      const result = await sendNetworkPacketInvite({
        to,
        companyName: company || undefined,
      })
      setLastUrl(result.joinUrl)
      setStatus(`Sent to ${result.to}.`)
      setTo('')
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const step = 'flex gap-3 rounded-lg border border-border bg-surface p-3'
  const num =
    'grid h-8 w-8 shrink-0 place-items-center rounded-full border border-gold/60 text-sm font-semibold text-gold'

  return (
    <div className="mx-auto w-full max-w-2xl space-y-5">
      <header>
        <h2 className="text-lg font-semibold text-cream">Add an operator</h2>
        <p className="mt-1 text-sm text-muted">
          Send them one short form. No W-9 and no banking.
        </p>
      </header>

      <ol className="space-y-2">
        <li className={step}>
          <span className={num}>1</span>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-cream">Copy the link and send it</div>
            <p className="mt-0.5 text-xs text-muted">
              Text or email it yourself. The app does not send it for you.
            </p>
            <CopyOperatorFormLink className="mt-3" />
            <a href={OPERATOR_FORM_PATH} target="_blank" rel="noreferrer noopener" className="mt-2 inline-block">
              <span className="inline-flex min-h-11 items-center text-sm text-gold underline underline-offset-2">
                See the form
              </span>
            </a>
          </div>
        </li>
        <li className={step}>
          <span className={num}>2</span>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-cream">They fill it in on a phone</div>
            <p className="mt-0.5 text-xs text-muted">
              Phone numbers, insurance and D085. About two minutes, no account.
            </p>
          </div>
        </li>
        <li className={step}>
          <span className={num}>3</span>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-cream">It waits in Operator records</div>
            <p className="mt-0.5 text-xs text-muted">
              Look it over and put it on a record. That does not approve them:
              insurance and certificate are still checked before any booking.
            </p>
            <Link to={OPERATOR_RECORDS_PATH} className="mt-1 inline-block" data-testid="open-operator-records">
              <span className="inline-flex min-h-11 items-center text-sm text-gold underline underline-offset-2">
                Open Operator records
              </span>
            </Link>
          </div>
        </li>
      </ol>

      <details className="rounded-lg border border-border px-3" data-testid="older-packet">
        <summary className="min-h-11 cursor-pointer py-3 text-sm text-muted">
          Older emailed packet (also asks for banking)
        </summary>
        <div className="space-y-5 pb-3">
      <p className="text-sm text-muted">
        Emails a personal link. They upload charter certificate, D085 and
        insurance certificate, and are asked for ACH or wire details.
        {!live && realFlag ? ' Email delivery needs Supabase keys configured.' : ''}
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className={label}>
          Operator email
          <input
            type="email"
            className={field}
            value={to}
            onChange={(e) => setTo(e.target.value)}
            placeholder="ops@operator.com"
            autoComplete="email"
          />
        </label>
        <label className={label}>
          Company <span className="normal-case text-muted/70">(optional)</span>
          <input
            className={field}
            value={company}
            onChange={(e) => setCompany(e.target.value)}
            placeholder="Acme Air"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy || !to.includes('@')}
          onClick={() => void send()}
          className="rounded-md bg-gold px-4 py-2 text-sm font-medium text-ink hover:bg-gold-lt disabled:opacity-50"
        >
          {busy ? 'Sending…' : 'Send packet link'}
        </button>
        <button
          type="button"
          onClick={() => setPreviewOpen(true)}
          className="rounded-md border border-border px-4 py-2 text-sm text-cream hover:border-gold/40"
        >
          Preview email
        </button>
      </div>
      {status && <p className="text-xs text-muted">{status}</p>}
      {lastUrl && (
        <p className="break-all font-mono text-xs text-gold">
          Link: {lastUrl}
        </p>
      )}

      <section className="space-y-2">
        <h3 className="text-xs uppercase tracking-wider text-muted">
          Recent invites
        </h3>
        {invites.length === 0 ? (
          <p className="text-sm text-muted">None yet.</p>
        ) : (
          <ul className="space-y-2">
            {invites.slice(0, 12).map((inv) => (
              <li
                key={inv.token}
                className="rounded-md border border-border bg-ink px-3 py-2 text-sm"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-cream">
                    {inv.company_name || inv.email}
                  </span>
                  <span className="text-xs text-muted">
                    {inv.completed_at
                      ? 'Submitted'
                      : inv.sent_at
                        ? 'Sent'
                        : 'Draft'}
                  </span>
                </div>
                <div className="mt-0.5 text-xs text-muted">{inv.email}</div>
                <a
                  href={joinPacketUrl(inv.token)}
                  className="mt-1 inline-block font-mono text-[11px] text-gold hover:text-gold-lt"
                  target="_blank"
                  rel="noreferrer"
                >
                  {joinPacketUrl(inv.token)}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="text-xs text-muted">
        After they submit, open <span className="text-cream">Operators</span>.
        Their documents show on their card. Confirm tails and NEEDS-INFO flags
        before booking.
      </p>
        </div>
      </details>

      {previewOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-ink/70 p-0 sm:items-center sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label="Email preview"
        >
          <div className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-xl border border-border bg-cream sm:rounded-xl">
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <h3 className="text-sm font-semibold text-ink">Email preview</h3>
              <button
                type="button"
                className="text-sm text-muted"
                onClick={() => setPreviewOpen(false)}
              >
                Close
              </button>
            </div>
            <iframe
              title="Network invite preview"
              className="min-h-[60vh] w-full flex-1 bg-white"
              srcDoc={previewHtml}
            />
          </div>
        </div>
      )}
    </div>
  )
}
