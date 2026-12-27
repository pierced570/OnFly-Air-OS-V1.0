/**
 * Page the desk when work lands from a client door (portal request, email/SMS
 * intake). Soft-quote / cost-inquiry path is email-only to info@onflyair.com
 * (no SMS / no desk ring). Desk + hard-quote paths SMS and/or RingOut the 858
 * desk line via RingCentral. Uses Comms + Email adapters — mock-safe.
 */

import { newJobHref } from '@/domain/newJob'
import {
  createCommsAdapter,
  isLiveCommsConfigured,
  isRealCommsEnabled,
} from '@/adapters/comms'
import { createEmailAdapter } from '@/adapters/email'
import { BRAND_PHONE_E164 } from '@/domain/brand'
import { BRAND_EMAIL } from '@/domain/clientInviteEmail'
import type { TripRequestRecord } from '@/domain/tripRequest'
import { raiseException } from '@/lib/exceptionStore'
import { getOnShift } from '@/lib/shiftStore'

/** Demo fallback when nobody has started a shift yet. */
export const FALLBACK_DISPATCH_PHONE = '+10000000000'

/** Portal / hard-quote SMS destination — RingCentral desk, not on-shift cell. */
export const DESK_ALERT_PHONE_E164 = BRAND_PHONE_E164

export function resolveDispatchPhone(): string {
  const phone = getOnShift()?.phone?.trim()
  return phone || FALLBACK_DISPATCH_PHONE
}

/**
 * Desk inbox for portal / intake alerts.
 * Defaults to info@onflyair.com; override with VITE_DISPATCH_ALERT_EMAIL.
 */
export function dispatchAlertEmail(): string {
  const raw = import.meta.env.VITE_DISPATCH_ALERT_EMAIL
  if (typeof raw === 'string') {
    const to = raw.trim().toLowerCase()
    if (to.includes('@')) return to
  }
  return BRAND_EMAIL
}

function appBase(): string {
  const raw = import.meta.env.VITE_APP_URL
  if (typeof raw === 'string' && raw.trim()) {
    return raw.replace(/\/$/, '')
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin
  }
  return ''
}

export function portalRequestReviewPath(requestId: string): string {
  return newJobHref({ requestId })
}

export function formatPortalRequestSms(
  row: Pick<
    TripRequestRecord,
    'id' | 'ref' | 'lane' | 'summary' | 'email' | 'urgent_phone'
  >,
): string {
  const path = portalRequestReviewPath(row.id)
  const base = appBase()
  const link = base ? `${base}${path}` : path
  const who = row.email?.trim() || 'client'
  const phone = row.urgent_phone?.trim()
  const reach = phone ? ` · reach ${phone}` : ''
  return `OnFly: portal request R-${row.ref} · ${row.lane} · ${row.summary} · ${who}${reach} — review ${link}`
}

export function formatCostInquiryEmail(
  row: Pick<
    TripRequestRecord,
    'id' | 'ref' | 'lane' | 'summary' | 'email' | 'client_name' | 'urgent_phone'
  >,
): { subject: string; text: string } {
  const who = row.email?.trim() || row.client_name?.trim() || 'client'
  const phone = row.urgent_phone?.trim()
  const href = portalRequestReviewPath(row.id)
  const base = appBase()
  const link = base ? `${base}${href}` : href
  const text = [
    'A cost inquiry has been made.',
    '',
    `R-${row.ref} · ${row.lane}`,
    row.summary,
    who + (phone ? ` · ${phone}` : ''),
    '',
    `Review: ${link}`,
  ].join('\n')
  return {
    subject: `OnFly cost inquiry R-${row.ref} · ${row.lane}`,
    text,
  }
}

function formatLegBlock(
  label: string,
  legs: TripRequestRecord['legs'],
): string[] {
  if (!legs.length) return []
  const lines = [`${label}:`]
  legs.forEach((leg, i) => {
    lines.push(
      `  ${i + 1}. ${leg.origin_icao || '?'} → ${leg.dest_icao || '?'} · ${
        leg.payload
      }${leg.date ? ` · ${leg.date}` : ''}${
        leg.pickup_time ? ` ${leg.pickup_time}` : ''
      }`,
    )
    if (leg.pickup_address?.trim()) {
      lines.push(`     Pickup: ${leg.pickup_address.trim()}`)
    }
    if (leg.dropoff_address?.trim()) {
      lines.push(`     Dropoff: ${leg.dropoff_address.trim()}`)
    }
    if (leg.cargo_notes?.trim()) {
      lines.push(`     Cargo: ${leg.cargo_notes.trim()}`)
    }
    if (leg.cargo_weight_lbs !== '' && leg.cargo_weight_lbs != null) {
      lines.push(`     Weight: ${leg.cargo_weight_lbs} lb`)
    }
    const paxBits = (leg.pax ?? [])
      .filter((p) => p.name?.trim() || p.weight_lbs !== '')
      .map((p) => {
        const w = p.weight_lbs !== '' ? ` ${p.weight_lbs} lb` : ''
        const dob = p.dob?.trim() ? ` DOB ${p.dob}` : ''
        return `${p.name?.trim() || 'pax'}${w}${dob}`
      })
    if (paxBits.length) lines.push(`     Pax: ${paxBits.join('; ')}`)
  })
  return lines
}

