/**
 * What the Admin invite tabs really hand to the email adapter. The adapter
 * here is the stand-in (nothing is sent): the test reads the message it was
 * given and checks subject, links, placeholders, and that it is the same
 * HTML the preview shows.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getMockSentEmails } from '@/adapters/email'
import {
  clientInviteEmailSubject,
  renderClientInviteEmailHtml,
} from '@/domain/clientInviteEmail'
import { emailImages, emailLinks, emailProblems } from '@/domain/inviteEmails'
import { DEFAULT_APP_PUBLIC_URL, appPublicUrl } from '@/lib/appUrl'
import { buildClientInviteTemplate, sendClientOnboardInvite } from '@/lib/clientInviteEmail'
import {
  defaultClientOnboardTemplate,
  renderClientOnboardEmailHtml,
  sendClientOnboardInvite as sendFromClientsPage,
} from '@/lib/clientOnboardEmail'
import { __resetOperatorInvitesForTests, getOperatorInvite } from '@/lib/operatorInviteStore'
import {
  renderShortNetworkInviteHtml,
  sendNetworkPacketInvite,
} from '@/lib/operatorNetworkInviteEmail'
import {
  defaultVendorPacketTemplate,
  renderVendorPacketEmailHtml,
  sendVendorPacketInvite,
} from '@/lib/vendorPacketEmail'

function lastSent() {
  const m = getMockSentEmails().at(-1)!
  return { to: m.to, subject: m.subject, html: m.html ?? '', text: m.text ?? '' }
}

/** Every web link and picture in the email is on this address (or the public site). */
function expectAllOn(base: string, html: string) {
  const web = [...emailLinks(html), ...emailImages(html)].filter((l) => /^https?:/.test(l))
  expect(web.length).toBeGreaterThan(1)
  for (const link of web) {
    expect(link === 'https://onflyair.com' || link.startsWith(`${base}/`), link).toBe(true)
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
  __resetOperatorInvitesForTests()
})

describe('Admin invite: client welcome', () => {
  it('sends a finished email that matches the preview', async () => {
    const result = await sendClientOnboardInvite({
      to: 'Ops@Northfield-MRO.test',
      companyName: 'Northfield MRO',
      recipientName: 'Dana',
      template: buildClientInviteTemplate({ companyName: 'Northfield MRO', recipientName: 'Dana' }),
    })
    const mail = lastSent()
    expect(mail.to).toBe('ops@northfield-mro.test')
    expect(mail.subject).toBe(clientInviteEmailSubject({ companyName: 'Northfield MRO' }))
    expect(mail.subject).toContain('Northfield MRO')
    expect(mail.html).toContain('Hello Dana,')
    expect(mail.html).toContain('Northfield MRO')
    expect(result.onboardUrl).toBe(`${appPublicUrl()}/client`)
    expect(emailLinks(mail.html)).toContain(`${appPublicUrl()}/client`)
    expect(emailProblems(mail, { appUrl: appPublicUrl() })).toEqual([])
    expectAllOn(appPublicUrl(), mail.html)
    // The Admin preview renders exactly this.
    expect(mail.html).toBe(
      renderClientInviteEmailHtml(
        buildClientInviteTemplate({ companyName: 'Northfield MRO', recipientName: 'Dana' }),
      ),
    )
  })

  it('reads well with only an email address', async () => {
    await sendClientOnboardInvite({ to: 'hello@northfield-mro.test' })
    const mail = lastSent()
    expect(mail.subject).toBe('Welcome to OnFly Air — complete your client setup')
    expect(mail.html).toContain('Hello,')
    expect(mail.html).toContain('your company')
    expect(emailProblems(mail, { appUrl: appPublicUrl() })).toEqual([])
  })
})

