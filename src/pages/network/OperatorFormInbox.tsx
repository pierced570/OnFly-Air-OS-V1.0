/**
 * Operator records: the forms operators sent in from the public page
 * (/onboard), waiting for a person to look at them.
 *
 * Staff see who sent it, when, every answer and every file, then put it on an
 * operator's record (a new one or an existing one) or dismiss it. Putting a
 * form on a record never approves the operator: insurance and certificate
 * are still checked before any booking.
 *
 * Everything shown came from outside, so it is drawn as plain text only.
 */

import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { CopyOperatorFormLink } from '@/components/CopyOperatorFormLink'
import {
  FORM_IS_NOT_APPROVAL,
  OPERATOR_FORM_FILE_LABELS,
  insuranceExpiryFlag,
  operatorFormInsuranceLine,
  operatorFormPhones,
  pendingOperatorForms,
  suggestOperatorsForForm,
  telHref,
  type InsuranceExpiryFlag,
  type OperatorFormFile,
  type OperatorFormSubmission,
} from '@/domain/operatorForm'
import { searchOperatorRecords } from '@/domain/operatorOnFile'
import {
  fileOperatorForm,
  previewOperatorFiling,
  type FilingTarget,
} from '@/lib/operatorFormFiling'
import {
  getOperatorForms,
  openOperatorFormFile,
  setOperatorFormStatus,
  subscribeOperatorForms,
  type OperatorFormsSource,
} from '@/lib/operatorFormStore'
import type { OperatorRow } from '@/lib/types'

const caption = 'block text-xs font-medium uppercase tracking-wider text-muted'
const control =
  'mt-1 w-full min-w-0 rounded-md border border-border bg-ink px-3 py-2.5 text-sm text-cream outline-none focus:border-gold'

function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

