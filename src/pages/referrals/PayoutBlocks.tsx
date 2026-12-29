/**
 * A referrer's banking info and W-9, for staff with Financials.
 *
 * What is loaded lives in this component and goes when it closes. Numbers are
 * put on the page masked; the full ones only after "Show".
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { localDay } from '@/domain/allTimeInfo'
import { OPERATOR_FORM_FILE_ACCEPT, operatorFormFileProblem } from '@/domain/operatorForm'
import {
  PAYOUT_ACCOUNT_TYPES,
  PAYOUT_METHODS,
  cleanPayout,
  emptyPayout,
  maskNumber,
  routingNumberProblem,
  type PayoutDetails,
  type W9File,
} from '@/domain/referrerPayout'
import type { ReferralPerson } from '@/domain/referrals'
import {
  addW9,
  loadPayout,
  openW9,
  payoutIsSaved,
  savePayout,
  type PayoutOnFile,
  type PayoutProblem,
} from '@/lib/referrerPayoutStore'
import { useStaffAuth } from '@/lib/staffAuth'
import { BUTTON, Field, GOLD_BUTTON, INPUT, SUMMARY, Section, TextLink, dayLabel } from '@/pages/referrals/referralUi'

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const dayOf = (iso: string) => dayLabel(localDay(iso, TIME_ZONE), true)

/** Plain words for a save that did not work. Never what the database said. */
function saveProblem(problem: PayoutProblem): string {
  if (problem === 'signed_out') return 'Not saved. Sign in with a code first.'
  if (problem === 'no_access') return 'Not saved. Your sign-in does not have access to Financials.'
  if (problem === 'not_ready') return 'Not saved. This is not switched on yet (database update 0063).'
  if (problem === 'not_listed') return 'Not saved. This person has not reached the shared list yet. Try again shortly.'
  return 'Not saved. Check the connection and try again.'
}

function stamp(verb: string, at: string, by: string): string {
  return `${verb} ${dayOf(at)}${by ? ` by ${by}` : ''}`
}

export function PayoutBlocks({ person }: { person: ReferralPerson }) {
  const auth = useStaffAuth()
  const loc = useLocation()
  const [onFile, setOnFile] = useState<PayoutOnFile | null>(null)
  const [problem, setProblem] = useState<PayoutProblem | null>(null)
  const [round, setRound] = useState(0)

  useEffect(() => {
    if (!auth.ready) return
    let live = true
    setOnFile(null)
    setProblem(null)
    void loadPayout(person.id).then((r) => {
      if (!live) return
      if (r.ok) setOnFile(r.value)
      else setProblem(r.problem)
    })
    return () => {
      live = false
    }
    // Signing in or out reads it again, or takes it off the screen.
  }, [person.id, auth.ready, auth.state, round])

  if (!onFile) {
    return (
      <Section title="Banking info and W-9">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm text-muted" data-testid="payout-blocked">
          {problem === null ? (
            'Loading…'
          ) : problem === 'signed_out' ? (
            <>
              Sign in to see these.
              <TextLink to={`/staff/sign-in?next=${encodeURIComponent(`${loc.pathname}${loc.search}`)}`}>
                Sign in with a code
              </TextLink>
            </>
          ) : problem === 'no_access' ? (
            'Your sign-in does not have access to Financials.'
          ) : problem === 'not_ready' ? (
            'Not switched on yet (database update 0063).'
          ) : (
            <>
              This could not be loaded.
              <button type="button" className={BUTTON} onClick={() => setRound((n) => n + 1)}>
                Try again
              </button>
            </>
          )}
        </div>
      </Section>
    )
  }
  return (
    <>
      <Banking person={person} onFile={onFile} onChange={setOnFile} />
      <W9 person={person} onFile={onFile} onChange={setOnFile} />
      {payoutIsSaved() ? null : (
        <p className="text-xs text-attn" data-testid="payout-memory-only">
          No database here. Banking info and W-9s are kept in memory only and go when this page reloads.
        </p>
      )}
    </>
  )
}

