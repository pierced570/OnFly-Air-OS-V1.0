/**
 * Shared shell for client-facing email — one look for every message a client
 * opens: the same dark glass language as the client portal.
 *
 * Pure TS, no I/O. Email clients cannot blur a live map, so "glass" here is a
 * solid near-black card with a hairline border. Gold is the accent, never the
 * background: one gold call-to-action per card.
 *
 * Layout rule: everything stacks full-width. Side-by-side columns crush on
 * phones, and most quotes are opened on one.
 */

import { BRAND_EMAIL, BRAND_PHONE } from '@/domain/brand'

/** Colour + type tokens (mirror `src/styles/ofa-glass.css`). */
export const EMAIL_TOKENS = {
  page: '#08080a',
  card: '#141416',
  line: '#2c2c32',
  lineStrong: '#3a3a40',
  text: '#f4f2ec',
  soft: '#c8c4ba',
  sub: '#9a9a9f',
  muted: '#8e8e93',
  faint: '#6f6f74',
  gold: '#c9a227',
  goldLt: '#e3b341',
  ink: '#0c0c0e',
  sans: 'Inter,system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif',
  mono: 'ui-monospace,Menlo,Consolas,monospace',
} as const

const T = EMAIL_TOKENS

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/'/g, '&#39;')
}

/**
 * `$12,658` — whole dollars stay whole unless `cents` is `'always'`
 * (use that when amounts sit in a column and must line up).
 */
export function formatEmailUsd(
  amount: number,
  cents: 'auto' | 'always' = 'auto',
): string {
  const whole = cents === 'auto' && Number.isInteger(amount)
  return `$${amount.toLocaleString('en-US', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  })}`
}

/** Logo art is cream/gold (light) — it only ever sits on the dark card. */
export function emailWordmark(logoUrl?: string | null): string {
  const logo = logoUrl?.trim()
  return logo
    ? `<img src="${escapeAttr(logo)}" alt="OnFly Air" width="148" style="display:block;max-width:148px;height:auto;border:0;background:transparent" />`
    : `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:15px;font-weight:800;letter-spacing:0.14em"><span style="color:${T.gold}">ONFLY</span> <span style="color:${T.text}">AIR</span></div>`
}

/** One full-width row of the email. `inner` is trusted HTML. */
export function emailRow(inner: string, padding = '0 20px 16px'): string {
  return `          <tr>
            <td class="of-pad" style="padding:${padding}">
              ${inner}
            </td>
          </tr>`
}

/** Near-black card. `accent` adds the thin gold rule used on the lead card. */
export function emailCard(
  inner: string,
  opts: { accent?: boolean; padding?: string } = {},
): string {
  const rule = opts.accent
    ? `<tr>
                  <td style="height:2px;background:${T.gold};border-radius:16px 16px 0 0;font-size:0;line-height:0">&nbsp;</td>
                </tr>`
    : ''
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${T.card}" style="background:${T.card};border:1px solid ${T.line};border-radius:16px">
                ${rule}
                <tr>
                  <td style="padding:${opts.padding ?? '16px 18px'}">
                    ${inner}
                  </td>
                </tr>
              </table>`
}

/** Small gold label above a block (uppercased by CSS — source stays readable). */
export function emailEyebrow(text: string): string {
  return `<div style="font-size:11px;font-weight:600;letter-spacing:0.14em;text-transform:uppercase;color:${T.gold}">${escapeHtml(text)}</div>`
}

/** Outlined pill for facts under a headline (cargo, pieces, ready time). */
export function emailChip(text: string): string {
  return `<span style="display:inline-block;margin:0 6px 6px 0;border:1px solid ${T.lineStrong};color:${T.soft};font-size:10px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;padding:4px 8px;border-radius:8px">${escapeHtml(text)}</span>`
}

/**
 * The one gold button. Table-wrapped so the fill survives Outlook, and ink
 * text is forced so clients that recolour links cannot wash it out.
 */
export function emailButton(href: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:separate">
                <tr>
                  <td bgcolor="${T.gold}" style="background:${T.gold};border-radius:10px;text-align:center">
                    <a href="${escapeAttr(href)}" style="display:inline-block;padding:12px 16px;font-family:${T.sans};font-size:13px;font-weight:700;line-height:1.25;color:${T.ink} !important;text-decoration:none;border-radius:10px">${escapeHtml(label)}</a>
                  </td>
                </tr>
              </table>`
}

/**
 * Label left, value right — used for stages, ETAs and price lines.
 * `first` drops the divider on the opening row of a list.
 */
