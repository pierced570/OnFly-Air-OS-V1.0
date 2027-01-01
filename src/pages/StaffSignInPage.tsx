/**
 * Staff sign-in by texted code — /staff/sign-in, and the screen
 * <RequireStaffSignIn> shows in place of a page that needs proof.
 *
 * Phone first: pick your name (or type your mobile), "Text me a code",
 * six big digits, in. The rules live in src/domain/staffAuth.ts and the
 * session in src/lib/staffAuth.ts; this file is only the screen.
 *
 *   StaffSignInScreen   the screen, with the roster and the calls passed in
 *   StaffSignIn         the screen wired to the real roster and backend
 *   StaffSignInPage     the route (default export)
 *   StaffSignInPreview  scripted copy for /dev/staff-sign-in (local dev only)
 */

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { BrandLockup } from '@/components/BrandLockup'
import PhoneInput from '@/components/PhoneInput'
import { PasswordSignIn } from '@/pages/PasswordSignIn'
import { formatPhoneDisplay, type StaffMember } from '@/domain/staffAccess'
import {
  STAFF_CODE_LENGTH,
  STAFF_CODE_MAX_ATTEMPTS,
  STAFF_CODE_RESEND_WAIT_MS,
  loginPhoneDigits,
  phoneTail,
  safeNextPath,
  staffAuthMessage,
  type StaffLoginChannel,
  type StaffLoginWho,
} from '@/domain/staffAuth'
import {
  loadStaffEmailHints,
  requestStaffCode,
  useStaffAuth,
  verifyStaffCode,
  type RequestCodeResult,
  type VerifyCodeResult,
} from '@/lib/staffAuth'
import {
  ensureStaffHydrated,
  getSession,
  listStaff,
  subscribeStaff,
} from '@/lib/staffStore'
import '@/styles/staff-signin.css'

/** The calls the screen makes — swapped for a script in the dev preview. */
export type StaffSignInApi = {
  requestCode(who: StaffLoginWho, channel: StaffLoginChannel): Promise<RequestCodeResult>
  verifyCode(who: StaffLoginWho, code: string): Promise<VerifyCodeResult>
  /** Masked email per roster id, for people who can get a code by email. */
  emailHints(): Promise<Record<string, string>>
}

const liveApi: StaffSignInApi = {
  requestCode: requestStaffCode,
  verifyCode: verifyStaffCode,
  emailHints: loadStaffEmailHints,
}

type ScreenProps = {
  api: StaffSignInApi
  /** Active roster members to pick from. */
  people: StaffMember[]
  /** Roster id to start on (whoever is chosen on this device). */
  preferredId?: string | null
  /** Inside the dispatch shell rather than a page of its own. */
  embedded?: boolean
  /** One line on why a code is being asked for. */
  why?: string
  onSignedIn?: (staff: StaffMember) => void
  resendWaitMs?: number
  /** Other ways on from here, at the foot of the page. */
  foot?: ReactNode
}

type Sent = {
  who: StaffLoginWho
  channel: StaffLoginChannel
  /** Where it went, in words. */
  line: string
  at: number
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name
}

