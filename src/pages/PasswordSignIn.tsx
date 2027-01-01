/**
 * Staff sign-in: email and password. The first time on a device, and every 30
 * days after that, a code comes by email as well.
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { BrandLockup } from '@/components/BrandLockup'
import {
  PASSWORD_MIN,
  codeWasDue,
  enterPasswordCode,
  finishPasswordSetup,
  lastSignInEmail,
  requestPasswordSetup,
  resendPasswordCode,
  signInWithPassword,
  type PasswordStep,
} from '@/lib/staffPassword'

type View = { kind: 'login' } | { kind: 'code'; ticket: string; sentTo: string } | { kind: 'setup' } | { kind: 'choose' }

function Field(props: { label: string; children: ReactNode }) {
  return (
    <label className="ssi-lab">
      <span className="g-label">{props.label}</span>
      <span className="g-field">{props.children}</span>
    </label>
  )
}

export function PasswordSignIn({ embedded, why, onSignedIn, foot }: { embedded?: boolean; why?: string; onSignedIn?: () => void; foot?: ReactNode }) {
  const [view, setView] = useState<View>({ kind: 'login' })
  const [email, setEmail] = useState(lastSignInEmail)
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(() => (codeWasDue() ? 'It has been 30 days, so we will email you a new code.' : null))
  const first = useRef<HTMLInputElement>(null)

  useEffect(() => {
    first.current?.focus()
  }, [view.kind])

  function go(next: View) {
    setView(next)
    setCode('')
    setError(null)
  }

  async function run(what: () => Promise<PasswordStep>, then?: (s: PasswordStep) => void) {
    setBusy(true)
    setError(null)
    setNote(null)
    try {
      const s = await what()
      if (s.kind === 'error') {
        if (s.startAgain) go({ kind: 'login' })
        setError(s.message)
      } else if (s.kind === 'in') onSignedIn?.()
      else if (then) then(s)
      else if (s.kind === 'code') go({ kind: 'code', ticket: s.ticket, sentTo: s.sentTo })
    } finally {
      setBusy(false)
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (view.kind === 'login') void run(() => signInWithPassword(email, password))
    else if (view.kind === 'code') void run(() => enterPasswordCode(view.ticket, code))
    else if (view.kind === 'setup') {
      void run(
        () => requestPasswordSetup(email),
        () => {
          setPassword('')
          go({ kind: 'choose' })
        },
      )
    } else void run(() => finishPasswordSetup(email, code, password))
  }

  const codeField = (
    <Field label="6-digit code">
      <input
        ref={first}
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
        inputMode="numeric"
        autoComplete="one-time-code"
        aria-label="6-digit code"
        data-testid="pw-code"
        style={{ letterSpacing: '.3em' }}
      />
    </Field>
  )
  const passwordField = (isNew: boolean) => (
    <Field label={isNew ? `New password, at least ${PASSWORD_MIN} characters` : 'Password'}>
      <input
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        type={show ? 'text' : 'password'}
        autoComplete={isNew ? 'new-password' : 'current-password'}
        aria-label={isNew ? 'New password' : 'Password'}
        data-testid="pw-password"
      />
      <button type="button" className="ssi-link" onClick={() => setShow((v) => !v)} aria-pressed={show}>
        {show ? 'Hide' : 'Show'}
      </button>
    </Field>
  )
  const emailField = (
    <Field label="Your work email">
      <input
        ref={first}
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        type="email"
        inputMode="email"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        autoComplete="username"
        aria-label="Your work email"
        data-testid="pw-email"
      />
    </Field>
  )

  const TEXT = {
    login: { title: 'Sign in', sub: why ?? 'With your work email and password.', button: 'Sign in' },
    code: { title: 'Check your email', sub: view.kind === 'code' ? `We sent a code to ${view.sentTo}. You will not need another on this device for 30 days.` : '', button: 'Continue' },
    setup: { title: 'Set or reset your password', sub: 'We email you a code first, so we know it is you.', button: 'Email me a code' },
    choose: { title: 'Choose your password', sub: `If ${email.trim() || 'that email'} is set up for you, a code is on its way there.`, button: 'Save and sign in' },
  }[view.kind]
  const ready = { login: email.includes('@') && password.length > 0, code: code.length === 6, setup: email.includes('@'), choose: code.length === 6 && password.length > 0 }[view.kind]

  return (
    <div className={`ofa-glass ssi${embedded ? ' ssi--embedded' : ''}`} data-theme="dispatcher">
      <main className="ssi-col" data-testid="pw-signin">
        <header className="ssi-head">
          <BrandLockup variant="mark" />
          <div>
            <div className="g-kicker">OnFly Air · staff</div>
            <h1 className="g-title">{TEXT.title}</h1>
          </div>
        </header>
        <p className="g-body ssi-sub">{TEXT.sub}</p>
        {note ? (
          <p className="ssi-note" role="status">
            {note}
          </p>
        ) : null}
        <section className="g-panel g-panel--dense ssi-card">
          <form onSubmit={submit} style={{ display: 'grid', gap: 14 }}>
            {view.kind === 'login' || view.kind === 'setup' ? emailField : codeField}
            {view.kind === 'login' ? passwordField(false) : view.kind === 'choose' ? passwordField(true) : null}
            {error ? (
              <p className="ssi-alert" role="alert" data-testid="pw-error">
                {error}
              </p>
            ) : null}
            <button type="submit" className="g-btn" disabled={busy || !ready} data-testid="pw-go">
              {busy ? 'One moment…' : TEXT.button}
            </button>
          </form>
          <div className="ssi-links">
            {view.kind === 'login' ? (
              <button type="button" className="ssi-link" data-testid="pw-setup" onClick={() => go({ kind: 'setup' })}>
                Set or reset my password
              </button>
            ) : (
              <button type="button" className="ssi-link" onClick={() => go({ kind: 'login' })}>
                Back to sign in
              </button>
            )}
            {view.kind === 'code' ? (
              <>
                <button type="button" className="ssi-link" disabled={busy} onClick={() => void run(() => resendPasswordCode(view.ticket, 'email'))}>
                  Send it again
                </button>
                <button type="button" className="ssi-link" disabled={busy} data-testid="pw-text-it" onClick={() => void run(() => resendPasswordCode(view.ticket, 'sms'))}>
                  Text it to me instead
                </button>
              </>
            ) : null}
            {view.kind === 'choose' ? (
              <button type="button" className="ssi-link" disabled={busy} onClick={() => void run(() => requestPasswordSetup(email), () => setNote('Another code is on its way.'))}>
                Send another code
              </button>
            ) : null}
          </div>
        </section>
        {foot}
      </main>
    </div>
  )
}