/** Full portal submission copy for the desk inbox (with the RingOut). */
export function formatHardQuoteEmail(row: TripRequestRecord): {
  subject: string
  text: string
} {
  const who = row.email?.trim() || row.client_name?.trim() || 'client'
  const phone = row.urgent_phone?.trim()
  const href = portalRequestReviewPath(row.id)
  const base = appBase()
  const link = base ? `${base}${href}` : href

  const tripPax = (row.pax ?? [])
    .filter((p) => p.name?.trim() || p.weight_lbs !== '')
    .map((p) => {
      const w = p.weight_lbs !== '' ? ` ${p.weight_lbs} lb` : ''
      const dob = p.dob?.trim() ? ` DOB ${p.dob}` : ''
      return `${p.name?.trim() || 'pax'}${w}${dob}`
    })

  const flags = [
    row.timing === 'asap' ? 'ASAP' : 'Scheduled',
    row.direction === 'round_trip' ? 'Round trip' : 'One way',
    row.service_mode.toUpperCase(),
    row.cargo_only ? 'Cargo only' : null,
    row.hazmat ? 'HAZMAT' : null,
    row.forklift_required
      ? 'Forklift required'
      : row.forklift_recommended
        ? 'Forklift recommended'
        : null,
    row.pax_details_deferred ? 'Pax details deferred' : null,
  ].filter(Boolean)

  const text = [
    'Hard quote requested from the client portal — desk line is being rung.',
    '',
    `R-${row.ref} · ${row.lane}`,
    row.summary,
    '',
    'Contact',
    `  ${who}${phone ? ` · ${phone}` : ''}`,
    row.client_name?.trim() ? `  Client: ${row.client_name.trim()}` : null,
    '',
    'Trip',
    `  ${flags.join(' · ')}`,
    row.hours_on_ground !== '' && row.hours_on_ground != null
      ? `  Hours on ground: ${row.hours_on_ground}`
      : null,
    row.hard_deadline_at?.trim()
      ? `  Hard deadline: ${row.hard_deadline_at.trim()}`
      : null,
    row.po_number?.trim() ? `  PO: ${row.po_number.trim()}` : null,
    row.declared_value_usd !== '' && row.declared_value_usd != null
      ? `  Declared value: $${row.declared_value_usd}`
      : null,
    '',
    ...formatLegBlock('Outbound', row.legs),
    ...formatLegBlock('Return', row.return_legs),
    '',
    row.cargo_notes?.trim() ? `Cargo notes: ${row.cargo_notes.trim()}` : null,
    row.cargo_weight_lbs !== '' && row.cargo_weight_lbs != null
      ? `Cargo weight: ${row.cargo_weight_lbs} lb`
      : null,
    row.cargo_dims_status && row.cargo_dims_status !== 'known'
      ? `Dims status: ${row.cargo_dims_status}`
      : null,
    tripPax.length ? `Passengers: ${tripPax.join('; ')}` : null,
    row.notes?.trim() ? `Notes: ${row.notes.trim()}` : null,
    '',
    `Review in OnFly: ${link}`,
  ]
    .filter((line): line is string => line != null)
    .join('\n')

  return {
    subject: `OnFly hard quote R-${row.ref} · ${row.lane}`,
    text,
  }
}

export type DispatchNotifyResult = {
  phone: string
  sms_id: string | null
  email_id: string | null
  exception_id: string | null
  /** RingCentral RingOut id when the 858 desk line was rung. */
  ring_id: string | null
  /** true when RingOut used the live edge function (not MockComms). */
  ring_live: boolean
  /** Set when ringDesk was requested but failed or stayed on mock. */
  ring_error: string | null
}

/**
 * SMS a desk/on-shift phone, optionally email the desk inbox, optionally
 * RingOut the 858 desk line, and raise a Board exception card so the queue
 * lights up even if the phone is in a pocket.
 */
