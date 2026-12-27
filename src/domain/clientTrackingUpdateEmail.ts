/**
 * Client tracking update email — reply in the ETA sheet thread.
 * Pure TS. Dispatch drafts the words; this only renders them, on the same
 * dark glass shell as the ETA sheet it replies to (`emailShell.ts`).
 */

import { etaSheetEmailSubject } from '@/domain/etaSheetEmail'
import {
  EMAIL_TOKENS as T,
  emailButton,
  emailCard,
  emailDisplayUrl,
  emailDocument,
  emailEyebrow,
  emailFooterRow,
  emailHeaderRow,
  emailRow,
  escapeHtml,
} from '@/domain/emailShell'

export type ClientTrackingUpdateTemplate = {
  logoUrl?: string | null
  poNumber: string
  laneShort: string
  tail: string
  /** Freeform update from dispatch (ETA change, stop change, ops note). */
  body: string
  /** Optional headline e.g. "ETA update" / "Stop change". */
  headline?: string | null
  /** Optional revised delivery / landing line. */
  etaLine?: string | null
  portalUrl: string
  phone?: string | null
  supportEmail?: string | null
}

export function clientTrackingUpdateSubject(opts: {
  poNumber: string
  laneShort: string
  tail?: string | null
  /** Original ETA sheet subject — preferred so clients stay in one thread. */
  priorSubject?: string | null
}): string {
  const prior = (opts.priorSubject ?? '').trim()
  if (prior) {
    return /^re:\s*/i.test(prior) ? prior : `Re: ${prior}`
  }
  return `Re: ${etaSheetEmailSubject({
    poNumber: opts.poNumber,
    laneShort: opts.laneShort,
    tail: opts.tail,
  })}`
}

/** Paragraph-preserving plain text → simple HTML blocks. */
function bodyHtml(raw: string): string {
  const parts = raw
    .replace(/\r\n/g, '\n')
    .trim()
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
  const style = (last: boolean) =>
    `margin:0 0 ${last ? 0 : 12}px;font-size:15px;line-height:1.6;color:${T.text}`
  if (!parts.length) return `<p style="${style(true)}">—</p>`
  return parts
    .map((p, i) => {
      const lines = escapeHtml(p).replace(/\n/g, '<br />')
      return `<p style="${style(i === parts.length - 1)}">${lines}</p>`
    })
    .join('')
}

export function renderClientTrackingUpdateHtml(
  tpl: ClientTrackingUpdateTemplate,
): string {
  const poRaw = tpl.poNumber.replace(/^PO\s*#?\s*/i, '').trim() || '—'
  const po = escapeHtml(poRaw)
  const lane = escapeHtml(tpl.laneShort.trim() || '—')
  const tail = escapeHtml(tpl.tail.trim().toUpperCase() || 'TBD')
  const portal = tpl.portalUrl.trim()
  const portalDisplay = escapeHtml(emailDisplayUrl(portal))
  const headline = (tpl.headline ?? 'Trip update').trim() || 'Trip update'
  const etaLine = tpl.etaLine?.trim()

  const hero = `${emailEyebrow(headline)}
              <div class="of-po" style="margin-top:8px;font-size:28px;font-weight:600;color:${T.text};line-height:1.15;letter-spacing:-0.03em">PO #${po}</div>
              <div class="of-lane" style="margin-top:8px;font-family:${T.mono};font-size:16px;font-weight:600;color:${T.text};line-height:1.4;word-break:break-word">${lane}</div>
              <div style="margin-top:6px;font-family:${T.mono};font-size:13px;color:${T.muted};line-height:1.4">Tail <span style="color:${T.goldLt};font-weight:600">${tail}</span></div>`

  // The revised time is the reason this email exists — it gets the gold rule.
  const etaCard = etaLine
    ? emailRow(
        emailCard(
          `${emailEyebrow('Revised timing')}
                    <div style="margin-top:8px;font-family:${T.mono};font-size:20px;font-weight:600;color:${T.goldLt};line-height:1.3;word-break:break-word">${escapeHtml(etaLine)}</div>`,
          { accent: true, padding: '14px 18px 16px' },
        ),
        '0 20px 12px',
      )
    : ''

  const portalCard = `<div>${emailButton(portal, 'Open live tracking →')}</div>
                    <div style="margin-top:10px;font-size:11px;color:${T.faint};font-family:${T.mono};word-break:break-all;line-height:1.4">${portalDisplay}</div>`

  const rows = [
    emailHeaderRow({ logoUrl: tpl.logoUrl, phone: tpl.phone }),
    emailRow(hero, '18px 20px 14px'),
    etaCard,
    emailRow(emailCard(bodyHtml(tpl.body), { padding: '18px' }), '0 20px 12px'),
    emailRow(emailCard(portalCard, { padding: '18px' }), '0 20px 22px'),
    emailFooterRow({
      phone: tpl.phone,
      supportEmail: tpl.supportEmail,
      signoff: 'Questions?',
    }),
  ]
    .filter(Boolean)
    .join('\n')

  return emailDocument({ title: `OnFly trip update · PO #${poRaw}`, rows })
}

export function renderClientTrackingUpdateText(
  tpl: ClientTrackingUpdateTemplate,
): string {
  const po = tpl.poNumber.replace(/^PO\s*#?\s*/i, '').trim() || '—'
  const lines = [
    `OnFly trip update · PO #${po}`,
    tpl.laneShort.trim() || '—',
    `Tail ${(tpl.tail || 'TBD').toUpperCase()}`,
    '',
    (tpl.headline ?? 'Trip update').trim(),
    '',
  ]
  if (tpl.etaLine?.trim()) {
    lines.push(`Revised timing: ${tpl.etaLine.trim()}`, '')
  }
  lines.push(tpl.body.trim(), '', `Live tracking: ${tpl.portalUrl.trim()}`)
  return lines.join('\n')
}