describe('Admin invite: operator network', () => {
  it('sends a finished email with the operator own form link', async () => {
    const result = await sendNetworkPacketInvite({
      to: 'Dispatch@Lakeshore-Air.test',
      companyName: 'Lakeshore Air',
    })
    const mail = lastSent()
    expect(mail.to).toBe('dispatch@lakeshore-air.test')
    expect(mail.subject).toBe('OnFly Air: join our operator network (Lakeshore Air)')
    expect(result.joinUrl).toBe(
      `${appPublicUrl()}/join/${result.token}?email=dispatch%40lakeshore-air.test&company=Lakeshore+Air`,
    )
    expect(emailLinks(mail.html)).toContain(result.joinUrl)
    expect(mail.text).toContain(result.joinUrl)
    expect(emailProblems(mail, { appUrl: appPublicUrl() })).toEqual([])
    expectAllOn(appPublicUrl(), mail.html)
    // Same HTML as the preview, with the real link in place of the sample one.
    expect(mail.html).toBe(
      renderShortNetworkInviteHtml({ companyName: 'Lakeshore Air', joinUrl: result.joinUrl }),
    )
    expect(mail.html).not.toContain('preview-token')
    // The invite is on file as sent, so the Admin list can show it.
    expect(getOperatorInvite(result.token)?.sent_at).toBeTruthy()
  })
})

describe('Admin invite: W-9 packet', () => {
  it('sends a finished email that matches the preview', async () => {
    const tpl = defaultVendorPacketTemplate()
    await sendVendorPacketInvite({ to: 'ap@harbor-lines.test', companyName: 'Harbor Lines', template: tpl })
    const mail = lastSent()
    expect(mail.subject).toBe('OnFly Air: W-9 and payment details (Harbor Lines)')
    expect(emailLinks(mail.html)).toContain(`${appPublicUrl()}/vendor`)
    expect(emailProblems(mail, { appUrl: appPublicUrl() })).toEqual([])
    expectAllOn(appPublicUrl(), mail.html)
    expect(mail.html).toBe(renderVendorPacketEmailHtml(tpl, 'Harbor Lines'))
  })
})

describe('Clients page invite', () => {
  it('sends the same welcome email Admin sends', async () => {
    const tpl = defaultClientOnboardTemplate()
    await sendFromClientsPage({ to: 'ops@northfield-mro.test', companyName: 'Northfield MRO', template: tpl })
    const mail = lastSent()
    expect(mail.subject).toBe(clientInviteEmailSubject({ companyName: 'Northfield MRO' }))
    expect(mail.html).toContain('Welcome to OnFly Air')
    expect(mail.html).toContain('background:#08080a')
    expect(mail.html).not.toContain('#f3f0e8')
    expect(emailProblems(mail, { appUrl: appPublicUrl() })).toEqual([])
    expect(mail.html).toBe(renderClientOnboardEmailHtml(tpl, 'Northfield MRO'))
  })
})

describe('the app address is one setting', () => {
  it('uses the built-in address when none is set', () => {
    expect(appPublicUrl()).toBe(DEFAULT_APP_PUBLIC_URL)
  })

  it('moves every invite link and picture when the address changes', async () => {
    vi.stubEnv('VITE_APP_URL', 'https://app.onflyair.com/')
    const NEW = 'https://app.onflyair.com'
    expect(appPublicUrl()).toBe(NEW)

    await sendClientOnboardInvite({ to: 'ops@northfield-mro.test', companyName: 'Northfield MRO' })
    let mail = lastSent()
    expect(emailLinks(mail.html)).toContain(`${NEW}/client`)
    expectAllOn(NEW, mail.html)
    expect(mail.html).not.toContain(DEFAULT_APP_PUBLIC_URL)

    const op = await sendNetworkPacketInvite({ to: 'dispatch@lakeshore-air.test' })
    mail = lastSent()
    expect(op.joinUrl.startsWith(`${NEW}/join/`)).toBe(true)
    expectAllOn(NEW, mail.html)
    expect(mail.html).not.toContain(DEFAULT_APP_PUBLIC_URL)

    await sendVendorPacketInvite({ to: 'ap@harbor-lines.test' })
    mail = lastSent()
    expect(emailLinks(mail.html)).toContain(`${NEW}/vendor`)
    expectAllOn(NEW, mail.html)
    expect(mail.html).not.toContain(DEFAULT_APP_PUBLIC_URL)
  })
})
