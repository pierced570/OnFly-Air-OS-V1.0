/**
 * Client setup invite from the Clients page — email (+ optional text) via
 * adapters. It is the same welcome email Admin sends (dark glass shell), so a
 * client gets one look whichever screen the invite came from.
 * Public form lives at /client (not the portal).
 */

import { BRAND_PHONE } from '@/domain/brand'
import {
  clientInviteEmailSubject,
  renderClientInviteEmailHtml,
  renderClientInviteEmailText,
} from '@/domain/clientInviteEmail'
import { createCommsAdapter } from '@/adapters/comms'
import { createEmailAdapter } from '@/adapters/email'
import {
  buildClientInviteTemplate,
  resolveClientOnboardUrl,
} from '@/lib/clientInviteEmail'

export type ClientOnboardInviteTemplate = {
  buttonText: string
  phone: string
  onboardUrl: string
}

export function defaultClientOnboardTemplate(
  overrides?: Partial<ClientOnboardInviteTemplate>,
): ClientOnboardInviteTemplate {
  return {
    buttonText: 'Complete your client setup',
    phone: BRAND_PHONE,
    onboardUrl: resolveClientOnboardUrl(),
    ...overrides,
  }
}

function welcome(tpl: ClientOnboardInviteTemplate, companyName?: string) {
  return buildClientInviteTemplate({
    companyName: companyName?.trim() || undefined,
    onboardUrl: tpl.onboardUrl,
    buttonText: tpl.buttonText,
    phone: tpl.phone,
  })
}

/** The same HTML for the preview and the sent email. */
export function renderClientOnboardEmailHtml(
  tpl: ClientOnboardInviteTemplate,
  companyName?: string,
): string {
  return renderClientInviteEmailHtml(welcome(tpl, companyName))
}

export function renderClientOnboardEmailText(
  tpl: ClientOnboardInviteTemplate,
  companyName?: string,
): string {
  return renderClientInviteEmailText(welcome(tpl, companyName))
}

export async function sendClientOnboardInvite(opts: {
  to: string
  companyName?: string
  cell?: string
  /** email (default), sms, or both */
  channel?: 'email' | 'sms' | 'both'
  template?: ClientOnboardInviteTemplate
}): Promise<{ to: string; id: string; smsId?: string }> {
  const to = opts.to.trim().toLowerCase()
  const channel = opts.channel ?? 'email'
  const tpl = opts.template ?? defaultClientOnboardTemplate()
  const subject = clientInviteEmailSubject({ companyName: opts.companyName })

  let id = ''
  if (channel === 'email' || channel === 'both') {
    if (!to.includes('@')) throw new Error('Valid email required')
    const email = createEmailAdapter()
    const result = await email.send({
      to,
      subject,
      html: renderClientOnboardEmailHtml(tpl, opts.companyName),
      text: renderClientOnboardEmailText(tpl, opts.companyName),
    })
    id = result.id
  }

  let smsId: string | undefined
  if ((channel === 'sms' || channel === 'both') && opts.cell?.trim()) {
    const comms = createCommsAdapter()
    const body = `OnFly Air: please complete client setup ${tpl.onboardUrl} — questions ${tpl.phone}`
    const result = await comms.send({
      channel: 'sms',
      to: opts.cell.trim(),
      body,
    })
    smsId = result.id
    if (!id) id = result.id
  }

  if (!id && channel === 'sms' && !opts.cell?.trim()) {
    throw new Error('Cell number required for SMS invite')
  }
  if (!id) throw new Error('Nothing sent — provide email and/or cell')

  return { to, id, smsId }
}
