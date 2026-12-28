/**
 * Short operator network invite: one note and one gold button that opens the
 * operator's own /join/:token form. Same dark glass shell as every other
 * OnFly email; the link and the logo both come from the app's address.
 */

import { createEmailAdapter } from '@/adapters/email'
import {
  operatorInvite,
  operatorInviteSubject,
  renderButtonInviteHtml,
  renderButtonInviteText,
} from '@/domain/inviteEmails'
import { appPublicUrl } from '@/lib/appUrl'
import { resolveBrandLogoUrl } from '@/lib/clientInviteEmail'
import {
  createOperatorInvite,
  markInviteSent,
} from '@/lib/operatorInviteStore'

export function joinPacketUrl(
  token: string,
  opts?: { email?: string; companyName?: string },
): string {
  const base = appPublicUrl()
  const path = `/join/${token}`
  const qs = new URLSearchParams()
  if (opts?.email?.trim()) qs.set('email', opts.email.trim().toLowerCase())
  if (opts?.companyName?.trim()) qs.set('company', opts.companyName.trim())
  const q = qs.toString()
  const full = q ? `${path}?${q}` : path
  return base ? `${base}${full}` : full
}

/** The same HTML for the Admin preview and the sent email. */
export function renderShortNetworkInviteHtml(opts: {
  companyName?: string
  joinUrl: string
  phone?: string
}): string {
  return renderButtonInviteHtml(
    operatorInvite({ ...opts, logoUrl: resolveBrandLogoUrl() }),
  )
}

export function renderShortNetworkInviteText(opts: {
  companyName?: string
  joinUrl: string
  phone?: string
}): string {
  return renderButtonInviteText(operatorInvite(opts))
}

export async function sendNetworkPacketInvite(opts: {
  to: string
  companyName?: string
}): Promise<{ id: string; to: string; joinUrl: string; token: string }> {
  const invite = createOperatorInvite({
    email: opts.to,
    company_name: opts.companyName,
  })
  const joinUrl = joinPacketUrl(invite.token, {
    email: invite.email,
    companyName: invite.company_name || undefined,
  })
  const email = createEmailAdapter()
  const company = opts.companyName?.trim()
  const { id } = await email.send({
    to: invite.email,
    subject: operatorInviteSubject({ companyName: company }),
    html: renderShortNetworkInviteHtml({
      companyName: company,
      joinUrl,
    }),
    text: renderShortNetworkInviteText({
      companyName: company,
      joinUrl,
    }),
  })
  markInviteSent(invite.token)
  return { id, to: invite.email, joinUrl, token: invite.token }
}
