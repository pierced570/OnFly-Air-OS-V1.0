/**
 * Referrals: who sends us work and what we owe them. The list is one month at
 * a time; click a name for everything about that person.
 *
 * The money is worked out from the trips. A percentage is of the take-home,
 * read off the Financials sheet; staff without that section see the most a
 * percentage can come to instead, and no banking info or W-9.
 */

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { localDay } from '@/domain/allTimeInfo'
import { referralMoneyByTrip, type ReferralMoney } from '@/domain/referralMoney'
import {
  buildReferrerStatements,
  referralMonthCsv,
  referralMonthView,
  type ReferrerMonth,
  type ReferrerMonthSummary,
  type ReferrerStatement,
} from '@/domain/referrals'
import { hasSection } from '@/domain/staffAccess'
import { getAllTimeStatus, listAllTimeRows, refreshAllTime, subscribeAllTime } from '@/lib/allTimeInfoStore'
import { markReferralMonthPaidOut } from '@/lib/financialsStore'
import { refreshLedger } from '@/lib/ledgerStore'
import {
  addReferral,
  listReferralPaid,
  listReferrals,
  setReferralMonthPaid,
  subscribeReferrals,
} from '@/lib/referralStore'
import { getSession, subscribeStaff } from '@/lib/staffStore'
import { useLedger, useSheetRows } from '@/pages/ledger/ledgerUi'
import { ReferrerForm, type ReferrerFormValue } from '@/pages/referrals/ReferrerForm'
import { ReferrerPage } from '@/pages/referrals/ReferrerPage'
import { BUTTON, CARD, GOLD_BUTTON, INPUT, SUMMARY, TEXT_BUTTON, TextLink, amountWords } from '@/pages/referrals/referralUi'

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + by, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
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

type Money = {
  byTrip: ReadonlyMap<string, ReferralMoney>
  /**
   * Where the take-home stands.
   *   weights = the trips are in, the aircraft weights behind the tax are not.
   *   closed  = this person does not have the Financials section.
   */
  state: 'ready' | 'loading' | 'weights' | 'signed_out' | 'error' | 'closed'
}

const NO_MONEY: ReadonlyMap<string, ReferralMoney> = new Map()

export default function ReferralsPage() {
  const session = useSyncExternalStore(subscribeStaff, getSession, getSession)
  return hasSection(session, 'financials') ? (
    <WithFinancials key={session?.id} />
  ) : (
    <Referrals key={session?.id} money={{ byTrip: NO_MONEY, state: 'closed' }} />
  )
}

/** Only mounted for staff with Financials, so nobody else's session asks for the ledger. */
function WithFinancials() {
  const ledger = useLedger()
  const { rows, weightsReady } = useSheetRows(ledger)
  const { mode } = ledger
  // Signed out or failed, the sheet holds sample trips: not something to pay from.
  const usable = mode === 'live' || mode === 'demo'
  const byTrip = useMemo(() => (usable ? referralMoneyByTrip(rows) : NO_MONEY), [rows, usable])
  return (
    <Referrals
      money={{
        byTrip,
        state: mode === 'live' || mode === 'demo' ? (weightsReady ? 'ready' : 'weights') : mode,
      }}
    />
  )
}

function MoneyNotice({ state }: { state: Money['state'] }) {
  const loc = useLocation()
  let body: ReactNode = null
  if (state === 'loading') body = 'Loading the trip money…'
  if (state === 'weights') body = 'Loading aircraft weights for the tax…'
  if (state === 'closed') body = 'A percentage shows the most it can come to. The final amount is in Financials.'
  if (state === 'signed_out') {
    body = (
      <>
        Percentages are not final until you sign in.{' '}
        <TextLink to={`/staff/sign-in?next=${encodeURIComponent(`${loc.pathname}${loc.search}`)}`}>
          Sign in with a code
        </TextLink>
      </>
    )
  }
  if (state === 'error') {
    body = (
      <>
        Financials could not be loaded, so percentages are not final.{' '}
        <button type="button" className={TEXT_BUTTON} onClick={() => void refreshLedger()}>
          Try again
        </button>
      </>
    )
  }
  return body ? (
    <p className="text-sm text-muted" role="status" data-testid="referral-money-notice">
      {body}
    </p>
  ) : null
}

