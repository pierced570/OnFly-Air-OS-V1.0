/**
 * Branded invoice payment-request email — same dark glass shell as the ETA
 * sheet (`emailShell.ts`): stop cards, projected timeline, portal link.
 * Balance due + ACH / PDF pay sit above the trip block. Pure TS.
 */

import { BRAND_EMAIL, BRAND_PHONE } from '@/domain/brand'
import type {
  EtaSheetEmailMilestone,
  EtaSheetEmailStop,
} from '@/domain/etaSheetEmail'
import {
  EMAIL_TOKENS as T,
  emailButton,
  emailCard,
  emailChip,
  emailDisplayUrl,
  emailDividerStyle,
  emailDocument,
  emailEyebrow,
  emailFooterRow,
  emailGhostButton,
  emailHeaderRow,
  emailLineItem,
  emailRow,
  emailStopCard,
  escapeAttr,
  escapeHtml,
} from '@/domain/emailShell'

/** Strip PO# / PO prefix for display + subject. */
export function invoicePoDisplay(po?: string | null): string {
  const raw = (po ?? '').trim()
  if (!raw) return ''
  return raw.replace(/^PO\s*#?\s*/i, '').trim() || raw
}

/** True when PO is missing or still a human placeholder (never send as-is). */
export function isInvoicePoPlaceholder(po?: string | null): boolean {
  const d = invoicePoDisplay(po)
    .replace(/^[(\[{]+|[)\]}]+$/g, '')
    .trim()
  if (!d) return true
  return /^(INSERT\s*INVOICE|ENTER\s*(PO|INVOICE|TAIL|FBO|ETA)|TBD|TODO|N\/?A)$/i.test(
    d,
  )
}

/** True when copy still has human template blanks like (ENTER TAIL NUMBER). */
export function hasInvoicePlaceholderCopy(text?: string | null): boolean {
  const s = String(text ?? '')
  if (!s.trim()) return false
  return (
    /\(\s*ENTER[^)]*\)/i.test(s) ||
    /\bENTER\s+(TAIL|FBO|ETA|DEP|ARR|HH|SIT|RETURN)\b/i.test(s) ||
    /\bADD SIT TIME\b/i.test(s)
  )
}

/**
 * Client-facing invoice subject — same shape as ETA sheet:
 * OnFly invoice · PO #T-76 · CAK → HPN · N6209X
 */
export function invoiceEmailSubject(tpl: {
  poNumber?: string | null
  laneShort?: string | null
  tail?: string | null
}): string {
  const po = invoicePoDisplay(tpl.poNumber)
  const lane = (tpl.laneShort ?? '').trim()
  const tail = (tpl.tail ?? '').trim().toUpperCase()
  return [
    'OnFly invoice',
    po && !isInvoicePoPlaceholder(po) ? `PO #${po}` : null,
    lane || null,
    tail || null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** @deprecated Prefer invoiceEmailSubject({ poNumber }) */
export const INVOICE_EMAIL_SUBJECT = (po?: string) =>
  invoiceEmailSubject({ poNumber: po })

export type InvoiceEmailTemplate = {
  logoUrl?: string | null
  poNumber: string
  /** Short lane e.g. CAK → HPN */
  laneShort: string
  preparedLabel: string
  /** DOOR → DOOR / AIRPORT → AIRPORT */
  patternLabel: string
  aircraftType: string
  aircraftBlurb?: string | null
  tail: string
  pickup: EtaSheetEmailStop
  dropoff: EtaSheetEmailStop
  milestones: EtaSheetEmailMilestone[]
  /** Live tracking portal URL (required for client CTA). */
  portalUrl: string
  timezoneNote?: string | null
  phone?: string | null
  supportEmail?: string | null
  clientName?: string | null
  /** Client-facing total (USD). */
  amountUsd?: number | null
  /** QuickBooks / ACH "View and pay" URL when known. */
  payUrl?: string | null
  /** Jotform (or other) charter contract sign URL. */
  contractUrl?: string | null
  /** The wire instructions PDF goes out with this email. */
  wireAttached?: boolean
  /** Explicit trip itinerary lines (pickup ETA, live leg, drop-off). */
  itineraryLines?: string[] | null
  /** Flight date (yyyy-mm-dd or display). */
  flightDate?: string | null
  /** Full note-to-customer / memo lines for the email middle. */
  detailLines?: string[] | null
  /** Shared-trip client tails (Leg 1 / Leg 2 or ranges). */
  tailLines?: string[] | null
}

export function formatInvoiceUsd(amount: number): string {
  const n = Math.round(amount * 100) / 100
  return n.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
  })
}

