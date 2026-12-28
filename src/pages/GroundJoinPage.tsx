/**
 * Public ground carrier sign-up — /ground/join.
 *
 * One scrolling screen a driver can fill in with one hand. On send, the
 * answers are put on file for staff (the Ground tab) and emailed to OnFly
 * dispatch with an "Add to directory" link. When neither reaches OnFly the
 * page says so and opens the carrier's own mail app instead — it never
 * claims a send that did not happen.
 */

import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { BrandLockup } from '@/components/BrandLockup'
import { GeneratedPictureTile } from '@/components/GeneratedPictureTile'
import { BRAND_PHONE, BRAND_PHONE_E164 } from '@/domain/brand'
import { signupVehiclePictureName } from '@/domain/generatedPictures'
import {
  GROUND_SIGNUP_LIMITS,
  GROUND_SIGNUP_VEHICLES,
  emptyGroundSignupDraft,
  validateGroundSignup,
  type GroundSignup,
  type GroundSignupDraft,
  type GroundSignupErrors,
  type GroundSignupVehicleKey,
} from '@/domain/groundSignup'
import {
  groundSignupReachedOnFly,
  submitGroundSignup,
  type GroundSignupSend,
} from '@/lib/groundSignupSend'
import '@/styles/ground-join.css'

type TextKey = {
  [K in keyof GroundSignupDraft]: GroundSignupDraft[K] extends string ? K : never
}[keyof GroundSignupDraft]

function Shell(props: { children: ReactNode }) {
  return (
    <div className="ofa-glass gj" data-theme="dispatcher">
      <div className="gj-col">{props.children}</div>
    </div>
  )
}

function Header(props: { kicker: string; title: string; sub?: string }) {
  return (
    <header style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 4 }}>
      <BrandLockup variant="mark" className="!h-11 !w-11" />
      <div style={{ minWidth: 0 }}>
        <div className="g-kicker">{props.kicker}</div>
        <h1 className="g-title" style={{ margin: '2px 0 0', fontSize: 22 }}>
          {props.title}
        </h1>
        {props.sub ? (
          <p className="g-body" style={{ margin: '6px 0 0', fontSize: 14 }}>
            {props.sub}
          </p>
        ) : null}
      </div>
    </header>
  )
}

function Toggle(props: { on: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={props.on}
      className={props.on ? 'g-check is-on' : 'g-check'}
      onClick={() => props.onChange(!props.on)}
      style={{ width: '100%', textAlign: 'left' }}
    >
      <span className="g-check-box" />
      {props.children}
    </button>
  )
}

