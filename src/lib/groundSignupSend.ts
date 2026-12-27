/**
 * Ground carrier sign-up — carrier side.
 *
 * Send the answers to OnFly dispatch by email. When email is not live (mock
 * adapter) or the send fails, say so and hand back a mailto link so the
 * carrier can send it from their own mail app. Kept apart from the directory
 * code so the public page stays small.
 */

import { createEmailAdapter, isLiveEmailConfigured, type EmailMessage } from '@/adapters/email'
import {
  GROUND_JOIN_PATH,
  groundSignupEmailSubject,
  groundSignupEmailText,
  groundSignupReviewPath,
  type GroundSignup,
} from '@/domain/groundSignup'
import { absoluteAppUrl } from '@/lib/appUrl'
import { dispatchAlertEmail } from '@/lib/dispatchNotify'

/** The sign-up link, absolute — what a dispatcher texts to a carrier. */
export function groundJoinUrl(): string {
  return absoluteAppUrl(GROUND_JOIN_PATH)
}

export type GroundSignupSend = {
  /** True only when the email adapter is live and accepted the message. */
  sent: boolean
  /** Why it was not sent — shown to the carrier in plain words. */
  reason: 'not_configured' | 'failed' | null
  to: string
  subject: string
  text: string
  /** Dispatcher link that opens the review card. */
  reviewUrl: string
  /** Opens the carrier's own mail app with the same message. */
  mailto: string
}

export type GroundSignupSendDeps = {
  emailLive: () => boolean
  send: (msg: EmailMessage) => Promise<{ id: string }>
  to: () => string
  absoluteUrl: (path: string) => string
}

const liveDeps: GroundSignupSendDeps = {
  emailLive: isLiveEmailConfigured,
  send: (msg) => createEmailAdapter().send(msg),
  to: dispatchAlertEmail,
  absoluteUrl: absoluteAppUrl,
}

export async function submitGroundSignup(
  signup: GroundSignup,
  deps: GroundSignupSendDeps = liveDeps,
): Promise<GroundSignupSend> {
  const to = deps.to()
  const subject = groundSignupEmailSubject(signup)
  const reviewUrl = deps.absoluteUrl(groundSignupReviewPath(signup))
  const text = groundSignupEmailText(signup, reviewUrl)
  const mailto = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`
  const base = { to, subject, text, reviewUrl, mailto }

  if (!deps.emailLive()) return { ...base, sent: false, reason: 'not_configured' }
  try {
    const res = await deps.send({ to, subject, text, reply_to: signup.email })
    // A mock adapter "succeeds" without sending anything — never count that.
    if (!res.id || res.id.startsWith('mock-')) {
      return { ...base, sent: false, reason: 'not_configured' }
    }
    return { ...base, sent: true, reason: null }
  } catch (e) {
    console.warn('[ground-signup] email to dispatch failed', e)
    return { ...base, sent: false, reason: 'failed' }
  }
}
