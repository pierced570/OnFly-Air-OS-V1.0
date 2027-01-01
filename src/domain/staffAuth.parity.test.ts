/**
 * Keep-in-sync guard.
 *
 * The staff-login edge function runs on Deno and may import nothing from
 * src/, so supabase/functions/staff-login/core.ts carries its own copy of
 * the pure sign-in rules. This fails the moment that copy, this app's copy
 * (src/domain/staffAuth.ts) or the number written into the migration stop
 * agreeing.
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as server from '../../supabase/functions/staff-login/core.ts'
import * as app from './staffAuth'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

const CONSTANTS = [
  'STAFF_CODE_LENGTH',
  'STAFF_CODE_TTL_MS',
  'STAFF_CODE_MAX_ATTEMPTS',
  'STAFF_CODES_PER_HOUR',
  'STAFF_CODES_PER_DAY',
  'STAFF_AUTH_EMAIL_DOMAIN',
] as const

const NOON = Date.parse('2026-12-27T12:00:00Z')
const MIN = 60_000

const ROSTER = [
  { id: 'staff-avery', phone: '5555550142', email: null, active: true },
  { id: 'staff-jordan', phone: '(555) 555-0117', email: 'Jordan@Example.com', active: true },
  { id: 'staff-riley', phone: '5555550163', email: 'riley@example.com', active: false },
  { id: 'staff-casey', phone: '5555550188', email: 'shared@example.com', active: true },
  { id: 'staff-devon', phone: '5555550188', email: 'shared@example.com', active: true },
]

describe('staff sign-in rules: app copy and server copy', () => {
  it('share every number', () => {
    for (const name of CONSTANTS) {
      expect(server[name], name).toBe(app[name])
    }
  })

  it('make the same codes from the same random numbers', () => {
    for (const draw of [0, 7, 123_456, 999_999, 1_000_000, 4_293_999_999, 2_147_483_648]) {
      expect(server.generateLoginCode(() => draw)).toBe(app.generateLoginCode(() => draw))
    }
    const draws = [4_294_967_295, 4_294_000_000, 31_337]
    let a = 0
    let b = 0
    expect(server.generateLoginCode(() => draws[a++]!)).toBe(
      app.generateLoginCode(() => draws[b++]!),
    )
    expect(a).toBe(b)
  })

  it('read a typed code the same way', () => {
    for (const raw of ['123456', ' 123 456', '123-456', '12345', '1234567', 'abcdef', '', 123456, 42, null, undefined, {}]) {
      expect(server.normalizeLoginCode(raw), String(raw)).toBe(app.normalizeLoginCode(raw))
    }
  })

  it('store the same hash', async () => {
    for (const [id, code, pepper] of [
      ['staff-avery', '123456', 'pepper'],
      ['staff-jordan', '000000', ''],
      ['0b8f7a52-6c1d-4e0a-9f3b-2d5c8e7a1b90', '999999', 'a longer secret / with : marks'],
    ] as const) {
      expect(await server.hashLoginCode(id, code, pepper)).toBe(
        await app.hashLoginCode(id, code, pepper),
      )
    }
  })

  it('compare, count and limit the same way', () => {
    for (const [x, y] of [['a', 'a'], ['a', 'b'], ['ab', 'a'], ['', ''], ['', 'a']] as const) {
      expect(server.constantTimeEqual(x, y)).toBe(app.constantTimeEqual(x, y))
    }
    for (const n of [0, 1, 4, 5, 6, 50]) {
      expect(server.attemptsLeft(n)).toBe(app.attemptsLeft(n))
    }
    const histories = [
      [],
      [5, 20, 30, 40, 50],
      [5, 20, 30, 40],
      [61, 62, 63, 64, 65, 1],
      Array.from({ length: 20 }, (_, i) => 70 + i * 60),
      Array.from({ length: 25 }, (_, i) => 2 + i * 13),
      [-5, -10],
    ]
    for (const minsAgo of histories) {
      const times = minsAgo.map((m) => NOON - m * MIN)
      expect(server.codeRequestLimit(times, NOON)).toEqual(app.codeRequestLimit(times, NOON))
    }
  })

  it('send the same words', () => {
    expect(server.staffLoginSmsText('123456')).toBe(app.staffLoginSmsText('123456'))
    expect(server.staffLoginEmail('123456')).toEqual(app.staffLoginEmail('123456'))
  })

  it('find the same person and the same way to reach them', () => {
    const asks = [
      { staff_id: 'staff-avery' },
      { staff_id: 'staff-riley' },
      { staff_id: 'staff-nobody', phone: '5555550142' },
      { phone: '+1 (555) 555-0142' },
      { phone: '5555550188' },
      { phone: '555' },
      { email: 'JORDAN@example.com' },
      { email: 'shared@example.com' },
      { email: 'riley@example.com' },
      {},
    ]
    for (const who of asks) {
      expect(server.findLoginStaff(ROSTER, who)?.id ?? null, JSON.stringify(who)).toBe(
        app.findLoginStaff(ROSTER, who)?.id ?? null,
      )
    }
    for (const raw of ['(555) 555-0142', '15555550142', '555-0142', '', 5, null]) {
      expect(server.loginPhoneDigits(raw)).toBe(app.loginPhoneDigits(raw))
    }
    for (const raw of [' A@Example.com ', 'nope', 'a@b', '', null]) {
      expect(server.loginEmail(raw)).toBe(app.loginEmail(raw))
    }
    const rows = [
      { phone: '5555550142', email: null },
      { phone: '5555550142', email: 'a@example.com' },
      { phone: '', email: 'a@example.com' },
      { phone: '', email: '' },
    ]
    for (const row of rows) {
      for (const wanted of ['sms', 'email'] as const) {
        expect(server.pickLoginChannel(row, wanted)).toBe(app.pickLoginChannel(row, wanted))
      }
      expect(server.pickLoginChannel(row)).toBe(app.pickLoginChannel(row))
    }
  })

  it('name the same auth account and read the same staff id from it', () => {
    for (const id of ['staff-avery', '0b8f7a52-6c1d-4e0a-9f3b-2d5c8e7a1b90', 'Bad Id', 'a@b', '']) {
      expect(server.staffAuthEmailAddress(id)).toBe(app.staffAuthEmailAddress(id))
      expect(server.staffAuthEmailAddress(id, 'login.example')).toBe(
        app.staffAuthEmailAddress(id, 'login.example'),
      )
    }
    const users = [
      { app_metadata: { staff_id: 'staff-avery' } },
      { app_metadata: { staff_id: ' ' } },
      { app_metadata: {} },
      { app_metadata: null },
      null,
    ]
    for (const user of users) {
      expect(server.staffIdFromAuthUser(user)).toBe(app.staffIdFromAuthUser(user))
    }
  })
})

describe('staff sign-in: the files around the rules', () => {
  const core = read('../../supabase/functions/staff-login/core.ts')
  const index = read('../../supabase/functions/staff-login/index.ts')
  const migration = read('../../supabase/migrations/0045_staff_auth.sql')

  it('the function imports nothing from the app', () => {
    expect(core).not.toMatch(/^\s*import\s/m)
    const imports = [...index.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1])
    expect(imports).toEqual(['https://esm.sh/@supabase/supabase-js@2.49.1', './core.ts', './password.ts'])
  })

  it('the database counts the same number of tries per code', () => {
    expect(migration).toContain(`and c.attempts < ${app.STAFF_CODE_MAX_ATTEMPTS}`)
  })

  it('the database reads the staff id from the same place as the app', () => {
    const reads = migration.match(/auth\.jwt\(\) -> 'app_metadata' ->> 'staff_id'/g) ?? []
    expect(reads.length).toBe(2)
    expect(migration).not.toMatch(/user_metadata/)
  })

  it('the contract names other work depends on are all there', () => {
    expect(migration).toMatch(/create or replace function public\.is_staff\(\)\s+returns boolean/)
    expect(migration).toMatch(
      /create or replace function public\.staff_can\(section text\)\s+returns boolean/,
    )
    for (const fn of ['is_staff()', 'staff_can(section text)', 'current_staff_id()']) {
      const at = migration.indexOf(`create or replace function public.${fn}`)
      const header = migration.slice(at, migration.indexOf('as $$', at))
      expect(header, fn).toMatch(/stable/)
      expect(header, fn).toMatch(/security definer/)
      expect(header, fn).toMatch(/set search_path = public/)
    }
  })

  it('the code table has row-level security on and no policy of its own', () => {
    expect(migration).toContain('alter table public.staff_login_codes enable row level security')
    expect(migration).not.toMatch(/create policy \w+ on public\.staff_login_codes/)
  })

  it('codes and tokens are never written to the function log', () => {
    for (const source of [core, index]) {
      const logLines = source
        .split('\n')
        .filter((line) => /console\.(log|info|warn|error)|deps\.log\(/.test(line))
      expect(logLines.length).toBeGreaterThan(0)
      for (const line of logLines) {
        expect(line, line).not.toMatch(/\bcode\b(?!_)|hash|token/i)
      }
    }
  })
})
