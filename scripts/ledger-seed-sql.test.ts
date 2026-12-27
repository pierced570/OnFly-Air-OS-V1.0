import { describe, expect, it } from 'vitest'
import { makeBundle } from '../src/domain/ledger/testKit'
import {
  buildLedgerSeedSql,
  isInside,
  parseArgs,
  sqlInt,
  sqlJson,
  sqlText,
  sqlTextArray,
} from './ledger-seed-sql'

describe('SQL literals', () => {
  it('escapes quotes and never emits a bare value', () => {
    expect(sqlText("O'Brien Air")).toBe("'O''Brien Air'")
    expect(sqlText("x'); drop table ledger_trips; --")).toBe("'x''); drop table ledger_trips; --'")
    expect(sqlText(null)).toBe('null')
    expect(sqlText('')).toBe("''")
    expect(sqlInt(12.6)).toBe('13')
    expect(sqlInt(null)).toBe('null')
    expect(sqlInt(Number.NaN)).toBe('null')
    expect(sqlTextArray([])).toBe("'{}'::text[]")
    expect(sqlTextArray(['a', "b'c"])).toBe("array['a', 'b''c']::text[]")
    expect(sqlJson({ a: "it's" })).toBe(`'{"a":"it''s"}'::jsonb`)
  })
})

describe('ledger seed SQL', () => {
  const bundles = [
    makeBundle({
      trip: { po: 'PO #01001', client_name: "Northwind's Parts" },
      operators: [{ final_cost_cents: 500_000 }, { operator_name: 'Bluebird Aviation' }],
      fundings: [{ source: 'funder', funder_name: 'Harbor Capital', fee_bps: 100 }],
      events: [
        { kind: 'client_payment', amount: 700_000, source: 'sheet_import' },
        { kind: 'operator_payment', amount: 500_000, source: 'quickbooks' },
      ],
      referral: { name: 'Referral Partner', amount_cents: 20_000 },
    }),
  ]
  const sql = buildLedgerSeedSql(bundles, {
    books_locked_through: '2029-12-31',
    checking: 'Main Checking',
    owner_draw_accounts: [{ partner: 'Partner A', account_name: 'Partner A Draws' }],
  })

  it('is one transaction of idempotent inserts', () => {
    expect(sql.trim().split('\n').find((l) => l && !l.startsWith('--'))).toBe('begin;')
    expect(sql.trim().endsWith('commit;')).toBe(true)
    const inserts = sql.match(/^insert into public\.\w+/gm) ?? []
    expect(inserts).toEqual([
      'insert into public.ledger_settings',
      'insert into public.ledger_trips',
      'insert into public.ledger_operator_assignments',
      'insert into public.ledger_customer_invoices',
      'insert into public.ledger_funding',
      'insert into public.ledger_money_events',
      'insert into public.ledger_referrals',
    ])
    expect((sql.match(/on conflict \(id\) do nothing/g) ?? []).length).toBe(inserts.length)
    expect(sql).not.toMatch(/\b(delete|drop|truncate)\b/i)
  })

  it('writes two assignments for a two-operator trip', () => {
    const block = sql.slice(sql.indexOf('insert into public.ledger_operator_assignments'))
    const rows = block.slice(0, block.indexOf('on conflict')).match(/^ {2}\(/gm) ?? []
    expect(rows).toHaveLength(2)
    expect(block).toContain("'Bluebird Aviation'")
  })

  it('carries only the old sheet payments, never ones read from QuickBooks', () => {
    const block = sql.slice(sql.indexOf('insert into public.ledger_money_events'))
    const body = block.slice(0, block.indexOf('on conflict'))
    expect(body).toContain("'sheet_import'")
    expect(body).not.toContain("'quickbooks'")
  })

  it('takes the funder name from the data and private values from the command line', () => {
    expect(sql).toContain("array['Harbor Capital']::text[]")
    expect(sql).toContain("coalesce(default_funder_name, 'Harbor Capital')")
    expect(sql).toContain("books_locked_through = '2029-12-31'::date")
    expect(sql).toContain('"checking":"Main Checking"')
    expect(sql).toContain('"partner":"Partner A"')
    expect(sql).toContain("'Northwind''s Parts'")
  })
})

describe('command line', () => {
  it('reads options', () => {
    const a = parseArgs([
      '/tmp/out.sql',
      '--funder', 'Harbor Capital',
      '--locked-through', '2029-12-31',
      '--reconciled-account', 'Main Checking',
      '--reconciled-account', 'Savings',
      '--owner-draw', 'Partner A=Partner A Draws',
      '--own-cash', 'House',
    ])
    expect(a.out).toBe('/tmp/out.sql')
    expect(a.settings).toEqual({
      default_funder_name: 'Harbor Capital',
      books_locked_through: '2029-12-31',
      reconciled_accounts: ['Main Checking', 'Savings'],
      owner_draw_accounts: [{ partner: 'Partner A', account_name: 'Partner A Draws' }],
    })
    expect(a.ownCash).toEqual(['House'])
  })

  it('rejects bad input', () => {
    expect(() => parseArgs(['--locked-through', 'next year'])).toThrow(/date/)
    expect(() => parseArgs(['--owner-draw', 'NoAccount'])).toThrow(/Partner=Account/)
    expect(() => parseArgs(['--nope'])).toThrow(/Unknown option/)
    expect(() => parseArgs(['--funder'])).toThrow(/needs a value/)
  })

  it('knows when a path is inside the repository', () => {
    expect(isInside('/repo', '/repo/out.sql')).toBe(true)
    expect(isInside('/repo', '/repo/data/out.sql')).toBe(true)
    expect(isInside('/repo', '/repo/../repo/out.sql')).toBe(true)
    expect(isInside('/repo', '/tmp/out.sql')).toBe(false)
    expect(isInside('/repo', '/repo-other/out.sql')).toBe(false)
  })
})
