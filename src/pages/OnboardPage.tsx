/**
 * The operator form: /onboard.
 *
 * One short page an air charter operator fills in on a phone, with no
 * account. It asks for phone numbers, insurance and the D085 (the page of an
 * operator's FAA operations specifications that lists its aircraft). It does
 * not ask for a W-9 or for banking.
 *
 * Staff copy the link and send it themselves. What is sent is kept on file
 * for staff under Operator records. Sending the form approves nothing.
 *
 * The page never says "sent" for a form that did not reach OnFly.
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { BrandLockup } from '@/components/BrandLockup'
import { BRAND_EMAIL, BRAND_PHONE, BRAND_PHONE_E164 } from '@/domain/brand'
import {
  OPERATOR_FORM_FILE_ACCEPT,
  OPERATOR_FORM_FILE_LABELS,
  OPERATOR_FORM_LIMITS,
  emptyOperatorFormDraft,
  isBotTrapSprung,
  operatorFormFileProblem,
  validateOperatorForm,
  type OperatorFormDraft,
  type OperatorFormErrors,
  type OperatorFormFile,
  type OperatorFormFileKind,
} from '@/domain/operatorForm'
import { sendOperatorForm, type PickedFile } from '@/lib/operatorFormSend'
import '@/styles/ground-join.css'
import '@/styles/operator-form.css'

const DRAFT_KEY = 'onfly.operatorForm.draft.v1'

type Done = {
  company: string
  where: 'database' | 'browser'
  missing: OperatorFormFile[]
}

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

function fileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** What was typed, kept for this tab only, so a slip of the thumb does not lose it. */
function loadDraft(): OperatorFormDraft {
  const empty = emptyOperatorFormDraft()
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? 'null')
    if (!saved || typeof saved !== 'object') return empty
    const out = { ...empty }
    for (const key of Object.keys(empty) as Array<keyof OperatorFormDraft>) {
      const v = (saved as Record<string, unknown>)[key]
      if (typeof v === 'string' && key !== 'website') out[key] = v.slice(0, 2000)
    }
    return out
  } catch {
    return empty
  }
}

