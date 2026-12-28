import { describe, expect, it } from 'vitest'
import {
  ALL_SECTION_IDS,
  gateSection,
  hasSection,
  type StaffMember,
  type StaffSectionId,
} from '@/domain/staffAccess'
import {
  STAFF_AUTH_EMAIL_DOMAIN,
  STAFF_CODE_LENGTH,
  STAFF_CODE_MAX_ATTEMPTS,
  STAFF_CODE_TTL_MS,
  STAFF_CODES_PER_DAY,
  STAFF_CODES_PER_HOUR,
  attemptsLeft,
  codeExpiresAtMs,
  codeRequestLimit,
  constantTimeEqual,
  findLoginStaff,
  generateLoginCode,
  hashLoginCode,
  isCodeUsable,
  loginEmail,
  loginPhoneDigits,
  maskEmail,
  normalizeLoginCode,
  phoneTail,
  pickLoginChannel,
  requestCodeFailureFrom,
  safeNextPath,
  staffAuthEmailAddress,
  staffAuthMessage,
  staffCanSection,
  staffIdFromAuthUser,
  staffLoginEmail,
  staffLoginSmsText,
  verifyCodeFailureFrom,
  type StaffLoginRow,
} from './staffAuth'

const NOON = Date.parse('2026-12-27T12:00:00Z')
const MIN = 60_000
const HOUR = 60 * MIN

/** A made-up roster. Numbers are from the fictional 555-01xx range. */
const ROSTER: StaffLoginRow[] = [
  { id: 'staff-avery', name: 'Avery Quinn', phone: '5555550142', email: null, active: true },
  { id: 'staff-jordan', name: 'Jordan Lake', phone: '(555) 555-0117', email: 'Jordan@Example.com', active: true },
  { id: 'staff-riley', name: 'Riley Stone', phone: '5555550163', email: 'shared@example.com', active: false },
  { id: 'staff-casey', name: 'Casey Brook', phone: '5555550188', email: 'shared@example.com', active: true },
  { id: 'staff-devon', name: 'Devon Hale', phone: '5555550188', email: 'devon@example.com', active: true },
  { id: 'staff-blank', name: 'No Contact', phone: '', email: '', active: true },
]

describe('generateLoginCode', () => {
  it('is always six digits, with leading zeros kept', () => {
    expect(STAFF_CODE_LENGTH).toBe(6)
    expect(generateLoginCode(() => 42)).toBe('000042')
    expect(generateLoginCode(() => 123_456)).toBe('123456')
    expect(generateLoginCode(() => 1_999_999)).toBe('999999')
    expect(generateLoginCode(() => 0)).toBe('000000')
  })

  it('throws away numbers from the uneven top of the range instead of folding them in', () => {
    // 4,294,000,000 is the largest multiple of a million that fits in 32 bits.
    const draws = [4_294_967_295, 4_294_000_000, 4_293_999_999]
    let i = 0
    expect(generateLoginCode(() => draws[i++]!)).toBe('999999')
    expect(i).toBe(3)
  })

  it('treats a negative 32-bit value as unsigned', () => {
    expect(generateLoginCode(() => -4_294_000_000 + 12)).toMatch(/^\d{6}$/)
    let i = 0
    // -1 >>> 0 is 4,294,967,295 — rejected; the next draw is used.
    expect(generateLoginCode(() => [-1, 7][i++]!)).toBe('000007')
  })

  it('draws from the system random source by default and varies', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 400; i += 1) {
      const code = generateLoginCode()
      expect(code).toMatch(/^\d{6}$/)
      seen.add(code)
    }
    expect(seen.size).toBeGreaterThan(380)
  })
})

describe('normalizeLoginCode', () => {
  it('accepts six digits however they were typed or pasted', () => {
    expect(normalizeLoginCode('123456')).toBe('123456')
    expect(normalizeLoginCode(' 123 456 ')).toBe('123456')
    expect(normalizeLoginCode('123-456')).toBe('123456')
    expect(normalizeLoginCode('004200')).toBe('004200')
    expect(normalizeLoginCode(123456)).toBe('123456')
  })

  it('refuses anything that cannot be a code', () => {
    for (const bad of ['', '12345', '1234567', '12345a', 'abcdef', '１２３４５６', null, undefined, {}, [], true]) {
      expect(normalizeLoginCode(bad)).toBeNull()
    }
    expect(normalizeLoginCode(4200)).toBeNull()
    expect(normalizeLoginCode('1'.repeat(6) + ' '.repeat(40))).toBeNull()
  })
})