export function StaffSignInScreen({
  api,
  people,
  preferredId = null,
  embedded = false,
  why,
  onSignedIn,
  resendWaitMs = STAFF_CODE_RESEND_WAIT_MS,
  foot,
}: ScreenProps) {
  const [pickedId, setPickedId] = useState<string | null>(preferredId)
  const [byPhone, setByPhone] = useState(false)
  const [phone, setPhone] = useState('')
  const [sent, setSent] = useState<Sent | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState<'send' | 'check' | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** The code on screen can no longer work — only a new one will. */
  const [codeDead, setCodeDead] = useState(false)
  const [done, setDone] = useState<StaffMember | null>(null)
  const [hints, setHints] = useState<Record<string, string>>({})
  const [now, setNow] = useState(() => Date.now())
  const codeRef = useRef<HTMLInputElement>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    let on = true
    void api.emailHints().then((h) => {
      if (on) setHints(h)
    })
    return () => {
      on = false
    }
  }, [api])

  // Tick while the "send a new code" wait is counting down.
  useEffect(() => {
    if (!sent) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [sent])

  useEffect(() => {
    if (sent && !done) codeRef.current?.focus()
  }, [sent, done])

  const picked = pickedId ? (people.find((p) => p.id === pickedId) ?? null) : null
  const showPhoneForm = !picked && (byPhone || people.length === 0)
  const pickedEmail = picked ? hints[picked.id] : undefined

  function whereItGoes(person: StaffMember | null, channel: StaffLoginChannel): string {
    if (!person) {
      return `If ${formatPhoneDisplay(phone)} is on the staff list, a code is on its way by text.`
    }
    const tail = phoneTail(person.phone)
    const email = hints[person.id]
    if (channel === 'email' && email) return `We emailed a code to ${email}.`
    if (tail) return `We texted a code to the mobile ending in ${tail}.`
    if (email) return `We emailed a code to ${email}.`
    return 'If we have a mobile or email on file for you, a code is on its way.'
  }

  async function send(who: StaffLoginWho, channel: StaffLoginChannel, person: StaffMember | null) {
    if (busy) return
    setBusy('send')
    setError(null)
    const res = await api.requestCode(who, channel)
    if (!alive.current) return
    setBusy(null)
    if (!res.ok) {
      setError(staffAuthMessage(res.reason))
      return
    }
    setCode('')
    setCodeDead(false)
    setNow(Date.now())
    setSent({ who, channel, line: whereItGoes(person, channel), at: Date.now() })
  }

  async function check(value: string) {
    if (busy || !sent) return
    setBusy('check')
    setError(null)
    const res = await api.verifyCode(sent.who, value)
    if (!alive.current) return
    setBusy(null)
    if (res.ok) {
      setDone(res.staff)
      onSignedIn?.(res.staff)
      return
    }
    setCode('')
    setError(staffAuthMessage(res.reason, { attemptsLeft: res.attemptsLeft }))
    if (
      res.reason === 'expired' ||
      res.reason === 'too_many_attempts' ||
      res.reason === 'session_failed'
    ) {
      setCodeDead(true)
    } else {
      codeRef.current?.focus()
    }
  }

  function onCodeChange(raw: string) {
    // No maxLength on the input: a code pasted as "123 456" or "123-456"
    // must arrive whole so the digits can be picked out of it here.
    const digits = raw.replace(/\D/g, '').slice(0, STAFF_CODE_LENGTH)
    setCode(digits)
    if (error && !codeDead) setError(null)
    if (digits.length === STAFF_CODE_LENGTH) void check(digits)
  }

  function startOver() {
    setSent(null)
    setCode('')
    setError(null)
    setCodeDead(false)
  }

  function onPhoneSubmit(e: FormEvent) {
    e.preventDefault()
    if (!loginPhoneDigits(phone)) {
      setError('Type your full 10-digit mobile number.')
      return
    }
    void send({ phone }, 'sms', null)
  }

  const waitLeft = sent ? Math.max(0, Math.ceil((sent.at + resendWaitMs - now) / 1000)) : 0
  const canResend = !busy && (codeDead || waitLeft === 0)
  const sentPerson = sent?.who.staff_id
    ? (people.find((p) => p.id === sent.who.staff_id) ?? null)
    : null
  const sentEmail = sentPerson ? hints[sentPerson.id] : undefined

  let body
  if (done) {
    body = (
      <section className="g-panel g-panel--dense ssi-card" aria-live="polite">
        <p className="ssi-ok" data-testid="ssi-done">
          You’re signed in, {firstName(done.name)}.
        </p>
      </section>
    )
  } else if (sent) {
    body = (
      <section className="g-panel g-panel--dense ssi-card">
        <h2>Enter your {STAFF_CODE_LENGTH}-digit code</h2>
        <p className="ssi-note" data-testid="ssi-sent-line">
          {sent.line}
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (code.length === STAFF_CODE_LENGTH) void check(code)
          }}
          style={{ display: 'grid', gap: 14 }}
        >
          <div className={`ssi-code${error ? ' is-bad' : ''}`}>
            {Array.from({ length: STAFF_CODE_LENGTH }, (_, i) => (
              <span
                key={i}
                aria-hidden="true"
                className={`ssi-code-cell${code[i] ? ' is-filled' : ''}${
                  i === code.length ? ' is-next' : ''
                }`}
              >
                {code[i] ?? ''}
              </span>
            ))}
            <input
              ref={codeRef}
              className="ssi-code-input"
              data-testid="ssi-code"
              aria-label={`${STAFF_CODE_LENGTH}-digit sign-in code`}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="one-time-code"
              value={code}
              disabled={busy === 'check' || codeDead}
              onChange={(e) => onCodeChange(e.target.value)}
            />
          </div>
          {error ? (
            <p className="ssi-alert" role="alert" data-testid="ssi-error">
              {error}
            </p>
          ) : null}
          {codeDead ? (
            <button
              type="button"
              className="g-btn"
              data-testid="ssi-resend-main"
              disabled={busy !== null}
              onClick={() => void send(sent.who, sent.channel, sentPerson)}
            >
              {busy === 'send' ? 'Sending…' : 'Send a new code'}
            </button>
          ) : (
            <button
              type="submit"
              className="g-btn"
              data-testid="ssi-verify"
              disabled={busy !== null || code.length !== STAFF_CODE_LENGTH}
            >
              {busy === 'check' ? 'Checking…' : 'Sign in'}
            </button>
          )}
        </form>
        <div className="ssi-links">
          {codeDead ? null : (
            <button
              type="button"
              className="ssi-link"
              data-testid="ssi-resend"
              disabled={!canResend}
              onClick={() => void send(sent.who, sent.channel, sentPerson)}
            >
              {busy === 'send'
                ? 'Sending…'
                : waitLeft > 0
                  ? `Send a new code in ${waitLeft}s`
                  : 'Send a new code'}
            </button>
          )}
          {sentEmail && sent.channel !== 'email' ? (
            <button
              type="button"
              className="ssi-link"
              data-testid="ssi-email-instead"
              disabled={busy !== null}
              onClick={() => void send(sent.who, 'email', sentPerson)}
            >
              Email it instead
            </button>
          ) : null}
          <button type="button" className="ssi-link" data-testid="ssi-back" onClick={startOver}>
            Start over
          </button>
        </div>
      </section>
    )
  } else if (picked) {
    const tail = phoneTail(picked.phone)
    body = (
      <section className="g-panel g-panel--dense ssi-card">
        <div>
          <div className="g-label">Signing in as</div>
          <div className="ssi-who" data-testid="ssi-who">
            {picked.name}
          </div>
        </div>
        <p className="ssi-note">
          {tail ? (
            <>
              We’ll text a code to your mobile ending in <span className="ssi-mono">{tail}</span>.
            </>
          ) : pickedEmail ? (
            <>
              We’ll email a code to <b>{pickedEmail}</b>.
            </>
          ) : (
            'We’ll send a code to the mobile on your staff profile.'
          )}
        </p>
        {error ? (
          <p className="ssi-alert" role="alert" data-testid="ssi-error">
            {error}
          </p>
        ) : null}
        <button
          type="button"
          className="g-btn"
          data-testid="ssi-send"
          disabled={busy !== null}
          onClick={() => void send({ staff_id: picked.id }, 'sms', picked)}
        >
          {busy === 'send' ? 'Sending…' : tail || !pickedEmail ? 'Text me a code' : 'Email me a code'}
        </button>
        <div className="ssi-links">
          {tail && pickedEmail ? (
            <button
              type="button"
              className="ssi-link"
              data-testid="ssi-email-first"
              disabled={busy !== null}
              onClick={() => void send({ staff_id: picked.id }, 'email', picked)}
            >
              Email it to {pickedEmail} instead
            </button>
          ) : null}
          <button
            type="button"
            className="ssi-link"
            data-testid="ssi-not-me"
            onClick={() => {
              setPickedId(null)
              setByPhone(false)
              setError(null)
            }}
          >
            Not {firstName(picked.name)}?
          </button>
        </div>
      </section>
    )
  } else if (showPhoneForm) {
    body = (
      <section className="g-panel g-panel--dense ssi-card">
        <h2>What’s your mobile number?</h2>
        <form onSubmit={onPhoneSubmit} style={{ display: 'grid', gap: 14 }}>
          <label className="ssi-lab" htmlFor="ssi-phone">
            <span className="g-label">The mobile on your staff profile</span>
            <span className="g-field">
              <PhoneInput
                id="ssi-phone"
                value={phone}
                onChange={(v) => {
                  setPhone(v)
                  if (error) setError(null)
                }}
                autoComplete="tel-national"
              />
            </span>
          </label>
          {error ? (
            <p className="ssi-alert" role="alert" data-testid="ssi-error">
              {error}
            </p>
          ) : null}
          <button type="submit" className="g-btn" data-testid="ssi-send" disabled={busy !== null}>
            {busy === 'send' ? 'Sending…' : 'Text me a code'}
          </button>
        </form>
        {people.length > 0 ? (
          <div className="ssi-links">
            <button
              type="button"
              className="ssi-link"
              data-testid="ssi-pick-name"
              onClick={() => {
                setByPhone(false)
                setError(null)
              }}
            >
              Pick my name instead
            </button>
          </div>
        ) : null}
      </section>
    )
  } else {
    body = (
      <section className="g-panel g-panel--dense ssi-card">
        <h2>Who’s signing in?</h2>
        <ul className="ssi-people">
          {people.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="g-row"
                data-testid="ssi-person"
                onClick={() => {
                  setPickedId(p.id)
                  setError(null)
                }}
              >
                <span className="g-ico ssi-initial" aria-hidden="true">
                  {p.name.trim().slice(0, 1).toUpperCase()}
                </span>
                <span className="g-row-txt">
                  <span className="g-row-t">{p.name}</span>
                </span>
                <span className="g-dot" aria-hidden="true">
                  →
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="ssi-links">
          <button
            type="button"
            className="ssi-link"
            data-testid="ssi-use-phone"
            onClick={() => {
              setByPhone(true)
              setError(null)
            }}
          >
            Use my mobile number instead
          </button>
        </div>
      </section>
    )
  }

  return (
    <div className={`ofa-glass ssi${embedded ? ' ssi--embedded' : ''}`} data-theme="dispatcher">
      <main className="ssi-col" data-testid="ssi">
        <header className="ssi-head">
          <BrandLockup variant="mark" />
          <div>
            <div className="g-kicker">OnFly Air · staff</div>
            <h1 className="g-title">Sign in</h1>
          </div>
        </header>
        <p className="g-body ssi-sub">
          {why ?? 'We text a code to your mobile so we know it’s really you.'}
        </p>
        {body}
        <p className="ssi-fine">
          Codes last 10 minutes and work once. {STAFF_CODE_MAX_ATTEMPTS} tries per code.
        </p>
        {foot}
      </main>
    </div>
  )
}

