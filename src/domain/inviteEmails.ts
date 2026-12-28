/**
 * Invite emails that are one short note and one gold button: the operator
 * network invite and the W-9 packet. Pure TypeScript, built on the same dark
 * glass shell as every other OnFly email (`emailShell.ts`), so the Admin
 * preview and the sent email are the same HTML.
 *
 * Also here: `emailProblems`, the check every invite passes before it is
 * sent (and in tests): a filled subject, no placeholder text left in, every
 * link absolute and on the app's own address.
 */

import { BRAND_EMAIL, BRAND_PHONE } from '@/domain/brand'
import {
  EMAIL_TOKENS as T,
  emailButton,
  emailCard,
  emailDocument,
  emailFooterRow,
  emailHeaderRow,
  emailRow,
  escapeAttr,
  escapeHtml,
} from '@/domain/emailShell'

export type ButtonInvite = {
  /** Browser tab / preview title. */
  title: string
  /** Big line at the top of the card. */
  heading: string
  /** "Hi Lakeshore Air," */
  greeting: string
  /** Body paragraphs, plain text. */
  paragraphs: string[]
  buttonText: string
  /** Absolute link the button opens. */
  url: string
  /** Absolute URL of the wordmark. Blank shows the text wordmark. */
  logoUrl?: string
  phone?: string
  supportEmail?: string
  /** Smallest line at the bottom: why they got this. */
  disclosure: string
}

