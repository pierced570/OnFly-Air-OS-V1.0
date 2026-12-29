/**
 * Client portal sign-in: work email, then the 6-digit code we email.
 * No password. Two skins: the dark landing card and the light in-app card.
 *
 * On a build with no backend (local dev) the email alone signs in.
 */

import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { BRAND_PHONE, BRAND_PHONE_E164 } from '@/domain/brand'
import type { PortalSession } from '@/domain/portalAuth'
import { promotePortalGuestToSignedIn, signInPortalByWorkEmail } from '@/lib/portalAuth'
import { getClientByPortalSlug } from '@/lib/portalShareLinks'
import {
  choosePortalCompany,
  portalSignInMessage,
  requestPortalCode,
  verifyPortalCode,
  type PortalCompany,
} from '@/lib/portalSignIn'
import { isSupabaseConfigured } from '@/lib/supabase'

const RESEND_WAIT_S = 30

const MailIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="3.5" y="5.5" width="17" height="13" rx="2" />
    <path d="M4 7l8 6 8-6" />
  </svg>
)

type Step = 'email' | 'code' | 'company'

export function PortalOneClickLogin(props: {
  /** Prefill, for example from the trip request they just sent. */
  email?: string | null
  /** From the button in the email: the code is filled in, one tap finishes. */
  code?: string | null
  /** Already signed in and on several companies: start on the picker. */
  pickFrom?: PortalCompany[]
  onSignedIn?: (session: PortalSession) => void
  /** After success navigate here (default /). */
  nextHref?: string
  /** Company link (/portal/c/:slug): only that company may sign in. */
  companySlug?: string | null
  /** 'ofa' = dark landing card. Anything else = light in-app card. */
  variant?: 'ofa' | 'glass'
  title?: string
  hint?: string
  className?: string
}) {
  const navigate = useNavigate()
  const [email, setEmail] = useState(() => (props.email ?? '').trim().toLowerCase())
  const [code, setCode] = useState(() => (props.code ?? '').replace(/\D/g, '').slice(0, 6))
  const [companies, setCompanies] = useState<PortalCompany[]>(props.pickFrom ?? [])
  const [step, setStep] = useState<Step>(() =>
    props.pickFrom?.length ? 'company' : props.email && props.code ? 'code' : 'email',
  )
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [wait, setWait] = useState(0)
  const codeRef = useRef<HTMLInputElement>(null)
  const errorId = useId()
  const ofa = props.variant === 'ofa'

  useEffect(() => {
    if (wait <= 0) return
    const t = window.setTimeout(() => setWait((s) => s - 1), 1000)
    return () => window.clearTimeout(t)
  }, [wait])

  useEffect(() => {
    if (step === 'code') codeRef.current?.focus()
  }, [step])

  function done(session: PortalSession) {
    promotePortalGuestToSignedIn()
    props.onSignedIn?.(session)
    navigate(props.nextHref ?? '/', { replace: true })
  }

  async function sendCode() {
    const addr = email.trim().toLowerCase()
    setError(null)
    if (!addr.includes('@')) {
      setError('Enter your work email.')
      return
    }
    setBusy(true)
    try {
      if (!isSupabaseConfigured) {
        const here = props.companySlug ? getClientByPortalSlug(props.companySlug) : null
        done(await signInPortalByWorkEmail(addr, { expectedClientId: here?.id }))
        return
      }
      const res = await requestPortalCode(addr, {
        company: props.companySlug,
        next: props.nextHref?.startsWith('/portal') ? props.nextHref : null,
      })
      if (!res.ok) {
        setError(portalSignInMessage(res))
        return
      }
      setCode('')
      setStep('code')
      setWait(RESEND_WAIT_S)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function checkCode(typed: string) {
    if (busy) return
    setError(null)
    if (typed.length !== 6) {
      setError('Enter the 6-digit code from the email.')
      return
    }
    setBusy(true)
    const res = await verifyPortalCode(email.trim().toLowerCase(), typed, {
      company: props.companySlug,
    })
    setBusy(false)
    if (!res.ok) {
      setError(portalSignInMessage(res))
      setCode('')
      codeRef.current?.focus()
      return
    }
    if (res.companies.length > 1 && !props.companySlug) {
      setCompanies(res.companies)
      setStep('company')
      return
    }
    done(res.session)
  }

  async function pick(id: string) {
    setBusy(true)
    const session = await choosePortalCompany(id)
    setBusy(false)
    if (session) done(session)
    else setError('Could not open that company. Try again.')
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (step === 'code') void checkCode(code)
    else void sendCode()
  }

  const inputCls = ofa
    ? ''
    : 'portal-glass-input mt-1 w-full rounded-xl px-3 py-3 text-base text-ink'
  const btnCls = ofa
    ? 'g-btn'
    : 'w-full min-h-12 rounded-xl bg-gold px-4 text-sm font-semibold text-ink hover:bg-gold-lt disabled:opacity-50'
  const linkCls = ofa ? 'ofa-login-link' : 'min-h-11 text-sm font-medium text-ink underline underline-offset-2 disabled:opacity-50'
  const noteCls = ofa ? 'ofa-login-note' : 'text-sm leading-relaxed text-muted'
  const errCls = ofa ? 'ofa-login-err' : 'text-sm text-[#C0392B]'

  const title =
    step === 'code' ? 'Check your email' : step === 'company' ? 'Pick a company' : (props.title ?? 'Client login')

  const errorLine = error ? (
    <p id={errorId} className={errCls} role="alert" data-testid="portal-signin-error">
      {error}
    </p>
  ) : null

  const emailStep = (
    <>
      <label className={ofa ? 'g-field is-active' : 'block text-xs font-medium text-muted'}>
        {ofa ? <MailIcon /> : null}
        <span className={ofa ? 'sr-only' : ''}>Work email</span>
        <input
          type="email"
          name="email"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value)
            setError(null)
          }}
          placeholder={ofa ? 'Work email' : 'you@company.com'}
          autoComplete="email"
          aria-describedby={error ? errorId : undefined}
          className={inputCls}
          data-testid="portal-signin-email"
        />
      </label>
      {errorLine}
      <button
        type="submit"
        disabled={busy}
        className={btnCls}
        style={ofa ? { width: '100%', marginTop: 10 } : undefined}
        data-testid="portal-signin-send"
      >
        {busy ? 'Sending…' : isSupabaseConfigured ? 'Email me a code' : 'Continue'}
      </button>
      <p className={noteCls}>
        No password. New here?{' '}
        <Link to="/client" className={ofa ? 'ofa-login-link' : 'font-medium text-ink underline underline-offset-2'}>
          Set up your company
        </Link>
      </p>
    </>
  )

  const codeStep = (
    <>
      <p className={noteCls} data-testid="portal-signin-sent">
        If <b>{email}</b> is on file, a 6-digit code is on its way.
      </p>
      <label className={ofa ? 'g-field is-active' : 'block text-xs font-medium text-muted'}>
        <span className={ofa ? 'sr-only' : ''}>Code from the email</span>
        <input
          ref={codeRef}
          type="text"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={7}
          value={code}
          onChange={(e) => {
            const next = e.target.value.replace(/\D/g, '').slice(0, 6)
            setCode(next)
            setError(null)
            if (next.length === 6 && next !== code) void checkCode(next)
          }}
          placeholder="6-digit code"
          aria-describedby={error ? errorId : undefined}
          className={ofa ? 'ofa-login-code' : `${inputCls} text-center text-xl tracking-[0.35em] placeholder:text-base placeholder:tracking-normal`}
          data-testid="portal-signin-code"
        />
      </label>
      {errorLine}
      <button
        type="submit"
        disabled={busy}
        className={btnCls}
        style={ofa ? { width: '100%', marginTop: 10 } : undefined}
        data-testid="portal-signin-verify"
      >
        {busy ? 'Checking…' : 'Sign in'}
      </button>
      <p className={noteCls}>
        Nothing after a minute? Check spam, or call{' '}
        <a
          href={`tel:${BRAND_PHONE_E164}`}
          style={{ whiteSpace: 'nowrap' }}
          className={ofa ? 'ofa-login-link' : 'font-medium text-ink underline underline-offset-2'}>
          {BRAND_PHONE}
        </a>
        .
      </p>
      <div className={ofa ? 'ofa-login-links' : 'flex flex-wrap gap-x-5'}>
        <button type="button" className={linkCls} disabled={busy || wait > 0} onClick={() => void sendCode()}>
          {wait > 0 ? `Send again in ${wait}s` : 'Send a new code'}
        </button>
        <button
          type="button"
          className={linkCls}
          disabled={busy}
          onClick={() => {
            setStep('email')
            setError(null)
          }}
        >
          Use another email
        </button>
      </div>
    </>
  )

  const companyStep = (
    <>
      <div className="flex flex-col gap-2" data-testid="portal-signin-companies">
        {companies.map((c) => (
          <button
            key={c.id}
            type="button"
            disabled={busy}
            onClick={() => void pick(c.id)}
            className={ofa ? 'g-btn' : btnCls}
            style={ofa ? { width: '100%' } : undefined}
          >
            {c.name}
          </button>
        ))}
      </div>
      {errorLine}
    </>
  )

  const body = (
    <form
      onSubmit={onSubmit}
      noValidate
      className={ofa ? 'ofa-login-form' : 'mt-4 space-y-3'}
      data-testid="portal-signin"
    >
      {step === 'email' ? emailStep : step === 'code' ? codeStep : companyStep}
    </form>
  )

  if (ofa) {
    return (
      <div className={['ofa-login-col', props.className ?? ''].filter(Boolean).join(' ')}>
        <div className="ofa-login-col-h">
          <h2>{title}</h2>
          {step === 'email' ? <span>{props.hint ?? 'Work email on file'}</span> : null}
        </div>
        {body}
        <p className="ofa-login-legal">
          By signing in you agree to OnFly Air&apos;s{' '}
          <a href="https://onflyair.com/terms" target="_blank" rel="noreferrer">
            Terms of Service
          </a>{' '}
          and{' '}
          <a href="https://onflyair.com/privacy" target="_blank" rel="noreferrer">
            Privacy Policy
          </a>
          .
        </p>
      </div>
    )
  }

  return (
    <div
      className={['portal-glass-strong rounded-2xl p-4 text-ink sm:p-5', props.className ?? '']
        .filter(Boolean)
        .join(' ')}
    >
      <h2 className="text-lg font-semibold text-ink">{title}</h2>
      {props.hint && step === 'email' ? <p className="mt-1 text-sm text-muted">{props.hint}</p> : null}
      {body}
    </div>
  )
}
