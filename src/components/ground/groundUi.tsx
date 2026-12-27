/**
 * Small shared pieces for the ground screens: icons, money and time text, and
 * the three-way Yes / No / Unknown toggle. Staff side only.
 */

import type { ReactNode } from 'react'
import { groundTelHref } from '@/domain/groundVendors'
import type { YesNoUnknown } from '@/domain/groundCarriers'

export const telHref = groundTelHref

export function mailHref(email: string): string {
  const e = String(email ?? '').trim()
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? `mailto:${e}` : ''
}

export function formatMoney(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return ''
  const whole = Math.abs(n - Math.round(n)) < 0.005
  return `$${n.toLocaleString('en-US', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  })}`
}

/** "just now", "12 min ago", "3 h ago", "4 d ago" — from an ISO UTC time. */
export function formatAgo(iso: string, nowMs: number = Date.now()): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const min = Math.max(0, Math.round((nowMs - t) / 60000))
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  if (h < 48) return `${h} h ago`
  return `${Math.round(h / 24)} d ago`
}

/** "27 Dec 2026" (UTC). */
export function formatDay(iso: string): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  return new Date(t).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

export function milesText(miles: number): string {
  return miles < 10 ? miles.toFixed(1).replace(/\.0$/, '') : String(Math.round(miles))
}

type IconProps = { size?: number }

function Svg(props: IconProps & { children: ReactNode }) {
  const s = props.size ?? 18
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {props.children}
    </svg>
  )
}

export function PhoneIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z" />
    </Svg>
  )
}

export function VanIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M2 7h11v9H2z" />
      <path d="M13 10h4.5l3.5 3.5V16h-8z" />
      <circle cx="6.5" cy="17.5" r="1.8" />
      <circle cx="17" cy="17.5" r="1.8" />
    </Svg>
  )
}

export function ForkliftIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M3 16V9h5l3 4v3" />
      <path d="M11 16H3" />
      <circle cx="5.5" cy="18" r="1.8" />
      <circle cx="11" cy="18" r="1.8" />
      <path d="M15 4v14h6" />
      <path d="M15 11h4" />
    </Svg>
  )
}

export function AlertIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M12 3 2.5 19.5h19z" />
      <path d="M12 10v4.5" />
      <path d="M12 17.2v.3" />
    </Svg>
  )
}

export function CheckIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="m4.5 12.5 5 5 10-11" />
    </Svg>
  )
}

export function LockIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
    </Svg>
  )
}

export function ChevronIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="m9 5 7 7-7 7" />
    </Svg>
  )
}

export function MailIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3.5 7 8.5 6.5L20.5 7" />
    </Svg>
  )
}

export function ClockIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5.5l3.5 2" />
    </Svg>
  )
}

export function YesNoUnknownToggle(props: {
  value: YesNoUnknown
  onChange: (v: YesNoUnknown) => void
  label: string
}) {
  const opts: YesNoUnknown[] = ['Yes', 'No', 'Unknown']
  return (
    <div className="gnd-ynu" role="group" aria-label={props.label}>
      {opts.map((o) => (
        <button
          key={o}
          type="button"
          className={props.value === o ? 'is-on' : ''}
          aria-pressed={props.value === o}
          onClick={() => props.onChange(o)}
        >
          {o}
        </button>
      ))}
    </div>
  )
}
