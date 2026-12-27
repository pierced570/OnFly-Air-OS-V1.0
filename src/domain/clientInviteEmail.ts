/**
 * Client setup invite email — welcome + /client form link.
 * Pure TypeScript (no React / adapters). Same dark glass shell as every
 * other client email (`emailShell.ts`).
 */

export {
  BRAND_EMAIL,
  BRAND_LOGO_PATH,
  BRAND_MARK_PATH,
  BRAND_PHONE,
  BRAND_TAGLINE,
} from '@/domain/brand'
import {
  BRAND_EMAIL,
  BRAND_PHONE,
  BRAND_TAGLINE,
} from '@/domain/brand'
import {
  EMAIL_TOKENS as T,
  emailButton,
  emailCard,
  emailDocument,
  emailFooterRow,
  emailGlassStyle,
  emailRow,
  escapeAttr,
  escapeHtml,
} from '@/domain/emailShell'

export type ClientInviteTemplate = {
  recipientName?: string
  companyName?: string
  buttonText: string
  onboardUrl: string
  /** Absolute URL to brand mark (email clients need a full URL). */
  logoUrl: string
  /** Absolute URL to full wordmark — preferred in header when set. */
  fullLogoUrl?: string
  phone: string
  supportEmail: string
  tagline: string
  /** Thank-you / value prop under the greeting */
  intro: string
  /** After CTA — portal / tracking benefits */
  closingMessage: string
}

export function defaultClientInviteTemplate(
  overrides?: Partial<ClientInviteTemplate>,
): ClientInviteTemplate {
  return {
    buttonText: 'Complete your client setup',
    onboardUrl: '/client',
    logoUrl: '',
    fullLogoUrl: '',
    phone: BRAND_PHONE,
    supportEmail: BRAND_EMAIL,
    tagline: BRAND_TAGLINE,
    intro:
      "Thank you for choosing OnFly Air. When freight can't wait, we arrange the aircraft — a vetted Part 135 carrier network, pilot-led dispatch, and ETAs you can hold us to.",
    closingMessage:
      'Once your profile is in, your team can request trips from the portal, follow live status on every shipment, and receive delivery confirmations automatically.',
    ...overrides,
  }
}

export function clientInviteEmailSubject(opts: {
  companyName?: string
}): string {
  const company = opts.companyName?.trim()
  return company
    ? `Welcome to OnFly Air — complete your setup (${company})`
    : 'Welcome to OnFly Air — complete your client setup'
}

export function renderClientInviteEmailText(tpl: ClientInviteTemplate): string {
  const greet = tpl.recipientName?.trim()
    ? `Hello ${tpl.recipientName.trim()},`
    : 'Hello,'
  const company = tpl.companyName?.trim() || 'your company'
  const setupPara = `This setup is for ${company}. It takes a few minutes and puts your contacts, billing, and routing preferences on file — so when you need us, we quote first and ask questions never.`
  return [
    'ONFLY Air',
    tpl.tagline,
    '',
    'Welcome to OnFly Air',
    '',
    greet,
    '',
    tpl.intro,
    '',
    setupPara,
    '',
    `${tpl.buttonText}: ${tpl.onboardUrl}`,
    '',
    tpl.closingMessage,
    '',
    `Questions? Reply to this email or call ${tpl.phone} — you'll get a dispatcher, not a phone tree.`,
    '',
    `${tpl.phone} · ${tpl.supportEmail}`,
    '',
    `You received this because ${company} is being set up as an OnFly Air client.`,
  ].join('\n')
}

/** Branded HTML on the shared dark glass shell: wordmark, welcome, one gold CTA. */
export function renderClientInviteEmailHtml(tpl: ClientInviteTemplate): string {
  const greet = tpl.recipientName?.trim()
    ? `Hello ${escapeHtml(tpl.recipientName.trim())},`
    : 'Hello,'
  const company = tpl.companyName?.trim() || 'your company'
  const companyEsc = escapeHtml(company)
  const logoSrc = (tpl.fullLogoUrl || tpl.logoUrl).trim()
  const logoBlock = logoSrc
    ? `<img src="${escapeAttr(logoSrc)}" width="200" alt="OnFly Air" style="display:block;margin:0 auto;border:0;max-width:200px;height:auto;background:transparent" />`
    : `<div style="font-size:20px;line-height:1.1;font-weight:800;letter-spacing:0.14em"><span style="color:${T.gold}">ONFLY</span> <span style="color:${T.text}">AIR</span></div>`
  const telDigits = tpl.phone.replace(/\D/g, '')
  const telHref = telDigits.length === 10 ? `+1${telDigits}` : `+${telDigits}`
  const para = `margin:0 0 14px;font-size:15px;line-height:1.65;color:${T.soft}`

  // Centred brand block — this is a first-contact email, so the logo leads.
  const brandRow = `          <tr>
            <td class="of-pad" style="padding:22px 20px 8px">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${T.card}" style="${emailGlassStyle()}">
                <tr>
                  <td align="center" style="padding:24px 18px 20px;text-align:center">
                    ${logoBlock}
                    <div style="margin-top:12px;font-size:10px;letter-spacing:0.18em;color:${T.gold};font-weight:600">
                      ${escapeHtml(tpl.tagline)}
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>`

  const welcome = `<h1 class="of-po" style="margin:0 0 16px;font-size:28px;line-height:1.2;color:${T.text};font-weight:600;letter-spacing:-0.03em">
                      Welcome to OnFly Air
                    </h1>
                    <p style="margin:0 0 14px;font-size:16px;line-height:1.55;color:${T.text}">${greet}</p>
                    <p style="${para}">
                      ${escapeHtml(tpl.intro)}
                    </p>
                    <p style="margin:0;font-size:15px;line-height:1.65;color:${T.soft}">
                      This setup is for <strong style="color:${T.text}">${companyEsc}</strong>. It takes a few minutes and puts your contacts, billing, and routing preferences on file — so when you need us, we quote first and ask questions never.
                    </p>`

  const cta = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                      <tr><td align="center">${emailButton(tpl.onboardUrl, tpl.buttonText)}</td></tr>
                    </table>
                    <p style="margin:14px 0 0;font-size:12px;line-height:1.5;color:${T.muted};word-break:break-all;text-align:center">
                      Button not working? Copy this link:<br/>
                      <a href="${escapeAttr(tpl.onboardUrl)}" style="color:${T.goldLt};text-decoration:underline">${escapeHtml(tpl.onboardUrl)}</a>
                    </p>`

  const closing = `<p style="${para}">
                      ${escapeHtml(tpl.closingMessage)}
                    </p>
                    <p style="margin:0;font-size:15px;line-height:1.65;color:${T.soft}">
                      Questions? Reply to this email or call
                      <a href="tel:${escapeAttr(telHref)}" style="color:${T.goldLt};text-decoration:none;font-weight:700">${escapeHtml(tpl.phone)}</a>
                      — you&apos;ll get a dispatcher, not a phone tree.
                    </p>`

  const rows = [
    brandRow,
    emailRow(emailCard(welcome, { padding: '22px 20px' }), '8px 20px 12px'),
    emailRow(emailCard(cta, { accent: true, padding: '20px 18px' }), '0 20px 12px'),
    emailRow(emailCard(closing, { padding: '20px' }), '0 20px 22px'),
    emailFooterRow({
      phone: tpl.phone,
      supportEmail: tpl.supportEmail,
      disclosure: `You received this because ${company} is being set up as an OnFly Air client.`,
    }),
  ].join('\n')

  return emailDocument({ title: 'Welcome to OnFly Air', rows })
}