/** One note, one gold button, a copyable link, a way to reach a person. */
export function renderButtonInviteHtml(inv: ButtonInvite): string {
  const phone = inv.phone?.trim() || BRAND_PHONE
  const support = inv.supportEmail?.trim() || BRAND_EMAIL
  const telDigits = phone.replace(/\D/g, '')
  const telHref = telDigits.length === 10 ? `+1${telDigits}` : `+${telDigits}`
  const para = `margin:0 0 14px;font-size:15px;line-height:1.65;color:${T.soft}`

  const note = [
    `<h1 class="of-po" style="margin:0 0 16px;font-size:26px;line-height:1.2;color:${T.text};font-weight:600;letter-spacing:-0.02em">${escapeHtml(inv.heading)}</h1>`,
    `<p style="margin:0 0 14px;font-size:16px;line-height:1.55;color:${T.text}">${escapeHtml(inv.greeting)}</p>`,
    ...inv.paragraphs.map((p, i) =>
      i === inv.paragraphs.length - 1
        ? `<p style="margin:0;font-size:15px;line-height:1.65;color:${T.soft}">${escapeHtml(p)}</p>`
        : `<p style="${para}">${escapeHtml(p)}</p>`,
    ),
  ].join('\n                    ')

  const cta = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                      <tr><td align="center">${emailButton(inv.url, inv.buttonText)}</td></tr>
                    </table>
                    <p style="margin:14px 0 0;font-size:12px;line-height:1.5;color:${T.muted};word-break:break-all;text-align:center">
                      Button not working? Copy this link:<br/>
                      <a href="${escapeAttr(inv.url)}" style="color:${T.goldLt};text-decoration:underline">${escapeHtml(inv.url)}</a>
                    </p>`

  const questions = `<p style="margin:0;font-size:15px;line-height:1.65;color:${T.soft}">
                      Questions? Reply to this email or call
                      <a href="tel:${escapeAttr(telHref)}" style="color:${T.goldLt};text-decoration:none;font-weight:700">${escapeHtml(phone)}</a>.
                    </p>`

  const rows = [
    emailHeaderRow({ logoUrl: inv.logoUrl, phone }),
    emailRow(emailCard(note, { padding: '22px 20px' }), '8px 20px 12px'),
    emailRow(emailCard(cta, { accent: true, padding: '20px 18px' }), '0 20px 12px'),
    emailRow(emailCard(questions, { padding: '18px 20px' }), '0 20px 22px'),
    emailFooterRow({ phone, supportEmail: support, disclosure: inv.disclosure }),
  ].join('\n')

  return emailDocument({ title: inv.title, rows })
}

export function renderButtonInviteText(inv: ButtonInvite): string {
  const phone = inv.phone?.trim() || BRAND_PHONE
  const support = inv.supportEmail?.trim() || BRAND_EMAIL
  return [
    'OnFly Air',
    '',
    inv.heading,
    '',
    inv.greeting,
    '',
    ...inv.paragraphs.flatMap((p) => [p, '']),
    `${inv.buttonText}: ${inv.url}`,
    '',
    `Questions? Reply to this email or call ${phone}.`,
    '',
    `${phone} · ${support}`,
    '',
    inv.disclosure,
  ].join('\n')
}

/* ── Operator network invite ─────────────────────────────────────────── */

export type OperatorInviteInput = {
  companyName?: string
  /** Absolute link to the operator's own packet form. */
  joinUrl: string
  logoUrl?: string
  phone?: string
}

export function operatorInviteSubject(opts: { companyName?: string }): string {
  const company = opts.companyName?.trim()
  return company
    ? `OnFly Air: join our operator network (${company})`
    : 'OnFly Air: join our operator network'
}

export function operatorInvite(opts: OperatorInviteInput): ButtonInvite {
  const company = opts.companyName?.trim()
  return {
    title: 'Join the OnFly Air operator network',
    heading: 'Join our operator network',
    greeting: company ? `Hi ${company} team,` : 'Hi,',
    paragraphs: [
      'We would like to add you to our Part 135 network. OnFly Air arranges time-critical air freight and charter, and our dispatchers are pilots.',
      'It is one short form: upload your charter certificate, D085 and insurance certificate, tell us how to reach you for trip offers, and add your payment details.',
    ],
    buttonText: 'Open the network form',
    url: opts.joinUrl,
    logoUrl: opts.logoUrl,
    phone: opts.phone,
    disclosure: company
      ? `You received this because OnFly Air invited ${company} to its operator network.`
      : 'You received this because OnFly Air invited you to its operator network.',
  }
}

/* ── W-9 packet ──────────────────────────────────────────────────────── */

export type VendorPacketInput = {
  companyName?: string
  packetUrl: string
  buttonText?: string
  /** The one paragraph asking for the packet. */
  message?: string
  logoUrl?: string
  phone?: string
}

export function vendorPacketSubject(opts: { companyName?: string }): string {
  const company = opts.companyName?.trim()
  return company ? `OnFly Air: W-9 and payment details (${company})` : 'OnFly Air: W-9 and payment details'
}

export function vendorPacketInvite(opts: VendorPacketInput): ButtonInvite {
  const company = opts.companyName?.trim()
  return {
    title: 'OnFly Air W-9 and payment details',
    heading: 'W-9 and payment details',
    greeting: company ? `Hi ${company} team,` : 'Hi,',
    paragraphs: [
      opts.message?.trim() ||
        'Please complete our short W-9 and banking form so we can set you up for payment: legal name, tax ID, remit address and bank details.',
    ],
    buttonText: opts.buttonText?.trim() || 'Complete the W-9 form',
    url: opts.packetUrl,
    logoUrl: opts.logoUrl,
    phone: opts.phone,
    disclosure: 'You received this because OnFly Air pays you and needs your details on file.',
  }
}

/* ── The check every invite passes before it is sent ─────────────────── */

/** Every http(s) link an email opens (href values), in order, without repeats. */
export function emailLinks(html: string): string[] {
  const out: string[] = []
  for (const m of html.matchAll(/href="([^"]*)"/g)) {
    const href = m[1]!.replace(/&amp;/g, '&')
    if (!out.includes(href)) out.push(href)
  }
  return out
}

/** Every picture an email loads (img src values). */
export function emailImages(html: string): string[] {
  const out: string[] = []
  for (const m of html.matchAll(/<img[^>]*\ssrc="([^"]*)"/g)) {
    const src = m[1]!.replace(/&amp;/g, '&')
    if (!out.includes(src)) out.push(src)
  }
  return out
}

const PLACEHOLDER_PATTERNS: [RegExp, string][] = [
  [/\bundefined\b/, 'the word "undefined"'],
  [/\bnull\b/, 'the word "null"'],
  [/\bNaN\b/, '"NaN"'],
  [/\[object Object\]/, '"[object Object]"'],
  [/\{\{[^}]*\}\}/, 'a {{ }} placeholder'],
  [/\$\{[^}]*\}/, 'a ${ } placeholder'],
  [/%[A-Z_]{3,}%/, 'a %NAME% placeholder'],
  [/\bTODO\b|\bTBD\b|\bLorem ipsum\b/i, 'draft text'],
  [/preview-token/, 'the preview link'],
]

/**
 * What is wrong with an email about to be sent. Empty means it is ready.
 * `appUrl` is the app's own address; a button or picture pointing anywhere
 * else (or at this computer) would not open for the person receiving it.
 * `allowHosts` are other sites the email may link to (the marketing site).
 */
export function emailProblems(
  email: { subject: string; html: string; text?: string | null },
  opts: { appUrl: string; allowHosts?: string[] },
): string[] {
  const problems: string[] = []
  const subject = email.subject.trim()
  if (!subject) problems.push('The subject is empty.')

  const visible = email.html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
  const haystacks: [string, string][] = [
    ['subject', subject],
    ['email', visible],
    ['plain-text copy', email.text ?? ''],
  ]
  for (const [where, text] of haystacks) {
    for (const [re, what] of PLACEHOLDER_PATTERNS) {
      if (re.test(text)) problems.push(`The ${where} still has ${what} in it.`)
    }
  }

  let appHost = ''
  try {
    const u = new URL(opts.appUrl)
    appHost = u.host
    if (u.protocol !== 'https:') problems.push('The app address is not a secure (https) address.')
    if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(u.host)) {
      problems.push('The app address is this computer, so links would not open for anyone else.')
    }
  } catch {
    problems.push('The app address is not set.')
  }
  const allowed = new Set([appHost, 'onflyair.com', 'www.onflyair.com', ...(opts.allowHosts ?? [])])

  const check = (kind: 'link' | 'picture', value: string) => {
    if (!value.trim()) {
      problems.push(`A ${kind} is empty.`)
      return
    }
    if (kind === 'link' && /^(mailto:|tel:)/i.test(value)) return
    let u: URL
    try {
      u = new URL(value)
    } catch {
      problems.push(`A ${kind} is not a full address: ${value}`)
      return
    }
    if (u.protocol !== 'https:') problems.push(`A ${kind} is not secure (https): ${value}`)
    if (!allowed.has(u.host)) problems.push(`A ${kind} points at another site: ${value}`)
  }
  for (const href of emailLinks(email.html)) check('link', href)
  for (const src of emailImages(email.html)) check('picture', src)

  return [...new Set(problems)]
}
