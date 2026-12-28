/**
 * W-9 packet invite — email (+ link) via EmailAdapter. Same dark glass shell
 * as every other OnFly email; link and logo come from the app's address.
 */

import { createEmailAdapter } from '@/adapters/email'
import { BRAND_PHONE } from '@/domain/brand'
import {
  renderButtonInviteHtml,
  renderButtonInviteText,
  vendorPacketInvite,
  vendorPacketSubject,
} from '@/domain/inviteEmails'
import { absoluteAppUrl } from '@/lib/appUrl'
import { resolveBrandLogoUrl } from '@/lib/clientInviteEmail'

export type VendorPacketInviteTemplate = {
  buttonText: string
  closingMessage: string
  phone: string
  packetUrl: string
}

export function defaultVendorPacketTemplate(
  overrides?: Partial<VendorPacketInviteTemplate>,
): VendorPacketInviteTemplate {
  const envUrl = import.meta.env?.VITE_VENDOR_PACKET_URL as string | undefined

  return {
    buttonText: 'Complete the W-9 form',
    closingMessage:
      'Please complete our short W-9 and banking form so we can set you up for payment: legal name, tax ID, remit address and bank details.',
    phone: BRAND_PHONE,
    packetUrl: envUrl?.trim() || absoluteAppUrl('/vendor'),
    ...overrides,
  }
}

function invite(tpl: VendorPacketInviteTemplate, companyName?: string) {
  return vendorPacketInvite({
    companyName,
    packetUrl: tpl.packetUrl,
    buttonText: tpl.buttonText,
    message: tpl.closingMessage,
    phone: tpl.phone,
    logoUrl: resolveBrandLogoUrl(),
  })
}

/** The same HTML for the Admin preview and the sent email. */
export function renderVendorPacketEmailHtml(
  tpl: VendorPacketInviteTemplate,
  companyName?: string,
): string {
  return renderButtonInviteHtml(invite(tpl, companyName))
}

export function renderVendorPacketEmailText(
  tpl: VendorPacketInviteTemplate,
  companyName?: string,
): string {
  return renderButtonInviteText(invite(tpl, companyName))
}

export async function sendVendorPacketInvite(opts: {
  to: string
  companyName?: string
  template?: VendorPacketInviteTemplate
}): Promise<{ to: string; id: string }> {
  const to = opts.to.trim().toLowerCase()
  if (!to.includes('@')) throw new Error('Valid email required')
  const tpl = opts.template ?? defaultVendorPacketTemplate()
  const email = createEmailAdapter()
  const result = await email.send({
    to,
    subject: vendorPacketSubject({ companyName: opts.companyName }),
    html: renderVendorPacketEmailHtml(tpl, opts.companyName),
    text: renderVendorPacketEmailText(tpl, opts.companyName),
  })
  return { to, id: result.id }
}
