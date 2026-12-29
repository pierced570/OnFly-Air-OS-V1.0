/**
 * One referrer: what they are owed now, the trips behind it, the months paid
 * and unpaid, then how to pay them and their W-9.
 */

import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { localDay } from '@/domain/allTimeInfo'
import {
  centsToUsd,
  type ReferralPerson,
  type ReferrerMonthSummary,
  type ReferrerStatement,
  type ReferrerTripLine,
} from '@/domain/referrals'
import { updateReferral } from '@/lib/referralStore'
import { PayoutBlocks } from '@/pages/referrals/PayoutBlocks'
import { ReferrerForm, type ReferrerFormValue } from '@/pages/referrals/ReferrerForm'
import { BUTTON, CARD, GOLD_BUTTON, SUMMARY, Section, TextLink, amountWords, dayLabel } from '@/pages/referrals/referralUi'

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

function trips(n: number): string {
  return `${n} ${n === 1 ? 'trip' : 'trips'}`
}

export function ReferrerPage({
  statement,
  person,
  others,
  loading,
  canSeeFinancials,
  onAdd,
  onPaid,
}: {
  statement: ReferrerStatement
  /** Missing when the name on the trips is not in the list. */
  person: ReferralPerson | undefined
  others: readonly ReferralPerson[]
  /** The trip money is still on its way: totals are not ready to pay from. */
  loading: boolean
  canSeeFinancials: boolean
  onAdd: (value: ReferrerFormValue) => void
  onPaid: (statement: ReferrerStatement, month: ReferrerMonthSummary, paid: boolean) => void
}) {
  const [editing, setEditing] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
    heading.current?.scrollIntoView({ block: 'end' })
  }, [])

  const open = [
    ...statement.not_final.filter((l) => l.month === 'unknown'),
    ...statement.months.filter((m) => !m.settled).flatMap((m) => m.lines),
  ]
  const done = statement.months.filter((m) => m.settled).flatMap((m) => m.lines)
  const months = statement.months.filter((m) => m.paid || m.month_cents > 0)

  const waiting = statement.not_final
  const more = statement.most_owed_cents - statement.owed_cents
  const bounded = waiting.every((l) => l.up_to_cents != null)
  const contact = person ? [person.cell, person.email].filter(Boolean).join(' · ') : ''

  return (
    <div className="space-y-4">
      <div>
        <TextLink to="/referrals" testId="referrer-back">
          All referrals
        </TextLink>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1
              ref={heading}
              tabIndex={-1}
              className="scroll-mt-4 break-words text-xl font-semibold text-cream outline-none"
              data-testid="referrer-title"
            >
              {statement.name}
              {person && !person.active ? (
                <span className="ml-2 rounded border border-border px-1.5 py-0.5 align-middle text-xs font-normal text-muted">
                  Switched off
                </span>
              ) : null}
            </h1>
            <p className="mt-0.5 text-sm text-cream" data-testid="referrer-terms">
              {statement.terms}
            </p>
            {contact ? <p className="mt-0.5 break-words text-sm text-muted">{contact}</p> : null}
            {person?.notes ? <p className="mt-0.5 break-words text-sm text-muted">{person.notes}</p> : null}
          </div>
          {editing ? null : person ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={BUTTON} onClick={() => setEditing(true)} data-testid="referrer-edit">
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
          ) : (
            <button type="button" className={GOLD_BUTTON} onClick={() => setEditing(true)} data-testid="referrer-list">
              Add to the list
            </button>
          )}
        </div>
      </div>

      {editing ? (
        <div className={`${CARD} px-4 py-3`}>
          <ReferrerForm
            title={person ? `Edit ${person.name}` : 'Add to the list'}
            person={person}
            name={statement.name}
            others={others}
            saveLabel="Save"
            onCancel={() => setEditing(false)}
            onSave={(value) => {
              if (person) updateReferral(person.id, value)
              else onAdd(value)
              setEditing(false)
            }}
          />
        </div>
      ) : null}

      <div className={`${CARD} px-4 py-3`}>
        <div className="text-sm text-muted">Owed now</div>
        <div className="text-3xl font-semibold tabular-nums text-gold" data-testid="referrer-owed">
          {amountWords(statement.owed_cents, statement.most_owed_cents, { loading, canSeeFinancials })}
        </div>
        {!loading && canSeeFinancials && waiting.length ? (
          <p className="mt-1 text-sm text-muted" data-testid="referrer-waiting">
            {more > 0 && bounded
              ? `${trips(waiting.length)} not final yet, up to ${centsToUsd(more)} more.`
              : `${trips(waiting.length)} not final yet, not counted here.`}
          </p>
        ) : null}
      </div>

      <Section title="Trips">
        {open.length ? (
          <TripTable lines={open} canSeeFinancials={canSeeFinancials} />
        ) : (
          <p className="px-4 py-3 text-sm text-muted">{done.length ? 'Nothing waiting to be paid.' : 'No booked trips yet.'}</p>
        )}
        {done.length ? (
          <details className="border-t border-border">
            <summary className={`px-4 ${SUMMARY}`}>
              Paid trips ({done.length})
            </summary>
            <TripTable lines={done} canSeeFinancials={canSeeFinancials} />
          </details>
        ) : null}
        {open.length + done.length ? (
          <p className="border-t border-border px-4 py-2 text-xs text-muted">
            Take-home is the price less excise tax, operators, the investor and card fees.
          </p>
        ) : null}
      </Section>

      {months.length ? (
        <Section title="Months">
          <ul className="divide-y divide-border/60">
            {months.map((m) => (
              <MonthRow key={m.month} m={m} loading={loading} onPaid={(paid) => onPaid(statement, m, paid)} />
            ))}
          </ul>
        </Section>
      ) : null}

      {person && canSeeFinancials ? <PayoutBlocks key={person.id} person={person} /> : null}
    </div>
  )
}

