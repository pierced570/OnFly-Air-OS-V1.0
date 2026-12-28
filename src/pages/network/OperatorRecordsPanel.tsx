/**
 * Network → Call lists → Operator records.
 *
 * What the office holds on each operator beyond who to call: insurance,
 * addresses, billing, FAA office, best use, fleet size, and the class of
 * each aircraft. Shown on staff pages only, never in the client portal.
 *
 * It is also where the forms operators send in from the public page
 * (/onboard) wait for a person, and where a filed form shows on the record.
 */

import { useEffect, useReducer, useState, useSyncExternalStore } from 'react'
import {
  insuranceExpiryFlag,
  operatorFormsFor,
  tailsNotOnFile,
  type OperatorFormSubmission,
} from '@/domain/operatorForm'
import {
  OPERATOR_ON_FILE_FIELDS,
  onFileProblem,
  onFileText,
  onFileValueFromText,
  operatorOnFileSummary,
  searchOperatorRecords,
  websiteHref,
  type OperatorOnFileField,
} from '@/domain/operatorOnFile'
import { getCachedNetwork, subscribeNetworkCache } from '@/lib/networkData'
import { getOperatorForms, subscribeOperatorForms } from '@/lib/operatorFormStore'
import {
  ensureNetworkSheetLoaded,
  saveAircraftClass,
  saveOperatorOnFile,
  type SheetSaveResult,
} from '@/lib/networkSheetStore'
import type { AircraftRow, OperatorRow } from '@/lib/types'
import { FormAnswers, InsuranceFlag, OperatorFormInbox, sentWhen } from './OperatorFormInbox'

/** How many operators are listed before staff are asked to narrow the search. */
const SHOW = 50

const control =
  'mt-1 w-full min-w-0 rounded-md border border-border bg-ink px-3 py-2.5 text-sm text-cream outline-none focus:border-gold'
const caption = 'block text-xs font-medium uppercase tracking-wider text-muted'

type Saved = { key: string; where: SheetSaveResult }

/** The keyboard a phone shows for each kind of field. */
const INPUT_MODE: Record<
  OperatorOnFileField['kind'],
  'decimal' | 'numeric' | 'email' | 'url' | undefined