function useActiveRoster(): StaffMember[] {
  const all = useSyncExternalStore(subscribeStaff, listStaff, listStaff)
  useEffect(() => {
    void ensureStaffHydrated()
  }, [])
  return all.filter((p) => p.active)
}

/** The screen on the real roster and the real backend. */
export function StaffSignIn({
  embedded,
  why,
  onSignedIn,
  foot,
}: Pick<ScreenProps, 'embedded' | 'why' | 'onSignedIn' | 'foot'>) {
  const people = useActiveRoster()
  const local = useSyncExternalStore(subscribeStaff, getSession, getSession)
  // A texted code still works for anyone who has not set a password yet.
  const [byText, setByText] = useState(false)
  if (!byText) {
    return (
      <PasswordSignIn
        embedded={embedded}
        why={why}
        onSignedIn={() => {
          const staff = getSession()
          if (staff) onSignedIn?.(staff)
        }}
        foot={
          <>
            <div className="ssi-links">
              <button type="button" className="ssi-link" data-testid="pw-by-text" onClick={() => setByText(true)}>
                No password yet? Text me a code
              </button>
            </div>
            {foot}
          </>
        }
      />
    )
  }
  return (
    <StaffSignInScreen
      api={liveApi}
      people={people}
      preferredId={local?.id ?? null}
      embedded={embedded}
      why={why}
      onSignedIn={onSignedIn}
      foot={foot}
    />
  )
}

