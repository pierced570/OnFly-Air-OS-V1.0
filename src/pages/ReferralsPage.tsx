/**
 * Referrals — add someone, set the percentage that was negotiated, and see
 * what they made each month. The money is worked out from the trips; nothing
 * is typed in here except the referrer and their percentage.
 */

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import { localDay } from '@/domain/allTimeInfo'
import {
  buildReferralMonth,
  centsToUsd,
  referralMonthCsv,
  referralMonthLabel,
  type ReferralPerson,
  type ReferrerMonth,
} from '@/domain/referrals'
import { listAllTimeRows, refreshAllTime, subscribeAllTime } from '@/lib/allTimeInfoStore'
import { markReferralMonthPaidOut } from '@/lib/financialsStore'
import {
  addReferral,
  listReferralPaid,
  listReferrals,
  setReferralMonthPaid,
  subscribeReferrals,
  updateReferral,
} from '@/lib/referralStore'
import { getSession } from '@/lib/staffStore'

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

const INPUT =
  'min-h-11 w-full min-w-0 rounded-md border border-border bg-ink px-3 py-2 text-sm text-cream outline-none focus:border-gold'
const BUTTON =
  'min-h-11 rounded-md border border-border px-3 py-2 text-sm text-muted hover:text-cream disabled:opacity-50'
const GOLD_BUTTON =
  'min-h-11 rounded-md bg-gold px-4 py-2 text-sm font-medium text-ink hover:bg-gold/90 disabled:opacity-50'

function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + by, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

function dayLabel(day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(day)) return 'No date'
  const d = new Date(`${day.slice(0, 10)}T12:00:00Z`)
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

