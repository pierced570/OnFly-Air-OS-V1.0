/** Add or edit a referrer: their name, and a percentage of take-home or a flat fee. */

import { useState } from 'react'
import type { ReferralPerson, ReferralShareMode } from '@/domain/referrals'
import { BUTTON, Field, GOLD_BUTTON, INPUT } from '@/pages/referrals/referralUi'

type Draft = {
  name: string
  mode: ReferralShareMode
  amount: string
  cell: string
  email: string
  notes: string
}

export type ReferrerFormValue = Pick<
  ReferralPerson,
  'name' | 'share_mode' | 'share_value' | 'cell' | 'email' | 'notes'
>

const MODES: ReadonlyArray<{ id: ReferralShareMode; label: string }> = [
  { id: 'percent_margin', label: '% of take-home' },
  { id: 'flat', label: '$ per trip' },
]

/** The form's complaint in plain words, or '' when it can be saved. */
function problemWith(d: Draft, others: readonly ReferralPerson[]): string {
  const name = d.name.trim().toLowerCase()
  if (!name) return 'Add the name.'
  if (others.some((p) => p.name.trim().toLowerCase() === name)) return 'That name is already in the list.'
  const n = Number(d.amount)
  const blank = d.amount.trim() === '' || !Number.isFinite(n)
  if (d.mode === 'flat') {
    if (blank) return 'Add the dollar amount, for example 250.'
    return n > 1_000_000 ? 'That amount is too large.' : ''
  }
  if (blank) return 'Add the percentage, for example 8.'
  return n > 100 ? 'The percentage has to be between 0 and 100.' : ''
}

export function ReferrerForm({
  title,
  person,
  name = '',
  others,
  saveLabel,
  onSave,
  onCancel,
}: {
  title: string
  /** The person being edited. Missing = adding someone. */
  person?: ReferralPerson
  /** A name to start from when adding. */
  name?: string
  others: readonly ReferralPerson[]
  saveLabel: string
  onSave: (value: ReferrerFormValue) => void
  onCancel: () => void
}) {
  const [draft, setDraft] = useState<Draft>({
    name: person?.name ?? name,
    mode: person?.share_mode ?? 'percent_margin',
    amount: person ? String(person.share_value) : '',
    cell: person?.cell ?? '',
    email: person?.email ?? '',
    notes: person?.notes ?? '',
  })
  const [tried, setTried] = useState(false)
  const problem = problemWith(draft, others)
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }))
  const flat = draft.mode === 'flat'

  // 8 percent is never $8: switching clears the number, and switching back
  // brings the saved one with it.
  const switchTo = (mode: ReferralShareMode) => {
    if (mode === draft.mode) return
    set({ mode, amount: person?.share_mode === mode ? String(person.share_value) : '' })
  }

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        setTried(true)
        if (problem) return
        onSave({
          name: draft.name.trim(),
          share_mode: draft.mode,
          share_value: Math.round(Number(draft.amount) * 100) / 100,
          cell: draft.cell.trim(),
          email: draft.email.trim(),
          notes: draft.notes.trim(),
        })
      }}
    >
      <h2 className="text-sm font-semibold text-cream">{title}</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Name">
          <input
            value={draft.name}
            onChange={(e) => set({ name: e.target.value })}
            className={INPUT}
            data-testid="referrer-name"
            autoComplete="off"
          />
        </Field>
        <div className="min-w-0 text-xs text-muted">
          <span id="referrer-terms-label">What they get</span>
          <div className="mt-1 flex min-w-0 gap-2">
            <div
              role="radiogroup"
              aria-labelledby="referrer-terms-label"
              className="flex shrink-0 rounded-md border border-border p-0.5"
            >
              {MODES.map((m) => (
                <label
                  key={m.id}
                  className={`flex min-h-10 cursor-pointer items-center rounded px-2.5 text-sm has-focus-visible:outline-2 has-focus-visible:outline-gold ${
                    draft.mode === m.id ? 'bg-gold font-medium text-ink' : 'text-muted hover:text-cream'
                  }`}
                >
                  <input
                    type="radio"
                    name="referrer-terms"
                    className="sr-only"
                    checked={draft.mode === m.id}
                    onChange={() => switchTo(m.id)}
                    data-testid={`referrer-mode-${m.id === 'flat' ? 'flat' : 'percent'}`}
                  />
                  {m.label}
                </label>
              ))}
            </div>
            <span className="relative block min-w-0 flex-1">
              {flat ? (
                <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted">
                  $
                </span>
              ) : null}
              <input
                value={draft.amount}
                onChange={(e) => set({ amount: e.target.value.replace(/[^0-9.]/g, '') })}
                inputMode="decimal"
                placeholder={flat ? '250' : '8'}
                aria-label={flat ? 'Dollars per trip' : 'Percent of take-home'}
                className={`${INPUT} ${flat ? 'pl-7' : 'pr-8'}`}
                data-testid="referrer-amount"
                autoComplete="off"
              />
              {flat ? null : (
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted">
                  %
                </span>
              )}
            </span>
          </div>
        </div>
        <Field label="Phone (optional)">
          <input
            value={draft.cell}
            onChange={(e) => set({ cell: e.target.value })}
            inputMode="tel"
            className={INPUT}
            data-testid="referrer-phone"
            autoComplete="off"
          />
        </Field>
        <Field label="Email (optional)">
          <input
            value={draft.email}
            onChange={(e) => set({ email: e.target.value })}
            inputMode="email"
            className={INPUT}
            data-testid="referrer-email"
            autoComplete="off"
          />
        </Field>
      </div>
      <Field label="Note (optional)">
        <input
          value={draft.notes}
          onChange={(e) => set({ notes: e.target.value })}
          className={INPUT}
          data-testid="referrer-note"
          autoComplete="off"
        />
      </Field>
      {person ? (
        <p className="text-xs text-muted">New terms start with the next booking. Booked trips keep theirs.</p>
      ) : null}
      {tried && problem ? (
        <p className="text-sm text-late" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={GOLD_BUTTON} data-testid="referrer-save">
          {saveLabel}
        </button>
        <button type="button" className={BUTTON} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}