/** Shown for the moment it takes to look at the saved session. */
export function StaffSignInChecking({ embedded }: { embedded?: boolean }) {
  return (
    <div className={`ofa-glass ssi${embedded ? ' ssi--embedded' : ''}`} data-theme="dispatcher">
      <main className="ssi-col">
        <p className="ssi-note" role="status">
          Checking your sign-in…
        </p>
      </main>
    </div>
  )
}

export default function StaffSignInPage() {
  const [params] = useSearchParams()
  const next = safeNextPath(params.get('next'))
  const auth = useStaffAuth()
  const local = useSyncExternalStore(subscribeStaff, getSession, getSession)

  if (auth.state === 'off') {
    // Nothing to prove without a backend: carry on, by way of the name
    // chooser when nobody is chosen on this device yet.
    return (
      <Navigate to={local ? next : `/login?next=${encodeURIComponent(next)}`} replace />
    )
  }
  if (auth.state === 'signed_in') return <Navigate to={next} replace />
  if (!auth.ready) return <StaffSignInChecking />
  return (
    <StaffSignIn
      foot={
        <div className="ssi-links">
          <Link to="/login?next=/scratch" className="ssi-link" data-testid="ssi-notes-first">
            Phone ringing? Type notes first
          </Link>
        </div>
      }
    />
  )
}