function downloadCsv(csv: string, name: string) {
  const blob = new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

type Draft = { name: string; percent: string; cell: string; email: string; notes: string }

const EMPTY_DRAFT: Draft = { name: '', percent: '', cell: '', email: '', notes: '' }

function draftFrom(p: ReferralPerson): Draft {
  return {
    name: p.name,
    percent: p.share_mode === 'percent_margin' ? String(p.share_value) : '',
    cell: p.cell,
    email: p.email,
    notes: p.notes,
  }
}

/** The form's complaint in plain words, or '' when it can be saved. */
function draftProblem(d: Draft, others: readonly ReferralPerson[]): string {
  const name = d.name.trim()
  if (!name) return 'Add the name.'
  if (others.some((p) => p.name.trim().toLowerCase() === name.toLowerCase())) {
    return 'That name is already in the list.'
  }
  const pct = Number(d.percent)
  if (d.percent.trim() === '' || !Number.isFinite(pct)) return 'Add the percentage, for example 8.'
  if (pct < 0 || pct > 100) return 'The percentage has to be between 0 and 100.'
  return ''
}

function ReferrerForm({
  title,
  initial,
  others,
  saveLabel,
  onSave,
  onCancel,
}: {
  title: string
  initial: Draft
  others: readonly ReferralPerson[]
  saveLabel: string
  onSave: (d: Draft) => void
  onCancel?: () => void
}) {
  const [draft, setDraft] = useState<Draft>(initial)
  const [tried, setTried] = useState(false)
  const problem = draftProblem(draft, others)
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }))

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        setTried(true)
        if (problem) return
        onSave(draft)
        setDraft(EMPTY_DRAFT)
        setTried(false)
      }}
    >
      <div className="text-sm font-medium text-cream">{title}</div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1.2fr_1.6fr]">
        <label className="block min-w-0 text-xs text-muted">
          Name
          <input
            value={draft.name}
            onChange={(e) => set({ name: e.target.value })}
            className={`mt-1 ${INPUT}`}
            data-testid="referrer-name"
            autoComplete="off"
          />
        </label>
        <label className="block min-w-0 text-xs text-muted">
          Percentage of the margin
          <span className="relative mt-1 block">
            <input
              value={draft.percent}
              onChange={(e) => set({ percent: e.target.value.replace(/[^0-9.]/g, '') })}
              inputMode="decimal"
              placeholder="8"
              className={`${INPUT} pr-8`}
              data-testid="referrer-percent"
              autoComplete="off"
            />
            <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted">
              %
            </span>
          </span>
        </label>
        <label className="block min-w-0 text-xs text-muted">
          Phone (optional)
          <input
            value={draft.cell}
            onChange={(e) => set({ cell: e.target.value })}
            inputMode="tel"
            className={`mt-1 ${INPUT}`}
            data-testid="referrer-phone"
            autoComplete="off"
          />
        </label>
        <label className="block min-w-0 text-xs text-muted">
          Email (optional)
          <input
            value={draft.email}
            onChange={(e) => set({ email: e.target.value })}
            inputMode="email"
            className={`mt-1 ${INPUT}`}
            data-testid="referrer-email"
            autoComplete="off"
          />
        </label>
      </div>
      <label className="block min-w-0 text-xs text-muted">
        Note (optional)
        <input
          value={draft.notes}
          onChange={(e) => set({ notes: e.target.value })}
          className={`mt-1 ${INPUT}`}
          data-testid="referrer-note"
          autoComplete="off"
        />
      </label>
      {tried && problem ? (
        <p className="text-sm text-late" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={GOLD_BUTTON} data-testid="referrer-save">
          {saveLabel}
        </button>
        {onCancel ? (
          <button type="button" className={BUTTON} onClick={onCancel}>
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  )
}

function ReferrerCard({
  group,
  person,
  others,
  monthLabel,
  onPaid,
}: {
  group: ReferrerMonth
  person: ReferralPerson | undefined
  others: readonly ReferralPerson[]
  monthLabel: string
  onPaid: (group: ReferrerMonth, paid: boolean) => void
}) {
  const [editing, setEditing] = useState(false)
  const contact = person ? [person.cell, person.email].filter(Boolean).join(' · ') : ''

  return (
    <li
      className="rounded-lg border border-border bg-surface"
      data-testid="referrer-card"
      data-referrer={group.name}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <div className="break-words text-base font-semibold text-cream">
            {group.name}
            {!group.in_list ? null : group.active ? null : (
              <span className="ml-2 rounded border border-border px-1.5 py-0.5 align-middle text-xs font-normal text-muted">
                Switched off
              </span>
            )}
          </div>
          <div className="mt-0.5 break-words text-sm text-muted">{group.terms}</div>
          {contact ? <div className="mt-0.5 break-words text-xs text-muted">{contact}</div> : null}
          {person?.notes ? (
            <div className="mt-0.5 break-words text-xs text-muted">{person.notes}</div>
          ) : null}
        </div>
        {person && !editing ? (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BUTTON} onClick={() => setEditing(true)}>
              Edit
            </button>
            <button
              type="button"
              className={BUTTON}
              data-testid="referrer-toggle"
              onClick={() => updateReferral(person.id, { active: !person.active })}
            >
              {person.active ? 'Switch off' : 'Switch back on'}
            </button>
          </div>
        ) : null}
      </div>

      {editing && person ? (
        <div className="border-b border-border px-4 py-3">
          <ReferrerForm
            title={`Edit ${person.name}`}
            initial={draftFrom(person)}
            others={others}
            saveLabel="Save changes"
            onCancel={() => setEditing(false)}
            onSave={(d) => {
              updateReferral(person.id, {
                name: d.name.trim(),
                share_mode: 'percent_margin',
                share_value: Number(d.percent),
                cell: d.cell,
                email: d.email,
                notes: d.notes,
              })
              setEditing(false)
            }}
          />
          <p className="mt-2 text-xs text-muted">
            A new percentage applies to trips booked from now on. Trips already booked keep the
            percentage they were booked with.
          </p>
        </div>
      ) : null}

      {group.lines.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted">No booked trips in {monthLabel}.</p>
      ) : (
        <ul className="divide-y divide-border/60">
          {group.lines.map((l) => (
            <li
              key={l.trip_id}
              className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-2.5"
              data-testid="referrer-trip"
            >
              <div className="min-w-0 flex-1 basis-56">
                <div className="break-words text-sm text-cream">
                  {dayLabel(l.trip_date)} ·{' '}
                  <Link to={`/trips/${l.trip_id}`} className="text-gold hover:underline">
                    {l.trip || 'Trip'}
                  </Link>{' '}
                  · {l.client || 'Client not recorded'}
                </div>
                <div className="break-words text-xs text-muted">
                  {[l.from, l.to].filter(Boolean).join(' to ') || 'Route not recorded'}
                  {l.margin_cents != null ? ` · Margin ${centsToUsd(l.margin_cents)}` : ''}
                  {l.terms ? ` · ${l.terms}` : ''}
                </div>
                {l.note ? <div className="break-words text-xs text-attn">{l.note}</div> : null}
              </div>
              <div className="shrink-0 text-sm font-medium tabular-nums text-cream">
                {centsToUsd(l.earned_cents)}
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
        <div className="min-w-0 text-sm">
          <div className="text-cream">
            {monthLabel}:{' '}
            <span className="font-semibold tabular-nums text-gold" data-testid="referrer-month-total">
              {centsToUsd(group.month_cents)}
            </span>
          </div>
          <div className="text-xs text-muted">
            Year to date:{' '}
            <span className="tabular-nums" data-testid="referrer-ytd">
              {centsToUsd(group.year_to_date_cents)}
            </span>
          </div>
        </div>
        {group.paid ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-onplan" data-testid="referrer-paid">
              Marked paid{group.paid_at ? ` ${dayLabel(localDay(group.paid_at, TIME_ZONE))}` : ''}
              {group.paid_amount_changed ? (
                <span className="block text-xs text-attn">
                  The month has changed since it was marked.
                </span>
              ) : null}
            </span>
            <button type="button" className={BUTTON} onClick={() => onPaid(group, false)}>
              Undo
            </button>
          </div>
        ) : (
          <button
            type="button"
            className={BUTTON}
            data-testid="referrer-mark-paid"
            disabled={group.month_cents <= 0}
            title={group.month_cents <= 0 ? 'Nothing to pay for this month' : undefined}
            onClick={() => onPaid(group, true)}
          >
            Mark paid
          </button>
        )}
      </div>
    </li>
  )
}

export default function ReferralsPage() {
  const people = useSyncExternalStore(subscribeReferrals, listReferrals, listReferrals)
  const paid = useSyncExternalStore(subscribeReferrals, listReferralPaid, listReferralPaid)
  const rows = useSyncExternalStore(subscribeAllTime, listAllTimeRows, listAllTimeRows)

  const thisMonth = useMemo(() => localDay(new Date().toISOString(), TIME_ZONE).slice(0, 7), [])
  const [month, setMonth] = useState(thisMonth)
  const [adding, setAdding] = useState(false)

  useEffect(() => {
    void refreshAllTime()
  }, [])

  const view = useMemo(
    () => buildReferralMonth({ people, rows, month, paid }),
    [people, rows, month, paid],
  )

  // A switched-off referrer with nothing this month or this year stays out of
  // the month's cards and sits in the short list at the bottom instead.
  const shown = view.referrers.filter(
    (r) => r.active || !r.in_list || r.lines.length > 0 || r.year_to_date_cents > 0,
  )
  const resting = view.referrers.filter((r) => !shown.includes(r))

  function markPaid(group: ReferrerMonth, isPaid: boolean) {
    setReferralMonthPaid({
      referrer_id: group.referrer_id,
      referrer_name: group.name,
      month,
      amount_cents: group.month_cents,
      paid: isPaid,
      paid_by: getSession()?.name ?? 'Dispatch',
    })
    // Keeps the "paid out" tick on the money sheet in step. A record only.
    markReferralMonthPaidOut({ referralName: group.name, monthKey: month, paid: isPaid })
  }

  return (
    <div className="flex min-h-full min-w-0 flex-col bg-ink text-cream">
      <header className="border-b border-border bg-surface py-4">
        <div className="mx-auto w-full min-w-0 max-w-5xl px-4 sm:px-6">
          <h1 className="text-xl font-semibold text-cream">Referrals</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            People who send us work. Each one earns their negotiated percentage of the margin
            (client price minus operator cost) on every booked trip they brought. Amounts are
            rounded to the nearest cent. A trip counts in the month it flies. Pick the referrer at
            the bottom of New job and the rest fills in here on its own.
          </p>
        </div>
      </header>

      <div className="mx-auto w-full min-w-0 max-w-5xl flex-1 space-y-5 px-4 py-4 sm:px-6">
        <section className="rounded-lg border border-border bg-surface px-4 py-3">
          {adding ? (
            <ReferrerForm
              title="Add a referrer"
              initial={EMPTY_DRAFT}
              others={people}
              saveLabel="Add referrer"
              onCancel={() => setAdding(false)}
              onSave={(d) => {
                addReferral({
                  name: d.name.trim(),
                  share_mode: 'percent_margin',
                  share_value: Number(d.percent),
                  cell: d.cell,
                  email: d.email,
                  notes: d.notes,
                })
                setAdding(false)
              }}
            />
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="min-w-0 text-sm text-muted">
                {people.length === 0
                  ? 'No referrers yet. Add the first one with their name and percentage.'
                  : `${people.filter((p) => p.active).length} active ${
                      people.filter((p) => p.active).length === 1 ? 'referrer' : 'referrers'
                    }.`}
              </p>
              <button
                type="button"
                className={GOLD_BUTTON}
                data-testid="referrer-add"
                onClick={() => setAdding(true)}
              >
                Add a referrer
              </button>
            </div>
          )}
        </section>

        <section aria-label="Month" className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            {/* One line on a phone: Earlier, the month, Later. */}
            <div className="flex w-full min-w-0 items-end gap-2 sm:w-auto">
              <button
                type="button"
                className={BUTTON}
                aria-label="Earlier month"
                onClick={() => setMonth((m) => shiftMonth(m, -1))}
              >
                Earlier
              </button>
              <label className="block min-w-0 flex-1 text-xs text-muted sm:flex-none">
                Month
                <input
                  type="month"
                  value={month}
                  onChange={(e) => {
                    if (/^\d{4}-\d{2}$/.test(e.target.value)) setMonth(e.target.value)
                  }}
                  className={`mt-1 ${INPUT} w-full sm:w-44`}
                  data-testid="referral-month"
                />
              </label>
              <button
                type="button"
                className={BUTTON}
                aria-label="Later month"
                onClick={() => setMonth((m) => shiftMonth(m, 1))}
              >
                Later
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {month !== thisMonth ? (
                <button type="button" className={BUTTON} onClick={() => setMonth(thisMonth)}>
                  This month
                </button>
              ) : null}
              <button
                type="button"
                className={BUTTON}
                data-testid="referral-download"
                onClick={() => downloadCsv(referralMonthCsv(view), `onfly-referrals_${month}.csv`)}
              >
                Download CSV
              </button>
            </div>
          </div>

          <p className="text-sm text-cream" data-testid="referral-totals">
            {referralMonthLabel(month)}, all referrers:{' '}
            <span className="font-semibold tabular-nums text-gold">{centsToUsd(view.month_cents)}</span>
            <span className="text-muted">
              {' '}
              · Year to date:{' '}
              <span className="tabular-nums">{centsToUsd(view.year_to_date_cents)}</span>
            </span>
          </p>

          {shown.length === 0 ? (
            <p className="rounded-lg border border-border bg-surface px-4 py-6 text-center text-sm text-muted">
              Nothing to show yet. Add a referrer, then pick them at the bottom of New job when you
              book.
            </p>
          ) : (
            <ul className="space-y-3">
              {shown.map((g) => {
                const person = people.find((p) => p.id === g.referrer_id)
                return (
                  <ReferrerCard
                    key={g.referrer_key}
                    group={g}
                    person={person}
                    others={people.filter((p) => p.id !== g.referrer_id)}
                    monthLabel={view.label}
                    onPaid={markPaid}
                  />
                )
              })}
            </ul>
          )}
        </section>

        {resting.length > 0 ? (
          <section aria-label="Switched off" className="space-y-2">
            <h2 className="text-sm font-medium text-muted">Switched off</h2>
            <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
              {resting.map((g) => (
                <li
                  key={g.referrer_key}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
                >
                  <span className="min-w-0 break-words text-sm text-cream">
                    {g.name} <span className="text-muted">· {g.terms}</span>
                  </span>
                  <button
                    type="button"
                    className={BUTTON}
                    onClick={() => updateReferral(g.referrer_id, { active: true })}
                  >
                    Switch back on
                  </button>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted">
              A switched-off referrer no longer shows in the New job picker. Their past trips keep
              their name.
            </p>
          </section>
        ) : null}
      </div>
    </div>
  )
}
