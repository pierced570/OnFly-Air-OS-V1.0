/**
 * The new client form: /client.
 *
 * Six boxes on one screen, four of them required. It asks only for what a
 * first trip needs: who they are, how to reach them, and where invoices go.
 * Route, weight and PO number are asked on the job. Pay terms and aircraft
 * rules are set by the desk on the client's record.
 *
 * What is sent waits on the Clients page until a person puts it on the list.
 * The page never says "you're set up" for a form that did not reach OnFly.
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { BrandLockup } from '@/components/BrandLockup'
import { BRAND_PHONE, BRAND_PHONE_E164 } from '@/domain/brand'
import {
  CLIENT_FORM_LIMITS,
  emptyClientFormDraft,
  validateClientForm,
  type ClientFormDraft,
  type ClientFormErrors,
} from '@/domain/clientForm'
import { isBotTrapSprung } from '@/domain/operatorForm'
import { sendClientForm } from '@/lib/clientFormSend'
import '@/styles/ground-join.css'
import '@/styles/operator-form.css'

const DRAFT_KEY = 'onfly.clientForm.draft.v1'

type Done = { company: string; contact: string; where: 'database' | 'browser' }

function Shell(props: { title: string; sub?: string; children: ReactNode }) {
  return (
    <div className="ofa-glass gj" data-theme="client">
      <div className="gj-col">
        <header style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 4 }}>
          <BrandLockup variant="mark" className="!h-11 !w-11" />
          <div style={{ minWidth: 0 }}>
            <div className="g-kicker">OnFly Air</div>
            <h1 className="g-title" style={{ margin: '2px 0 0', fontSize: 22 }}>
              {props.title}
            </h1>
          </div>
        </header>
        {props.sub ? (
          <p className="g-body" style={{ margin: 0, fontSize: 14 }}>
            {props.sub}
          </p>
        ) : null}
        {props.children}
      </div>
    </div>
  )
}

/** What was typed, kept for this tab only, so a slip of the thumb does not lose it. */
function loadDraft(): ClientFormDraft {
  const out = emptyClientFormDraft()
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? 'null')
    if (!saved || typeof saved !== 'object') return out
    for (const key of Object.keys(out) as Array<keyof ClientFormDraft>) {
      const v = (saved as Record<string, unknown>)[key]
      if (typeof v === 'string' && key !== 'website') out[key] = v.slice(0, CLIENT_FORM_LIMITS.notes)
    }
  } catch {
    /* nothing kept */
  }
  return out
}

