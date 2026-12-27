/**
 * Client-facing multi-option logistics / charter quote email.
 * Pure TS — no operator names, tails, costs, or margins.
 * Keep the card about price + times; supporting copy stays fine print.
 *
 * Uses the shared email shell (`emailShell.ts`) — same dark glass look as the
 * client portal and the ETA sheet. Everything stacks, so it reads on a phone.
 */

import { emailPictureFor } from '@/domain/aircraftProfiles'
import { BRAND_EMAIL, BRAND_PHONE } from '@/domain/brand'
import type {
  CharterQuoteMissionChip,
  LogisticsQuoteOptionView,
} from '@/domain/clientLogisticsQuote'
import {
  CLIENT_QUOTE_ALL_IN_NOTE,
  CLIENT_QUOTE_TAXES_NOTE,
  PORTAL_ACCEPT_CTA,
} from '@/domain/clientLogisticsQuote'
import {
  EMAIL_TOKENS as T,
  emailAircraftPicture,
  emailButton,
  emailCard,
  emailChip,
  emailDocument,
  emailEyebrow,
  emailFooterRow,
  emailHeaderRow,
  emailLineItem,
  emailRow,
  escapeAttr,
  escapeHtml,
  formatEmailUsd,
} from '@/domain/emailShell'

export type LogisticsQuoteEmailInput = {
  /** Page title e.g. Charter Quote */
  title: string
  /** Lane headline e.g. Akron CAK → White Plains HPN */
  originLabel: string
  destLabel: string
  options: LogisticsQuoteOptionView[]
  acceptUrl?: string | null
  logoUrl?: string | null
  disclosureText?: string | null
  /** Optional trip / request ref for subject + badge */
  refLabel?: string | null
  /** Mission chips under the lane (cargo / dims / ready). */
  missionChips?: CharterQuoteMissionChip[]
  /** Intro under chips. */
  intro?: string | null
  /** Ready-now assumption fine print. */
  validityNote?: string | null
  /** Optional dispatcher line for footer. */
  dispatcherLine?: string | null
  /** Optional post-book tracking hint URL/path. */
  trackingHintUrl?: string | null
  /**
   * Where aircraft pictures load from: any https address on the public app.
   * Left out, the accept link's site is used. Pass null for no pictures.
   */
  pictureSiteUrl?: string | null
}

const DEFAULT_DISCLOSURE =
  'Operated by a vetted Part 135 carrier. OnFly Air acts as broker and is not the air carrier.'
const DEFAULT_VALIDITY =
  'ETAs assume ready-now. Quote valid 4 hours unless withdrawn.'

export function logisticsQuoteEmailSubject(
  input: LogisticsQuoteEmailInput,
): string {
  const lane = `${input.originLabel} → ${input.destLabel}`
  const ref = input.refLabel?.trim() ? ` · ${input.refLabel.trim()}` : ''
  return `OnFly Air — ${input.title} (${lane})${ref}`
}

export function renderLogisticsQuoteEmailText(
  input: LogisticsQuoteEmailInput,
): string {
  const lines = [
    `OnFly Air — ${input.title}`,
    `${input.originLabel} → ${input.destLabel}`,
    input.refLabel?.trim() ? `Quote · ${input.refLabel.trim()}` : '',
    '',
  ]
  if (input.missionChips?.length) {
    lines.push(input.missionChips.map((c) => c.label).join(' · '), '')
  }
  if (input.intro?.trim()) {
    lines.push(input.intro.trim(), '')
  }
  for (const opt of input.options) {
    lines.push(
      `${opt.option_number_label} · ${opt.aircraft_type}`,
      ...opt.milestones.map((m) => `${m.label}: ${m.clock}`),
      `${opt.flight_time_label} · ${opt.door_to_door_label}`,
      `Price: $${opt.price.toLocaleString('en-US')} (${opt.all_in_note || CLIENT_QUOTE_ALL_IN_NOTE})`,
      '',
    )
  }
  if (input.acceptUrl) {
    lines.push(`${PORTAL_ACCEPT_CTA}: ${input.acceptUrl}`, '')
  }
  lines.push(
    'All-in includes repositioning, crew, fuel, FET & segment fees where applicable. On accept: confirmation, ETA sheet, live tracking.',
    input.validityNote?.trim() || DEFAULT_VALIDITY,
    '',
    `Questions? 24-hr ops · ${BRAND_PHONE}`,
    input.dispatcherLine?.trim() || `OnFly Air dispatch · ${BRAND_EMAIL}`,
  )
  if (input.trackingHintUrl?.trim()) {
    lines.push('', `Once booked: ${input.trackingHintUrl}`)
  }
  lines.push('', input.disclosureText?.trim() || DEFAULT_DISCLOSURE)
  return lines.filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n')
}