type BlockProps = {
  person: ReferralPerson
  onFile: PayoutOnFile
  onChange: (next: PayoutOnFile) => void
}

/* ------------------------------------------------------------------ */
/* Banking info                                                        */
/* ------------------------------------------------------------------ */

function Banking({ person, onFile, onChange }: BlockProps) {
  const [editing, setEditing] = useState(false)
  const [shown, setShown] = useState(false)
  const saved = onFile.payout

  if (editing) {
    return (
      <Section title="Banking info">
        <BankingForm
          start={saved ? cleanPayout(saved) : { ...emptyPayout(), payee_name: person.name }}
          onSave={async (details) => {
            const r = await savePayout(person, details)
            if (!r.ok) return saveProblem(r.problem)
            onChange({ ...onFile, payout: r.value })
            setShown(false)
            setEditing(false)
            return ''
          }}
          onCancel={() => setEditing(false)}
        />
      </Section>
    )
  }

  if (!saved) {
    return (
      <Section
        title="Banking info"
        side={
          <button type="button" className={BUTTON} onClick={() => setEditing(true)} data-testid="payout-add">
            Add
          </button>
        }
      >
        <p className="px-4 py-3 text-sm text-muted">None on file.</p>
      </Section>
    )
  }

  const hasNumbers = Boolean(saved.routing_number || saved.account_number)
  const label = (list: ReadonlyArray<{ id: string; label: string }>, id: string) =>
    list.find((x) => x.id === id)?.label ?? ''

  return (
    <Section
      title="Banking info"
      side={
        <span className="flex gap-2">
          {hasNumbers ? (
            <button
              type="button"
              className={BUTTON}
              aria-pressed={shown}
              onClick={() => setShown((v) => !v)}
              data-testid="payout-show"
            >
              {shown ? 'Hide' : 'Show'}
            </button>
          ) : null}
          <button type="button" className={BUTTON} onClick={() => setEditing(true)} data-testid="payout-edit">
            Edit
          </button>
        </span>
      }
    >
      <dl className="divide-y divide-border/60 px-4" data-testid="payout-details">
        <Detail label="Payee">{saved.payee_name}</Detail>
        <Detail label="Likes to be paid by">{label(PAYOUT_METHODS, saved.pay_method)}</Detail>
        <Detail label="Bank">{saved.bank_name}</Detail>
        <Detail label="Account type">{label(PAYOUT_ACCOUNT_TYPES, saved.account_type)}</Detail>
        <NumberDetail
          label="Routing number"
          value={saved.routing_number}
          shown={shown}
          warning={routingNumberProblem(saved.routing_number)}
        />
        <NumberDetail label="Account number" value={saved.account_number} shown={shown} />
        <Detail label="Note">{saved.note}</Detail>
      </dl>
      <p className="border-t border-border px-4 py-2 text-xs text-muted">
        {stamp('Changed', saved.updated_at, saved.updated_by_name)}
      </p>
    </Section>
  )
}

/** One line of the details. Left out when there is nothing in it. */
function Detail({ label, children }: { label: string; children: ReactNode }) {
  if (!children) return null
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-4 py-2 text-sm">
      <dt className="w-40 shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 flex-1 basis-40 break-words text-cream">{children}</dd>
    </div>
  )
}

function NumberDetail({
  label,
  value,
  shown,
  warning = '',
}: {
  label: string
  value: string
  shown: boolean
  warning?: string
}) {
  const [copied, setCopied] = useState<'' | 'yes' | 'no'>('')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const copy = useCallback(() => {
    const done = (how: 'yes' | 'no') => {
      setCopied(how)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(''), 2500)
    }
    void (navigator.clipboard?.writeText(value) ?? Promise.reject(new Error('no clipboard'))).then(
      () => done('yes'),
      () => done('no'),
    )
  }, [value])

  if (!value) return null
  return (
    <Detail label={label}>
      <span className="flex flex-wrap items-center justify-between gap-x-3">
        <span className="avionic break-all">{shown ? value : maskNumber(value)}</span>
        <button type="button" className={`${BUTTON} min-w-20`} onClick={copy} aria-label={`Copy the ${label.toLowerCase()}`}>
          {copied === 'yes' ? 'Copied' : 'Copy'}
        </button>
      </span>
      {copied === 'no' ? <span className="block text-xs text-attn">Could not copy. Use Show instead.</span> : null}
      {warning ? <span className="block text-xs text-attn">{warning}</span> : null}
    </Detail>
  )
}

