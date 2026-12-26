/**
 * Client-facing estimated quote email — totals + ETA sheet.
 * Pure TS. Never includes operator name, cost, or margin.
 *
 * Uses the shared email shell (`emailShell.ts`) — same dark glass look as the
 * client portal, the hard quote and the ETA sheet.
 */

import { BRAND_PHONE } from '@/domain/brand'
import {
  EMAIL_TOKENS as T,
  emailButton,
  emailCard,
  emailDocument,
  emailEyebrow,
  emailFooterRow,
  emailHeaderRow,
  emailLineItem,
  emailRow,
  escapeHtml,
  formatEmailUsd,
} from '@/domain/emailShell'
import type { ChainLeg } from '@/domain/etaChain'
import { formatStopLocal } from '@/domain/timeFmt'

export type QuoteEmailTaxLine = {
  code: string
  amount: number
  note?: string
}

export type QuoteEmailInput = {
  originLabel: string
  destLabel: string
  total: number
  airSubtotal: number
  taxLines: QuoteEmailTaxLine[]
  chain: ChainLeg[]
  /** Optional accept / follow-up URL */
  acceptUrl?: string | null
  /** Request / trip ref for subject */
  refLabel?: string | null
  /** Estimated vs hard */
  kind?: 'estimated' | 'hard'
  /** Absolute URL to full ONFLYAIR wordmark for email header */
  logoUrl?: string | null
}

export type QuoteEmailEtaRow = {
  seq: number
  label: string
  startLocal: string
  endLocal: string
  endZulu: string
  fromIcao: string
  toIcao: string
}

const CARRIER_LINE = 'Operated by a vetted Part 135 carrier'
const REVIEW_CTA = 'Review — Accept / Deny / Change request'

/** Client wording for tax codes — raw codes never reach a client. */
const CLIENT_TAX_LABELS: Record<string, string> = {
  FET_CARGO: 'Federal excise tax (cargo)',
  FET_PAX: 'Federal excise tax (passenger)',
  SEG_FEE_DOM: 'Domestic segment fees',
  INTL_HEAD: 'International head tax',
}

function clientTaxLabel(code: string): string {
  return CLIENT_TAX_LABELS[code] ?? code.replace(/_/g, ' ')
}

/** Desk notes can end in an internal remark after a dash — clients get the part before it. */
function clientTaxNote(note?: string): string | null {
  return note?.split(' — ')[0]?.trim() || null
}

/** Format domain ETA chain for client docs (stop-local + Zulu). */
export function etaRowsFromChain(chain: ChainLeg[]): QuoteEmailEtaRow[] {
  return chain.map((leg) => {
    const start = formatStopLocal(leg.est_start, leg.from.tz ?? 'UTC')
    const end = formatStopLocal(leg.est_end, leg.to.tz ?? 'UTC')
    return {
      seq: leg.seq,
      label: leg.label,
      startLocal: start.local,
      endLocal: end.local,
      endZulu: end.zulu,
      fromIcao: (leg.from.icao ?? '').toUpperCase(),
      toIcao: (leg.to.icao ?? '').toUpperCase(),
    }
  })
}

export function quoteEmailSubject(input: QuoteEmailInput): string {
  const lane = `${input.originLabel} → ${input.destLabel}`
  const ref = input.refLabel?.trim() ? ` · ${input.refLabel.trim()}` : ''
  if (input.kind === 'hard') {
    return `OnFly Air — Logistics Quote Request (${lane})${ref}`
  }
  return `OnFly Air — Estimated quote${ref} · ${lane}`
}

export function renderQuoteEmailText(input: QuoteEmailInput): string {
  const rows = etaRowsFromChain(input.chain)
  const title =
    input.kind === 'hard'
      ? `Logistics Quote Request (${input.originLabel} → ${input.destLabel})`
      : `Estimated quote · ${input.originLabel} → ${input.destLabel}`
  const lines = [
    `OnFly Air — ${title}`,
    CARRIER_LINE,
    `Price: ${formatEmailUsd(input.total, 'always')}`,
    'All taxes and fees included',
    '',
    'Estimated timeline:',
    ...rows.map(
      (r) =>
        `${r.seq}. ${r.label}: ${r.startLocal} → ${r.endLocal} (${r.endZulu})`,
    ),
  ]
  if (input.acceptUrl) {
    lines.push('', `Accept / Deny / Change request: ${input.acceptUrl}`)
  }
  lines.push(
    '',
    `Questions? Reply to this email or call 24-hr ops ${BRAND_PHONE}.`,
  )
  return lines.join('\n')
}

