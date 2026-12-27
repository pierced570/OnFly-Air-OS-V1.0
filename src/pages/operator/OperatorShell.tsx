/**
 * Shared frame for the operator app — the trip offer link, the job steps and
 * the operator home all sit in it, so they read as one app on a phone:
 * OnFly mark in the header, call-dispatch button on every screen, safe-area
 * padding, and a single narrow column that never scrolls sideways.
 */
import type { ReactNode } from 'react'
import { BrandLockup } from '@/components/BrandLockup'
import { BRAND_PHONE, BRAND_PHONE_E164 } from '@/domain/brand'
import '@/styles/operator-app.css'

function PhoneIcon(props: { size?: number }) {
  const s = props.size ?? 20
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z" />
    </svg>
  )
}

export function OperatorShell(props: {
  kicker: string
  title?: string
  sub?: string
  children: ReactNode
  /** Hide the bottom call bar when a page has its own sticky action. */
  callBar?: boolean
  testId?: string
}) {
  return (
    <div className="ofa-glass op" data-theme="dispatcher" data-testid={props.testId}>
      <div className="op-col">
        <header className="op-head">
          <BrandLockup variant="mark" className="!h-10 !w-10" />
          <div className="op-head-txt">
            <div className="g-kicker">{props.kicker}</div>
            {props.title ? <div className="g-title">{props.title}</div> : null}
            {props.sub ? <div className="op-head-sub">{props.sub}</div> : null}
          </div>
          <a
            className="op-call-sm"
            href={`tel:${BRAND_PHONE_E164}`}
            aria-label={`Call OnFly dispatch ${BRAND_PHONE}`}
            data-testid="op-call-header"
          >
            <PhoneIcon />
          </a>
        </header>
        {props.children}
      </div>
      {props.callBar === false ? null : (
        <div className="op-callbar">
          <a href={`tel:${BRAND_PHONE_E164}`} data-testid="op-call-dispatch">
            <PhoneIcon size={18} />
            Call OnFly dispatch
          </a>
        </div>
      )}
    </div>
  )
}

export function OpError(props: { id?: string; text?: string | null }) {
  if (!props.text) return null
  return (
    <p id={props.id} role="alert" className="op-err">
      {props.text}
    </p>
  )
}