/** When it was sent, in the reader's own time zone. */
export function sentWhen(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/** The insurance flag as a small coloured label. Nothing when the expiry is fine or not known. */
export function InsuranceFlag(props: { flag: InsuranceExpiryFlag; showNone?: boolean }) {
  const { flag } = props
  if (flag.state === 'ok') return null
  if (flag.state === 'none' && !props.showNone) return null
  const tone =
    flag.state === 'expired'
      ? 'border-late/60 bg-late/15 text-late'
      : flag.state === 'soon'
        ? 'border-gold/60 bg-gold/15 text-gold'
        : 'border-border text-muted'
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${tone}`}
      data-testid="insurance-flag"
      data-state={flag.state}
    >
      {flag.state === 'none' ? 'No insurance expiry given' : flag.label}
    </span>
  )
}

function sourceLine(source: OperatorFormsSource, waiting: number): string | null {
  if (source === 'checking') return null
  // Signed out is drawn with a link to the sign-in, below.
  if (source === 'signed_out') return null
  if (source === 'not_ready') {
    return 'Forms cannot be read yet. The database is waiting on update 0059, or could not be reached.'
  }
  if (source === 'browser') {
    return 'This build has no database, so only forms sent from this browser show here.'
  }
  return waiting ? null : 'No forms waiting.'
}

export function OperatorFormInbox(props: {
  operators: OperatorRow[]
  /** Called once a form is on a record, so the page can open that record. */
  onFiled: (operatorId: string, operatorName: string) => void
}) {
  const snap = useSyncExternalStore(subscribeOperatorForms, getOperatorForms, getOperatorForms)
  const loc = useLocation()
  const [openId, setOpenId] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ text: string; operatorId?: string; operatorName?: string } | null>(null)

  const waiting = pendingOperatorForms(snap.forms)
  const dismissed = snap.forms.filter((f) => f.status === 'dismissed')
  const line = sourceLine(snap.source, waiting.length)

  return (
    <section className="space-y-3 rounded-lg border border-gold/40 bg-surface p-3" data-testid="operator-form-inbox">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-base font-semibold text-cream">
            Forms sent in
            {waiting.length ? (
              <span
                className="rounded-full bg-gold px-2 py-0.5 text-xs font-semibold text-ink"
                data-testid="operator-form-count"
              >
                {waiting.length}
              </span>
            ) : null}
          </h3>
          <p className="mt-0.5 text-xs text-muted">
            Send an operator the short form. What they send back lands here.
          </p>
        </div>
        <CopyOperatorFormLink look="quiet" />
      </div>

      {line ? (
        <p className="text-sm text-muted" data-testid="operator-form-source">
          {line}
        </p>
      ) : null}
      {snap.source === 'signed_out' ? (
        <p className="text-sm text-muted" data-testid="operator-form-signed-out">
          Forms are kept for staff only.{' '}
          <Link to={`/staff/sign-in?next=${encodeURIComponent(`${loc.pathname}${loc.search}`)}`}>
            <span className="font-medium text-gold underline underline-offset-2">Sign in with a code</span>
          </Link>{' '}
          to see them here.
        </p>
      ) : null}

      {notice ? (
        <div
          className="rounded-md border border-onplan/50 bg-onplan/10 px-3 py-2 text-sm text-cream"
          role="status"
          data-testid="operator-form-notice"
        >
          {notice.text}
          {notice.operatorId ? (
            <button
              type="button"
              className="ml-2 min-h-11 text-sm font-medium text-gold underline underline-offset-2"
              onClick={() => {
                props.onFiled(notice.operatorId!, notice.operatorName ?? '')
                setNotice(null)
              }}
              data-testid="operator-form-open-record"
            >
              Open the record
            </button>
          ) : null}
        </div>
      ) : null}

      {waiting.length ? (
        <ul className="space-y-2">
          {waiting.map((form) => (
            <FormCard
              key={form.id}
              form={form}
              local={snap.localIds.has(form.id)}
              operators={props.operators}
              open={openId === form.id}
              onToggle={() => setOpenId(openId === form.id ? null : form.id)}
              onDone={(n) => {
                setOpenId(null)
                setNotice(n)
              }}
            />
          ))}
        </ul>
      ) : null}

      {dismissed.length ? (
        <details className="text-sm text-muted">
          <summary className="min-h-11 cursor-pointer py-2">
            Dismissed forms ({dismissed.length})
          </summary>
          <ul className="space-y-1">
            {dismissed.map((form) => (
              <li key={form.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words text-cream">
                  {form.company}
                  <span className="text-muted"> · sent {sentWhen(form.sentAt)}</span>
                </span>
                <button
                  type="button"
                  className="min-h-11 text-sm text-gold underline underline-offset-2"
                  onClick={() => void setOperatorFormStatus(form.id, 'pending', null)}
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

function FormCard(props: {
  form: OperatorFormSubmission
  local: boolean
  operators: OperatorRow[]
  open: boolean
  onToggle: () => void
  onDone: (notice: { text: string; operatorId?: string; operatorName?: string }) => void
}) {
  const { form } = props
  const flag = insuranceExpiryFlag(form.insuranceExpiry, todayIso())
  const arrived = form.files.filter((f) => f.arrived).length
  return (
    <li className="rounded-lg border border-border bg-ink/40" data-testid="operator-form-card">
      <button
        type="button"
        className="flex min-h-11 w-full items-start justify-between gap-3 px-3 py-2.5 text-left"
        aria-expanded={props.open}
        onClick={props.onToggle}
      >
        <span className="min-w-0">
          <span className="block break-words text-sm font-semibold text-cream">{form.company}</span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
            <span>Sent {sentWhen(form.sentAt)}</span>
            <span>
              {arrived === 0 ? 'No files' : arrived === 1 ? '1 file' : `${arrived} files`}
            </span>
            <InsuranceFlag flag={flag} />
            {props.local ? <span className="text-gold">This browser only</span> : null}
          </span>
        </span>
        <span className="shrink-0 pt-0.5 text-xs text-gold">{props.open ? 'Close' : 'Open'}</span>
      </button>
      {props.open ? <FormDetail {...props} flag={flag} /> : null}
    </li>
  )
}

function Row(props: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className={caption}>{props.label}</dt>
      <dd className="mt-0.5 min-w-0 whitespace-pre-line break-words text-sm text-cream">{props.children}</dd>
    </div>
  )
}

/** Everything one form says, with its files. Also used on the operator's record once filed. */
export function FormAnswers(props: { form: OperatorFormSubmission; flag: InsuranceExpiryFlag }) {
  const { form, flag } = props
  const phones = operatorFormPhones(form)
  const insurance = operatorFormInsuranceLine(form)
  const none = <span className="text-muted">Not given</span>
  return (
    <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <Row label="Who sent it">
        {form.company}
        {form.contact ? `\n${form.contact}` : ''}
        {`\nSent ${sentWhen(form.sentAt)}`}
      </Row>
      <Row label="Phone numbers">
        {phones.map((p) => {
          const tel = telHref(p.phone)
          return (
            <span key={p.key} className="block">
              <span className="text-muted">{p.label}: </span>
              {tel ? (
                <a href={tel}>
                  <span className="text-gold underline underline-offset-2">{p.phone}</span>
                </a>
              ) : (
                p.phone
              )}
            </span>
          )
        })}
      </Row>
      <Row label="Email">{form.emails.length ? form.emails.join('\n') : none}</Row>
      <Row label="Air carrier certificate number">{form.certificate || none}</Row>
      <Row label="Insurance">
        {insurance || none}
        {form.insuranceLiabilityCents == null && form.insuranceLiability ? (
          <span className="block text-xs text-muted">
            Amount as typed. Enter the figure on the record once you have read the certificate.
          </span>
        ) : null}
        <span className="mt-1 block">
          <InsuranceFlag flag={flag} showNone />
        </span>
      </Row>
      <Row label="Home base">{form.bases || none}</Row>
      <div className="min-w-0 sm:col-span-2">
        <dt className={caption}>Files</dt>
        <dd className="mt-1">
          {form.files.length ? (
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {form.files.map((f) => (
                <FileRow key={f.path} file={f} />
              ))}
            </ul>
          ) : (
            <span className="text-sm text-muted">No insurance certificate or D085 was attached.</span>
          )}
        </dd>
      </div>
      <Row label="Tail numbers they typed">{form.tails || none}</Row>
      <Row label="Their note">{form.notes || none}</Row>
    </dl>
  )
}

function FileRow(props: { file: OperatorFormFile }) {
  const { file } = props
  const [state, setState] = useState<'idle' | 'opening' | 'gone'>('idle')
  const [link, setLink] = useState<string | null>(null)

  async function open() {
    // Open the tab first, in the same tick as the tap, or the browser blocks it.
    const tab = window.open('about:blank', '_blank')
    setState('opening')
    const url = await openOperatorFormFile(file)
    if (!url) {
      tab?.close()
      setState('gone')
      return
    }
    setState('idle')
    if (tab) {
      tab.opener = null
      tab.location.href = url
    } else {
      setLink(url)
    }
  }

  return (
    <li className="flex min-w-0 items-center gap-2 rounded-md border border-border/70 bg-ink/40 px-3 py-2">
      <span className="min-w-0 flex-1">
        <span className="block text-xs text-muted">{OPERATOR_FORM_FILE_LABELS[file.kind]}</span>
        <span className="block break-all text-sm text-cream">{file.name}</span>
        {!file.arrived || state === 'gone' ? (
          <span className="block text-xs text-late" data-testid="operator-form-file-gone">
            This file did not arrive. Ask them to email it.
          </span>
        ) : null}
        {link ? (
          <a href={link} target="_blank" rel="noreferrer noopener">
            <span className="text-xs text-gold underline">Open in a new tab</span>
          </a>
        ) : null}
      </span>
      {file.arrived && state !== 'gone' ? (
        <button
          type="button"
          className="min-h-11 shrink-0 rounded-md border border-gold/50 px-3 text-sm font-medium text-gold hover:border-gold disabled:opacity-60"
          disabled={state === 'opening'}
          onClick={() => void open()}
          data-testid="operator-form-file-view"
        >
          {state === 'opening' ? 'Opening…' : 'View'}
        </button>
      ) : null}
    </li>
  )
}

function FormDetail(props: {
  form: OperatorFormSubmission
  flag: InsuranceExpiryFlag
  operators: OperatorRow[]
  onDone: (notice: { text: string; operatorId?: string; operatorName?: string }) => void
}) {
  const { form } = props
  const suggestions = useMemo(
    () => suggestOperatorsForForm(form, props.operators),
    [form, props.operators],
  )
  const strong = suggestions.find((s) => s.why === 'Same name' || s.why === 'Same certificate number')
  const [target, setTarget] = useState<FilingTarget>(
    strong ? { kind: 'existing', operatorId: strong.operator.id } : { kind: 'new' },
  )
  const [find, setFind] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const found = find.trim()
    ? searchOperatorRecords(props.operators, find)
        .filter((o) => !suggestions.some((s) => s.operator.id === o.id))
        .slice(0, 5)
    : []
  const picked =
    target.kind === 'existing' ? props.operators.find((o) => o.id === target.operatorId) : undefined
  const plan = previewOperatorFiling(form, target)

  async function file() {
    setBusy(true)
    setError(null)
    try {
      const result = await fileOperatorForm(form, target)
      if (!result.ok) {
        setError(result.message)
        return
      }
      props.onDone({
        text:
          `On file under ${result.operatorName}. ` +
          (result.note ? `${result.note} ` : '') +
          'Not approved: insurance and certificate are still checked before any booking.' +
          (result.where === 'browser' ? ' Kept in this browser only.' : ''),
        operatorId: result.operatorId,
        operatorName: result.operatorName,
      })
    } finally {
      setBusy(false)
    }
  }

  async function dismiss() {
    setBusy(true)
    setError(null)
    try {
      const ok = await setOperatorFormStatus(form.id, 'dismissed', null)
      if (!ok) {
        setError('That did not save. Try again.')
        return
      }
      props.onDone({ text: `${form.company}: form dismissed. It is kept under Dismissed forms.` })
    } finally {
      setBusy(false)
    }
  }

  const choice = (on: boolean) =>
    `flex min-h-11 w-full items-center gap-2 rounded-md border px-3 py-2 text-left text-sm ${
      on ? 'border-gold bg-gold/10 text-cream' : 'border-border text-cream hover:border-gold/40'
    }`
  const dot = (on: boolean) =>
    `h-3.5 w-3.5 shrink-0 rounded-full border ${on ? 'border-gold bg-gold' : 'border-muted'}`

  return (
    <div className="space-y-4 border-t border-border px-3 py-3">
      <FormAnswers form={form} flag={props.flag} />

      <div className="space-y-2 rounded-md border border-border/70 p-3">
        <div className={caption}>Put it on a record</div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Which operator record">
          <button
            type="button"
            role="radio"
            aria-checked={target.kind === 'new'}
            className={choice(target.kind === 'new')}
            onClick={() => setTarget({ kind: 'new' })}
            data-testid="operator-form-target-new"
          >
            <span className={dot(target.kind === 'new')} />
            <span className="min-w-0 break-words">
              New operator record
              <span className="block text-xs text-muted">{form.company}</span>
            </span>
          </button>
          {[
            ...suggestions.map((s) => ({ op: s.operator, why: s.why })),
            ...found.map((op) => ({ op, why: '' })),
            ...(picked && ![...suggestions.map((s) => s.operator), ...found].some((o) => o.id === picked.id)
              ? [{ op: picked, why: '' }]
              : []),
          ].map(({ op, why }) => {
            const on = target.kind === 'existing' && target.operatorId === op.id
            return (
              <button
                key={op.id}
                type="button"
                role="radio"
                aria-checked={on}
                className={choice(on)}
                onClick={() => setTarget({ kind: 'existing', operatorId: op.id })}
                data-testid="operator-form-target-existing"
              >
                <span className={dot(on)} />
                <span className="min-w-0 break-words">
                  {op.name}
                  <span className="block text-xs text-muted">
                    {why || 'Existing record'}
                    {op.base_icao ? ` · ${op.base_icao}` : ''}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
        <label className="block text-xs text-muted">
          Or find another operator already on file
          <input
            className={control}
            type="search"
            value={find}
            onChange={(e) => setFind(e.target.value)}
            placeholder="Name or base"
            data-testid="operator-form-find"
          />
        </label>

        <div className="text-sm text-cream" data-testid="operator-form-plan">
          <div className={caption}>What this writes</div>
          {plan.changes.length ? (
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {plan.changes.map((c) => (
                <li key={c} className="break-words">
                  {c}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-muted">Nothing new: this record already holds what the form says.</p>
          )}
          {plan.leftAlone.length ? (
            <>
              <div className={`${caption} mt-2`}>Left as it is</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted">
                {plan.leftAlone.map((c) => (
                  <li key={c} className="break-words">
                    {c}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <p className="mt-2 text-xs text-muted">{FORM_IS_NOT_APPROVAL}</p>
        </div>

        {error ? (
          <p className="text-sm text-late" role="alert" data-testid="operator-form-error">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="min-h-11 rounded-md bg-gold px-4 py-2 text-sm font-semibold text-ink hover:bg-gold-lt disabled:opacity-60"
            disabled={busy}
            onClick={() => void file()}
            data-testid="operator-form-file"
          >
            {busy
              ? 'Saving…'
              : target.kind === 'new'
                ? 'Create operator record'
                : `Add to ${picked?.name ?? 'this operator'}`}
          </button>
          <button
            type="button"
            className="min-h-11 rounded-md border border-border px-4 py-2 text-sm text-cream hover:border-gold/40 disabled:opacity-60"
            disabled={busy}
            onClick={() => void dismiss()}
            data-testid="operator-form-dismiss"
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  )
}