export default function OnboardPage() {
  const [draft, setDraft] = useState<OperatorFormDraft>(loadDraft)
  const [files, setFiles] = useState<PickedFile[]>([])
  const [fileNote, setFileNote] = useState<Partial<Record<OperatorFormFileKind, string>>>({})
  const [errors, setErrors] = useState<OperatorFormErrors>({})
  const [sending, setSending] = useState<string | null>(null)
  const [failed, setFailed] = useState<'full' | 'failed' | null>(null)
  const [done, setDone] = useState<Done | null>(null)
  const formRef = useRef<HTMLFormElement>(null)

  useEffect(() => {
    document.title = 'Operator details · OnFly Air'
  }, [])

  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, website: '' }))
    } catch {
      /* private mode: nothing is kept, the form still works */
    }
  }, [draft])

  function set(patch: Partial<OperatorFormDraft>) {
    setDraft((d) => ({ ...d, ...patch }))
    setFailed(null)
    setErrors((prev) => {
      const keys = Object.keys(patch)
      const isPhone = keys.some((k) => k.startsWith('phone'))
      if (!keys.some((k) => k in prev) && !(isPhone && prev.phones)) return prev
      const next = { ...prev }
      for (const k of keys) delete next[k as keyof OperatorFormErrors]
      if (isPhone) delete next.phones
      return next
    })
  }

  function field(
    key: Exclude<keyof OperatorFormDraft, 'website' | 'tails' | 'notes'>,
    label: string,
    opts: {
      type?: string
      inputMode?: 'text' | 'tel' | 'email' | 'decimal' | 'numeric'
      autoComplete?: string
      placeholder?: string
      max: number
      capitalize?: 'words' | 'characters' | 'none'
      bad?: boolean
    },
  ) {
    const error = errors[key]
    return (
      <label className={error || opts.bad ? 'gj-lab is-bad' : 'gj-lab'} data-field={key}>
        <span className="g-label">{label}</span>
        <span className="g-field">
          <input
            name={key}
            type={opts.type ?? 'text'}
            inputMode={opts.inputMode}
            autoComplete={opts.autoComplete ?? 'off'}
            autoCapitalize={opts.capitalize ?? 'none'}
            placeholder={opts.placeholder}
            maxLength={opts.max}
            value={draft[key]}
            aria-invalid={error ? true : undefined}
            onChange={(e) => set({ [key]: e.target.value } as Partial<OperatorFormDraft>)}
            data-testid={`of-${key}`}
          />
        </span>
        {error ? <span className="gj-err">{error}</span> : null}
      </label>
    )
  }

  function addFiles(kind: OperatorFormFileKind, list: FileList | null) {
    if (!list?.length) return
    const have = files.filter((f) => f.kind === kind).length
    const room = OPERATOR_FORM_LIMITS.filesPerKind - have
    const next: PickedFile[] = []
    let note = ''
    for (const file of Array.from(list)) {
      const problem = operatorFormFileProblem(file)
      if (problem) {
        note = `${file.name}: ${problem}`
        continue
      }
      if (next.length >= room) {
        note = `Up to ${OPERATOR_FORM_LIMITS.filesPerKind} files here. The rest were left out.`
        break
      }
      next.push({ kind, file })
    }
    if (next.length) setFiles((prev) => [...prev, ...next])
    setFileNote((prev) => ({ ...prev, [kind]: note }))
    setFailed(null)
  }

  function removeFile(target: PickedFile) {
    setFiles((prev) => prev.filter((f) => f !== target))
    setFileNote((prev) => ({ ...prev, [target.kind]: '' }))
  }

  function picker(kind: OperatorFormFileKind, label: string) {
    const mine = files.filter((f) => f.kind === kind)
    const full = mine.length >= OPERATOR_FORM_LIMITS.filesPerKind
    const note = fileNote[kind]
    return (
      <div className="of-files" data-field={`files-${kind}`}>
        {mine.map((f, i) => (
          <div className="of-file" key={`${f.file.name}-${f.file.size}-${i}`}>
            <span className="of-file-mark" aria-hidden="true">
              {f.file.type === 'application/pdf' || /\.pdf$/i.test(f.file.name) ? 'PDF' : 'Photo'}
            </span>
            <span className="of-file-name">
              {f.file.name}
              <small>{fileSize(f.file.size)}</small>
            </span>
            <button
              type="button"
              className="of-file-x"
              onClick={() => removeFile(f)}
              aria-label={`Remove ${f.file.name}`}
            >
              ×
            </button>
          </div>
        ))}
        {full ? null : (
          <label className="of-pick">
            <input
              type="file"
              accept={OPERATOR_FORM_FILE_ACCEPT}
              multiple
              onChange={(e) => {
                addFiles(kind, e.target.files)
                // So the same file can be picked again after it was removed.
                e.target.value = ''
              }}
              data-testid={`of-file-${kind}`}
            />
            <span className="of-pick-plus" aria-hidden="true">
              +
            </span>
            <span>
              {mine.length ? 'Add another page' : label}
              <small>PDF or photo, up to 15 MB</small>
            </span>
          </label>
        )}
        {note ? (
          <span className="gj-err" role="alert">
            {note}
          </span>
        ) : null}
      </div>
    )
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (sending) return
    setFailed(null)
    const checked = validateOperatorForm(draft)
    if (!checked.ok) {
      setErrors(checked.errors)
      // Bring the first problem into view: the summary alone is easy to miss on a phone.
      requestAnimationFrame(() => {
        formRef.current?.querySelector('.is-bad')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      })
      return
    }
    setErrors({})

    // A person never sees the hidden box. Whatever filled it in gets a
    // thank-you and nothing is sent anywhere.
    if (isBotTrapSprung(draft)) {
      setDone({ company: checked.value.company, where: 'database', missing: [] })
      return
    }

    setSending('Sending')
    try {
      const result = await sendOperatorForm(checked.value, files, setSending)
      if (!result.ok) {
        setFailed(result.reason)
        return
      }
      try {
        sessionStorage.removeItem(DRAFT_KEY)
      } catch {
        /* nothing kept */
      }
      setDraft(emptyOperatorFormDraft())
      setFiles([])
      setDone({ company: checked.value.company, where: result.where, missing: result.missing })
      window.scrollTo?.({ top: 0 })
    } finally {
      setSending(null)
    }
  }

  if (done) {
    const missingKinds = Array.from(new Set(done.missing.map((f) => f.kind)))
    return (
      <Shell>
        <Header kicker="OnFly Air" title="Sent. Thank you." />
        <section className="g-panel g-panel--dense gj-sec of-done" data-testid="of-done">
          <div className="of-tick" aria-hidden="true">
            ✓
          </div>
          <p className="g-body" style={{ margin: 0, fontSize: 15 }}>
            OnFly Air has the details for <strong>{done.company}</strong>. There is nothing else to do.
          </p>
          {missingKinds.length ? (
            <div className="gj-alert of-warn" role="alert" data-testid="of-missing">
              {missingKinds.map((k) => OPERATOR_FORM_FILE_LABELS[k]).join(' and ')}: the file did not upload.
              Please email it to <a href={`mailto:${BRAND_EMAIL}`}>{BRAND_EMAIL}</a>.
            </div>
          ) : null}
          <a className="g-btn" href={`tel:${BRAND_PHONE_E164}`} data-testid="of-call">
            Call OnFly Air {BRAND_PHONE}
          </a>
        </section>
        {done.where === 'browser' ? (
          <p className="gj-fine of-dev" data-testid="of-dev-note">
            Test mode: this build has no database, so the form was kept in this browser only. Open
            Operator records in this same browser to see it.
          </p>
        ) : null}
      </Shell>
    )
  }

  const errorCount = Object.keys(errors).length
  const phonesBad = Boolean(errors.phones)

  return (
    <Shell>
      <Header
        kicker="OnFly Air · Operators"
        title="Operator details"
        sub="Phone numbers, insurance and your D085. About two minutes. Only the company name and one phone number are required."
      />

      <form ref={formRef} onSubmit={onSubmit} noValidate className="gj-col" data-testid="of-form">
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
          <h2>Your company</h2>
          {field('company', 'Company name', {
            autoComplete: 'organization',
            capitalize: 'words',
            max: OPERATOR_FORM_LIMITS.company,
          })}
          {field('contact', 'Main contact name', {
            autoComplete: 'name',
            capitalize: 'words',
            max: OPERATOR_FORM_LIMITS.contact,
          })}
        </section>

        <section className={phonesBad ? 'g-panel g-panel--dense gj-sec is-bad' : 'g-panel g-panel--dense gj-sec'}>
          <h2>
            Phone numbers
            <small>At least one. Fill in each desk you have.</small>
          </h2>
          {field('phoneDispatch', '24-hour dispatch', {
            type: 'tel',
            inputMode: 'tel',
            autoComplete: 'tel',
            max: OPERATOR_FORM_LIMITS.phone,
            bad: phonesBad,
          })}
          {field('phoneOwner', 'Owner or director of operations', {
            type: 'tel',
            inputMode: 'tel',
            max: OPERATOR_FORM_LIMITS.phone,
            bad: phonesBad,
          })}
          {field('phoneAccounting', 'Accounting', {
            type: 'tel',
            inputMode: 'tel',
            max: OPERATOR_FORM_LIMITS.phone,
            bad: phonesBad,
          })}
          {phonesBad ? <span className="gj-err">{errors.phones}</span> : null}
        </section>

        <section className="g-panel g-panel--dense gj-sec">
          <h2>Email and certificate</h2>
          {field('emails', 'Email, or a few with commas between', {
            type: 'text',
            inputMode: 'email',
            autoComplete: 'email',
            placeholder: 'ops@yourcompany.com',
            max: OPERATOR_FORM_LIMITS.emails,
          })}
          {field('certificate', 'Air carrier certificate number (optional)', {
            capitalize: 'characters',
            max: OPERATOR_FORM_LIMITS.certificate,
          })}
        </section>

        <section className="g-panel g-panel--dense gj-sec">
          <h2>Insurance</h2>
          {field('insuranceCarrier', 'Insurance carrier', {
            capitalize: 'words',
            max: OPERATOR_FORM_LIMITS.carrier,
          })}
          <div className="gj-two">
            {field('insuranceLiability', 'Liability amount', {
              inputMode: 'text',
              placeholder: '$5,000,000',
              max: OPERATOR_FORM_LIMITS.liability,
            })}
            {field('insuranceExpiry', 'Expires', { type: 'date', max: 10 })}
          </div>
          {picker('insurance', 'Add your insurance certificate')}
        </section>

        <section className="g-panel g-panel--dense gj-sec">
          <h2>
            D085
            <small>The page of your operations specifications that lists your aircraft.</small>
          </h2>
          {picker('d085', 'Add your D085')}
          <label className="gj-lab">
            <span className="g-label">Or type your tail numbers</span>
            <textarea
              className="gj-area of-area-short"
              name="tails"
              autoCapitalize="characters"
              placeholder="N123AB, N456CD"
              maxLength={OPERATOR_FORM_LIMITS.tails}
              value={draft.tails}
              onChange={(e) => set({ tails: e.target.value })}
              data-testid="of-tails"
            />
          </label>
        </section>

        <section className="g-panel g-panel--dense gj-sec">
          <h2>Home base</h2>
          {field('bases', 'Home base airport or airports', {
            placeholder: 'KCAK, KPIT',
            capitalize: 'characters',
            max: OPERATOR_FORM_LIMITS.bases,
          })}
          <label className="gj-lab">
            <span className="g-label">Anything else we should know?</span>
            <textarea
              className="gj-area"
              name="notes"
              maxLength={OPERATOR_FORM_LIMITS.notes}
              value={draft.notes}
              onChange={(e) => set({ notes: e.target.value })}
              data-testid="of-notes"
            />
          </label>
        </section>

        {errorCount ? (
          <div className="gj-alert" role="alert" data-testid="of-errors">
            {errorCount === 1 ? 'One thing to fix above:' : `${errorCount} things to fix above:`}{' '}
            {Object.values(errors).join(' ')}
          </div>
        ) : null}

        {failed ? (
          <div className="gj-alert" role="alert" data-testid="of-failed">
            {failed === 'full'
              ? 'We cannot take more forms online today.'
              : 'This did not send. Nothing has reached OnFly Air yet.'}{' '}
            Your answers are still here. Try again, or call{' '}
            <a href={`tel:${BRAND_PHONE_E164}`}>{BRAND_PHONE}</a>.
          </div>
        ) : null}

        <button type="submit" className="g-btn" disabled={Boolean(sending)} data-testid="of-submit">
          {sending ? `${sending}…` : 'Send to OnFly Air'}
        </button>
        <p className="gj-fine">
          Your answers go to OnFly Air dispatch only. No W-9 and no banking details are needed.
        </p>
      </form>
    </Shell>
  )
}