export function renderInvoiceEmailHtml(tpl: InvoiceEmailTemplate): string {
  const poShown = invoicePoDisplay(tpl.poNumber) || '—'
  const po = escapeHtml(poShown)
  const lane = escapeHtml(tpl.laneShort.trim() || '—')
  const portal = tpl.portalUrl.trim()
  const portalAttr = escapeAttr(portal)
  const portalDisplay = escapeHtml(emailDisplayUrl(portal))

  const aircraft = escapeHtml(tpl.aircraftType.trim() || 'TBD')
  const aircraftBlurb = escapeHtml(
    tpl.aircraftBlurb?.trim() || 'Cargo configuration',
  )
  const tail = escapeHtml(tpl.tail.trim().toUpperCase() || 'TBD')
  const prepared = escapeHtml(tpl.preparedLabel.trim())
  const tzNote = escapeHtml(
    tpl.timezoneNote?.trim() ||
      'Stop-local times · Zulu in parentheses',
  )
  const amount =
    tpl.amountUsd != null && Number.isFinite(tpl.amountUsd)
      ? formatInvoiceUsd(tpl.amountUsd)
      : null
  const payUrl = tpl.payUrl?.trim()
  const contractUrl = tpl.contractUrl?.trim()
  const client = tpl.clientName?.trim()
  const flightDate = tpl.flightDate?.trim() || null
  const itinerary = (tpl.itineraryLines ?? [])
    .map((l) => l.trim())
    .filter((l) => l && !hasInvoicePlaceholderCopy(l))
  const detailLines = (tpl.detailLines ?? [])
    .map((l) => l.trim())
    .filter((l) => l && !hasInvoicePlaceholderCopy(l))
  const tailLines = (tpl.tailLines ?? [])
    .map((l) => l.trim())
    .filter(Boolean)
  const tripDetailRows = [
    po && po !== '—' ? `PO #: ${invoicePoDisplay(tpl.poNumber)}` : null,
    ...(tailLines.length
      ? tailLines
      : tpl.tail?.trim()
        ? [`Tail Number: ${tpl.tail.trim().toUpperCase()}`]
        : [null]),
    tpl.laneShort?.trim() ? `Route: ${tpl.laneShort.trim()}` : null,
    flightDate ? `Date: ${flightDate}` : null,
    tpl.aircraftType?.trim() ? `Aircraft: ${tpl.aircraftType.trim()}` : null,
    itinerary.length ? 'Trip Itinerary' : null,
    ...itinerary,
    ...detailLines,
  ].filter((l): l is string => Boolean(l))

  const hero = `${emailEyebrow('INVOICE')}
              <div class="of-po" style="margin-top:8px;font-size:26px;font-weight:600;color:${T.text};line-height:1.2;letter-spacing:-0.02em;word-break:break-word">PO #${po} · ${lane}</div>
              <div style="margin-top:10px;line-height:1">${emailChip(tpl.patternLabel.trim() || 'AIRPORT → AIRPORT')}</div>
              <div style="margin-top:4px;font-size:13px;color:${T.sub};line-height:1.45">${prepared}${
                client ? ` · ${escapeHtml(client)}` : ''
              } — trip details below; track live on your portal.</div>`

  // The gold button is the payment. With no pay link there is no button at all:
  // the line above it already says the invoice is attached.
  const payAction = payUrl ? emailButton(payUrl, 'View and pay →') : ''

  const balanceCard = `${emailEyebrow('BALANCE DUE')}
                    ${
                      amount
                        ? `<div class="of-price" style="margin-top:8px;font-family:${T.mono};font-size:34px;font-weight:600;color:${T.text};line-height:1.1;letter-spacing:-0.01em">${escapeHtml(amount)}</div>`
                        : `<div style="margin-top:8px;font-size:18px;font-weight:600;color:${T.text}">See attached PDF</div>`
                    }
                    <div style="margin-top:8px;font-size:13px;color:${T.sub};line-height:1.45">
                      ${payUrl ? 'Open the attached PDF invoice for full line items. ACH available online.' : 'Your invoice is attached as a PDF, with how to pay on it.'}${
                        tpl.wireAttached ? `<br />${escapeHtml(wireNote(tpl.phone))}` : ''
                      }
                    </div>
                    ${payAction ? `<div style="margin-top:16px">${payAction}</div>` : ''}
                    ${
                      contractUrl
                        ? `<div style="margin-top:16px;padding-top:14px;${emailDividerStyle('top')};font-size:13px;line-height:1.45">
                      <div style="font-weight:600;color:${T.text};margin-bottom:4px">Please sign the charter contract</div>
                      <a href="${escapeAttr(contractUrl)}" style="color:${T.goldLt};text-decoration:underline;word-break:break-all">${escapeHtml(contractUrl)}</a>
                    </div>`
                        : ''
                    }`

  const tripDetailsRow =
    tripDetailRows.length > 0
      ? emailRow(
          emailCard(
            `${emailEyebrow('TRIP DETAILS')}
                    ${tripDetailRows
                      .map(
                        (l) =>
                          `<div style="margin-top:7px;font-size:13px;color:${T.text};line-height:1.45;font-family:${T.mono};word-break:break-word">${escapeHtml(l)}</div>`,
                      )
                      .join('')}`,
          ),
          '0 20px 12px',
        )
      : ''

  const aircraftCard = `${emailEyebrow('AIRCRAFT')}
                    <div style="margin-top:8px;font-size:20px;font-weight:600;color:${T.text};line-height:1.25">${aircraft}</div>
                    <div style="margin-top:4px;font-size:12px;color:${T.muted};line-height:1.4">${aircraftBlurb}</div>
                    <div style="margin-top:14px;padding-top:14px;${emailDividerStyle('top')}">
                      ${emailEyebrow('TAIL NUMBER')}
                      <div class="of-tail" style="margin-top:8px;font-family:${T.mono};font-size:26px;font-weight:600;letter-spacing:0.04em;line-height:1.1;color:${T.goldLt};word-break:break-word">${tail}</div>
                      <div style="margin-top:8px;font-size:12px;line-height:1.4">
                        <a href="${portalAttr}" style="color:${T.soft};text-decoration:underline">Track this tail live on your portal</a>
                      </div>
                    </div>`

  const milestoneRows = tpl.milestones.length
    ? tpl.milestones
        .map((m, i) => {
          const actual = m.actual?.trim()
          return emailLineItem({
            label: m.label,
            detail: m.detail,
            value: m.projected || '—',
            valueNote: actual ? `Actual ${actual}` : '— live on portal',
            valueNoteColor: actual ? T.green : undefined,
            first: i === 0,
          })
        })
        .join('')
    : `<tr><td colspan="2" style="padding:14px 0 4px;font-size:13px;color:${T.muted};line-height:1.45">Timeline fills in on your portal as the trip progresses.</td></tr>`

  const timelineCard = `${emailEyebrow('PROJECTED TIMELINE')}
                    <div style="margin-top:6px;font-size:12px;color:${T.muted};line-height:1.4">${tzNote}</div>
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:12px;${emailDividerStyle('top')}">
                      ${milestoneRows}
                    </table>`

  const portalCard = `<div style="font-size:16px;font-weight:600;color:${T.text};line-height:1.3">Watch it move, live</div>
                    <div style="margin-top:6px;font-size:13px;color:${T.sub};line-height:1.45">
                      Your portal shows live ADS-B position and milestone actuals as they fill in.
                    </div>
                    <div style="margin-top:14px">${emailGhostButton(portal, 'Open live tracking portal →')}</div>
                    <div style="margin-top:10px;font-size:11px;color:${T.faint};font-family:${T.mono};word-break:break-all;line-height:1.4">${portalDisplay}</div>`

  const rows = [
    emailHeaderRow({ logoUrl: tpl.logoUrl, phone: tpl.phone }),
    emailRow(hero, '18px 20px 8px'),
    emailRow(
      emailCard(balanceCard, { accent: true, padding: '16px 18px 18px' }),
      '8px 20px 12px',
    ),
    tripDetailsRow,
    emailRow(emailCard(aircraftCard), '0 20px 12px'),
    emailRow(emailStopCard(tpl.pickup), '0 20px 10px'),
    emailRow(emailStopCard(tpl.dropoff), '0 20px 12px'),
    emailRow(
      `${emailCard(timelineCard)}
              <p style="margin:12px 2px 0;font-size:12px;color:${T.muted};line-height:1.5">
                Projections assume current winds and slot times. If any milestone slips more than 15 minutes, dispatch calls your urgent number.
              </p>`,
      '0 20px 16px',
    ),
    emailRow(emailCard(portalCard, { padding: '18px' }), '0 20px 22px'),
    emailFooterRow({ phone: tpl.phone, supportEmail: tpl.supportEmail }),
  ]
    .filter(Boolean)
    .join('\n')

  return emailDocument({
    title: invoiceEmailSubject({
      poNumber: tpl.poNumber,
      laneShort: tpl.laneShort,
      tail: tpl.tail,
    }),
    rows,
  })
}

