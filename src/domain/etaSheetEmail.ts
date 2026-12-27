/**
 * Branded client ETA sheet — same dark glass language as the client portal.
 * Pure TS. UTF-8 + HTML entities so preview/email never mojibake · / →.
 * Email is static: no progress dots (portal only). Stages show ETAs + disclosure.
 * Layout and glass styling come from the shared shell (`emailShell.ts`).
 */

import { emailPictureFor } from '@/domain/aircraftProfiles'
import { BRAND_EMAIL, BRAND_PHONE } from '@/domain/brand'
import {
  EMAIL_TOKENS as T,
  type EmailStop,
  emailAircraftPicture,
  emailButton,
  emailCard,
  emailDisplayUrl,
  emailDividerStyle,
  emailDocument,
  emailEyebrow,
  emailFooterRow,
  emailHeaderRow,
  emailLineItem,
  emailRow,
  emailStopCard,
  escapeHtml,
} from '@/domain/emailShell'

/** PICKUP / DROP-OFF block — shared with the invoice email. */
export type EtaSheetEmailStop = EmailStop

export type EtaSheetEmailMilestone = {
  label: string
  detail?: string | null
  projected: string | null
  /** When null, shows “live on portal”. */
  actual?: string | null
}

export type EtaSheetEmailTemplate = {
  logoUrl?: string | null
  poNumber: string
  /** Full route e.g. CAK → HPN · HPN → CAK */
  laneShort: string
  preparedLabel: string
  /** Door to door / Airport to airport — portal wording */
  patternLabel: string
  aircraftType: string
  aircraftBlurb?: string | null
  tail: string
  pickup: EtaSheetEmailStop
  dropoff: EtaSheetEmailStop
  milestones: EtaSheetEmailMilestone[]
  portalUrl: string
  timezoneNote?: string | null
  phone?: string | null
  supportEmail?: string | null
  /** Shown under trip stages — ETAs may move. */
  etaDisclosure?: string | null
  /**
   * Where the aircraft picture loads from: any https address on the public app.
   * Left out, the tracking link's site is used. Pass null for no picture.
   */
  pictureSiteUrl?: string | null
}

export const DEFAULT_ETA_DISCLOSURE =
  'All ETAs are estimates and may change for weather, ATC, passenger or cargo readiness, loading, or safety of flight. Live stage progress is on your tracking portal.'

