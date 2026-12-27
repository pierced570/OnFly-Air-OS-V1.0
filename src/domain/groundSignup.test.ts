import { describe, expect, it } from 'vitest'
import {
  GROUND_SIGNUP_LIMITS,
  cleanSignupText,
  decodeGroundSignup,
  emptyGroundSignupDraft,
  encodeGroundSignup,
  groundSignupEmailSubject,
  groundSignupEmailText,
  groundSignupFleetLine,
  groundSignupReviewPath,
  groundSignupToVendorDraft,
  sameGroundCarrier,
  validateGroundSignup,
  type GroundSignup,
} from './groundSignup'

function fullDraft() {
  return {
    ...emptyGroundSignupDraft(),
    company: 'Rubber City Hotshot LLC',
    contact: 'Dana Whitlock',
    phone: '(330) 555-0142',
    email: 'Dispatch@RubberCityHotshot.example',
    home: 'Akron, OH',
    radiusMi: '350',
    vehicles: { cargo_van: 3, sprinter: 0, box_truck: 1, hotshot: 1, flatbed: 0 },
    liftgate: true,
    forklift: false,
    maxWeightLb: '9,500',
    maxLengthIn: '240',
    is247: true,
    calloutMin: '45',
    ratePerMile: '2.85',
    rateMinimum: '$350',
    rateAfterHours: '150',
    rateWaitPerHour: '65',
    cargoCover: '100000',
    autoLiability: '1,000,000',
    insurer: 'Great Lakes Mutual',
    insuranceExpiry: '2027-06-30',
    rampAccess: true,
    badges: 'CAK, CLE',
    notes: 'Two drivers with TWIC.\nCall the mobile first.',
  }
}

function full(): GroundSignup {
  const r = validateGroundSignup(fullDraft())
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  return r.value
}