export function emailLineItem(opts: {
  label: string
  detail?: string | null
  value: string
  valueNote?: string | null
  highlight?: boolean
  first?: boolean
  strong?: boolean
}): string {
  const border = opts.first ? '' : `border-top:1px solid ${T.line};`
  const labelColor = opts.highlight ? T.goldLt : T.text
  const detail = opts.detail?.trim()
    ? `<div style="margin-top:3px;font-size:12px;color:${T.muted};line-height:1.4;font-family:${T.mono}">${escapeHtml(opts.detail.trim())}</div>`
    : ''
  const note = opts.valueNote?.trim()
    ? `<div style="margin-top:3px;font-size:11px;color:${T.muted};line-height:1.35;font-family:${T.mono}">${escapeHtml(opts.valueNote.trim())}</div>`
    : ''
  return `<tr>
        <td style="padding:11px 0;${border}vertical-align:top;width:58%">
          <div style="font-size:13px;font-weight:${opts.strong ? 700 : 600};color:${labelColor};line-height:1.35;word-break:break-word">${escapeHtml(opts.label)}</div>
          ${detail}
        </td>
        <td style="padding:11px 0;${border}vertical-align:top;text-align:right;width:42%">
          <div style="font-family:${T.mono};font-size:13px;font-weight:${opts.strong ? 700 : 600};color:${opts.highlight ? T.goldLt : T.text};line-height:1.35;word-break:break-word">${escapeHtml(opts.value)}</div>
          ${note}
        </td>
      </tr>`
}

/** Top bar: wordmark left, 24-hr ops line right. */
export function emailHeaderRow(
  opts: { logoUrl?: string | null; phone?: string | null } = {},
): string {
  const phone = escapeHtml(opts.phone?.trim() || BRAND_PHONE)
  return `          <tr>
            <td class="of-pad" style="padding:22px 20px 8px">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${T.card};border:1px solid ${T.line};border-radius:16px">
                <tr>
                  <td style="padding:14px 16px;vertical-align:middle">${emailWordmark(opts.logoUrl)}</td>
                  <td style="padding:14px 16px;vertical-align:middle;text-align:right;font-size:12px;color:${T.muted};line-height:1.4">
                    24-hr ops<br />
                    <span style="color:${T.goldLt};font-weight:600;font-family:${T.mono}">${phone}</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>`
}

/** Closing block: site, phone, support email, then optional small print. */
export function emailFooterRow(
  opts: {
    phone?: string | null
    supportEmail?: string | null
    /** Extra line above the contact block, e.g. the dispatcher's name. */
    signoff?: string | null
    /** Legal / broker disclosure — smallest text on the page. */
    disclosure?: string | null
  } = {},
): string {
  const phone = escapeHtml(opts.phone?.trim() || BRAND_PHONE)
  const support = escapeHtml(opts.supportEmail?.trim() || BRAND_EMAIL)
  const signoff = opts.signoff?.trim()
    ? `<div style="margin-bottom:6px;font-size:12px;color:${T.soft};line-height:1.5">${escapeHtml(opts.signoff.trim())}</div>`
    : ''
  const disclosure = opts.disclosure?.trim()
    ? `<div style="margin-top:12px;font-size:11px;color:${T.faint};line-height:1.5">${escapeHtml(opts.disclosure.trim())}</div>`
    : ''
  return `          <tr>
            <td align="center" class="of-pad" style="padding:4px 20px 28px">
              ${signoff}
              <div style="font-size:12px;color:${T.muted};line-height:1.6">
                <a href="https://onflyair.com" style="color:${T.muted};text-decoration:none">onflyair.com</a>
                <br />
                <span style="color:${T.goldLt}">${phone}</span>
                &nbsp;&middot;&nbsp;
                <a href="mailto:${support}" style="color:${T.text};text-decoration:underline">${support}</a>
              </div>
              ${disclosure}
            </td>
          </tr>`
}

/** Full HTML document around a stack of rows (header row first, footer last). */
export function emailDocument(opts: { title: string; rows: string }): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="dark only" />
  <meta name="x-apple-disable-message-reformatting" />
  <title>${escapeHtml(opts.title)}</title>
  <style type="text/css">
    /* iOS / Apple Mail — keep layout tight on narrow screens */
    @media only screen and (max-width: 620px) {
      .of-pad { padding-left: 14px !important; padding-right: 14px !important; }
      .of-tail { font-size: 28px !important; letter-spacing: 0.04em !important; }
      .of-po { font-size: 24px !important; }
      .of-lane { font-size: 15px !important; }
      .of-price { font-size: 24px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background:${T.page};font-family:${T.sans};color:${T.text};-webkit-text-size-adjust:100%">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${T.page}" style="background:${T.page}">
    <tr>
      <td align="center" style="padding:0">
        <table role="presentation" width="100%" style="max-width:640px">
${opts.rows}
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}