export function etaSheetEmailSubject(tpl: {
  poNumber: string
  laneShort: string
  tail?: string | null
}): string {
  const po = tpl.poNumber.trim() || 'Trip'
  const lane = tpl.laneShort.trim()
  const tail = tpl.tail?.trim()
  return [
    'OnFly ETA sheet',
    po ? `PO #${po.replace(/^PO\s*#?\s*/i, '')}` : null,
    lane || null,
    tail || null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Match portal tracking pattern copy. */
export function patternLabelForService(
  pattern: string | null | undefined,
): string {
  switch ((pattern ?? '').toUpperCase()) {
    case 'D2D':
      return 'Door to door'
    case 'D2A':
      return 'Door to airport'
    case 'A2D':
      return 'Airport to door'
    case 'A2A':
      return 'Airport to airport'
    default:
      return 'Airport to airport'
  }
}

function shortIcaoToken(icao: string): string {
  const c = icao.replace(/[^A-Z0-9]/g, '')
  return c.length === 4 && c.startsWith('K') ? c.slice(1) : c || icao
}

/**
 * First → last only (compact). Prefer {@link fullLaneLabel} on the sheet body.
 */
export function shortLaneLabel(lane: string): string {
  const parts = lane
    .split(/\s*(?:→|->|–|—)\s*/)
    .map((p) => p.trim().toUpperCase())
    .filter(Boolean)
  if (parts.length < 2) return lane.trim() || '—'
  return `${shortIcaoToken(parts[0]!)} → ${shortIcaoToken(parts[parts.length - 1]!)}`
}

/**
 * Full multi-leg route for the ETA sheet header.
 * e.g. "KCAK → KHPN · KHPN → KCAK" → "CAK → HPN · HPN → CAK"
 */
export function fullLaneLabel(lane: string): string {
  const raw = lane.trim()
  if (!raw) return '—'
  const legs = raw
    .split(/\s*·\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
  const formatLeg = (leg: string) => {
    const parts = leg
      .split(/\s*(?:→|->|–|—)\s*/)
      .map((p) => p.trim().toUpperCase())
      .filter(Boolean)
    if (!parts.length) return leg
    return parts.map(shortIcaoToken).join(' → ')
  }
  if (legs.length > 1) return legs.map(formatLeg).join(' · ')
  return formatLeg(raw)
}

export function renderEtaSheetEmailHtml(tpl: EtaSheetEmailTemplate): string {
  const poRaw =
    tpl.poNumber.replace(/^PO\s*#?\s*/i, '').trim() || tpl.poNumber.trim() || '—'
  const po = escapeHtml(poRaw)
  const lane = escapeHtml(tpl.laneShort.trim() || '—')
  const portal = tpl.portalUrl.trim()
  const portalDisplay = escapeHtml(emailDisplayUrl(portal))

  const aircraft = escapeHtml(tpl.aircraftType.trim() || 'TBD')
  const aircraftBlurb = escapeHtml(
    tpl.aircraftBlurb?.trim() || 'Cargo configuration',
  )
  const tail = escapeHtml(tpl.tail.trim().toUpperCase() || 'TBD')
  const prepared = escapeHtml(tpl.preparedLabel.trim())
  const tzNote = escapeHtml(
    tpl.timezoneNote?.trim() || 'Stop-local times · Zulu in parentheses',
  )
  const disclosure = escapeHtml(
    tpl.etaDisclosure?.trim() || DEFAULT_ETA_DISCLOSURE,
  )

  const hero = `${emailEyebrow(tpl.patternLabel.trim() || 'Airport to airport')}
              <div class="of-po" style="margin-top:8px;font-size:28px;font-weight:600;color:${T.text};line-height:1.15;letter-spacing:-0.03em">PO #${po}</div>
              <div class="of-lane" style="margin-top:8px;font-family:${T.mono};font-size:16px;font-weight:600;color:${T.text};line-height:1.4;word-break:break-word">${lane}</div>
              <div style="margin-top:8px;font-family:${T.mono};font-size:12px;color:${T.muted};line-height:1.4">${prepared}</div>
              <div style="margin-top:8px;font-size:13px;color:${T.sub};line-height:1.45">
                Track aircraft position and live stage progress in your portal.
              </div>`

  // A typical aircraft of this type — not a photo of the one assigned.
  const pic = emailPictureFor(
    tpl.aircraftType,
    tpl.pictureSiteUrl === undefined ? portal : tpl.pictureSiteUrl,
  )
  const picture = pic ? emailAircraftPicture(pic) : ''

  const aircraftCard = `${emailEyebrow('Aircraft')}
                    <div class="of-tail" style="margin-top:10px;font-family:${T.mono};font-size:32px;font-weight:600;letter-spacing:0.04em;line-height:1.1;color:${T.goldLt};word-break:break-word">${tail}</div>
                    <div style="margin-top:8px;font-size:14px;font-weight:500;color:${T.text};line-height:1.35">${aircraft}</div>
                    <div style="margin-top:4px;font-size:12px;color:${T.muted};line-height:1.4">${aircraftBlurb} &middot; ${lane}</div>${picture}`

  // Stages as a list with ETAs — no progress dots (email is static; portal fills stages).
  const stageRows = tpl.milestones.length
    ? tpl.milestones
        .map((m, i) => {
          const actual = m.actual?.trim()
          const eta = actual || m.projected?.trim() || ''
          return emailLineItem({
            label: m.label,
            detail: m.detail,
            value: eta || 'Live on portal',
            valueNote: actual ? 'Actual' : eta ? 'ETA' : null,
            valueNoteColor: actual ? T.green : undefined,
            first: i === 0,
          })
        })
        .join('')
    : `<tr><td colspan="2" style="padding:14px 0 4px;font-size:13px;color:${T.muted};line-height:1.45">
        Open the portal for live stage progress, aircraft position, and tail.
      </td></tr>`

  const stagesCard = `${emailEyebrow('Trip stages & ETAs')}
                    <div style="margin-top:6px;font-size:12px;color:${T.muted};line-height:1.4">${tzNote}</div>
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:12px;${emailDividerStyle('top')}">
                      ${stageRows}
                    </table>`

  const portalCard = `<div style="font-size:16px;font-weight:600;color:${T.text};line-height:1.3">Open your tracking portal</div>
                    <div style="margin-top:6px;font-size:13px;color:${T.sub};line-height:1.45">
                      Same live portal as your OnFly account. Aircraft position and stages update as the trip moves.
                    </div>
                    <div style="margin-top:14px">${emailButton(portal, 'Open tracking portal →')}</div>
                    <div style="margin-top:10px;font-size:11px;color:${T.faint};font-family:${T.mono};word-break:break-all;line-height:1.4">${portalDisplay}</div>`

  // Header, footer and the document wrapper come from the shared email shell
  // so every client email carries the same frame.
  const rows = [
    emailHeaderRow({ logoUrl: tpl.logoUrl, phone: tpl.phone }),
    emailRow(hero, '18px 20px 6px'),
    emailRow(emailCard(aircraftCard, { accent: true, padding: '14px 18px 18px' }), '12px 20px'),
    emailRow(emailStopCard(tpl.pickup), '0 20px 10px'),
    emailRow(emailStopCard(tpl.dropoff), '0 20px 12px'),
    emailRow(
      `${emailCard(stagesCard)}
              <p style="margin:12px 2px 0;font-size:12px;color:${T.muted};line-height:1.5">
                ${disclosure}
              </p>`,
      '0 20px 16px',
    ),
    emailRow(emailCard(portalCard, { padding: '18px' }), '0 20px 22px'),
    emailFooterRow({ phone: tpl.phone, supportEmail: tpl.supportEmail }),
  ].join('\n')

  return emailDocument({ title: `OnFly ETA sheet · PO #${poRaw}`, rows })
}

export function renderEtaSheetEmailText(tpl: EtaSheetEmailTemplate): string {
  const po = tpl.poNumber.replace(/^PO\s*#?\s*/i, '').trim() || tpl.poNumber
  const disclosure = tpl.etaDisclosure?.trim() || DEFAULT_ETA_DISCLOSURE
  const lines = [
    `OnFly ETA sheet — PO #${po}`,
    `Route: ${tpl.laneShort}`,
    tpl.patternLabel,
    tpl.preparedLabel,
    '',
    `TAIL: ${tpl.tail}`,
    `Aircraft: ${tpl.aircraftType}`,
    '',
    'PICKUP',
    tpl.pickup.title,
    ...tpl.pickup.addressLines,
    tpl.pickup.footer || null,
    '',
    'DROP-OFF',
    tpl.dropoff.title,
    ...tpl.dropoff.addressLines,
    tpl.dropoff.footer || null,
    '',
    'Trip stages & ETAs',
    ...tpl.milestones.map((m) => {
      const eta = m.actual?.trim() || m.projected?.trim() || 'Live on portal'
      return `${m.label}: ${eta}`
    }),
    '',
    disclosure,
    '',
    `Open tracking portal: ${tpl.portalUrl}`,
    '',
    `OnFly Air · 24-hr ops ${tpl.phone || BRAND_PHONE} · ${tpl.supportEmail || BRAND_EMAIL}`,
  ]
  return lines.filter((l) => l != null).join('\n')
}