export default function ClientOnboardPage() {
  const [draft, setDraft] = useState<ClientFormDraft>(loadDraft)
  const [errors, setErrors] = useState<ClientFormErrors>({})
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState<'full' | 'failed' | null>(null)
  const [done, setDone] = useState<Done | null>(null)
  const formRef = useRef<HTMLFormElement>(null)

  useEffect(() => {
    document.title = 'New client · OnFly Air'
  }, [])

  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, website: '' }))
    } catch {
      /* private mode: nothing is kept, the form still works */
    }
  }, [draft])

  function set(key: keyof ClientFormDraft, value: string) {
    setDraft((d) => ({ ...d, [key]: value }))
    setFailed(null)
    setErrors((prev) => {
      if (!prev[key]) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  function field(
    key: 'company' | 'contact' | 'email' | 'phone' | 'invoiceEmail',
    label: string,
    opts: {
      type?: 'text' | 'email' | 'tel'
      autoComplete: string
      max: number
      placeholder?: string
      words?: boolean
    },
  ) {
    const error = errors[key]
    const type = opts.type ?? 'text'
    return (
      <label className={error ? 'gj-lab is-bad' : 'gj-lab'}>
        <span className="g-label">{label}</span>
        <span className="g-field">
          <input
            name={key}
            type={type}
            inputMode={type}
            autoComplete={opts.autoComplete}
            autoCapitalize={opts.words ? 'words' : 'none'}
            placeholder={opts.placeholder}
            maxLength={opts.max}
            value={draft[key]}
            aria-invalid={error ? true : undefined}
            onChange={(e) => set(key, e.target.value)}
            data-testid={`cf-${key}`}
          />
        </span>
        {error ? <span className="gj-err">{error}</span> : null}
      </label>
    )
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (sending) return
    setFailed(null)
    const checked = validateClientForm(draft)
    if (!checked.ok) {
      setErrors(checked.errors)
      requestAnimationFrame(() => {
        const first = formRef.current?.querySelector<HTMLInputElement>('.is-bad input')
        first?.focus({ preventScroll: true })
        first?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      })
      return
    }
    setErrors({})
    const { company, contact } = checked.value

    // A person never sees the hidden box. Whatever filled it in gets a
    // thank-you and nothing is sent anywhere.
    if (isBotTrapSprung(draft)) {
      setDone({ company, contact, where: 'database' })
      return
    }

    setSending(true)
    try {
      const result = await sendClientForm(checked.value)
      if (!result.ok) {
        setFailed(result.reason)
        return
      }
      setDraft(emptyClientFormDraft())
      setDone({ company, contact, where: result.where })
      window.scrollTo?.({ top: 0 })
    } finally {
      setSending(false)
    }
  }

  if (done) {
    return (
      <Shell title="Got it. Thank you.">
        <section className="g-panel g-panel--dense gj-sec of-done" data-testid="cf-done">
          <div className="of-tick" aria-hidden="true">
            ✓
          </div>
          <p className="g-body" style={{ margin: 0, fontSize: 15 }}>
            OnFly Air has the details for <strong>{done.company}</strong>. If something has to move
            now, call us or get a price. You do not have to wait on anything.
          </p>
          <a className="g-btn" href={`tel:${BRAND_PHONE_E164}`} data-testid="cf-call">
            Call {BRAND_PHONE}
          </a>
          {/* A full page load on purpose: this page starts without the portal's data. */}
          <a className="gj-link" href="/quote" data-testid="cf-quote">
            Get a quick price
          </a>
        </section>
        {done.where === 'browser' ? (
          <p className="gj-fine of-dev" data-testid="cf-dev-note">
            Test mode: this build has no database, so the form was kept in this browser only. Open
            Clients in this same browser to see it.
          </p>
        ) : null}
      </Shell>
    )
  }

  const errorCount = Object.keys(errors).length

  return (
    <Shell title="New client" sub="Tell us who to call and where invoices go. About a minute.">
      <form ref={formRef} onSubmit={onSubmit} noValidate className="gj-col" data-testid="cf-form">
        {/* Not for people: left empty by anyone who can see the page. */}
        <div className="of-trap" aria-hidden="true">
          <label>
            Website
            <input
              type="text"
              name="website"
              tabIndex={-1}
              autoComplete="off"
              value={draft.website}
              onChange={(e) => setDraft((d) => ({ ...d, website: e.target.value }))}
            />
          </label>
        </div>

        <section className="g-panel g-panel--dense gj-sec">
          {field('company', 'Company', {
            autoComplete: 'organization',
            max: CLIENT_FORM_LIMITS.company,
            words: true,
          })}
          {field('contact', 'Your name', {
            autoComplete: 'name',
            max: CLIENT_FORM_LIMITS.contact,
            words: true,
          })}
          {field('email', 'Work email', {
            type: 'email',
            autoComplete: 'email',
            max: CLIENT_FORM_LIMITS.email,
          })}
          {field('phone', 'Best phone, day or night', {
            type: 'tel',
            autoComplete: 'tel',
            max: CLIENT_FORM_LIMITS.phone,
          })}
        </section>

        <section className="g-panel g-panel--dense gj-sec">
          <h2>Optional</h2>
          {field('invoiceEmail', 'Send invoices to', {
            type: 'email',
            autoComplete: 'off',
            placeholder: 'Same email if left blank',
            max: CLIENT_FORM_LIMITS.email,
          })}
          <label className="gj-lab">
            <span className="g-label">Anything we should know?</span>
            <textarea
              className="gj-area"
              name="notes"
              placeholder="Two pilots only, no single-engine, who else gets tracking"
              maxLength={CLIENT_FORM_LIMITS.notes}
              value={draft.notes}
              onChange={(e) => set('notes', e.target.value)}
              data-testid="cf-notes"
            />
          </label>
        </section>

        {errorCount > 1 ? (
          <div className="gj-alert" role="alert" data-testid="cf-errors">
            {errorCount} things to fix above.
          </div>
        ) : null}

        {failed ? (
          <div className="gj-alert" role="alert" data-testid="cf-failed">
            {failed === 'full'
              ? 'We cannot take more forms online today.'
              : 'This did not send. Nothing has reached OnFly Air yet.'}{' '}
            Your answers are still here. Try again, or call{' '}
            <a href={`tel:${BRAND_PHONE_E164}`}>{BRAND_PHONE}</a>.
          </div>
        ) : null}

        <button type="submit" className="g-btn" disabled={sending} data-testid="cf-submit">
          {sending ? 'Sending…' : 'Send'}
        </button>
      </form>
    </Shell>
  )
}