function Referrals({ money }: { money: Money }) {
  const people = useSyncExternalStore(subscribeReferrals, listReferrals, listReferrals)
  const paid = useSyncExternalStore(subscribeReferrals, listReferralPaid, listReferralPaid)
  const rows = useSyncExternalStore(subscribeAllTime, listAllTimeRows, listAllTimeRows)
  const [params] = useSearchParams()
  const nav = useNavigate()

  const thisMonth = useMemo(() => localDay(new Date().toISOString(), TIME_ZONE).slice(0, 7), [])
  const [month, setMonth] = useState(thisMonth)

  useEffect(() => {
    void refreshAllTime()
  }, [])

  const statements = useMemo(
    () => buildReferrerStatements({ people, rows, money: money.byTrip, paid }),
    [people, rows, money.byTrip, paid],
  )

  const log = getAllTimeStatus()
  const loading = money.state === 'loading' || (log.loading && !log.loaded_at)

  const openKey = params.get('person')
  const open = openKey ? statements.find((s) => s.referrer_key === openKey) : undefined
  const goTo = useCallback(
    (key: string, replace = false) => nav(`/referrals?person=${encodeURIComponent(key)}`, { replace }),
    [nav],
  )

  function markPaid(s: ReferrerStatement, m: ReferrerMonthSummary, isPaid: boolean) {
    setReferralMonthPaid({
      referrer_id: s.referrer_id,
      referrer_name: s.name,
      month: m.month,
      amount_cents: m.month_cents,
      paid: isPaid,
      paid_by: getSession()?.name ?? 'Dispatch',
    })
    // Keeps the "paid out" tick on the money sheet in step. A record only.
    markReferralMonthPaidOut({ referralName: s.name, monthKey: m.month, paid: isPaid })
  }

  const notices = (
    <>
      <MoneyNotice state={money.state} />
      {log.failed ? (
        <p className="text-sm text-attn" role="status">
          Not every trip could be read. These amounts may be missing some.
        </p>
      ) : null}
    </>
  )

  return (
    <div className="flex min-h-full min-w-0 flex-col bg-ink text-sm text-cream">
      <div className="mx-auto w-full min-w-0 max-w-4xl flex-1 space-y-4 px-4 py-4 sm:px-6">
        {openKey ? (
          open ? (
            <>
              <ReferrerPage
                key={open.referrer_key}
                statement={open}
                person={people.find((p) => p.id === open.referrer_id)}
                others={people.filter((p) => p.id !== open.referrer_id)}
                loading={loading}
                canSeeFinancials={money.state !== 'closed'}
                onAdd={(value) => goTo(addReferral(value).id, true)}
                onPaid={markPaid}
              />
              {notices}
            </>
          ) : (
            <p className="text-sm text-muted">
              That person is not in the list.{' '}
              <TextLink to="/referrals">All referrals</TextLink>
            </p>
          )
        ) : (
          <ReferralList
            statements={statements}
            month={month}
            thisMonth={thisMonth}
            how={{ loading, canSeeFinancials: money.state !== 'closed' }}
            notices={notices}
            onMonth={setMonth}
            onAdd={(value) => goTo(addReferral(value).id)}
          />
        )}
      </div>
    </div>
  )
}