describe('hashLoginCode', () => {
  it('is a stable 64-character hex digest that is not the code', async () => {
    const a = await hashLoginCode('staff-avery', '123456', 'pepper')
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(a).not.toContain('123456')
    expect(await hashLoginCode('staff-avery', '123456', 'pepper')).toBe(a)
  })

  it('changes with the person, the code and the server secret', async () => {
    const base = await hashLoginCode('staff-avery', '123456', 'pepper')
    expect(await hashLoginCode('staff-jordan', '123456', 'pepper')).not.toBe(base)
    expect(await hashLoginCode('staff-avery', '123457', 'pepper')).not.toBe(base)
    expect(await hashLoginCode('staff-avery', '123456', 'other')).not.toBe(base)
  })
})

describe('constantTimeEqual', () => {
  it('matches only identical strings', () => {
    expect(constantTimeEqual('abc123', 'abc123')).toBe(true)
    expect(constantTimeEqual('abc123', 'abc124')).toBe(false)
    expect(constantTimeEqual('abc', 'abcd')).toBe(false)
    expect(constantTimeEqual('abcd', 'abc')).toBe(false)
    expect(constantTimeEqual('', '')).toBe(true)
    expect(constantTimeEqual('', 'a')).toBe(false)
  })
})

describe('expiry and attempts', () => {
  it('a code lasts ten minutes', () => {
    expect(STAFF_CODE_TTL_MS).toBe(10 * MIN)
    expect(codeExpiresAtMs(NOON)).toBe(NOON + 10 * MIN)
  })

  it('is usable until it expires, is used, or runs out of tries', () => {
    const expires_at = new Date(NOON + 10 * MIN).toISOString()
    expect(isCodeUsable({ expires_at, attempts: 0 }, NOON)).toBe(true)
    expect(isCodeUsable({ expires_at, attempts: 4 }, NOON + 10 * MIN - 1)).toBe(true)
    expect(isCodeUsable({ expires_at, attempts: 0 }, NOON + 10 * MIN)).toBe(false)
    expect(isCodeUsable({ expires_at, attempts: 5 }, NOON)).toBe(false)
    expect(isCodeUsable({ expires_at, attempts: 0, used_at: new Date(NOON).toISOString() }, NOON)).toBe(false)
    expect(isCodeUsable({ expires_at: 'not a date', attempts: 0 }, NOON)).toBe(false)
    expect(isCodeUsable({ expires_at: NOON + 1, attempts: 0 }, NOON)).toBe(true)
  })

  it('counts down five tries and never below zero', () => {
    expect(STAFF_CODE_MAX_ATTEMPTS).toBe(5)
    expect([0, 1, 4, 5, 9].map(attemptsLeft)).toEqual([5, 4, 1, 0, 0])
  })
})

describe('codeRequestLimit', () => {
  it('allows five codes in an hour and refuses the sixth', () => {
    expect(STAFF_CODES_PER_HOUR).toBe(5)
    const four = [50, 40, 30, 20].map((m) => NOON - m * MIN)
    expect(codeRequestLimit(four, NOON)).toEqual({ allowed: true, retryAfterMs: 0 })
    const five = [...four, NOON - 5 * MIN]
    const limited = codeRequestLimit(five, NOON)
    expect(limited.allowed).toBe(false)
    // Frees up when the oldest of the five is an hour old.
    expect(limited.retryAfterMs).toBe(10 * MIN)
  })

  it('lets go of codes older than an hour', () => {
    const old = [61, 62, 63, 64, 65].map((m) => NOON - m * MIN)
    expect(codeRequestLimit(old, NOON).allowed).toBe(true)
    expect(codeRequestLimit([...old, NOON - MIN], NOON).allowed).toBe(true)
  })

  it('also caps a day at twenty', () => {
    expect(STAFF_CODES_PER_DAY).toBe(20)
    // Four an hour for five hours: never over the hourly limit, twenty in all.
    const day: number[] = []
    for (let h = 1; h <= 5; h += 1) {
      for (let k = 0; k < 4; k += 1) day.push(NOON - h * HOUR - k * MIN - 2 * HOUR)
    }
    const limited = codeRequestLimit(day, NOON)
    expect(limited.allowed).toBe(false)
    expect(limited.retryAfterMs).toBeGreaterThan(HOUR)
    expect(codeRequestLimit(day.slice(1), NOON).allowed).toBe(true)
  })

  it('ignores timestamps from the future and does not care about order', () => {
    const five = [5, 50, 20, 40, 30].map((m) => NOON - m * MIN)
    expect(codeRequestLimit(five, NOON).retryAfterMs).toBe(10 * MIN)
    expect(codeRequestLimit([NOON + MIN, NOON + 2 * MIN, NOON + 3 * MIN, NOON + 4 * MIN, NOON + 5 * MIN], NOON).allowed).toBe(true)
  })
})

