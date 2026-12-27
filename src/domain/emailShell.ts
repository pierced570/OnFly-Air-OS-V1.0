/**
 * Shared shell for client-facing email — one look for every message a client
 * opens: the same dark glass language as the client portal.
 *
 * Pure TS, no I/O.
 *
 * Glass in email: cards are a see-through gradient with a light hairline, over
 * a near-black page lit by soft gold glows, so the surface reads as frosted
 * glass. Apple Mail also blurs what is behind (backdrop-filter). Clients that
 * drop gradients or rgba (older Outlook) fall back to the solid `bgcolor`
 * attributes, which give the same layout as a flat dark card.
 *
 * Gold is the accent, never the background: one gold button per email.
 *
 * Layout rule: everything stacks full-width. Side-by-side columns crush on
 * phones, and most of these are opened on one.
 */

import { BRAND_EMAIL, BRAND_PHONE } from '@/domain/brand'

/** Colour + type tokens (mirror `src/styles/ofa-glass.css`). */
export const EMAIL_TOKENS = {
  page: '#08080a',
  /** Solid fallback under the glass (also the Outlook card fill). */
  card: '#141416',
  /** Solid fallback hairline. */
  line: '#2c2c32',
  lineStrong: '#3a3a40',
  /** See-through card fill — same recipe as `.g-panel--dense`. */
  glass: 'linear-gradient(165deg,rgba(62,62,70,.44),rgba(14,14,17,.60))',
  glassLine: 'rgba(255,255,255,.13)',
  hairline: 'rgba(255,255,255,.09)',
  text: '#f4f2ec',
  soft: '#c8c4ba',
  sub: '#a3a3a8',
  muted: '#8e8e93',
  faint: '#6f6f74',
  gold: '#c9a227',
  goldLt: '#e3b341',
  green: '#5fa36f',
  ink: '#0c0c0e',
  sans: 'Inter,system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif',
  mono: 'ui-monospace,Menlo,Consolas,monospace',
} as const

const T = EMAIL_TOKENS

/**
 * Soft light behind the cards, so the see-through fill has something to show.
 * Every light fades out inside the 640px column and inside the email's own
 * height (the lower two are placed by percentage), so none is ever cut off
 * mid-glow by the edge of the message.
 */
const PAGE_GLOW = [
  'radial-gradient(240px 260px at 30% 80px,rgba(227,179,65,.32),rgba(227,179,65,0) 72%)',
  'radial-gradient(250px 280px at 70% 44%,rgba(227,179,65,.17),rgba(227,179,65,0) 72%)',
  'radial-gradient(230px 170px at 30% 76%,rgba(255,255,255,.11),rgba(255,255,255,0) 72%)',
].join(',')

/** Inline style for a glass surface (card, header bar). */
export function emailGlassStyle(radius = 18): string {
  return [
    // Solid first: clients that drop rgba gradients keep it; the rest override.
    `background:${T.card}`,
    `background:${T.glass}`,
    `border:1px solid ${T.line}`,
    `border-color:${T.glassLine}`,
    `border-radius:${radius}px`,
    'box-shadow:0 18px 44px rgba(0,0,0,.38),inset 0 1px 0 rgba(255,255,255,.10)',
    '-webkit-backdrop-filter:blur(12px) saturate(140%)',
    'backdrop-filter:blur(12px) saturate(140%)',
  ].join(';')
}

/** Divider inside a card: light hairline, solid fallback first. */
export function emailDividerStyle(side: 'top' | 'bottom' = 'top'): string {
  return `border-${side}:1px solid ${T.line};border-${side}-color:${T.hairline}`
}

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