function ReferralList({
  statements,
  month,
  thisMonth,
  how,
  notices,
  onMonth,
  onAdd,
}: {
  statements: ReferrerStatement[]
  month: string
  thisMonth: string
  how: AmountHow
  notices: ReactNode
  onMonth: (month: string) => void
  onAdd: (value: ReferrerFormValue) => void
}) {
  const people = useSyncExternalStore(subscribeReferrals, listReferrals, listReferrals)
  const [adding, setAdding] = useState(false)
  const view = useMemo(() => referralMonthView(statements, month), [statements, month])

  // Switched off with nothing this year and nothing owed: folded away at the foot.
  const resting = view.referrers.filter(
    (r) => r.in_list && !r.active && !r.lines.length && !r.year_to_date_cents && !r.owed_all_cents,
  )
  const shown = view.referrers.filter((r) => !resting.includes(r))

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-cream">Referrals</h1>
          <p className="mt-0.5 text-sm text-muted">Who sends us work, and what we owe them.</p>
        </div>
        {adding ? null : (
          <button type="button" className={GOLD_BUTTON} data-testid="referrer-add" onClick={() => setAdding(true)}>
            Add a person
          </button>
        )}
      </div>

      {adding ? (
        <div className={`${CARD} px-4 py-3`}>
          <ReferrerForm
            title="Add a person"
            others={people}
            saveLabel="Add"
            onCancel={() => setAdding(false)}
            onSave={onAdd}
          />
        </div>
      ) : null}

      <div className="flex flex-wrap items-end justify-between gap-3">
        {/* One line on a phone: Earlier, the month, Later. */}
        <div className="flex w-full min-w-0 items-end gap-2 sm:w-auto">
          <button
            type="button"
            className={BUTTON}
            aria-label="Earlier month"
            onClick={() => onMonth(shiftMonth(month, -1))}
          >
            Earlier
          </button>
          <label className="block min-w-0 flex-1 text-xs text-muted sm:flex-none">
            Month
            <input
              type="month"
              value={month}
              onChange={(e) => {
                if (/^\d{4}-\d{2}$/.test(e.target.value)) onMonth(e.target.value)
              }}
              className={`mt-1 block ${INPUT} sm:w-44`}
              data-testid="referral-month"
            />
          </label>
          <button type="button" className={BUTTON} aria-label="Later month" onClick={() => onMonth(shiftMonth(month, 1))}>
            Later
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          {month !== thisMonth ? (
            <button type="button" className={BUTTON} onClick={() => onMonth(thisMonth)}>
              This month
            </button>
          ) : null}
          <button
            type="button"
            className={BUTTON}
            data-testid="referral-download"
            disabled={how.loading}
            onClick={() => downloadCsv(referralMonthCsv(view), `onfly-referrals_${month}.csv`)}
          >
            Download CSV
          </button>
        </div>
      </div>

      {notices}

      {shown.length === 0 ? (
        <p className={`${CARD} px-4 py-6 text-center text-sm text-muted`}>
          Nobody here yet. Add a person, then pick them at the bottom of New job when you book.
        </p>
      ) : (
        <div className={CARD}>
          <div className={`hidden border-b border-border px-4 py-2 text-xs text-muted ${ROW}`} aria-hidden="true">
            <span>Name</span>
            <span className="text-right">{view.label}</span>
            <span className="text-right">Owed now</span>
          </div>
          <ul className="divide-y divide-border/60">
            {shown.map((r) => (
              <PersonRow key={r.referrer_key} r={r} how={how} />
            ))}
          </ul>
          <p className="border-t border-border px-4 py-2.5 text-sm text-muted" data-testid="referral-totals">
            {view.label}:{' '}
            <span className="font-semibold tabular-nums text-gold">
              {amountWords(view.month_cents, view.most_cents, how)}
            </span>
            {' · '}Year to date:{' '}
            <span className="tabular-nums text-cream">
              {amountWords(view.year_to_date_cents, view.most_year_to_date_cents, how)}
            </span>
          </p>
        </div>
      )}

      {resting.length ? (
        <details className={CARD}>
          <summary className={`px-4 ${SUMMARY}`}>
            Switched off ({resting.length})
          </summary>
          <ul className="divide-y divide-border/60 border-t border-border">
            {resting.map((r) => (
              <PersonRow key={r.referrer_key} r={r} how={how} />
            ))}
          </ul>
        </details>
      ) : null}
    </>
  )
}

const ROW = 'sm:grid sm:grid-cols-[minmax(0,1fr)_12rem_8rem] sm:items-center sm:gap-x-4'

/** "2 trips · 1 not final · Paid" */
function monthWords(r: ReferrerMonth, how: AmountHow): string {
  if (!r.lines.length) return r.paid ? 'Paid' : 'No trips'
  return [
    `${r.lines.length} ${r.lines.length === 1 ? 'trip' : 'trips'}`,
    r.not_final && !r.settled && how.canSeeFinancials ? `${r.not_final} not final` : '',
    r.settled || (r.paid && !r.owed_cents) ? 'Paid' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

type AmountHow = { loading: boolean; canSeeFinancials: boolean }

function PersonRow({ r, how }: { r: ReferrerMonth; how: AmountHow }) {
  const month = amountWords(r.month_cents, r.most_cents, how)
  return (
    <li data-testid="referrer-row" data-referrer={r.name}>
      <Link
        to={`/referrals?person=${encodeURIComponent(r.referrer_key)}`}
        className={`flex min-h-14 items-center justify-between gap-x-4 px-4 py-2.5 hover:bg-surface-2 ${ROW}`}
      >
        <span className="min-w-0">
          <span className="block break-words text-sm font-medium text-gold underline-offset-2 hover:underline">
            {r.name}
          </span>
          <span className={`block text-xs ${r.in_list ? 'text-muted' : 'text-attn'}`}>
            {r.terms}
            {r.in_list && !r.active ? ' · Switched off' : ''}
          </span>
          <span className="block text-xs text-muted sm:hidden">
            {r.label}: {month} · {monthWords(r, how)}
          </span>
        </span>
        <span className="hidden text-right sm:block">
          <span className="block text-sm tabular-nums text-cream" data-testid="referrer-row-month">
            {month}
          </span>
          <span className="block text-xs text-muted">{monthWords(r, how)}</span>
        </span>
        <span className="shrink-0 text-right">
          <span className="block text-xs text-muted sm:hidden">Owed now</span>
          <span
            className={`text-sm font-semibold tabular-nums ${(how.canSeeFinancials ? r.owed_all_cents : r.most_owed_all_cents) ? 'text-gold' : 'text-muted'}`}
            data-testid="referrer-row-owed"
          >
            {amountWords(r.owed_all_cents, r.most_owed_all_cents, how)}
          </span>
        </span>
      </Link>
    </li>
  )
}
