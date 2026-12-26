import { describe, expect, it } from 'vitest'
import {
  EMAIL_TOKENS,
  emailButton,
  emailCard,
  emailChip,
  emailDocument,
  emailFooterRow,
  emailHeaderRow,
  emailLineItem,
  escapeAttr,
  escapeHtml,
  formatEmailUsd,
} from './emailShell'

describe('emailShell', () => {
  it('escapes text and attributes', () => {
    expect(escapeHtml('<b>"A&B"</b>')).toBe('&lt;b&gt;&quot;A&amp;B&quot;&lt;/b&gt;')
    expect(escapeAttr(`it's`)).toBe('it&#39;s')
    expect(emailChip('<script>')).not.toContain('<script>')
  })

  it('formats money — whole dollars stay whole unless cents are forced', () => {
    expect(formatEmailUsd(12658)).toBe('$12,658')
    expect(formatEmailUsd(12658.5)).toBe('$12,658.50')
    expect(formatEmailUsd(700, 'always')).toBe('$700.00')
  })

  it('wraps rows in the dark page with a dark-only colour scheme', () => {
    const html = emailDocument({ title: 'A & B', rows: '<tr><td>x</td></tr>' })
    expect(html).toContain('<title>A &amp; B</title>')
    expect(html).toContain('content="dark only"')
    expect(html).toContain(`bgcolor="${EMAIL_TOKENS.page}"`)
    expect(html).toContain('max-width:640px')
    expect(html).not.toContain('background:#fff')
  })

  it('header carries the wordmark and the 24-hr ops line', () => {
    const plain = emailHeaderRow()
    expect(plain).toContain('ONFLY')
    expect(plain).toContain('24-hr ops')
    expect(plain).toContain('(858) 529-7860')
    const withLogo = emailHeaderRow({ logoUrl: 'https://cdn.example/logo.png' })
    expect(withLogo).toContain('src="https://cdn.example/logo.png"')
    expect(withLogo).toContain('alt="OnFly Air"')
  })

  it('footer shows contact details and optional small print', () => {
    const html = emailFooterRow({ signoff: 'Sam · dispatch', disclosure: 'Broker note.' })
    expect(html).toContain('onflyair.com')
    expect(html).toContain('mailto:info@onflyair.com')
    expect(html).toContain('Sam · dispatch')
    expect(html).toContain('Broker note.')
    expect(emailFooterRow()).not.toContain('Broker note.')
  })

  it('button is gold with forced ink text so link restyles cannot wash it out', () => {
    const html = emailButton('https://app.example/accept/a?b=1&c=2', 'Open')
    expect(html).toContain('href="https://app.example/accept/a?b=1&amp;c=2"')
    expect(html).toContain(`bgcolor="${EMAIL_TOKENS.gold}"`)
    expect(html).toContain(`color:${EMAIL_TOKENS.ink} !important`)
  })

  it('card gets the gold rule only when asked', () => {
    expect(emailCard('x')).not.toContain('height:2px')
    expect(emailCard('x', { accent: true })).toContain('height:2px')
  })

  it('line item drops the divider on the first row and highlights in gold', () => {
    const first = emailLineItem({ label: 'Wheels up', value: '10:30 AM', first: true })
    expect(first).not.toContain('border-top')
    const later = emailLineItem({
      label: 'Delivered',
      value: '12:30 PM',
      highlight: true,
      detail: 'KCAK → KHPN',
      valueNote: '(16:30 Z)',
    })
    expect(later).toContain('border-top')
    expect(later).toContain(`color:${EMAIL_TOKENS.goldLt}`)
    expect(later).toContain('KCAK → KHPN')
    expect(later).toContain('(16:30 Z)')
  })
})