> = {
  money: 'decimal',
  count: 'numeric',
  email: 'email',
  web: 'url',
  line: undefined,
  lines: undefined,
  date: undefined,
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

function savedWords(where: SheetSaveResult): string {
  return where === 'database' ? 'Saved' : 'Kept in this browser'
}

export function OperatorRecordsPanel() {
  const [ready, setReady] = useState(false)
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [saved, setSaved] = useState<Saved | null>(null)
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const forms = useSyncExternalStore(subscribeOperatorForms, getOperatorForms, getOperatorForms)

  useEffect(() => subscribeNetworkCache(redraw), [])
  useEffect(() => {
    let live = true
    void ensureNetworkSheetLoaded().then(() => {
      if (live) setReady(true)
    })
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    if (!saved) return
    const t = setTimeout(() => setSaved(null), 4000)
    return () => clearTimeout(t)
  }, [saved])

  const net = getCachedNetwork()
  if (!ready || !net) {
    return <p className="text-sm text-muted">Loading operators…</p>
  }

  const shared =
    net.source === 'live' &&
    Boolean(net.on_file_live?.operators) &&
    Boolean(net.on_file_live?.aircraft)
  const whereNote = shared
    ? net.form_fields_live === false
      ? 'The database is waiting on update 0059, so the insurance carrier and expiry you type here are kept in this browser only for now.'
      : null
    : net.source === 'live'
      ? 'The database is waiting on update 0056, so what you type here is kept in this browser only for now.'
      : 'The operator list on this page is the one built into the app, not the shared database, so what you type here stays in this browser.'

  const matches = searchOperatorRecords(net.operators, query)
  const shown = matches.slice(0, SHOW)

  return (
    <section className="mx-auto w-full max-w-4xl space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-cream">Operator records</h2>
        <p className="mt-1 text-sm text-muted">
          What we hold on each operator: insurance, addresses, billing, FAA
          office, best use and fleet. Shown on staff pages only, never in the
          client portal.
        </p>
      </div>

      <OperatorFormInbox
        operators={net.operators}
        onFiled={(id, name) => {
          setQuery(name)
          setOpenId(id)
        }}
      />

      {whereNote && (
        <p className="rounded-md border border-gold/40 bg-gold/10 px-3 py-2 text-xs text-cream">
          {whereNote}
        </p>
      )}

      <label className={caption}>
        Find an operator
        <input
          className={control}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Name, base or anything on file"
          type="search"
        />
      </label>

      <p className="text-xs text-muted">
        {matches.length === net.operators.length
          ? `${net.operators.length} operators.`
          : `${matches.length} of ${net.operators.length} operators.`}
        {matches.length > SHOW
          ? ` Showing the first ${SHOW}. Type a name to narrow it down.`
          : ''}
      </p>

      {!shown.length ? (
        <p className="text-sm text-muted">
          {net.operators.length ? 'No operator matches that.' : 'No operators yet.'}
        </p>
      ) : (
        <ul className="space-y-2">
          {shown.map((op) => (
            <RecordCard
              key={op.id}
              op={op}
              fleet={net.aircraft.filter((a) => a.operator_id === op.id)}
              forms={operatorFormsFor(forms.forms, op.id)}
              open={openId === op.id}
              onToggle={() => setOpenId(openId === op.id ? null : op.id)}
              saved={saved}
              onSaved={setSaved}
            />
          ))}
        </ul>
      )}
    </section>
  )
}

function RecordCard({
  op,
  fleet,
  forms,
  open,
  onToggle,
  saved,
  onSaved,
}: {
  op: OperatorRow
  fleet: AircraftRow[]
  /** The forms this operator sent in that staff put on this record, newest first. */
  forms: OperatorFormSubmission[]
  open: boolean
  onToggle: () => void
  saved: Saved | null
  onSaved: (s: Saved) => void
}) {
  const summary = operatorOnFileSummary(op)
  // Flagged when past or within 30 days. The operator is never hidden because of it.
  const flag = insuranceExpiryFlag(op.insurance_expires_on, todayIso())
  const checks = (op.needs_info ?? []).filter((n) =>
    ['insurance_check', 'insurance_certificate', 'd085_check', 'd085'].includes(n.field),
  )
  return (
    <li className="rounded-lg border border-border bg-surface" data-testid="operator-record" data-operator={op.id}>
      <button
        type="button"
        className="flex min-h-11 w-full items-start justify-between gap-3 px-3 py-2.5 text-left"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span className="min-w-0">
          <span className="block break-words text-sm font-semibold text-cream">
            {op.name}
          </span>
          <span className="mt-0.5 block text-xs text-muted">
            {op.base_icao ? (
              <span className="font-mono">{op.base_icao} · </span>
            ) : null}
            {summary || 'Nothing on file yet'}
            {flag.state === 'ok' ? ` · ${flag.label}` : ''}
          </span>
          {flag.state === 'expired' || flag.state === 'soon' || forms.length ? (
            <span className="mt-1 flex flex-wrap items-center gap-1.5">
              <InsuranceFlag flag={flag} />
              {forms.length ? (
                <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted">
                  Form on file
                </span>
              ) : null}
            </span>
          ) : null}
        </span>
        <span className="shrink-0 pt-0.5 text-xs text-gold">
          {open ? 'Close' : 'Open'}
        </span>
      </button>

      {open && (
        <div className="space-y-4 border-t border-border px-3 py-3">
          {checks.length ? (
            <ul
              className="space-y-1 rounded-md border border-gold/40 bg-gold/10 px-3 py-2 text-sm text-cream"
              data-testid="operator-record-checks"
            >
              {checks.map((n) => (
                <li key={n.field}>{n.note}</li>
              ))}
              <li className="text-xs text-muted">
                Not approved by the form. Insurance and certificate are still checked before any booking.
              </li>
            </ul>
          ) : null}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {OPERATOR_ON_FILE_FIELDS.map((field) => {
              const text = onFileText(op, field)
              const key = `${op.id}:${field.key}`
              return (
                <OnFileInput
                  key={`${key}:${text}`}
                  field={field}
                  text={text}
                  said={saved?.key === key ? savedWords(saved.where) : null}
                  onCommit={(value) => {
                    void saveOperatorOnFile(op.id, field.key, value).then(
                      (where) => onSaved({ key, where }),
                    )
                  }}
                />
              )
            })}
          </div>

          <div>
            <div className={caption}>Aircraft on file</div>
            {!fleet.length ? (
              <p className="mt-1 text-sm text-muted">
                No aircraft listed for this operator.
              </p>
            ) : (
              <ul className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {fleet.map((a) => {
                  const key = `${a.id}:aircraft_class`
                  const text = a.aircraft_class ?? ''
                  return (
                    <li
                      key={a.id}
                      className="rounded-md border border-border/70 bg-ink/40 px-3 py-2"
                    >
                      <div className="flex flex-wrap items-baseline gap-x-2 text-sm text-cream">
                        <span className="font-mono">{a.tail}</span>
                        <span className="min-w-0 break-words text-xs text-muted">
                          {a.type_name ?? 'Type not on file'}
                        </span>
                      </div>
                      <ClassInput
                        key={`${key}:${text}`}
                        tail={a.tail}
                        text={text}
                        said={saved?.key === key ? savedWords(saved.where) : null}
                        onCommit={(value) => {
                          void saveAircraftClass(a.id, value).then((where) =>
                            onSaved({ key, where }),
                          )
                        }}
                      />
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          {forms.map((form) => {
            const extra = tailsNotOnFile(
              form,
              fleet.map((a) => a.tail),
            )
            return (
              <details
                key={form.id}
                className="rounded-md border border-border/70 bg-ink/40 px-3 py-2"
                data-testid="operator-record-form"
              >
                <summary className="min-h-11 cursor-pointer py-2 text-sm text-cream">
                  Their form, sent {sentWhen(form.sentAt)}
                  {form.reviewedByName ? (
                    <span className="text-muted"> · filed by {form.reviewedByName}</span>
                  ) : null}
                </summary>
                <div className="space-y-3 pb-2">
                  <FormAnswers form={form} flag={insuranceExpiryFlag(form.insuranceExpiry, todayIso())} />
                  {extra.length ? (
                    <p className="text-sm text-cream" data-testid="operator-record-tails">
                      <span className="text-muted">Typed on the form but not among the aircraft above: </span>
                      <span className="font-mono">{extra.join(', ')}</span>
                      <span className="block text-xs text-muted">
                        Nothing was added. Add aircraft from the D085 once it has been read.
                      </span>
                    </p>
                  ) : null}
                </div>
              </details>
            )
          })}
        </div>
      )}
    </li>
  )
}

/** One detail. Saved when the field is left, and only if it changed and can be read. */
function OnFileInput({
  field,
  text,
  said,
  onCommit,
}: {
  field: OperatorOnFileField
  text: string
  said: string | null
  onCommit: (value: string | number | null) => void
}) {
  const [draft, setDraft] = useState(text)
  const [problem, setProblem] = useState<string | null>(null)

  function commit() {
    const value = onFileValueFromText(field, draft)
    if (value === undefined) {
      setProblem(onFileProblem(field))
      return
    }
    setProblem(null)
    // Compare as the form would show it, so "1000000" and "1,000,000" are the same.
    const next = onFileText({ [field.key]: value }, field)
    if (next === text) {
      setDraft(text)
      return
    }
    onCommit(value)
  }

  const link = field.kind === 'web' ? websiteHref(text) : null
  const wide = field.kind === 'lines'
  return (
    <div className={`min-w-0 ${wide ? 'sm:col-span-2' : ''}`}>
      <label className={caption}>
        {field.kind === 'money' ? `${field.label} (US dollars)` : field.label}
        {wide ? (
          <textarea
            className={`${control} normal-case tracking-normal`}
            rows={2}
            value={draft}
            placeholder={field.placeholder}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
          />
        ) : (
          <input
            className={`${control} normal-case tracking-normal`}
            value={draft}
            placeholder={field.placeholder}
            type={field.kind === 'date' ? 'date' : undefined}
            inputMode={INPUT_MODE[field.kind]}
            autoCapitalize={
              field.kind === 'email' || field.kind === 'web' ? 'none' : undefined
            }
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
          />
        )}
      </label>
      <p
        className="mt-1 flex min-h-4 flex-wrap items-center gap-x-3 text-[11px]"
        aria-live="polite"
      >
        {problem && <span className="text-late">{problem}</span>}
        {!problem && said && <span className="text-gold">{said}</span>}
        {link && (
          <a href={link} target="_blank" rel="noreferrer noopener">
            {/* The colour sits on a span: the site-wide link style wins on the link itself. */}
            <span className="text-gold underline">Open the site</span>
          </a>
        )}
      </p>
    </div>
  )
}

/** The class of one aircraft. Saved when the field is left. */
function ClassInput({
  tail,
  text,
  said,
  onCommit,
}: {
  tail: string
  text: string
  said: string | null
  onCommit: (value: string | null) => void
}) {
  const [draft, setDraft] = useState(text)
  return (
    <div className="mt-1">
      <label className="block text-[11px] text-muted">
        Class
        <input
          className={control}
          value={draft}
          aria-label={`Class of ${tail}`}
          placeholder="Like piston, turboprop or light jet"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            const next = draft.trim()
            if (next === text) {
              setDraft(text)
              return
            }
            onCommit(next || null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
        />
      </label>
      {said && (
        <p className="mt-1 text-[11px] text-gold" aria-live="polite">
          {said}
        </p>
      )}
    </div>
  )
}