describe('the message', () => {
  it('reads exactly as agreed, so phones can offer the code', () => {
    expect(staffLoginSmsText('123456')).toBe(
      'Your OnFly sign-in code is 123456. It expires in 10 minutes.',
    )
    const mail = staffLoginEmail('123456')
    expect(mail.subject).toBe('Your OnFly sign-in code')
    expect(mail.text).toContain('Your OnFly sign-in code is 123456.')
  })
})

describe('who is signing in', () => {
  it('reads a US mobile however it is written', () => {
    expect(loginPhoneDigits('(555) 555-0142')).toBe('5555550142')
    expect(loginPhoneDigits('+1 555 555 0142')).toBe('5555550142')
    expect(loginPhoneDigits('15555550142')).toBe('5555550142')
    expect(loginPhoneDigits('555-0142')).toBeNull()
    expect(loginPhoneDigits('')).toBeNull()
    expect(loginPhoneDigits(5555550142)).toBeNull()
  })

  it('reads an email, lower-cased', () => {
    expect(loginEmail('  Jordan@Example.COM ')).toBe('jordan@example.com')
    expect(loginEmail('not-an-email')).toBeNull()
    expect(loginEmail('a@b')).toBeNull()
    expect(loginEmail(null)).toBeNull()
  })

  it('finds an active person by roster id', () => {
    expect(findLoginStaff(ROSTER, { staff_id: 'staff-avery' })?.name).toBe('Avery Quinn')
    expect(findLoginStaff(ROSTER, { staff_id: ' staff-avery ' })?.name).toBe('Avery Quinn')
    expect(findLoginStaff(ROSTER, { staff_id: 'staff-nobody' })).toBeNull()
  })

  it('never finds someone who is switched off', () => {
    expect(findLoginStaff(ROSTER, { staff_id: 'staff-riley' })).toBeNull()
    expect(findLoginStaff(ROSTER, { phone: '5555550163' })).toBeNull()
  })

  it('finds a person by mobile, whatever the formatting on either side', () => {
    expect(findLoginStaff(ROSTER, { phone: '(555) 555-0142' })?.id).toBe('staff-avery')
    expect(findLoginStaff(ROSTER, { phone: '+15555550117' })?.id).toBe('staff-jordan')
    expect(findLoginStaff(ROSTER, { phone: '5555550199' })).toBeNull()
  })

  it('matches nobody when two people share a mobile or an email', () => {
    expect(findLoginStaff(ROSTER, { phone: '5555550188' })).toBeNull()
    // The other holder of shared@example.com is switched off, so it is unique.
    expect(findLoginStaff(ROSTER, { email: 'shared@example.com' })?.id).toBe('staff-casey')
    const twins = [...ROSTER, { id: 'staff-x', email: 'devon@example.com', active: true }]
    expect(findLoginStaff(twins, { email: 'devon@example.com' })).toBeNull()
  })

  it('finds a person by email without minding case', () => {
    expect(findLoginStaff(ROSTER, { email: 'JORDAN@example.com' })?.id).toBe('staff-jordan')
    expect(findLoginStaff(ROSTER, { email: 'nobody@example.com' })).toBeNull()
  })

  it('goes by the roster id when one is given, ignoring the rest', () => {
    expect(
      findLoginStaff(ROSTER, { staff_id: 'staff-avery', phone: '5555550117' })?.id,
    ).toBe('staff-avery')
    expect(findLoginStaff(ROSTER, { staff_id: 'staff-nobody', phone: '5555550117' })).toBeNull()
  })

  it('finds nobody for an empty or blank request', () => {
    expect(findLoginStaff(ROSTER, {})).toBeNull()
    expect(findLoginStaff(ROSTER, null)).toBeNull()
    expect(findLoginStaff(ROSTER, { phone: '', email: '' })).toBeNull()
    // A blank mobile must not match the roster member whose mobile is blank.
    expect(findLoginStaff(ROSTER, { phone: '   ' })).toBeNull()
  })
})

