import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  INSTALL_PROFILES,
  installAudienceForPath,
  installProfileForPath,
} from './installAudience'

describe('who is installing the app', () => {
  it('clients get the portal', () => {
    for (const p of ['/', '/portal', '/portal/track/abc', '/quote/xyz', '/accept/xyz', '/client']) {
      expect(installAudienceForPath(p)).toBe('client')
    }
  })

  it('staff get Dispatch', () => {
    for (const p of ['/dispatch', '/trips/123', '/network', '/financials', '/staff/sign-in', '/login']) {
      expect(installAudienceForPath(p)).toBe('staff')
    }
  })

  it('operators, drivers and carriers keep their own link', () => {
    for (const p of ['/op/abcdef', '/ask/abcdef', '/offer/abcdef', '/t/abcdef', '/ground/join', '/OP/abcdef']) {
      expect(installAudienceForPath(p)).toBe('link')
      expect(installProfileForPath(p).manifest).toBeNull()
    }
  })

  it('every manifest it names exists and opens inside its own audience', () => {
    for (const [audience, profile] of Object.entries(INSTALL_PROFILES)) {
      if (!profile.manifest) continue
      const file = resolve(process.cwd(), 'public', profile.manifest.replace(/^\//, ''))
      const manifest = JSON.parse(readFileSync(file, 'utf8')) as {
        start_url: string
        shortcuts?: { url: string }[]
        icons: { src: string }[]
      }
      expect(installAudienceForPath(manifest.start_url)).toBe(audience)
      for (const s of manifest.shortcuts ?? []) {
        expect(installAudienceForPath(s.url.split('?')[0]!)).toBe(audience)
      }
      for (const icon of manifest.icons) {
        expect(() => readFileSync(resolve(process.cwd(), 'public', icon.src.replace(/^\//, '')))).not.toThrow()
      }
    }
  })
})