/** Branded HTML — shared dark shell, one card per option, no carrier name. */
export function renderLogisticsQuoteEmailHtml(
  input: LogisticsQuoteEmailInput,
): string {
  const ref = input.refLabel?.trim()
  const lane = `${input.originLabel} → ${input.destLabel}`
  const intro = input.intro?.trim() || defaultIntro(input.options.length)
  const validity = input.validityNote?.trim() || DEFAULT_VALIDITY
  const chips = (input.missionChips ?? [])
    .map((c) => emailChip(c.label))
    .join('')
  const acceptUrl = input.acceptUrl?.trim() || null
  const pictureSite = input.pictureSiteUrl === undefined ? acceptUrl : input.pictureSiteUrl

  const hero = `${emailEyebrow(ref ? `${input.title} · ${ref}` : input.title)}
              <div class="of-po" style="margin-top:8px;font-size:28px;font-weight:600;color:${T.text};line-height:1.15;letter-spacing:-0.03em">${escapeHtml(lane)}</div>
              ${chips ? `<div style="margin-top:12px">${chips}</div>` : ''}
              <div style="margin-top:${chips ? 4 : 10}px;font-size:13px;color:${T.sub};line-height:1.45">${escapeHtml(intro)}</div>`

  const optionRows = input.options.length
    ? input.options
        .map((opt) =>
          emailRow(emailCard(renderOptionCard(opt, acceptUrl, pictureSite)), '0 20px 12px'),
        )
        .join('\n')
    : emailRow(
        emailCard(
          `<div style="font-size:13px;color:${T.muted};line-height:1.45">Options will follow shortly.</div>`,
        ),
        '0 20px 12px',
      )

  const track = input.trackingHintUrl?.trim()
    ? `<p style="margin:10px 2px 0;font-size:12px;color:${T.muted};line-height:1.5">
                Once booked:
                <a href="${escapeAttr(input.trackingHintUrl.trim())}" style="color:${T.goldLt};font-weight:600;text-decoration:none">${escapeHtml(input.trackingHintUrl.trim())}</a>
              </p>`
    : ''

  const finePrint = `<p style="margin:0 2px;font-size:12px;color:${T.muted};line-height:1.5">
                All-in includes repositioning, crew, fuel, FET &amp; segment fees where applicable. On accept: confirmation, ETA sheet, live tracking. ${escapeHtml(validity)}
              </p>
              ${track}`

  const rows = [
    emailHeaderRow({ logoUrl: input.logoUrl }),
    emailRow(hero, '18px 20px 14px'),
    optionRows,
    emailRow(finePrint, '2px 20px 18px'),
    emailFooterRow({
      signoff: input.dispatcherLine,
      disclosure: input.disclosureText?.trim() || DEFAULT_DISCLOSURE,
    }),
  ].join('\n')

  return emailDocument({ title: logisticsQuoteEmailSubject(input), rows })
}

function defaultIntro(optionCount: number): string {
  if (optionCount <= 1) {
    return 'All-in price · taxes & fees included. Click here to accept quote in portal.'
  }
  return `${optionCount} options · all-in prices. Click here to accept quote in portal.`
}

/** Email / desk-preview CTA — real Accept buttons live on /accept only. */
export { PORTAL_ACCEPT_CTA } from '@/domain/clientLogisticsQuote'

/** Option number + aircraft, price, a picture of the type, the stage times, then the one button. */
function renderOptionCard(
  opt: LogisticsQuoteOptionView,
  acceptUrl: string | null,
  pictureSite: string | null,
): string {
  // A typical aircraft of the quoted type — never the operator's own aircraft.
  const pic = emailPictureFor(opt.aircraft_type, pictureSite)
  const picture = pic ? emailAircraftPicture(pic) : ''

  const stages = opt.milestones.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:14px;border-top:1px solid ${T.line}">
      ${opt.milestones
        .map((m, i) =>
          emailLineItem({
            label: m.label,
            value: m.clock,
            highlight: m.key === 'delivered',
            first: i === 0,
          }),
        )
        .join('')}
    </table>`
    : ''

  const cta = acceptUrl
    ? `<div style="margin-top:14px">${emailButton(acceptUrl, PORTAL_ACCEPT_CTA)}</div>`
    : ''

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
      <tr>
        <td style="vertical-align:top;padding-right:10px">
          ${emailEyebrow(opt.option_number_label)}
          <div style="margin-top:6px;font-size:17px;font-weight:600;color:${T.text};line-height:1.3">${escapeHtml(opt.aircraft_type)}</div>
        </td>
        <td style="vertical-align:top;text-align:right;white-space:nowrap">
          <div class="of-price" style="font-family:${T.mono};font-size:28px;font-weight:600;letter-spacing:-0.02em;line-height:1.1;color:${T.text}">${formatEmailUsd(opt.price)}</div>
          <div style="margin-top:5px;font-size:11px;color:${T.muted};line-height:1.3">${escapeHtml(opt.all_in_note || CLIENT_QUOTE_TAXES_NOTE)}</div>
        </td>
      </tr>
    </table>
    ${picture}
    ${stages}
    <div style="margin-top:${opt.milestones.length ? 2 : 12}px;padding-top:10px;border-top:1px solid ${T.line};font-size:12px;color:${T.muted};line-height:1.45">${escapeHtml(opt.flight_time_label)} &middot; ${escapeHtml(opt.door_to_door_label)}</div>
    ${cta}`
}