describe('pickLoginChannel', () => {
  it('texts by default and emails only when the row has an email', () => {
    expect(pickLoginChannel({ phone: '5555550142', email: null })).toBe('sms')
    expect(pickLoginChannel({ phone: '5555550142', email: 'a@example.com' })).toBe('sms')
    expect(pickLoginChannel({ phone: '5555550142', email: 'a@example.com' }, 'email')).toBe('email')
    expect(pickLoginChannel({ phone: '5555550142', email: '' }, 'email')).toBe('sms')
    expect(pickLoginChannel({ phone: '', email: 'a@example.com' })).toBe('email')
    expect(pickLoginChannel({ phone: '123', email: 'nope' })).toBeNull()
  })
})

describe('the auth account', () => {
  it('is an address that can never receive mail', () => {
    expect(STAFF_AUTH_EMAIL_DOMAIN.endsWith('.invalid')).toBe(true)
    expect(staffAuthEmailAddress('staff-avery')).toBe('staff-staff-avery@staff.onfly.invalid')
    expect(staffAuthEmailAddress('0b8f7a52-6c1d-4e0a-9f3b-2d5c8e7a1b90')).toBe(
      'staff-0b8f7a52-6c1d-4e0a-9f3b-2d5c8e7a1b90@staff.onfly.invalid',
    )
    expect(staffAuthEmailAddress('staff-avery', 'login.example')).toBe(
      'staff-staff-avery@login.example',
    )
  })

  it('refuses a roster id that could change the address', () => {
    for (const bad of ['', 'a@b', 'a b', 'Avery', 'a+b', 'a.b', '-lead', 'x'.repeat(49)]) {
      expect(staffAuthEmailAddress(bad)).toBeNull()
    }
  })

  it('reads the staff id from app_metadata and nowhere else', () => {
    expect(staffIdFromAuthUser({ app_metadata: { staff_id: 'staff-avery' } })).toBe('staff-avery')
    expect(staffIdFromAuthUser({ app_metadata: { staff_id: '  ' } })).toBeNull()
    expect(staffIdFromAuthUser({ app_metadata: { staff_id: 7 } })).toBeNull()
    expect(staffIdFromAuthUser({ app_metadata: {} })).toBeNull()
    expect(staffIdFromAuthUser({ app_metadata: null })).toBeNull()
    expect(staffIdFromAuthUser(null)).toBeNull()
    // user_metadata is writable from the browser: it must never count.
    const sneaky = { user_metadata: { staff_id: 'staff-avery' }, staff_id: 'staff-avery' }
    expect(staffIdFromAuthUser(sneaky as never)).toBeNull()
  })
})

describe('staffCanSection (the TypeScript copy of staff_can)', () => {
  const admin = { is_admin: true, sections: [], active: true }
  const desk = { is_admin: false, sections: ['board', 'financials', 'clients'], active: true }

  it('lets an admin into everything, including sections that are not listed', () => {
    for (const s of ['financials', 'staff_access', 'board', 'something_new']) {
      expect(staffCanSection(admin, s)).toBe(true)
    }
  })

  it('goes by the sections list for everyone else', () => {
    expect(staffCanSection(desk, 'financials')).toBe(true)
    expect(staffCanSection(desk, ' Financials ')).toBe(true)
    expect(staffCanSection(desk, 'admin')).toBe(false)
  })

  it('never grants staff_access through the list', () => {
    const sneaky = { ...desk, sections: [...desk.sections, 'staff_access'] }
    expect(staffCanSection(sneaky, 'staff_access')).toBe(false)
  })

  it('is false when switched off, signed out, blank, or the list is not a list', () => {
    expect(staffCanSection({ ...desk, active: false }, 'financials')).toBe(false)
    expect(staffCanSection({ ...admin, active: false }, 'financials')).toBe(false)
    expect(staffCanSection(null, 'financials')).toBe(false)
    expect(staffCanSection(undefined, 'financials')).toBe(false)
    expect(staffCanSection(admin, '')).toBe(false)
    expect(staffCanSection(admin, '   ')).toBe(false)
    expect(staffCanSection(admin, null)).toBe(false)
    expect(staffCanSection({ ...desk, sections: 'financials' }, 'financials')).toBe(false)
    expect(staffCanSection({ ...desk, sections: { financials: true } }, 'financials')).toBe(false)
  })

  it('agrees with hasSection(), the rule the app already uses, for every section with a box', () => {
    const members: StaffMember[] = [
      { id: 'a', name: 'A', phone: '', is_admin: true, sections: [], active: true },
      { id: 'b', name: 'B', phone: '', is_admin: true, sections: [], active: false },
      { id: 'c', name: 'C', phone: '', is_admin: false, sections: ['board', 'financials'], active: true },
      { id: 'd', name: 'D', phone: '', is_admin: false, sections: ['financials', 'staff_access'], active: true },
      { id: 'e', name: 'E', phone: '', is_admin: false, sections: [...ALL_SECTION_IDS], active: true },
      { id: 'f', name: 'F', phone: '', is_admin: false, sections: ['financials'], active: false },
      { id: 'g', name: 'G', phone: '', is_admin: false, sections: [], active: true },
    ]
    let compared = 0
    for (const m of members) {
      for (const section of ALL_SECTION_IDS as readonly StaffSectionId[]) {
        // A tool inside another section (New job inside Dispatch center) has
        // no box: the app answers with the box of the section it lives in.
        expect(staffCanSection(m, gateSection(section)), `${m.id} / ${section}`).toBe(
          hasSection(m, section),
        )
        compared += 1
      }
    }
    expect(compared).toBe(members.length * ALL_SECTION_IDS.length)
    expect(ALL_SECTION_IDS).toContain('financials')
  })
})