export async function notifyDispatch(opts: {
  title: string
  detail: string
  smsBody: string
  emailSubject?: string
  /** Reply-To on the desk alert email (usually the client). */
  emailReplyTo?: string
  href?: string | null
  trip_id?: string | null
  trip_ref?: number | null
  /** Skip Board card (e.g. when another surface already owns attention). */
  raiseBoard?: boolean
  /**
   * SMS destination. Portal / hard-quote pass DESK_ALERT_PHONE_E164 (858).
   * Defaults to on-shift phone (or demo fallback).
   */
  phone?: string
  /** Soft-quote cost inquiries: email only — no SMS page. */
  skipSms?: boolean
  /**
   * Ring the company desk line via RingCentral RingOut (858).
   * Soft quotes leave this off; desk + hard-quote paths turn it on.
   */
  ringDesk?: boolean
  /** Logged on the RingOut (not spoken). */
  ringReason?: string
}): Promise<DispatchNotifyResult> {
  const phone = opts.phone?.trim() || resolveDispatchPhone()
  const raiseBoard = opts.raiseBoard !== false
  let sms_id: string | null = null
  let email_id: string | null = null
  let exception_id: string | null = null
  let ring_id: string | null = null
  let ring_live = false
  let ring_error: string | null = null

  if (!opts.skipSms) {
    try {
      const sms = await createCommsAdapter().send({
        channel: 'sms',
        to: phone,
        body: opts.smsBody,
      })
      sms_id = sms.id
    } catch (err) {
      console.warn('[dispatchNotify] SMS failed', err)
    }
  }

  if (opts.ringDesk) {
    if (!isRealCommsEnabled()) {
      ring_error =
        'VITE_COMMS_ADAPTER is not real on this deploy — desk ring stayed on mock.'
    } else if (!isLiveCommsConfigured()) {
      ring_error =
        'VITE_COMMS_ADAPTER=real but Supabase URL/anon key missing — desk ring stayed on mock.'
    }
    try {
      const ring = await createCommsAdapter().ringDesk({
        reason:
          opts.ringReason?.trim() ||
          opts.title ||
          `desk ring R-${opts.trip_ref ?? '?'}`,
      })
      ring_id = ring.id
      const mockId = ring_id.startsWith('mock-ring-')
      ring_live = !mockId
      if (mockId && !ring_error) {
        ring_error =
          'Desk ring used mock adapter — check VITE_COMMS_ADAPTER=real + Supabase on this deploy.'
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[dispatchNotify] desk ring failed', err)
      ring_error = msg
    }
  }

  const to = dispatchAlertEmail()
  if (to) {
    try {
      const replyTo = opts.emailReplyTo?.trim()
      const mail = await createEmailAdapter().send({
        to,
        subject: opts.emailSubject ?? opts.title,
        text: opts.detail,
        html: `<pre style="font-family:ui-monospace,Menlo,monospace;font-size:13px;white-space:pre-wrap;line-height:1.45">${escapeHtml(
          opts.detail,
        )}</pre>${
          opts.href
            ? `<p><a href="${escapeHtml(appBase() + opts.href)}">Open in OnFly</a></p>`
            : ''
        }`,
        reply_to:
          replyTo && replyTo.includes('@') ? replyTo : undefined,
      })
      email_id = mail.id
    } catch (err) {
      console.error('[dispatchNotify] email failed', err)
    }
  }

  if (raiseBoard) {
    const card = raiseException({
      trip_id: opts.trip_id ?? null,
      trip_ref: opts.trip_ref ?? null,
      title: opts.title,
      detail: opts.detail,
      severity: 'attn',
      href: opts.href ?? null,
    })
    exception_id = card.id
  }

  return { phone, sms_id, email_id, exception_id, ring_id, ring_live, ring_error }
}

export async function notifyPortalRequest(
  row: TripRequestRecord,
): Promise<DispatchNotifyResult> {
  const href = portalRequestReviewPath(row.id)
  const who = row.email?.trim() || row.client_name?.trim() || 'client'
  const phone = row.urgent_phone?.trim()
  const detail = `R-${row.ref} · ${row.lane} · ${row.summary} · ${who}${
    phone ? ` · urgent ${phone}` : ''
  }`
  return notifyDispatch({
    title: 'Portal request',
    detail,
    smsBody: formatPortalRequestSms(row),
    emailSubject: `OnFly portal request R-${row.ref} · ${row.lane}`,
    href,
    trip_id: null,
    trip_ref: row.ref,
    phone: DESK_ALERT_PHONE_E164,
    ringDesk: true,
    ringReason: `portal request R-${row.ref} · ${row.lane}`,
  })
}

/**
 * Soft quote / “Have OnFly quote this NOW” — email info@ only, no SMS / no ring.
 */
export async function notifyCostInquiry(
  row: TripRequestRecord,
): Promise<DispatchNotifyResult> {
  const href = portalRequestReviewPath(row.id)
  const mail = formatCostInquiryEmail(row)
  return notifyDispatch({
    title: 'Cost inquiry',
    detail: mail.text,
    smsBody: '',
    emailSubject: mail.subject,
    href,
    trip_id: null,
    trip_ref: row.ref,
    phone: DESK_ALERT_PHONE_E164,
    skipSms: true,
  })
}

/**
 * Hard quote from the client portal — full submission email to info@ +
 * RingOut the 858 desk line (no SMS; soft quotes stay email-only).
 */
export async function notifyHardQuoteRequest(
  row: TripRequestRecord,
): Promise<DispatchNotifyResult> {
  const href = portalRequestReviewPath(row.id)
  const mail = formatHardQuoteEmail(row)
  return notifyDispatch({
    title: 'Hard quote requested',
    detail: mail.text,
    smsBody: '',
    emailSubject: mail.subject,
    emailReplyTo: row.email?.trim() || undefined,
    href,
    trip_id: null,
    trip_ref: row.ref,
    phone: DESK_ALERT_PHONE_E164,
    skipSms: true,
    ringDesk: true,
    ringReason: `hard quote R-${row.ref} · ${row.lane}`,
  })
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