/** Branded HTML — shared dark shell: price, breakdown, timeline, one button. */
export function renderQuoteEmailHtml(input: QuoteEmailInput): string {
  const rows = etaRowsFromChain(input.chain)
  const lane = `${input.originLabel} → ${input.destLabel}`
  const ref = input.refLabel?.trim()
  const kindLabel =
    input.kind === 'hard' ? 'Logistics Quote Request' : 'Estimated quote'

  const hero = `${emailEyebrow(ref ? `${kindLabel} · ${ref}` : kindLabel)}
              <div class="of-po" style="margin-top:8px;font-size:28px;font-weight:600;color:${T.text};line-height:1.15;letter-spacing:-0.03em">${escapeHtml(lane)}</div>
              <div style="margin-top:8px;font-size:13px;color:${T.sub};line-height:1.45">${CARRIER_LINE}</div>`

  const breakdown = [
    emailLineItem({
      label: 'Air transportation',
      value: formatEmailUsd(input.airSubtotal, 'always'),
      first: true,
    }),
    ...input.taxLines
      .filter((t) => t.amount > 0)
      .map((t) =>
        emailLineItem({
          label: clientTaxLabel(t.code),
          detail: clientTaxNote(t.note),
          value: formatEmailUsd(t.amount, 'always'),
        }),
      ),
    emailLineItem({
      label: 'Total',
      value: formatEmailUsd(input.total, 'always'),
      strong: true,
    }),
  ].join('')

  const priceCard = `${emailEyebrow('Price')}
                    <div class="of-price" style="margin-top:8px;font-family:${T.mono};font-size:32px;font-weight:600;letter-spacing:-0.02em;line-height:1.1;color:${T.text}">${formatEmailUsd(input.total, 'always')}</div>
                    <div style="margin-top:6px;font-size:12px;color:${T.muted};line-height:1.4">All taxes and fees included</div>
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:14px;border-top:1px solid ${T.line}">
                      ${breakdown}
                    </table>`

  const timeline = rows.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:12px;border-top:1px solid ${T.line}">
                      ${rows
                        .map((r, i) =>
                          emailLineItem({
                            label: r.label,
                            detail: `${r.fromIcao || '—'} → ${r.toIcao || '—'}`,
                            value: `${r.startLocal} → ${r.endLocal}`,
                            valueNote: `(${r.endZulu})`,
                            first: i === 0,
                          }),
                        )
                        .join('')}
                    </table>`
    : `<div style="margin-top:10px;font-size:13px;color:${T.muted};line-height:1.45">Timeline will follow once routing is locked.</div>`

  const timelineCard = `${emailEyebrow('Estimated timeline')}
                    <div style="margin-top:6px;font-size:12px;color:${T.muted};line-height:1.4">Stop-local times · Zulu in parentheses</div>
                    ${timeline}`

  const acceptUrl = input.acceptUrl?.trim()
  const acceptRow = acceptUrl
    ? emailRow(
        emailCard(
          `<div style="font-size:16px;font-weight:600;color:${T.text};line-height:1.3">Review your quote</div>
                    <div style="margin-top:6px;font-size:13px;color:${T.sub};line-height:1.45">Accept, decline, or request a change. No login needed.</div>
                    <div style="margin-top:14px">${emailButton(acceptUrl, REVIEW_CTA)}</div>
                    <div style="margin-top:10px;font-size:11px;color:${T.faint};font-family:${T.mono};word-break:break-all;line-height:1.4">${escapeHtml(acceptUrl)}</div>`,
          { padding: '18px' },
        ),
        '0 20px 14px',
      )
    : ''

  const finePrint = `<p style="margin:0 2px;font-size:12px;color:${T.muted};line-height:1.5">
                Times are estimated and may shift. Local times use the stop airport zone; Zulu shown for ops coordination. Questions? Reply or call 24-hr ops ${escapeHtml(BRAND_PHONE)}.
              </p>`

  const rowsHtml = [
    emailHeaderRow({ logoUrl: input.logoUrl }),
    emailRow(hero, '18px 20px 14px'),
    emailRow(emailCard(priceCard, { accent: true }), '0 20px 12px'),
    emailRow(emailCard(timelineCard), '0 20px 12px'),
    acceptRow,
    emailRow(finePrint, '2px 20px 18px'),
    emailFooterRow(),
  ]
    .filter(Boolean)
    .join('\n')

  return emailDocument({ title: quoteEmailSubject(input), rows: rowsHtml })
}