describe('words on the screen', () => {
  it('shows only the last two digits of a mobile', () => {
    expect(phoneTail('(555) 555-0142')).toBe('42')
    expect(phoneTail('')).toBe('')
    expect(phoneTail(null)).toBe('')
    expect(phoneTail('12345')).toBe('')
  })

  it('masks an email down to its first letter and domain', () => {
    expect(maskEmail('Jordan@Example.com')).toBe('j•••@example.com')
    expect(maskEmail('')).toBe('')
    expect(maskEmail('nope')).toBe('')
  })

  it('maps what the server said to a reason the screen knows', () => {
    expect(requestCodeFailureFrom('send_failed')).toBe('send_failed')
    expect(requestCodeFailureFrom('too_many')).toBe('too_many')
    expect(requestCodeFailureFrom('server_error')).toBe('unavailable')
    expect(requestCodeFailureFrom(undefined)).toBe('unavailable')
    expect(verifyCodeFailureFrom('wrong_code')).toBe('wrong_code')
    expect(verifyCodeFailureFrom('expired')).toBe('expired')
    expect(verifyCodeFailureFrom('too_many_attempts')).toBe('too_many_attempts')
    expect(verifyCodeFailureFrom('server_error')).toBe('session_failed')
    expect(verifyCodeFailureFrom('bad_request')).toBe('unavailable')
  })

  it('has a plain sentence for every reason', () => {
    expect(staffAuthMessage('send_failed')).toMatch(/couldn’t send the code/)
    expect(staffAuthMessage('wrong_code', { attemptsLeft: 3 })).toBe(
      'That code isn’t right. 3 tries left.',
    )
    expect(staffAuthMessage('wrong_code', { attemptsLeft: 1 })).toBe(
      'That code isn’t right. 1 try left.',
    )
    expect(staffAuthMessage('wrong_code')).toMatch(/isn’t right/)
    expect(staffAuthMessage('expired')).toMatch(/expired/)
    expect(staffAuthMessage('too_many_attempts')).toMatch(/new code/)
    for (const r of ['too_many', 'session_failed', 'off', 'unavailable'] as const) {
      expect(staffAuthMessage(r).length).toBeGreaterThan(20)
    }
  })
})

describe('safeNextPath', () => {
  it('only ever sends someone to a page inside the app', () => {
    expect(safeNextPath('/financials')).toBe('/financials')
    expect(safeNextPath('/trips/abc?tab=money')).toBe('/trips/abc?tab=money')
    expect(safeNextPath(null)).toBe('/dispatch')
    expect(safeNextPath('')).toBe('/dispatch')
    expect(safeNextPath('https://evil.example')).toBe('/dispatch')
    expect(safeNextPath('//evil.example')).toBe('/dispatch')
    expect(safeNextPath('/\\evil.example')).toBe('/dispatch')
    expect(safeNextPath('javascript:alert(1)')).toBe('/dispatch')
    expect(safeNextPath('/staff/sign-in?next=/staff/sign-in')).toBe('/dispatch')
    expect(safeNextPath('', '/financials')).toBe('/financials')
  })
})