const COLUMNS = 'sm:grid sm:grid-cols-[minmax(0,1fr)_7rem_7rem_7rem] sm:items-baseline sm:gap-x-3'

function TripTable({ lines, canSeeFinancials }: { lines: ReferrerTripLine[]; canSeeFinancials: boolean }) {
  return (
    <>
      <div className={`hidden px-4 pt-2 text-xs text-muted ${COLUMNS}`} aria-hidden="true">
        <span>Trip</span>
        <span className="text-right">Price</span>
        <span className="text-right">Take-home</span>
        <span className="text-right">Their cut</span>
      </div>
      <ul className="divide-y divide-border/60">
        {lines.map((l) => (
          <TripRow key={l.trip_id} l={l} canSeeFinancials={canSeeFinancials} />
        ))}
      </ul>
    </>
  )
}

function Figure({ label, strong, children }: { label: string; strong?: boolean; children: string }) {
  return (
    <span className={`min-w-0 text-sm tabular-nums sm:text-right ${strong ? 'font-medium text-cream' : 'text-muted'}`}>
      <span className="block text-xs font-normal text-muted sm:sr-only">{label} </span>
      {children}
    </span>
  )
}

function TripRow({ l, canSeeFinancials }: { l: ReferrerTripLine; canSeeFinancials: boolean }) {
  // Without Financials every percentage waits on it: said once for the page, not on each line.
  const said = !canSeeFinancials && !l.final && l.up_to_cents != null && l.month !== 'unknown'
  return (
    <li className="px-4 py-2.5" data-testid="referrer-trip" data-final={l.final ? 'yes' : 'no'}>
      <div className={COLUMNS}>
        <div className="min-w-0">
          <div className="break-words text-sm text-cream">
            {dayLabel(l.trip_date)} ·{' '}
            <Link to={`/trips/${l.trip_id}`} className="relative after:absolute after:-inset-x-2 after:-inset-y-3.5">
              <span className="font-medium text-gold hover:underline">{l.trip || 'Trip'}</span>
            </Link>{' '}
            · {l.client || 'No client name'}
          </div>
          <div className="break-words text-xs text-muted">
            {[[l.from, l.to].filter(Boolean).join(' to '), l.terms].filter(Boolean).join(' · ')}
          </div>
        </div>
        <div className="mt-1 grid grid-cols-3 gap-2 sm:contents">
          <Figure label="Price">{l.client_price_cents != null ? centsToUsd(l.client_price_cents) : 'Not set'}</Figure>
          <Figure label="Take-home">
            {l.take_home_cents != null ? centsToUsd(l.take_home_cents) : 'Not final'}
          </Figure>
          <Figure label="Their cut" strong={l.final}>
            {l.final
              ? centsToUsd(l.earned_cents)
              : l.up_to_cents != null
                ? `Up to ${centsToUsd(l.up_to_cents)}`
                : 'Not final'}
          </Figure>
        </div>
      </div>
      {l.note && !said ? (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-attn" data-testid="referrer-trip-note">
          <span className="min-w-0 break-words">{l.note}</span>
          {!l.final && l.terms && l.month !== 'unknown' && canSeeFinancials ? (
            <span className="-my-2.5">
              <TextLink
                to={l.ledger_trip_id ? `/financials?trip=${encodeURIComponent(l.ledger_trip_id)}` : '/financials'}
                testId="referrer-trip-fix"
              >
                Open in Financials
              </TextLink>
            </span>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

function MonthRow({
  m,
  loading,
  onPaid,
}: {
  m: ReferrerMonthSummary
  loading: boolean
  onPaid: (paid: boolean) => void
}) {
  const more = m.paid && m.owed_cents > 0
  return (
    <li
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5"
      data-testid="referrer-month"
      data-month={m.month}
    >
      <div className="min-w-0">
        <div className="text-sm text-cream">
          {m.label} ·{' '}
          <span className="font-semibold tabular-nums" data-testid="referrer-month-total">
            {centsToUsd(m.month_cents)}
          </span>
        </div>
        <div className="text-xs text-muted">
          {trips(m.lines.length)}
          {m.not_final ? <span className="text-attn"> · {m.not_final} not final</span> : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {m.paid ? (
          <span className="text-sm text-onplan" data-testid="referrer-paid">
            Paid {centsToUsd(m.paid_cents)}
            {m.paid_at ? ` on ${dayLabel(localDay(m.paid_at, TIME_ZONE))}` : ''}
            {more ? <span className="block text-xs text-attn">{centsToUsd(m.owed_cents)} added since</span> : null}
          </span>
        ) : null}
        {!m.paid || more ? (
          <button
            type="button"
            className={BUTTON}
            data-testid="referrer-mark-paid"
            disabled={loading}
            onClick={() => onPaid(true)}
          >
            Mark paid
          </button>
        ) : null}
        {m.paid ? (
          <button type="button" className={BUTTON} data-testid="referrer-undo-paid" onClick={() => onPaid(false)}>
            Undo
          </button>
        ) : null}
      </div>
    </li>
  )
}