export default function GroundJoinPage() {
  const [draft, setDraft] = useState<GroundSignupDraft>(emptyGroundSignupDraft)
  const [errors, setErrors] = useState<GroundSignupErrors>({})
  const [sending, setSending] = useState(false)
  const [done, setDone] = useState<{ signup: GroundSignup; send: GroundSignupSend } | null>(null)
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null)
  const formRef = useRef<HTMLFormElement>(null)

  /** A message goes away as soon as the carrier starts fixing that answer. */
  function clearErrors(keys: string[]) {
    setErrors((prev) => {
      if (!keys.some((k) => k in prev)) return prev
      const next = { ...prev }
      for (const k of keys) delete next[k as keyof GroundSignupErrors]
      return next
    })
  }

  function set(patch: Partial<GroundSignupDraft>) {
    setDraft((d) => ({ ...d, ...patch }))
    clearErrors(Object.keys(patch))
  }

  function field(
    key: TextKey,
    label: string,
    opts: {
      type?: string
      inputMode?: 'text' | 'tel' | 'email' | 'decimal' | 'numeric'
      autoComplete?: string
      placeholder?: string
      prefix?: string
      suffix?: string
      max?: number
      capitalize?: 'words' | 'characters' | 'none'
    } = {},
  ) {
    const error = errors[key as keyof GroundSignupErrors]
    return (
      <label className={error ? 'gj-lab is-bad' : 'gj-lab'} data-field={key}>
        <span className="g-label">{label}</span>
        <span className="g-field">
          {opts.prefix ? <span className="gj-unit">{opts.prefix}</span> : null}
          <input
            name={key}
            type={opts.type ?? 'text'}
            inputMode={opts.inputMode}
            autoComplete={opts.autoComplete ?? 'off'}
            autoCapitalize={opts.capitalize ?? 'none'}
            placeholder={opts.placeholder}
            maxLength={opts.max ?? 24}
            value={draft[key]}
            aria-invalid={error ? true : undefined}
            onChange={(e) => set({ [key]: e.target.value } as Partial<GroundSignupDraft>)}
          />
          {opts.suffix ? <span className="gj-unit">{opts.suffix}</span> : null}
        </span>
        {error ? <span className="gj-err">{error}</span> : null}
      </label>
    )
  }

  function bump(key: GroundSignupVehicleKey, by: number) {
    setDraft((d) => ({
      ...d,
      vehicles: {
        ...d.vehicles,
        [key]: Math.max(0, Math.min(GROUND_SIGNUP_LIMITS.vehiclesPerKind, d.vehicles[key] + by)),
      },
    }))
    clearErrors(['vehicles'])
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (sending) return
    const checked = validateGroundSignup(draft)
    if (!checked.ok) {
      setErrors(checked.errors)
      // Bring the first problem into view — the summary alone is easy to miss on a phone.
      requestAnimationFrame(() => {
        const first = formRef.current?.querySelector('.is-bad, [data-bad="true"]')
        first?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      })
      return
    }
    setErrors({})
    setSending(true)
    try {
      const send = await submitGroundSignup(checked.value)
      setCopied(null)
      setDone({ signup: checked.value, send })
      window.scrollTo?.({ top: 0 })
    } finally {
      setSending(false)
    }
  }

  async function copyMessage(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied('yes')
    } catch {
      // No clipboard access — the message is on screen below to select by hand.
      setCopied('no')
    }
  }

  if (done) {
    const { signup, send } = done
    const first = signup.contact.split(' ')[0]
    const received = groundSignupReachedOnFly(send)
    // A build with no database and no email (a developer's machine): kept here so the rest can be tried.
    const testOnly = !received && send.saved === 'browser'
    return (
      <Shell>
        {received || testOnly ? (
          <>
            <Header
              kicker="Received"
              title={`You are on our list, ${first}.`}
              sub={`OnFly dispatch has your details. We will call ${signup.phone} when a load fits what you drive.`}
            />
            <section className="g-panel g-panel--dense gj-sec" data-testid="gj-done">
              <p className="g-body" style={{ margin: 0, fontSize: 14 }}>
                There is nothing else to do. Questions? Call us any time.
              </p>
              <a className="g-btn" href={`tel:${BRAND_PHONE_E164}`} data-testid="gj-call">
                Call OnFly Air {BRAND_PHONE}
              </a>
            </section>
            {testOnly ? (
              <p className="gj-fine gj-dev" data-testid="gj-dev-note">
                Test mode: this build has no database and no email, so your details were kept in this
                browser only. Open Network, then Ground, in this same browser to see them.
              </p>
            ) : null}
          </>
        ) : (
          <>
            <Header
              kicker="One more tap"
              title="Send it from your email"
              sub={
                send.reason === 'failed'
                  ? 'We could not send your details just now. Nothing has reached OnFly yet.'
                  : 'This page could not send your details for you. Nothing has reached OnFly yet.'
              }
            />
            <section className="g-panel g-panel--dense gj-sec" data-testid="gj-fallback">
              <p className="g-body" style={{ margin: 0, fontSize: 14 }}>
                Tap the button and your mail app opens with everything filled in. Press send and you
                are done.
              </p>
              <a className="g-btn" href={send.mailto} data-testid="gj-mailto">
                Send this to OnFly dispatch
              </a>
              <button
                type="button"
                className="gj-link"
                onClick={() => void copyMessage(send.text)}
                data-testid="gj-copy"
              >
                Copy the message instead
              </button>
              {copied === 'yes' ? (
                <p className="g-body" style={{ margin: 0, fontSize: 13.5 }} role="status">
                  Copied. Paste it into an email to {send.to}.
                </p>
              ) : null}
              {copied === 'no' ? (
                <p className="g-body" style={{ margin: 0, fontSize: 13.5 }} role="status">
                  Could not copy from here. Open the message below, select it, and send it to{' '}
                  {send.to}.
                </p>
              ) : null}
              <details open={copied === 'no'}>
                <summary>See what will be sent</summary>
                <pre className="gj-pre" data-testid="gj-message">
                  {send.text}
                </pre>
              </details>
            </section>
          </>
        )}

        {received || testOnly ? null : (
          <button
            type="button"
            className="gj-link"
            style={{ justifySelf: 'center' }}
            onClick={() => setDone(null)}
          >
            Change my answers
          </button>
        )}
      </Shell>
    )
  }

  const errorCount = Object.keys(errors).length
  const vehicleError = errors.vehicles

  return (
    <Shell>
      <Header
        kicker="OnFly Air · Ground"
        title="Drive for OnFly Air"
        sub="We move aircraft parts that cannot wait. Tell us what you drive and where, and we will call when a load fits. About two minutes."
      />

      <form ref={formRef} onSubmit={onSubmit} noValidate className="gj-col" data-testid="gj-form">
        <section className="g-panel g-panel--dense gj-sec">
          <h2>You</h2>
          {field('company', 'Company name', {
            autoComplete: 'organization',
            capitalize: 'words',
            max: GROUND_SIGNUP_LIMITS.company,
          })}
          {field('contact', 'Who should we ask for?', {
            autoComplete: 'name',
            capitalize: 'words',
            max: GROUND_SIGNUP_LIMITS.contact,
          })}
          {field('phone', 'Mobile number', {
            type: 'tel',
            inputMode: 'tel',
            autoComplete: 'tel',
            max: GROUND_SIGNUP_LIMITS.phone,
          })}
          {field('email', 'Email', {
            type: 'email',
            inputMode: 'email',
            autoComplete: 'email',
            max: GROUND_SIGNUP_LIMITS.email,
          })}
        </section>

        <section className="g-panel g-panel--dense gj-sec">
          <h2>Where you run</h2>
          {field('home', 'Home base', {
            placeholder: 'City, ST or airport code',
            capitalize: 'words',
            max: GROUND_SIGNUP_LIMITS.home,
          })}
          {field('radiusMi', 'How far will you drive?', {
            inputMode: 'numeric',
            suffix: 'miles',
            max: 6,
          })}
        </section>

        <section className="g-panel g-panel--dense gj-sec">
          <h2>
            What you drive
            <small>Tap + for each one you run.</small>
          </h2>
          <div
            style={{ display: 'grid', gap: 8 }}
            data-field="vehicles"
            data-bad={vehicleError ? 'true' : undefined}
          >
            {GROUND_SIGNUP_VEHICLES.map((v) => {
              const n = draft.vehicles[v.key]
              return (
                <div key={v.key} className={n > 0 ? 'gj-veh is-on' : 'gj-veh'}>
                  <GeneratedPictureTile name={signupVehiclePictureName(v.key)} size="row" />
                  <span className="gj-veh-name">{v.label}</span>
                  <button
                    type="button"
                    className="gj-step"
                    onClick={() => bump(v.key, -1)}
                    disabled={n === 0}
                    aria-label={`One fewer ${v.label.toLowerCase()}`}
                  >
                    −
                  </button>
                  <span className="gj-veh-n" aria-live="polite" data-testid={`gj-count-${v.key}`}>
                    {n}
                  </span>
                  <button
                    type="button"
                    className="gj-step"
                    onClick={() => bump(v.key, 1)}
                    aria-label={`One more ${v.label.toLowerCase()}`}
                    data-testid={`gj-add-${v.key}`}
                  >
                    +
                  </button>
                </div>
              )
            })}
            {vehicleError ? <span className="gj-err">{vehicleError}</span> : null}
          </div>
          <div className="gj-two">
            <Toggle on={draft.liftgate} onChange={(liftgate) => set({ liftgate })}>
              Liftgate
            </Toggle>
            <Toggle on={draft.forklift} onChange={(forklift) => set({ forklift })}>
              Forklift
            </Toggle>
          </div>
          <div className="gj-two">
            {field('maxWeightLb', 'Heaviest piece', { inputMode: 'numeric', suffix: 'lb', max: 8 })}
            {field('maxLengthIn', 'Longest piece', { inputMode: 'numeric', suffix: 'in', max: 6 })}
          </div>
        </section>

        <section className="g-panel g-panel--dense gj-sec">
          <h2>When you can go</h2>
          <Toggle on={draft.is247} onChange={(is247) => set({ is247 })}>
            We answer and roll 24/7
          </Toggle>
          {field('calloutMin', 'From the call to wheels rolling', {
            inputMode: 'numeric',
            suffix: 'minutes',
            max: 5,
          })}
        </section>

        <section className="g-panel g-panel--dense gj-sec">
          <h2>
            Your rates
            <small>Leave blank anything you price per job.</small>
          </h2>
          <div className="gj-two">
            {field('ratePerMile', 'Per loaded mile', { inputMode: 'decimal', prefix: '$', max: 8 })}
            {field('rateMinimum', 'Minimum charge', { inputMode: 'decimal', prefix: '$', max: 9 })}
          </div>
          <div className="gj-two">
            {field('rateAfterHours', 'After-hours fee', { inputMode: 'decimal', prefix: '$', max: 9 })}
            {field('rateWaitPerHour', 'Waiting, per hour', { inputMode: 'decimal', prefix: '$', max: 8 })}
          </div>
        </section>

        <section className="g-panel g-panel--dense gj-sec">
          <h2>
            Insurance
            <small>We will ask for the certificate before your first load.</small>
          </h2>
          <div className="gj-two">
            {field('cargoCover', 'Cargo cover', { inputMode: 'numeric', prefix: '$', max: 12 })}
            {field('autoLiability', 'Auto liability', { inputMode: 'numeric', prefix: '$', max: 12 })}
          </div>
          {field('insurer', 'Insurance company', {
            capitalize: 'words',
            max: GROUND_SIGNUP_LIMITS.insurer,
          })}
          {field('insuranceExpiry', 'Policy expires', { type: 'date', max: 10 })}
        </section>

        <section className="g-panel g-panel--dense gj-sec">
          <h2>Airports</h2>
          <Toggle on={draft.rampAccess} onChange={(rampAccess) => set({ rampAccess })}>
            We can drive onto an FBO ramp
          </Toggle>
          {field('badges', 'Airport badges you hold', {
            placeholder: 'CAK, CLE — or leave blank',
            capitalize: 'characters',
            max: GROUND_SIGNUP_LIMITS.badges,
          })}
        </section>

        <section className="g-panel g-panel--dense gj-sec">
          <label className="gj-lab">
            <span className="g-label">Anything else we should know?</span>
            <textarea
              className="gj-area"
              name="notes"
              maxLength={GROUND_SIGNUP_LIMITS.notes}
              value={draft.notes}
              onChange={(e) => set({ notes: e.target.value })}
            />
          </label>
        </section>

        {errorCount ? (
          <div className="gj-alert" role="alert" data-testid="gj-errors">
            {errorCount === 1 ? 'One thing to fix above:' : `${errorCount} things to fix above:`}{' '}
            {Object.values(errors).join(' ')}
          </div>
        ) : null}

        <button type="submit" className="g-btn" disabled={sending} data-testid="gj-submit">
          {sending ? 'Sending…' : 'Send to OnFly dispatch'}
        </button>
        <p className="gj-fine">
          Your answers go to OnFly Air dispatch only. Signing up is not a contract, and we check
          insurance before any load.
        </p>
      </form>
    </Shell>
  )
}
