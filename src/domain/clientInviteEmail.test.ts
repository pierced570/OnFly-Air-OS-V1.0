import { describe, expect, it } from 'vitest'
import {
  BRAND_TAGLINE,
  clientInviteEmailSubject,
  defaultClientInviteTemplate,
  renderClientInviteEmailHtml,
  renderClientInviteEmailText,
} from '@/domain/clientInviteEmail'
import { sendClientOnboardInvite } from '@/lib/clientInviteEmail'
import { getMockSentEmails } from '@/adapters/email'

describe('client invite email', () => {
  it('renders welcome copy + full logo + form CTA without operator/cost language', () => {
    const tpl = defaultClientInviteTemplate({
      onboardUrl: 'https://app.onflyair.com/client',
      logoUrl: 'https://app.onflyair.com/brand/onfly-mark.png',
      fullLogoUrl: 'https://app.onflyair.com/brand/onfly-logo.png',
      companyName: 'Acme MRO',
      recipientName: 'Jordan',
    })
    const html = renderClientInviteEmailHtml(tpl)
    const text = renderClientInviteEmailText(tpl)
    expect(html).toContain('Welcome to OnFly Air')
    expect(html).toContain('https://app.onflyair.com/client')
    expect(html).toContain('https://app.onflyair.com/brand/onfly-logo.png')
    expect(html).toContain('Complete your client setup')
    expect(html).toContain('Acme MRO')
    expect(html).toContain('Hello Jordan')
    expect(html).toContain('When freight can\'t wait')
    expect(html).toContain('quote first and ask questions never')
    expect(html).toContain('dispatcher, not a phone tree')
    expect(html).toContain(BRAND_TAGLINE)
    expect(html.split(BRAND_TAGLINE).length - 1).toBe(1)
    expect(html.toLowerCase()).not.toContain('asap aircraft services')
    expect(html).toContain('Button not working?')
    expect(html).toContain('vetted Part 135')
    expect(html.toLowerCase()).not.toContain(' bidding')
    expect(html.toLowerCase()).not.toContain('vendor cost')
    expect(html.toLowerCase()).not.toContain('operator name')
    expect(html.toLowerCase()).not.toMatch(/\bbid\b/)
    // Dark glass shell — no cream left.
    expect(html).toContain('background:#08080a')
    expect(html).toContain('background:#141416')
    expect(html).toContain('href="tel:+18585297860"')
    expect(html).not.toContain('background:#ebe6d8')
    expect(html).not.toContain('background:#f7f2e3')
    expect(html.split('bgcolor="#c9a227"').length - 1).toBe(1)
    expect(text).toContain('Welcome to OnFly Air')
    expect(text).toContain('https://app.onflyair.com/client')
    expect(text).toContain(BRAND_TAGLINE)
    expect(clientInviteEmailSubject({ companyName: 'Acme MRO' })).toMatch(
      /Acme MRO/,
    )
  })

  it('sends via email adapter', async () => {
    const before = getMockSentEmails().length
    const result = await sendClientOnboardInvite({
      to: 'ops@acme.example',
      companyName: 'Acme MRO',
      template: {
        onboardUrl: 'https://app.test/client',
        fullLogoUrl: 'https://app.test/brand/onfly-logo.png',
      },
    })
    expect(result.to).toBe('ops@acme.example')
    expect(result.onboardUrl).toBe('https://app.test/client')
    expect(getMockSentEmails().length).toBe(before + 1)
    const last = getMockSentEmails().at(-1)!
    expect(last.subject).toMatch(/Welcome to OnFly Air/)
    expect(last.subject).toMatch(/Acme MRO/)
    expect(last.html).toContain('https://app.test/client')
    expect(last.html).toContain('onfly-logo.png')
    expect(last.text).toContain('Welcome to OnFly Air')
  })

  it('rejects invalid email', async () => {
    await expect(
      sendClientOnboardInvite({ to: 'not-an-email' }),
    ).rejects.toThrow(/Valid email/)
  })
})
