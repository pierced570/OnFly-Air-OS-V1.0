/** Small shared pieces for the Referrals screens. */

import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { centsToUsd } from '@/domain/referrals'

export const INPUT =
  'min-h-11 w-full min-w-0 rounded-md border border-border bg-ink px-3 py-2 text-sm text-cream outline-none focus:border-gold'
export const BUTTON =
  'inline-flex min-h-11 items-center justify-center rounded-md border border-border px-3 py-2 text-sm text-muted hover:text-cream disabled:opacity-50'
export const GOLD_BUTTON =
  'inline-flex min-h-11 items-center justify-center rounded-md bg-gold px-4 py-2 text-sm font-medium text-ink hover:bg-gold/90 disabled:opacity-50'
/** For buttons that read as a link. */
export const TEXT_BUTTON = 'inline-flex min-h-11 items-center font-medium text-gold underline underline-offset-2'
export const SUMMARY = 'min-h-11 cursor-pointer py-3 text-muted hover:text-cream'
export const CARD = 'rounded-lg border border-border bg-surface'

/**
 * An amount, or "…" while it loads. Someone without Financials cannot see what
 * makes a percentage final, so they get the most it can come to.
 */
export function amountWords(
  cents: number,
  mostCents: number,
  how: { loading: boolean; canSeeFinancials: boolean },
): string {
  if (how.loading) return '…'
  return !how.canSeeFinancials && mostCents > cents ? `Up to ${centsToUsd(mostCents)}` : centsToUsd(cents)
}

/** "2026-03-09" → "Mar 9" or "Mar 9, 2026". Calendar days; no time zone. */
export function dayLabel(day: string, withYear = false): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(day)) return 'No date'
  return new Date(`${day.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(withYear ? { year: 'numeric' } : {}),
    timeZone: 'UTC',
  })
}

/** A gold text link with room to tap. The app's own link rule sets the colour on the anchor, so it goes on the span. */
export function TextLink({ to, testId, children }: { to: string; testId?: string; children: ReactNode }) {
  return (
    <Link to={to} className="inline-flex min-h-11 items-center" data-testid={testId}>
      <span className="font-medium text-gold underline underline-offset-2">{children}</span>
    </Link>
  )
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block min-w-0 text-xs text-muted">
      {label}
      <span className="mt-1 block">{children}</span>
    </label>
  )
}

export function Section({ title, side, children }: { title: string; side?: ReactNode; children: ReactNode }) {
  return (
    <section className={CARD} aria-label={title}>
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 ${side ? 'py-1.5' : 'py-2.5'}`}
      >
        <h2 className="text-sm font-semibold text-cream">{title}</h2>
        {side}
      </div>
      {children}
    </section>
  )
}
