/**
 * Financials → Invoices from operators → "Invoices from email".
 *
 * Turns on the mailbox hand-off: a person makes a key here, pastes the script
 * it comes in into the mailbox's own Google account, and from then on operator
 * invoices land in this queue every few minutes. The key is shown once.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  MAILBOX_CHECK_MINUTES,
  MAILBOX_DONE_LABEL,
  MAILBOX_SEND_LABEL,
  checkInAgo,
  mailboxStatus,
  type InboundKey,
} from '@/domain/ledger/inboundMail'
import {
  loadMailboxKeys,
  makeMailboxKey,
  turnOffMailboxKey,
  type MailboxKeys,
} from '@/lib/ledgerMailbox'
import type { LedgerState } from '@/lib/ledgerStore'
import { formatDay } from '@/pages/ledger/ledgerUi'

const NEW_PROJECT_URL = 'https://script.google.com/home/projects/create'
const POLL_MS = 20_000

type Made = { key: InboundKey; script: string }

export function MailboxCard({ state }: { state: LedgerState }) {
  const live = state.mode === 'live' && state.saves
  const [loaded, setLoaded] = useState<MailboxKeys | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [label, setLabel] = useState('')
  const [setting, setSetting] = useState(false)
  const [made, setMade] = useState<Made | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const scriptBox = useRef<HTMLTextAreaElement>(null)

  const refresh = useCallback(async () => {
    const next = await loadMailboxKeys()
    setLoaded(next)
    setNow(Date.now())
  }, [])

  useEffect(() => {
    if (!live) return
    void refresh()
  }, [live, refresh])

  const keys = loaded?.ready ? loaded.keys : []
  const status = mailboxStatus(keys, now)
  const liveKeys = keys.filter((k) => !k.revoked_at)

  // While a mailbox has not checked in yet, keep looking so the card turns
  // green on its own.
  const watching = live && (status.state === 'waiting' || made != null)
  useEffect(() => {
    if (!watching) return
    const timer = setInterval(() => void refresh(), POLL_MS)
    return () => clearInterval(timer)
  }, [watching, refresh])

  async function make() {
    setBusy(true)
    setError(null)
    const out = await makeMailboxKey(label)
    setBusy(false)
    if (!out.ok) {
      setError(out.message)
      return
    }
    setMade({ key: out.key, script: out.script })
    setCopied(false)
    setSetting(false)
    setLabel('')
    void refresh()
  }

  async function copy() {
    if (!made) return
    try {
      await navigator.clipboard.writeText(made.script)
      setCopied(true)
    } catch {
      // Older browsers: select it so a person can copy by hand.
      scriptBox.current?.focus()
      scriptBox.current?.select()
      setCopied(false)
      setError('Could not copy on its own. The script is selected below: copy it by hand.')
    }
  }

  async function turnOff(key: InboundKey) {
    setBusy(true)
    setError(null)
    const out = await turnOffMailboxKey(key.id)
    setBusy(false)
    if (!out.ok) setError(out.message ?? 'Could not turn it off.')
    if (made?.key.id === key.id) setMade(null)
    void refresh()
  }

  if (!live) {
    return (
      <div className="lgr-glass lgr-card">
        <h3>
          Invoices from email
          <small>
            Sign in with a code to turn this on. The mailbox then hands operator invoices to this queue every{' '}
            {MAILBOX_CHECK_MINUTES} minutes.
          </small>
        </h3>
      </div>
    )
  }

  if (loaded && !loaded.ready) {
    return (
      <div className="lgr-glass lgr-card">
        <h3>
          Invoices from email
          <small>{loaded.message}</small>
        </h3>
      </div>
    )
  }

  const madeSeen = made ? keys.find((k) => k.id === made.key.id)?.last_used_at : null

  return (
    <div className="lgr-glass lgr-card">
      <div className="lgr-trip-top">
        <h3>
          Invoices from email
          <small>
            {status.state === 'on'
              ? `${status.key.label || 'Mailbox'} checked in ${checkInAgo(status.last_seen_at, now)}. New invoices arrive every ${MAILBOX_CHECK_MINUTES} minutes.`
              : status.state === 'waiting'
                ? 'Waiting for the mailbox to check in. Run setUp in the script to finish.'
                : `Off. Turn it on and the mailbox hands operator invoices to this queue every ${MAILBOX_CHECK_MINUTES} minutes.`}
          </small>
        </h3>
        <span
          className={`lgr-chip ${
            status.state === 'on'
              ? status.quiet_minutes
                ? 'lgr-chip--red'
                : 'lgr-chip--green'
              : status.state === 'waiting'
                ? 'lgr-chip--gold'
                : ''
          }`}
          style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
        >
          {status.state === 'on' ? (status.quiet_minutes ? 'Quiet' : 'On') : status.state === 'waiting' ? 'Waiting' : 'Off'}
        </span>
      </div>

      {status.state === 'on' && status.quiet_minutes ? (
        <div className="lgr-notice lgr-notice--bad" role="status">
          <span>
            No check-in since {checkInAgo(status.last_seen_at, now)}. Open the project at script.google.com and look
            under Executions for the reason.
          </span>
        </div>
      ) : null}

      {made ? (
        <>
          <ol className="lgr-steplist lgr-steplist--num">
            <li className={copied ? 'is-done' : ''}>
              <span className="dot">1</span>
              <div>
                <div className="t">Copy the script</div>
                <div className="b">It carries the key for {made.key.label || 'this mailbox'}. It is shown this once.</div>
                <div className="lgr-row-btns" style={{ marginTop: 8 }}>
                  <button type="button" className="lgr-btn lgr-btn--gold" onClick={() => void copy()}>
                    {copied ? 'Copied' : 'Copy the script'}
                  </button>
                </div>
              </div>
            </li>
            <li>
              <span className="dot">2</span>
              <div>
                <div className="t">Paste it into Google Apps Script</div>
                <div className="b">
                  Signed in as the mailbox that gets the invoices. Delete what is there, paste, press Save.
                </div>
                <div className="lgr-row-btns" style={{ marginTop: 8 }}>
                  <a className="lgr-btn" href={NEW_PROJECT_URL} target="_blank" rel="noreferrer">
                    Open a new script
                  </a>
                </div>
              </div>
            </li>
            <li>
              <span className="dot">3</span>
              <div>
                <div className="t">Run setUp once</div>
                <div className="b">
                  Pick setUp next to Run, press Run, then Allow. If Google says the app is not verified, choose
                  Advanced and continue: it is your own script.
                </div>
              </div>
            </li>
            <li className={madeSeen ? 'is-done' : ''}>
              <span className="dot">4</span>
              <div>
                <div className="t">{madeSeen ? 'The mailbox checked in' : 'Wait for the check-in'}</div>
                <div className="b">
                  {madeSeen
                    ? 'Done. Invoices from the last two weeks are on their way.'
                    : 'This card turns green on its own, usually within a minute of step 3.'}
                </div>
              </div>
            </li>
          </ol>
          <details className="lgr-details">
            <summary>Show the script</summary>
            <textarea ref={scriptBox} className="lgr-code" readOnly value={made.script} rows={10} spellCheck={false} />
          </details>
          <div className="lgr-row-btns">
            <button type="button" className="lgr-btn" onClick={() => setMade(null)}>
              {madeSeen ? 'Done' : 'I have pasted it'}
            </button>
          </div>
        </>
      ) : null}

      {!made && liveKeys.length > 0 ? (
        <div className="lgr-rows">
          {liveKeys.map((k) => (
            <div className="lgr-line" key={k.id}>
              <div className="l">
                {k.label || 'Mailbox'}
                <small>
                  {k.last_used_at ? `Last check-in ${checkInAgo(k.last_used_at, now)}` : 'Has not checked in yet'}
                  {k.created_at ? ` · set up ${formatDay(k.created_at)}` : ''}
                  {k.created_by ? ` by ${k.created_by}` : ''}
                </small>
              </div>
              <div className="r">
                <button
                  type="button"
                  className="lgr-link lgr-link--tap"
                  disabled={busy || !state.can_edit}
                  onClick={() => void turnOff(k)}
                >
                  Turn off
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {!made && setting ? (
        <div className="lgr-form">
          <label className="lgr-field full">
            <span>Which mailbox</span>
            <input
              className="lgr-input"
              value={label}
              maxLength={80}
              placeholder="Accounts inbox"
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
          <div className="lgr-row-btns full">
            <button
              type="button"
              className="lgr-btn lgr-btn--gold"
              disabled={busy || !state.can_edit}
              onClick={() => void make()}
            >
              {busy ? 'Making…' : 'Make the script'}
            </button>
            <button type="button" className="lgr-btn lgr-btn--quiet" onClick={() => setSetting(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {!made && !setting ? (
        <div className="lgr-row-btns">
          <button
            type="button"
            className={`lgr-btn ${liveKeys.length ? '' : 'lgr-btn--gold'}`}
            disabled={!state.can_edit || loaded == null}
            onClick={() => {
              setError(null)
              setSetting(true)
            }}
          >
            {liveKeys.length ? 'Add another mailbox' : 'Turn on'}
          </button>
        </div>
      ) : null}

      {error ? (
        <div className="lgr-notice lgr-notice--bad" role="status">
          <span>{error}</span>
        </div>
      ) : null}

      {liveKeys.length > 0 || made ? (
        <div className="lgr-meta" style={{ marginTop: 0 }}>
          An email the search missed: label it <b>{MAILBOX_SEND_LABEL}</b> in Gmail and it is sent on the next check.
          Sent emails get the label <b>{MAILBOX_DONE_LABEL}</b>. Nothing is replied to, moved or deleted.
        </div>
      ) : null}
    </div>
  )
}
