import { describe, expect, it } from 'vitest'
import {
  EMAIL_TOKENS,
  emailButton,
  emailCard,
  emailChip,
  emailDisplayUrl,
  emailDocument,
  emailFooterRow,
  emailGhostButton,
  emailGlassStyle,
  emailHeaderRow,
  emailLineItem,
  emailStopCard,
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

  it('card gets the gold top edge only when asked', () => {
    const edge = `border-top:2px solid ${EMAIL_TOKENS.gold}`
    expect(emailCard('x')).not.toContain(edge)
    expect(emailCard('x', { accent: true })).toContain(edge)
  })

  it('card is see-through glass with a solid fallback for clients that drop it', () => {
    const html = emailCard('x')
    // Outlook reads the attribute; everything else reads the style.
    expect(html).toContain(`bgcolor="${EMAIL_TOKENS.card}"`)
    const solid = html.indexOf(`background:${EMAIL_TOKENS.card}`)
    const glass = html.indexOf(`background:${EMAIL_TOKENS.glass}`)
    expect(solid).toBeGreaterThan(-1)
    // The gradient must come second so it wins wherever it is understood.
    expect(glass).toBeGreaterThan(solid)
    expect(EMAIL_TOKENS.glass).toContain('rgba(')
    expect(html).toContain('backdrop-filter:blur')
    expect(emailGlassStyle(10)).toContain('border-radius:10px')
  })

  it('stop card shows kind, place badge, title, address and footer', () => {
    const html = emailStopCard({
      kind: 'dropoff',
      placeBadge: 'FBO',
      title: 'Signature <HPN>',
      addressLines: ['Westchester County Airport', '  '],
      footer: 'Team meets aircraft',
    })
    expect(html).toContain('DROP-OFF')
    expect(html).toContain('FBO')
    expect(html).toContain('Signature &lt;HPN&gt;')
    expect(html).toContain('Westchester County Airport')
    expect(html).toContain('Team meets aircraft')
    expect(emailStopCard({ kind: 'pickup', title: 'Dock', addressLines: [] })).toContain('PICKUP')
  })

  it('ghost button is not gold — the gold button stays the one focus', () => {
    const html = emailGhostButton('https://app.example/t?a=1&b=2', 'Open portal')
    expect(html).toContain('href="https://app.example/t?a=1&amp;b=2"')
    expect(html).not.toContain(`bgcolor="${EMAIL_TOKENS.gold}"`)
    expect(html).toContain(`color:${EMAIL_TOKENS.text} !important`)
  })

  it('shows a link as host + path', () => {
    expect(emailDisplayUrl('https://ofaops.onflyair.com/portal/track/tok/')).toBe(
      'ofaops.onflyair.com/portal/track/tok',
    )
    expect(emailDisplayUrl('not a url')).toBe('not a url')
  })

  it('line item puts a trailing Zulu time on its own line', () => {
    const html = emailLineItem({ label: 'Wheels up', value: '14:47 EST (18:47 Z)' })
    expect(html).toContain('>14:47 EST</div>')
    expect(html).toContain('white-space:nowrap">(18:47 Z)</div>')
    const plain = emailLineItem({ label: 'Total', value: '$12,658' })
    expect(plain).toContain('>$12,658</div>')
    expect(plain).not.toContain('white-space:nowrap')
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