function BankingForm({
  start,
  onSave,
  onCancel,
}: {
  start: PayoutDetails
  /** What went wrong, in plain words, or '' when it saved. */
  onSave: (details: PayoutDetails) => Promise<string>
  onCancel: () => void
}) {
  const [draft, setDraft] = useState(start)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const set = (patch: Partial<PayoutDetails>) => setDraft((d) => ({ ...d, ...patch }))
  const routing = routingNumberProblem(draft.routing_number)
  // Keep browsers and password managers from saving or filling these.
  const quiet = {
    className: INPUT,
    autoComplete: 'off',
    spellCheck: false,
    'data-1p-ignore': true,
    'data-lpignore': 'true',
  } as const

  return (
    <form
      className="space-y-3 px-4 py-3"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        setBusy(true)
        setProblem('')
        void onSave(draft).then((why) => {
          if (!why) return
          setProblem(why)
          setBusy(false)
        })
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Payee name">
          <input
            {...quiet}
            maxLength={200}
            value={draft.payee_name}
            onChange={(e) => set({ payee_name: e.target.value })}
            data-testid="payout-payee"
          />
        </Field>
        <Field label="Likes to be paid by">
          <select
            className={INPUT}
            value={draft.pay_method}
            onChange={(e) => set({ pay_method: cleanPayout({ pay_method: e.target.value }).pay_method })}
            data-testid="payout-method"
          >
            <option value="">Not said</option>
            {PAYOUT_METHODS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Bank name">
          <input
            {...quiet}
            maxLength={200}
            value={draft.bank_name}
            onChange={(e) => set({ bank_name: e.target.value })}
            data-testid="payout-bank"
          />
        </Field>
        <Field label="Account type">
          <select
            className={INPUT}
            value={draft.account_type}
            onChange={(e) => set({ account_type: cleanPayout({ account_type: e.target.value }).account_type })}
            data-testid="payout-type"
          >
            <option value="">Not said</option>
            {PAYOUT_ACCOUNT_TYPES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Routing number">
          <input
            {...quiet}
            inputMode="numeric"
            maxLength={20}
            value={draft.routing_number}
            onChange={(e) => set({ routing_number: e.target.value })}
            data-testid="payout-routing"
          />
          {routing ? (
            <span className="mt-1 block text-xs text-attn" role="status" data-testid="payout-routing-warning">
              {routing}
            </span>
          ) : null}
        </Field>
        <Field label="Account number">
          <input
            {...quiet}
            inputMode="numeric"
            maxLength={40}
            value={draft.account_number}
            onChange={(e) => set({ account_number: e.target.value })}
            data-testid="payout-account"
          />
        </Field>
      </div>
      <Field label="Note (optional)">
        <input
          {...quiet}
          maxLength={1000}
          value={draft.note}
          onChange={(e) => set({ note: e.target.value })}
          data-testid="payout-note"
        />
      </Field>
      {problem ? (
        <p className="text-sm text-late" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={GOLD_BUTTON} disabled={busy} data-testid="payout-save">
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className={BUTTON} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}

/* ------------------------------------------------------------------ */
/* W-9                                                                 */
/* ------------------------------------------------------------------ */

function W9({ person, onFile, onChange }: BlockProps) {
  const [adding, setAdding] = useState(false)
  const [current, ...earlier] = onFile.w9s

  return (
    <Section
      title="W-9"
      side={
        adding ? null : (
          <button type="button" className={BUTTON} onClick={() => setAdding(true)} data-testid="w9-add">
            {current ? 'Replace' : 'Add'}
          </button>
        )
      }
    >
      {adding ? (
        <W9Form
          onSave={async (file, receivedOn) => {
            const r = await addW9(person, file, receivedOn)
            if (!r.ok) return saveProblem(r.problem)
            onChange({ ...onFile, w9s: [r.value, ...onFile.w9s] })
            setAdding(false)
            return ''
          }}
          onCancel={() => setAdding(false)}
        />
      ) : null}
      {current ? (
        <div className={`px-4 ${adding ? 'border-t border-border' : ''}`}>
          <W9Row w9={current} />
          {earlier.length ? (
            <details className="border-t border-border/60">
              <summary className={SUMMARY}>Earlier copies ({earlier.length})</summary>
              {earlier.map((w9) => (
                <W9Row key={w9.id} w9={w9} />
              ))}
            </details>
          ) : null}
        </div>
      ) : adding ? null : (
        <p className="px-4 py-3 text-sm text-muted">None on file.</p>
      )}
    </Section>
  )
}

function W9Row({ w9 }: { w9: W9File }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [link, setLink] = useState('')

  async function open() {
    // Open the tab in the same tick as the tap, or the browser blocks it.
    const tab = window.open('about:blank', '_blank')
    setBusy(true)
    setFailed(false)
    const r = await openW9(w9)
    setBusy(false)
    if (!r.ok) {
      tab?.close()
      setFailed(true)
    } else if (tab) {
      tab.opener = null
      tab.location.href = r.value
    } else {
      setLink(r.value)
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-2.5" data-testid="w9-file">
      <div className="min-w-0 flex-1 basis-48">
        <div className="text-sm text-cream">Received {dayLabel(w9.received_on, true)}</div>
        <div className="break-all text-xs text-muted">{w9.file_name}</div>
        <div className="text-xs text-muted">{stamp('Added', w9.uploaded_at, w9.uploaded_by_name)}</div>
        {failed ? <div className="text-xs text-late">It would not open. Try again.</div> : null}
        {link ? (
          <a className="inline-flex min-h-11 items-center" href={link} target="_blank" rel="noreferrer noopener">
            <span className="font-medium text-gold underline underline-offset-2">Open in a new tab</span>
          </a>
        ) : null}
      </div>
      <button type="button" className={BUTTON} disabled={busy} onClick={() => void open()} data-testid="w9-open">
        {busy ? 'Opening…' : 'Open'}
      </button>
    </div>
  )
}

function W9Form({
  onSave,
  onCancel,
}: {
  onSave: (file: File, receivedOn: string) => Promise<string>
  onCancel: () => void
}) {
  const today = localDay(new Date().toISOString(), TIME_ZONE)
  const [file, setFile] = useState<File | null>(null)
  const [receivedOn, setReceivedOn] = useState(today)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  return (
    <form
      className="space-y-3 px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault()
        const why = !file
          ? 'Choose the file first.'
          : (operatorFormFileProblem(file) ??
            (!receivedOn || receivedOn > today ? 'Pick the day it was received.' : ''))
        setProblem(why)
        if (why || !file) return
        setBusy(true)
        void onSave(file, receivedOn).then((failed) => {
          if (!failed) return
          setProblem(failed)
          setBusy(false)
        })
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="PDF or photo, up to 15 MB">
          <input
            type="file"
            accept={OPERATOR_FORM_FILE_ACCEPT}
            onChange={(e) => {
              const picked = e.target.files?.[0] ?? null
              setFile(picked)
              setProblem(picked ? (operatorFormFileProblem(picked) ?? '') : '')
            }}
            className={`${INPUT} file:mr-3 file:rounded file:border-0 file:bg-surface-2 file:px-3 file:py-1 file:text-sm file:text-cream`}
            data-testid="w9-input"
          />
        </Field>
        <Field label="Date received">
          <input
            type="date"
            max={today}
            value={receivedOn}
            onChange={(e) => setReceivedOn(e.target.value)}
            className={INPUT}
            data-testid="w9-received"
          />
        </Field>
      </div>
      {problem ? (
        <p className="text-sm text-late" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={GOLD_BUTTON} disabled={busy} data-testid="w9-save">
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className={BUTTON} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}