/** Re-wrap a tampered payload with a matching checksum, as an attacker could. */
function forge(wire: unknown, rawJson?: string): string {
  const json = rawJson ?? JSON.stringify(wire)
  const body = Buffer.from(json, 'utf8').toString('base64url')
  let h = 0x811c9dc5
  for (let i = 0; i < body.length; i++) {
    h ^= body.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return `${body}.${(h >>> 0).toString(16).padStart(8, '0')}`
}

describe('validateGroundSignup', () => {
  it('cleans a full form into typed answers', () => {
    const v = full()
    expect(v.company).toBe('Rubber City Hotshot LLC')
    expect(v.email).toBe('dispatch@rubbercityhotshot.example')
    expect(v.radiusMi).toBe(350)
    expect(v.maxWeightLb).toBe(9500)
    expect(v.rateMinimum).toBe(350)
    expect(v.autoLiability).toBe(1_000_000)
    expect(v.vehicles).toEqual({ cargo_van: 3, box_truck: 1, hotshot: 1 })
    expect(v.insuranceExpiry).toBe('2027-06-30')
    expect(v.notes).toBe('Two drivers with TWIC.\nCall the mobile first.')
  })

  it('needs company, a name, a phone, an email, a home base and one vehicle', () => {
    const r = validateGroundSignup(emptyGroundSignupDraft())
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(Object.keys(r.errors).sort()).toEqual(
      ['company', 'contact', 'email', 'home', 'phone', 'vehicles'].sort(),
    )
  })

  it('accepts the short form — everything else is optional', () => {
    const r = validateGroundSignup({
      ...emptyGroundSignupDraft(),
      company: 'A1 Vans',
      contact: 'Sam',
      phone: '330-555-0100',
      email: 'sam@a1vans.example',
      home: 'CAK',
      vehicles: { cargo_van: 1 },
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.radiusMi).toBeNull()
    expect(r.value.insuranceExpiry).toBeNull()
    expect(r.value.is247).toBe(false)
  })

  it('rejects bad phones, emails, numbers and dates by name', () => {
    const r = validateGroundSignup({
      ...fullDraft(),
      phone: '555-0142',
      email: 'not an email',
      ratePerMile: 'cheap',
      radiusMi: '999999',
      insuranceExpiry: '2027-02-31',
    })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(Object.keys(r.errors).sort()).toEqual(
      ['email', 'insuranceExpiry', 'phone', 'radiusMi', 'ratePerMile'].sort(),
    )
  })

  it('strips markup and control characters and holds every text to its cap', () => {
    const r = validateGroundSignup({
      ...fullDraft(),
      company: '<b>Rubber</b>\u0000 City <script>alert(1)</script>',
      notes: `<img src=x onerror=alert(1)>${'n'.repeat(2000)}`,
      badges: 'CAK\u202E, CLE',
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.company).toBe('bRubber/b City scriptalert(1)/script')
    expect(r.value.notes).not.toMatch(/[<>]/)
    expect(r.value.notes.length).toBeLessThanOrEqual(GROUND_SIGNUP_LIMITS.notes)
    expect(r.value.badges).toBe('CAK, CLE')
  })

  it('caps vehicle counts and ignores unknown vehicle types', () => {
    const r = validateGroundSignup({
      ...fullDraft(),
      vehicles: { cargo_van: 5000, tank: 3, sprinter: -2, box_truck: 2.9 },
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.vehicles).toEqual({ cargo_van: 99, box_truck: 2 })
  })
})

describe('cleanSignupText', () => {
  it('keeps line breaks only when asked', () => {
    expect(cleanSignupText(' a \n b ', 20)).toBe('a b')
    expect(cleanSignupText(' a \n\n\n\n b ', 20, true)).toBe('a \n\n b')
    expect(cleanSignupText(42, 20)).toBe('')
  })
})

describe('link encoding', () => {
  it('round-trips every answer', () => {
    const v = full()
    const encoded = encodeGroundSignup(v)
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+\.[0-9a-f]{8}$/)
    expect(encoded.length).toBeLessThan(1400)
    expect(decodeGroundSignup(encoded)).toEqual({ ok: true, value: v })
  })

  it('round-trips accents and the short form', () => {
    const r = validateGroundSignup({
      ...emptyGroundSignupDraft(),
      company: 'Transportes Peña & Hijos',
      contact: 'José Núñez',
      phone: '+1 915 555 0188',
      email: 'jose@penahijos.example',
      home: 'El Paso, TX',
      vehicles: { flatbed: 2 },
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(decodeGroundSignup(encodeGroundSignup(r.value))).toEqual({ ok: true, value: r.value })
  })

  it('builds the dispatcher review path', () => {
    const v = full()
    const path = groundSignupReviewPath(v)
    expect(path.startsWith('/network?tab=couriers&signup=')).toBe(true)
    const param = new URL(`https://x.test${path}`).searchParams.get('signup')
    expect(decodeGroundSignup(param)).toEqual({ ok: true, value: v })
  })

  it('refuses a link that was cut off or altered', () => {
    const encoded = encodeGroundSignup(full())
    expect(decodeGroundSignup(encoded.slice(0, -3))).toEqual({ ok: false, reason: 'damaged' })
    const i = 20
    const flipped = encoded.slice(0, i) + (encoded[i] === 'A' ? 'B' : 'A') + encoded.slice(i + 1)
    expect(decodeGroundSignup(flipped)).toEqual({ ok: false, reason: 'damaged' })
    expect(decodeGroundSignup(encoded.replace('.', ''))).toEqual({ ok: false, reason: 'damaged' })
    expect(decodeGroundSignup(`${encoded}<script>`)).toEqual({ ok: false, reason: 'damaged' })
  })

  it('refuses an oversized value without reading it', () => {
    const big = `${'A'.repeat(GROUND_SIGNUP_LIMITS.encoded + 1)}.00000000`
    expect(decodeGroundSignup(big)).toEqual({ ok: false, reason: 'too_long' })
  })

  it('refuses anything that is not a sign-up', () => {
    expect(decodeGroundSignup('')).toEqual({ ok: false, reason: 'unreadable' })
    expect(decodeGroundSignup(null)).toEqual({ ok: false, reason: 'unreadable' })
    expect(decodeGroundSignup(forge([1, 2, 3]))).toEqual({ ok: false, reason: 'unreadable' })
    expect(decodeGroundSignup(forge('hello'))).toEqual({ ok: false, reason: 'unreadable' })
    expect(decodeGroundSignup(forge({ z: 2, c: 'Future Co' }))).toEqual({
      ok: false,
      reason: 'unreadable',
    })
    expect(decodeGroundSignup(forge({ z: 1, c: { evil: true } }))).toEqual({
      ok: false,
      reason: 'unreadable',
    })
  })

  it('re-validates a forged payload: missing answers are refused, extras ignored, text cleaned', () => {
    expect(decodeGroundSignup(forge({ z: 1, c: 'Only A Name Inc' }))).toEqual({
      ok: false,
      reason: 'incomplete',
    })
    const raw = JSON.stringify({
      z: 1,
      c: 'Forged <b>Freight</b>',
      n: 'Pat',
      p: '330-555-0199',
      e: 'pat@forged.example',
      h: 'Akron, OH',
      v: { cargo_van: 1 },
      status: 'approved',
      insurance_expiry: '2030-01-01',
      t: 'x'.repeat(1500),
    }).replace('"status"', '"__proto__":{"polluted":true},"status"')
    expect(raw).toContain('__proto__')
    const forged = decodeGroundSignup(forge(null, raw))
    expect(forged.ok).toBe(true)
    if (!forged.ok) return
    expect(forged.value.company).toBe('Forged bFreight/b')
    expect(forged.value.notes.length).toBe(GROUND_SIGNUP_LIMITS.notes)
    expect(Object.keys(forged.value)).not.toContain('status')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('refuses forged numbers out of range', () => {
    const r = decodeGroundSignup(
      forge({
        z: 1,
        c: 'Big Numbers LLC',
        n: 'Pat',
        p: '330-555-0199',
        e: 'pat@big.example',
        h: 'Akron, OH',
        v: { cargo_van: 1 },
        rm: 1e12,
      }),
    )
    expect(r).toEqual({ ok: false, reason: 'incomplete' })
  })
})

describe('email text', () => {
  it('carries every answer and the link', () => {
    const v = full()
    const url = `https://ops.example${groundSignupReviewPath(v)}`
    const text = groundSignupEmailText(v, url)
    for (const piece of [
      'Rubber City Hotshot LLC',
      'Dana Whitlock',
      '(330) 555-0142',
      'dispatch@rubbercityhotshot.example',
      'Akron, OH',
      'up to 350 miles',
      '3 cargo vans, 1 box truck, 1 hotshot truck and trailer',
      'Liftgate: yes',
      'Forklift: no',
      '9,500 lb',
      '240 in longest side',
      '24/7',
      'rolling 45 min after the call',
      '$2.85 per loaded mile',
      '$350 minimum',
      '$150 after-hours fee',
      '$65 per hour waiting',
      'cargo $100,000',
      'auto liability $1,000,000',
      'insurer Great Lakes Mutual',
      'expires 2027-06-30',
      'not verified',
      'FBO ramp access: yes',
      'CAK, CLE',
      'Two drivers with TWIC.',
      url,
    ]) {
      expect(text).toContain(piece)
    }
    expect(text.trimEnd().endsWith(url)).toBe(true)
    expect(groundSignupEmailSubject(v)).toBe('Ground carrier sign-up — Rubber City Hotshot LLC')
  })

  it('says "not given" rather than dropping a blank answer', () => {
    const r = validateGroundSignup({
      ...emptyGroundSignupDraft(),
      company: 'A1 Vans',
      contact: 'Sam',
      phone: '330-555-0100',
      email: 'sam@a1vans.example',
      home: 'CAK',
      vehicles: { cargo_van: 1 },
    })
    if (!r.ok) throw new Error('expected ok')
    const text = groundSignupEmailText(r.value, 'https://ops.example/x')
    expect(text).toContain('Will drive: not given')
    expect(text).toContain('Rates: not given')
    expect(text).toContain('Insurance (as stated, not verified): not given')
    expect(text).toContain('Vehicles: 1 cargo van')
  })
})

describe('sign-up → directory row', () => {
  it('arrives as New with no insurance on file and nothing the carrier said lost', () => {
    const row = groundSignupToVendorDraft(full(), { todayIso: '2026-12-27T03:10:00.000Z' })
    expect(row.status).toBe('new')
    expect(row.insurance_expiry).toBeNull()
    expect(row.name).toBe('Rubber City Hotshot LLC')
    expect(row.service_radius_mi).toBe(350)
    expect(row.is_24_7).toBe(true)
    expect(row.rate_per_mile).toBe(2.85)
    expect(row.rate_minimum).toBe(350)
    for (const piece of [
      'Signed up online 2026-12-27. Ask for Dana Whitlock.',
      '3 cargo vans, 1 box truck, 1 hotshot truck and trailer',
      'Liftgate: yes. Forklift: no.',
      '9,500 lb, 240 in longest side',
      'Rolls 45 min after the call.',
      'after-hours fee $150',
      'waiting $65 per hour',
      'Insurance as stated, not verified: cargo $100,000',
      'expires 2027-06-30',
      'FBO ramp access: yes. Airport badges: CAK, CLE.',
      "Carrier's note: Two drivers with TWIC.",
    ]) {
      expect(row.notes).toContain(piece)
    }
  })

  it('makes one vehicle line per type, held to the stated biggest piece', () => {
    const row = groundSignupToVendorDraft(full(), { todayIso: '2026-12-27T00:00:00Z' })
    expect(row.vehicles.map((v) => v.kind)).toEqual(['flatbed', 'box_truck', 'cargo_van'])
    const [flatbed, box, van] = row.vehicles
    // Largest vehicle takes the stated limits; smaller ones never exceed them.
    expect(flatbed).toMatchObject({ payload_lbs: 9500, cargo_l_in: 240, liftgate: false })
    expect(box).toMatchObject({ payload_lbs: 9500, cargo_l_in: 240, liftgate: true })
    expect(van).toMatchObject({ payload_lbs: 3000, cargo_l_in: 126, liftgate: false })
  })

  it('uses typical sizes when the carrier gave none, and counts hotshot and flatbed together', () => {
    const r = validateGroundSignup({
      ...emptyGroundSignupDraft(),
      company: 'Deck Co',
      contact: 'Lee',
      phone: '330-555-0111',
      email: 'lee@deck.example',
      home: 'Canton, OH',
      vehicles: { hotshot: 1, flatbed: 2 },
      liftgate: true,
    })
    if (!r.ok) throw new Error('expected ok')
    const row = groundSignupToVendorDraft(r.value, { todayIso: '2026-12-27T00:00:00Z' })
    expect(row.vehicles).toHaveLength(1)
    expect(row.vehicles[0]).toMatchObject({ kind: 'flatbed', payload_lbs: 16500, liftgate: false })
    expect(groundSignupFleetLine(r.value)).toBe('1 hotshot truck and trailer, 2 flatbeds')
    expect(row.notes).toContain('Liftgate: yes.')
  })
})

describe('sameGroundCarrier', () => {
  it('matches on company name or phone, ignoring punctuation', () => {
    const s = { company: 'Rubber City Hotshot, LLC', phone: '330.555.0142' }
    expect(sameGroundCarrier(s, { name: 'rubber city hotshot llc', phone: '' })).toBe(true)
    expect(sameGroundCarrier(s, { name: 'Other', phone: '+1 (330) 555-0142' })).toBe(true)
    expect(sameGroundCarrier(s, { name: 'Other', phone: '330-555-0143' })).toBe(false)
    expect(sameGroundCarrier(s, { name: 'Other', phone: '' })).toBe(false)
  })
})