/** Said wherever the wire instructions PDF is sent along. */
export function wireNote(phone?: string | null): string {
  return `Our wire instructions are attached as a separate PDF. Please call ${phone?.trim() || BRAND_PHONE} to confirm them before you send a wire.`
}

export function renderInvoiceEmailText(tpl: InvoiceEmailTemplate): string {
  const po = invoicePoDisplay(tpl.poNumber) || '—'
  const amount =
    tpl.amountUsd != null && Number.isFinite(tpl.amountUsd)
      ? formatInvoiceUsd(tpl.amountUsd)
      : null
  const itinerary = (tpl.itineraryLines ?? [])
    .map((l) => l.trim())
    .filter((l) => l && !hasInvoicePlaceholderCopy(l))
  const detailLines = (tpl.detailLines ?? [])
    .map((l) => l.trim())
    .filter((l) => l && !hasInvoicePlaceholderCopy(l))
  const lines = [
    `OnFly invoice — PO #${po} · ${tpl.laneShort}`,
    tpl.preparedLabel,
    tpl.clientName?.trim() || null,
    amount ? `Balance due: ${amount}` : null,
    tpl.payUrl?.trim() ? `View and pay: ${tpl.payUrl.trim()}` : null,
    tpl.wireAttached ? wireNote(tpl.phone) : null,
    '',
    `Aircraft: ${tpl.aircraftType}`,
    `Tail Number: ${tpl.tail}`,
    tpl.laneShort?.trim() ? `Route: ${tpl.laneShort.trim()}` : null,
    tpl.flightDate?.trim() ? `Date: ${tpl.flightDate.trim()}` : null,
    '',
    itinerary.length ? 'Trip Itinerary' : null,
    ...itinerary,
    ...detailLines,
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
    'Projected timeline',
    ...(tpl.milestones.length
      ? tpl.milestones.map(
          (m) =>
            `${m.label}: ${m.projected || '—'} | Actual: ${m.actual?.trim() || 'live on portal'}`,
        )
      : ['Timeline fills in on your portal.']),
    '',
    `Open live tracking portal: ${tpl.portalUrl}`,
    tpl.contractUrl?.trim()
      ? `Charter contract: ${tpl.contractUrl.trim()}`
      : null,
    '',
    `OnFly Air · 24-hr ops ${tpl.phone || BRAND_PHONE} · ${tpl.supportEmail || BRAND_EMAIL}`,
  ]
  return lines.filter((l) => l != null && l !== '').join('\n')
}