/** `ofaops.onflyair.com/portal/track/abc` — a link shown as text. */
export function emailDisplayUrl(url: string): string {
  try {
    const u = new URL(url)
    return `${u.host}${u.pathname}`.replace(/\/$/, '')
  } catch {
    return url.replace(/^https?:\/\//i, '')
  }
}

/**
 * A picture of the quoted aircraft type with its caption. The picture is never
 * a photo of the assigned aircraft, so the caption always travels with it.
 * The alt text stands in when a mail app blocks pictures.
 */
export function emailAircraftPicture(pic: { src: string; alt: string; caption: string }): string {
  // The width attribute is for mail apps that ignore styles; the rest fill the card.
  return [
    '<div style="margin-top:14px">',
    '<img src="' + escapeAttr(pic.src) + '" alt="' + escapeAttr(pic.alt) + '" width="520" style="display:block;width:100%;height:auto;border:0;border-radius:12px;color:' + T.muted + ';font-size:12px" />',
    '<div style="margin-top:6px;font-size:11px;color:' + T.muted + ';line-height:1.4">' + escapeHtml(pic.caption) + '</div>',
    '</div>',
  ].join('')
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

/** Glass card. `accent` gives the lead card a gold top edge. */
export function emailCard(
  inner: string,
  opts: { accent?: boolean; padding?: string } = {},
): string {
  const accent = opts.accent ? `;border-top:2px solid ${T.gold}` : ''
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${T.card}" style="${emailGlassStyle()}${accent}">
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

/** Glass pill for facts under a headline (cargo, pieces, ready time). */
export function emailChip(text: string): string {
  return `<span style="display:inline-block;margin:0 6px 6px 0;background:rgba(255,255,255,.07);border:1px solid ${T.lineStrong};border-color:rgba(255,255,255,.18);color:${T.soft};font-size:10px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;padding:4px 9px;border-radius:999px">${escapeHtml(text)}</span>`
}

/**
 * The one gold button. Table-wrapped so the fill survives Outlook, and ink
 * text is forced so clients that recolour links cannot wash it out.
 */
export function emailButton(href: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:separate">
                <tr>
                  <td bgcolor="${T.gold}" style="background:${T.gold};background-image:linear-gradient(180deg,${T.goldLt},${T.gold});border-radius:12px;text-align:center;box-shadow:0 10px 24px rgba(201,162,39,.26),inset 0 1px 0 rgba(255,255,255,.38)">
                    <a href="${escapeAttr(href)}" style="display:inline-block;padding:13px 18px;font-family:${T.sans};font-size:13px;font-weight:700;line-height:1.25;color:${T.ink} !important;text-decoration:none;border-radius:12px">${escapeHtml(label)}</a>
                  </td>
                </tr>
              </table>`
}

/** Second-rank action: a glass pill, so the gold button stays the one focus. */
export function emailGhostButton(href: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:separate">
                <tr>
                  <td bgcolor="#1c1c1f" style="background:linear-gradient(180deg,rgba(255,255,255,.12),rgba(255,255,255,.04));border:1px solid ${T.lineStrong};border-color:rgba(255,255,255,.20);border-radius:12px;text-align:center">
                    <a href="${escapeAttr(href)}" style="display:inline-block;padding:12px 17px;font-family:${T.sans};font-size:13px;font-weight:600;line-height:1.25;color:${T.text} !important;text-decoration:none;border-radius:12px">${escapeHtml(label)}</a>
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
  /** Colour for the note under the value (defaults to muted). */
  valueNoteColor?: string
  highlight?: boolean
  first?: boolean
  strong?: boolean
}): string {
  const border = opts.first ? '' : `${emailDividerStyle('top')};`
  const labelColor = opts.highlight ? T.goldLt : T.text
  const detail = opts.detail?.trim()
    ? `<div style="margin-top:3px;font-size:12px;color:${T.muted};line-height:1.4">${escapeHtml(opts.detail.trim())}</div>`
    : ''
  // "14:47 EST (18:47 Z)" — the bracketed Zulu time gets its own line, so a
  // narrow phone column never breaks it in the middle.
  const split = /^(.*\S)\s+(\([^()]+\))$/.exec(opts.value.trim())
  const main = split ? split[1]! : opts.value
  const aside = split
    ? `<div style="margin-top:2px;font-size:11px;color:${T.sub};line-height:1.35;font-family:${T.mono};white-space:nowrap">${escapeHtml(split[2]!)}</div>`
    : ''
  const note = opts.valueNote?.trim()
    ? `<div style="margin-top:3px;font-size:11px;color:${opts.valueNoteColor ?? T.muted};line-height:1.35;font-family:${T.mono}">${escapeHtml(opts.valueNote.trim())}</div>`
    : ''
  return `<tr>
        <td style="padding:11px 0;${border}vertical-align:top;width:56%">
          <div style="font-size:13px;font-weight:${opts.strong ? 700 : 600};color:${labelColor};line-height:1.35;word-break:break-word">${escapeHtml(opts.label)}</div>
          ${detail}
        </td>
        <td style="padding:11px 0;${border}vertical-align:top;text-align:right;width:44%">
          <div style="font-family:${T.mono};font-size:13px;font-weight:${opts.strong ? 700 : 600};color:${opts.highlight ? T.goldLt : T.text};line-height:1.35;word-break:break-word">${escapeHtml(main)}</div>
          ${aside}
          ${note}
        </td>
      </tr>`
}

/** A pickup or drop-off block (ETA sheet, invoice). */
export type EmailStop = {
  kind: 'pickup' | 'dropoff'
  /** Short pill e.g. FBO, DOCK ADDRESS */
  placeBadge?: string | null
  title: string
  addressLines: string[]
  footer?: string | null
}

/** Full-width stop card — gold kind pill, glass place badge, address lines. */
export function emailStopCard(stop: EmailStop): string {
  const kind = stop.kind === 'pickup' ? 'PICKUP' : 'DROP-OFF'
  const badge = stop.placeBadge?.trim()
  const lines = stop.addressLines.map((l) => l.trim()).filter(Boolean)
  return emailCard(
    `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
              <tr>
                <td style="padding:0;vertical-align:middle">
                  <span style="display:inline-block;background:${T.gold};color:${T.ink};font-size:10px;font-weight:700;letter-spacing:0.12em;padding:5px 9px;border-radius:999px">${kind}</span>
                </td>
                ${
                  badge
                    ? `<td style="padding:0 0 0 6px;vertical-align:middle">
                  <span style="display:inline-block;background:rgba(255,255,255,.07);border:1px solid ${T.lineStrong};border-color:rgba(255,255,255,.18);color:${T.soft};font-size:10px;font-weight:700;letter-spacing:0.12em;padding:4px 9px;border-radius:999px">${escapeHtml(badge)}</span>
                </td>`
                    : ''
                }
              </tr>
            </table>
            <div style="margin-top:12px;font-size:16px;font-weight:600;color:${T.text};line-height:1.35">${escapeHtml(stop.title)}</div>
            ${lines
              .map(
                (l) =>
                  `<div style="margin-top:4px;font-size:13px;color:${T.sub};line-height:1.45">${escapeHtml(l)}</div>`,
              )
              .join('')}
            ${
              stop.footer?.trim()
                ? `<div style="margin-top:10px;font-size:12px;color:${T.soft};line-height:1.45">${escapeHtml(stop.footer.trim())}</div>`
                : ''
            }`,
  )
}

/** Top bar: wordmark left, 24-hr ops line right. */
export function emailHeaderRow(
  opts: { logoUrl?: string | null; phone?: string | null } = {},
): string {
  const phone = escapeHtml(opts.phone?.trim() || BRAND_PHONE)
  return `          <tr>
            <td class="of-pad" style="padding:22px 20px 8px">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${T.card}" style="${emailGlassStyle()}">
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
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;background-image:${PAGE_GLOW};background-repeat:no-repeat">
${opts.rows}
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}
