import { describe, expect, it } from 'vitest'
import {
  emailImages,
  emailLinks,
  emailProblems,
  operatorInvite,
  operatorInviteSubject,
  renderButtonInviteHtml,
  renderButtonInviteText,
  vendorPacketInvite,
  vendorPacketSubject,
} from '@/domain/inviteEmails'

const APP = 'https://app.onflyair.com'

function operatorEmail(company?: string) {
  const inv = operatorInvite({
    companyName: company,
    joinUrl: `${APP}/join/abc123def456?email=ops%40lakeshore.test&company=Lakeshore+Air`,
    logoUrl: `${APP}/brand/onfly-logo.png`,
  })
  return {
    subject: operatorInviteSubject({ companyName: company }),
    html: renderButtonInviteHtml(inv),
    text: renderButtonInviteText(inv),
  }
}

describe('operator network invite', () => {
  it('fills the subject and greeting with the company name', () => {
    const mail = operatorEmail('Lakeshore Air')
    expect(mail.subject).toBe('OnFly Air: join our operator network (Lakeshore Air)')
    expect(mail.html).toContain('Hi Lakeshore Air team,')
    expect(mail.text).toContain('Hi Lakeshore Air team,')
  })

  it('reads well with no company name', () => {
    const mail = operatorEmail()
    expect(mail.subject).toBe('OnFly Air: join our operator network')
    expect(mail.html).toContain('Hi,')
    expect(emailProblems(mail, { appUrl: APP })).toEqual([])
  })

  it('uses the dark glass shell with one gold button, never the old cream card', () => {
    const { html } = operatorEmail('Lakeshore Air')
    expect(html).toContain('background:#08080a')
    expect(html).toContain('background:#141416')
    expect(html.split('bgcolor="#c9a227"').length - 1).toBe(1)
    expect(html).not.toContain('#f3f0e8')
    expect(html).not.toContain('background:#ffffff')
    expect(html).not.toContain('wp-content')
  })

  it('points the button, the copy link and the logo at the app address', () => {
    const mail = operatorEmail('Lakeshore Air')
    const links = emailLinks(mail.html)
    const join = `${APP}/join/abc123def456?email=ops%40lakeshore.test&company=Lakeshore+Air`
    expect(links).toContain(join)
    expect(links.filter((l) => l.startsWith('https://'))).toEqual([join, 'https://onflyair.com'])
    expect(emailImages(mail.html)).toEqual([`${APP}/brand/onfly-logo.png`])
    expect(mail.text).toContain(`Open the network form: ${join}`)
    expect(emailProblems(mail, { appUrl: APP })).toEqual([])
  })

  it('says trip offer, never bid', () => {
    const mail = operatorEmail('Lakeshore Air')
    expect(mail.html).toContain('trip offers')
    expect(mail.html.toLowerCase()).not.toMatch(/\bbids?\b/)
    expect(mail.text.toLowerCase()).not.toMatch(/\bbids?\b/)
  })

  it('escapes a company name that carries markup', () => {
    const inv = operatorInvite({ companyName: 'A<b>&Co', joinUrl: `${APP}/join/t` })
    const html = renderButtonInviteHtml(inv)
    expect(html).toContain('Hi A&lt;b&gt;&amp;Co team,')
    expect(html).not.toContain('<b>&Co')
  })
})

describe('W-9 packet invite', () => {
  const inv = vendorPacketInvite({
    companyName: 'Harbor Freight Lines',
    packetUrl: `${APP}/vendor`,
    logoUrl: `${APP}/brand/onfly-logo.png`,
  })
  const mail = {
    subject: vendorPacketSubject({ companyName: 'Harbor Freight Lines' }),
    html: renderButtonInviteHtml(inv),
    text: renderButtonInviteText(inv),
  }

  it('has a filled subject, the form link and no placeholders', () => {
    expect(mail.subject).toBe('OnFly Air: W-9 and payment details (Harbor Freight Lines)')
    expect(emailLinks(mail.html)).toContain(`${APP}/vendor`)
    expect(mail.text).toContain(`Complete the W-9 form: ${APP}/vendor`)
    expect(emailProblems(mail, { appUrl: APP })).toEqual([])
  })

  it('is on the dark glass shell', () => {
    expect(mail.html).toContain('background:#08080a')
    expect(mail.html).not.toContain('#f3f0e8')
  })
})

describe('emailProblems', () => {
  const good = operatorEmail('Lakeshore Air')

  it('passes a finished email', () => {
    expect(emailProblems(good, { appUrl: APP })).toEqual([])
  })

  it('catches an empty subject', () => {
    expect(emailProblems({ ...good, subject: '  ' }, { appUrl: APP })).toContain('The subject is empty.')
  })

  it('catches placeholder text in the subject, the email and the plain-text copy', () => {
    expect(emailProblems({ ...good, subject: 'Welcome undefined' }, { appUrl: APP }).join(' ')).toMatch(/subject still has/)
    expect(
      emailProblems({ ...good, html: good.html.replace('Hi Lakeshore Air team,', 'Hi {{company}} team,') }, { appUrl: APP }).join(' '),
    ).toMatch(/placeholder/)
    expect(emailProblems({ ...good, text: 'Open: [object Object]' }, { appUrl: APP }).join(' ')).toMatch(/plain-text copy/)
  })

  it('catches the preview link going out in a real email', () => {
    const inv = operatorInvite({ joinUrl: `${APP}/join/preview-token` })
    const problems = emailProblems(
      { subject: 'x', html: renderButtonInviteHtml(inv), text: renderButtonInviteText(inv) },
      { appUrl: APP },
    )
    expect(problems.join(' ')).toMatch(/preview link/)
  })

  it('catches a link that is not a full address', () => {
    const inv = operatorInvite({ joinUrl: '/join/abc' })
    const problems = emailProblems({ subject: 'x', html: renderButtonInviteHtml(inv) }, { appUrl: APP })
    expect(problems).toContain('A link is not a full address: /join/abc')
  })

  it('catches links and pictures that point at another site', () => {
    const inv = operatorInvite({
      joinUrl: 'https://onfly-preview.vercel.app/join/abc',
      logoUrl: 'https://somewhere-else.test/logo.png',
    })
    const problems = emailProblems({ subject: 'x', html: renderButtonInviteHtml(inv) }, { appUrl: APP })
    expect(problems).toContain('A link points at another site: https://onfly-preview.vercel.app/join/abc')
    expect(problems).toContain('A picture points at another site: https://somewhere-else.test/logo.png')
  })

  it('catches an app address that only works on this computer', () => {
    const inv = operatorInvite({ joinUrl: 'http://localhost:5173/join/abc' })
    const problems = emailProblems({ subject: 'x', html: renderButtonInviteHtml(inv) }, { appUrl: 'http://localhost:5173' })
    expect(problems.join(' ')).toMatch(/this computer/)
    expect(problems.join(' ')).toMatch(/not secure/)
  })

  it('lets mailto and tel links through', () => {
    expect(emailLinks(good.html).some((l) => l.startsWith('mailto:'))).toBe(true)
    expect(emailLinks(good.html).some((l) => l.startsWith('tel:'))).toBe(true)
    expect(emailProblems(good, { appUrl: APP })).toEqual([])
  })
})