// ── Local dev preview ───────────────────────────────────────────────────────
// /dev/staff-sign-in — the same screen on a made-up roster and a scripted
// backend, so it can be looked at without Supabase. Nothing is sent anywhere.
//   The right code is 123456. 000000 has expired.
//   "Riley" cannot be texted. "Casey" has asked for too many codes.
//   ?as=staff-avery starts on a name, as it does for someone already chosen.

/** Made-up people; the mobiles are from the fictional 555-01xx range. */
function previewPeople(): StaffMember[] {
  return [
    { id: 'staff-avery', name: 'Avery Quinn', phone: '5555550142' },
    { id: 'staff-jordan', name: 'Jordan Lake', phone: '5555550117' },
    { id: 'staff-riley', name: 'Riley Stone', phone: '5555550163' },
    { id: 'staff-casey', name: 'Casey Brook', phone: '5555550188' },
  ].map((p) => ({ ...p, is_admin: false, sections: [], active: true }))
}

function previewApi(people: StaffMember[]): StaffSignInApi {
  let wrong = 0
  const pause = () => new Promise((r) => setTimeout(r, 250))
  const find = (who: StaffLoginWho) =>
    people.find(
      (p) => p.id === who.staff_id || p.phone === loginPhoneDigits(who.phone ?? ''),
    ) ?? null
  return {
    async requestCode(who) {
      await pause()
      const person = find(who)
      if (person?.id === 'staff-riley') return { ok: false, reason: 'send_failed' }
      if (person?.id === 'staff-casey') return { ok: false, reason: 'too_many' }
      wrong = 0
      return { ok: true }
    },
    async verifyCode(who, code) {
      await pause()
      const person = find(who)
      if (code === '000000' || !person) return { ok: false, reason: 'expired' }
      if (code === '123456') return { ok: true, staff: person }
      wrong += 1
      const left = STAFF_CODE_MAX_ATTEMPTS - wrong
      return left > 0
        ? { ok: false, reason: 'wrong_code', attemptsLeft: left }
        : { ok: false, reason: 'too_many_attempts' }
    },
    async emailHints() {
      return { 'staff-jordan': 'j•••@example.com' }
    },
  }
}

function StaffSignInPreviewScreen() {
  const [params] = useSearchParams()
  const [people] = useState(previewPeople)
  const [api] = useState(() => previewApi(people))
  const [round, setRound] = useState(0)
  const [signedIn, setSignedIn] = useState<StaffMember | null>(null)
  return (
    <>
      <StaffSignInScreen
        key={round}
        api={api}
        people={params.get('empty') ? [] : people}
        preferredId={params.get('as')}
        embedded={params.get('embedded') === '1'}
        resendWaitMs={Number(params.get('wait') ?? 5) * 1000}
        onSignedIn={setSignedIn}
      />
      <div
        className="ofa-glass"
        data-theme="dispatcher"
        style={{ background: 'var(--ofa-bg)', padding: '0 16px 24px', textAlign: 'center' }}
      >
        <p className="ssi-fine" data-testid="ssi-preview-note">
          Preview only — nothing is sent. The code is 123456.
          {signedIn ? ` Signed in as ${signedIn.name}. ` : ' '}
          <Link
            to="/dev/staff-sign-in"
            onClick={() => {
              setSignedIn(null)
              setRound((n) => n + 1)
            }}
          >
            Reset
          </Link>
        </p>
      </div>
    </>
  )
}

/** Only exists in local dev; a production build carries an empty stand-in. */
export const StaffSignInPreview: () => ReactNode = import.meta.env.DEV
  ? StaffSignInPreviewScreen
  : () => null
