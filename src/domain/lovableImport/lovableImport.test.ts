import { describe, expect, it } from 'vitest'
import { canTransition } from '../stateMachine'
import {
  buildImportPlan,
  detectExportKind,
  parseApprovedOperators,
  parseBasePriority,
  parseCsvRows,
  parseDateIso,
  parseDispatchRecords,
  parseFinancialSheet,
  parseLiveSnapshot,
  objectsFromRows,
  packSqlFiles,
  stableUuid,
  stateFromDispatch,
  statePathTo,
  chunkRows,
  ledgerMatchKey,
  planFreshSheet,
  valuesTable,
  EMPTY_SNAPSHOT,
  LIVE_SNAPSHOT_QUERY,
} from './index'

// Every row here is made up. Only the header rows match the real exports.

const CLIENTS = [
  'record_type,company_name,client_name,billing_address,billing_email,pay_terms,vendor_number,inbound_phone,outbound_phone,emergency_contact_name,emergency_contact_phone,notes,contact_name,contact_type,contact_role,contact_email,contact_phone,receives_quotes,receives_invoices,receives_itineraries,base_code,base_name,supervisor_emails,stores_emails,diagram_url,diagram_caption',
  'CLIENT,Acme Air,Acme Air,"1 Test Way, Testville, OH, 44000",ap@acme.test,Net 30,V-1,555-0100,,,,Made up note,,,,,,,,,,,,,,',
  'CONTACT,Acme Air,Acme Air,,,,,,,,,,Pat Sample,primary,Buyer,pat@acme.test,555-0101,true,false,true,,,,,,',
  'CONTACT,Acme Air,Acme Air,,,,,,,,,,No Email,primary,,,555-0102,true,false,false,,,,,,',
  'BASE,Acme Air,Acme Air,,,,,,,,,,,,,,,,,,KAAA,Alpha base,sup@acme.test,stores@acme.test,,',
  'CLIENT,Acme Air,Acme Air,,,,,,,,,,,,,,,,,,,,,,,',
  'CLIENT,Bravo Jets LLC,Bravo Jets LLC,,billing@bravo.test,Net 15,,,,,,,,,,,,,,,,,,,,',
].join('\n')

const OPERATORS = [
  'Type,Company,Base Location,Region,FAA District,Certificate #,24hr Phone,Backup Phone,Company Number,Additional Phones,Extra Contacts,General Email,Billing Email,Website,Primary Contact,Contact Email,Contact Phone,Pax,Cargo,Hazmat,Medivac,24hr Ops,Argus,Wyvern,Usefulness,Call-Out Time,Total Aircraft,Insurance $,Insurance Info,Approval Tier,Onboarding Status,Best Use,Verified Address,Billing Address,Notes',
  ',Tail #,Aircraft Type,Category,Class,Seats,Range (NM),Max Payload (lbs),Active',
  'COMPANY,Zulu Charter,KZZZ,Midwest,TEST-FSDO,ZZZA123X,555-0200,,555-0201,555-0202 | 555-0203,Dispatch: 555-0204,ops@zulu.test,ap@zulu.test,zulu.test,Sam Example,sam@zulu.test,555-0205,yes,yes,no,no,yes,Gold,,4,60 min,2,1000000,made up,A,approved,freight,,,"Made up, quoted note"',
  '  aircraft,N100ZZ,Test Jet 100,Light jet,Jet,6,1200,1500,yes',
  '  aircraft,(no tail),,,,,,,',
  '',
  'COMPANY,Yankee Air,Springfield (KYYY),South,,,,,,,,,,,,,,no,yes,,,,,,,,,,,,,,,,',
  '  aircraft,(no tails recorded)',
].join('\n')

const BASES = [
  'Type,Base ICAO,Base Label,Base Notes,Call Order,Company,Operator Base,Region,24hr Phone,Backup Phone,Company Number,Additional Phones,Extra Contacts,Primary Contact,Contact Phone,Contact Email,General Email,Billing Email,Website,Pax,Cargo,Hazmat,Medivac,24hr Ops,Call-Out Time,Argus,Wyvern,Usefulness,Approval Tier,Aircraft Locations (tails @ base),Fleet Types,Priority Notes,Operator Notes',
  'BASE,KAAA,Acme - Alpha,',
  '  call,KAAA,Acme - Alpha,,1,Zulu Charter,KZZZ,Midwest,555-0200,,,,,,,,,,,yes,yes,no,no,yes,,,,4,A,N100ZZ Test Jet 100 @ KZZZ | N200ZZ Test Prop 200 @ KZZZ,Test Jet 100,,',
  '  call,KAAA,Acme - Alpha,,2,X-Ray Aviation,KXXX,,555-0300,,,,,,,,,,,no,yes,,,,,,,,,,,,',
  '',
  'BASE,KBBB,Empty base,',
  '  call,KBBB,,,,(no priority list set)',
].join('\n')

const DISPATCH = [
  'Date,Client,PO #,Invoice Amt,Payment Amt,Margin,Pay Terms,Due Date,Vendor,Vendor Pmt,Payment Type,Departure,PAX+Cargo,Arrival,Aircraft,Vendor Paid?',
  '"2026-01-05","Acme Air","PO-1001","1000","1000","200","Net 30","2026-02-04","Zulu Charter","800","ACH","KAAA","200 lbs AOG part","KBBB","Test Jet 100","Yes"',
  '"2026-01-06","Acme Air","PO-1002","1500","0","300","Net 30","2026-02-05","Zulu Charter","1200","ACH","KAAA","2 pax","KCCC","Test Jet 100","No"',
  '"2026-01-06","Acme Air","PO-1002","1500","0","300","Net 30","2026-02-05","Yankee Air","400","ACH","KAAA","2 pax","KCCC","Test Prop 200","No"',
  '"2026-01-07","Bravo Jets","","","","","Net 15","","Yankee Air","500","Check","Alpha City","boxes","Bravo Town","Test Prop 200","No"',
  '"not a date","Bravo Jets","PO-1004","","","","","","Yankee Air","","","KAAA","","KBBB","","No"',
  '"2027-06-01","Acme Air","PO-1005","","","","","","Zulu Charter","","","KAAA","part","KBBB","","No"',
  '"2026-01-05","Acme Air","PO-1001","1000","1000","200","Net 30","2026-02-04","Zulu Charter","800","ACH","KAAA","200 lbs AOG part","KBBB","Test Jet 100","Yes"',
].join('\n')

const SHEET_HEADER =
  'Source,Date,PO,Client,Route,Aircraft,Tail,Operator,Payload,Pay Terms,Due Date,Client Invoiced,Operator Paid,Operator 2,Operator 2 Aircraft,Operator 2 Tail,Operator 2 Paid,Total Operator Cost,Margin,Funded By,Deposited To,Check/Deposit #,Client Paid?,OnFly Paid?,Investor Paid?,Operator Paid?,Bill in QB?,Bill Verified?,Operator 2 Paid?,Operator 2 Bill in QB?,Operator 2 Bill Verified?,Referral,Referral Type,Referral Paid?,Vendor Bill File / Status,Operator 2 Bill File / Status'
const SHEET = [
  '\uFEFF' + SHEET_HEADER,
  'Live,2026-01-05,PO-1001,Acme Air,KAAA → KBBB,Test Jet 100,N100ZZ,Zulu Charter,part,Net 30,2026-02-04,1000,800,,,,,800,200,OFA,Checking,D-1,Yes,Yes,No,Yes,Yes,Yes,,,,,,No,No bill,',
  'Live,2026-01-06,PO-1002,Acme Air,KAAA → KCCC,Test Jet 100,N100ZZ,Zulu Charter,2 pax,Net 30,2026-02-05,1500,800,Yankee Air,Test Prop 200,N300YY,400,1200,300,OFA,,,No,No,No,Yes,No,No,No,No,No,,,No,No bill,No bill',
  'Legacy,1/7/2025,,Bravo Jets,Alpha City to Bravo Town,Test Prop 200,,Yankee Air,,Net 15,,700,500,,,,,500,200,OFA,,,Yes,Yes,No,Yes,Yes,No,,,,,,No,,',
  'Legacy,1/7/2025,,Bravo Jets,Alpha City to Bravo Town,Test Prop 200,,Yankee Air,,Net 15,,700,500,,,,,500,200,OFA,,,Yes,Yes,No,Yes,Yes,No,,,,,,No,,',
  'Legacy,someday,PO-0900,Bravo Jets,KAAA → KBBB,,,Yankee Air,,,,100,50,,,,,50,50,OFA,,,No,No,No,No,No,No,,,,,,No,,',
].join('\r\n')

const rowsOf = (csv: string) => {
  const rows = parseCsvRows(csv)
  return objectsFromRows(rows[0]!, rows.slice(1))
}

describe('reading the exports', () => {
  it('tells each export by its header row, not its name', () => {
    expect(detectExportKind(parseCsvRows(CLIENTS)[0]!)).toBe('clients')
    expect(detectExportKind(parseCsvRows(OPERATORS)[0]!)).toBe('approved_operators')
    expect(detectExportKind(parseCsvRows(BASES)[0]!)).toBe('base_priority')
    expect(detectExportKind(parseCsvRows(DISPATCH)[0]!)).toBe('dispatch')
    expect(detectExportKind(parseCsvRows(SHEET)[0]!)).toBe('financials')
    expect(detectExportKind(['Date', 'PO #', 'Client', 'Operator (company that flew it)', 'Issue'])).toBe('missing_bills')
    expect(detectExportKind(['a', 'b'])).toBeNull()
  })

  it('reads quoted cells, a leading BOM and both line endings', () => {
    expect(parseCsvRows('\uFEFFa,b\r\n"x, ""y""",2\n\n')).toEqual([
      ['a', 'b'],
      ['x, "y"', '2'],
    ])
  })

  it('parses the date forms the exports use and refuses the rest', () => {
    expect(parseDateIso('2026-03-09')).toBe('2026-03-09')
    expect(parseDateIso('3/9/26')).toBe('2026-03-09')
    expect(parseDateIso('2/30/2026')).toBeNull()
    expect(parseDateIso('soon')).toBeNull()
  })

  it('gives the same id for the same thing every time', () => {
    const id = stableUuid('trip', 'po:PO1001')
    expect(id).toBe(stableUuid('trip', 'po:PO1001'))
    expect(id).not.toBe(stableUuid('trip', 'po:PO1002'))
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})

describe('operators', () => {
  it('reads companies, their lines and their aircraft', () => {
    const p = parseApprovedOperators(parseCsvRows(OPERATORS))
    expect(p.operators.map((o) => o.name)).toEqual(['Zulu Charter', 'Yankee Air'])
    const zulu = p.operators[0]!
    expect(zulu.base_icao).toBe('KZZZ')
    expect(zulu.notes).toBe('Made up, quoted note')
    expect(zulu.usefulness).toBe(4)
    expect(zulu.capabilities).toMatchObject({ pax: true, cargo: true, hazmat: false, ops_24hr: true })
    expect(zulu.capabilities.lovable).toMatchObject({ approval_tier: 'A', onboarding_status: 'approved' })
    // The named person comes first, so the new app shows them as the contact.
    expect(zulu.contacts[0]).toMatchObject({ name: 'Sam Example', role: 'primary', order: 0 })
    expect(zulu.contacts.map((c) => c.cell)).toEqual(['555-0205', '555-0200', '555-0201', '555-0202', '555-0203', '555-0204'])
    expect(zulu.aircraft).toEqual([
      expect.objectContaining({ tail: 'N100ZZ', type_name: 'Test Jet 100', seats: 6, active: true }),
    ])
    expect(p.operators[1]!.base_icao).toBe('KYYY')
    expect(p.operators[1]!.aircraft).toEqual([])
  })

  it('reads the call-order file and skips the empty-list placeholder', () => {
    const p = parseBasePriority(parseCsvRows(BASES))
    expect(p.bases).toBe(2)
    expect(p.operators.map((o) => o.name)).toEqual(['Zulu Charter', 'X-Ray Aviation'])
    expect(p.operators[0]!.aircraft.map((a) => a.tail)).toEqual(['N100ZZ', 'N200ZZ'])
  })
})

describe('dispatch records → trips', () => {
  const parsed = parseDispatchRecords(rowsOf(DISPATCH), '2026-12-27')

  it('lands each record in the state its own data shows', () => {
    const byPo = Object.fromEntries(parsed.trips.map((t) => [t.po_number ?? 'none', t]))
    expect(byPo['PO-1001']!.state).toBe('closed')
    expect(byPo['PO-1002']!.state).toBe('invoiced')
    expect(byPo['none']!.state).toBe('delivered')
    expect(byPo['PO-1005']!.state).toBe('booked')
    expect(stateFromDispatch({ flight_date: null, today: '2026-01-01', invoice_amount: 10, payment_amount: 10, vendor_paid: false })).toBe('invoiced')
  })

  it('only reaches a state through steps the state machine allows', () => {
    for (const t of parsed.trips) {
      expect(t.state_path[0]).toBe('draft')
      expect(t.state_path[t.state_path.length - 1]).toBe(t.state)
      for (let i = 1; i < t.state_path.length; i++) {
        expect(canTransition(t.state_path[i - 1]!, t.state_path[i]!)).toBe(true)
      }
    }
    expect(statePathTo('closed')).toEqual([
      'draft', 'routed', 'quoted_estimated', 'offers_out', 'quoted_hard', 'booked', 'in_progress', 'delivered', 'invoiced', 'closed',
    ])
  })

  it('keeps a trip shared by two operators as one trip', () => {
    const shared = parsed.trips.filter((t) => t.po_number === 'PO-1002')
    expect(shared).toHaveLength(1)
    expect(shared[0]!.operator_names).toEqual(['Zulu Charter', 'Yankee Air'])
    expect(parsed.counts.two_operators).toBe(1)
  })

  it('counts the odd rows instead of dropping them quietly', () => {
    expect(parsed.trips).toHaveLength(5)
    expect(parsed.counts.same_po_twice).toBe(1)
    expect(parsed.counts.no_po).toBe(1)
    expect(parsed.counts.bad_dates).toBe(1)
    expect(parsed.trips.find((t) => t.po_number === 'PO-1004')!.flight_date).toBeNull()
  })
})

describe('financials sheet', () => {
  it('keeps operator 1 in the plain columns and operator 2 in the "Operator 2" columns, on one row', () => {
    const p = parseFinancialSheet(rowsOf(SHEET))
    const shared = p.records.find((r) => r.record.operator_po === 'PO-1002')!
    expect(shared.two_operators).toBe(true)
    expect(shared.record.vendor_lines.map((l) => [l.operator_slot, l.vendor_name, l.amount, l.vendor_paid])).toEqual([
      [1, 'Zulu Charter', 800, true],
      [2, 'Yankee Air', 400, false],
    ])
    expect(shared.record.vendor_amount).toBe(1200)
    expect(shared.record.vendor_paid).toBe(false)
    expect(shared.record.due_date).toBe('2026-02-05')
    expect(p.counts).toMatchObject({ two_operators: 1, no_po: 2, bad_dates: 1, repeated_rows: 1 })
  })

  it('gives a row the same id on every export, and reuses the id of a row already stored', () => {
    const first = parseFinancialSheet(rowsOf(SHEET))
    const again = parseFinancialSheet(rowsOf(SHEET).reverse())
    expect(new Set(again.records.map((r) => r.record.id))).toEqual(new Set(first.records.map((r) => r.record.id)))
    expect(new Set(first.records.map((r) => r.record.id)).size).toBe(5)

    const stored = parseFinancialSheet(rowsOf(SHEET), [
      { id: '11111111-1111-4111-8111-111111111111', po: ' po-1001 ', date: '2026-01-05', route: null },
    ])
    const hit = stored.records.find((r) => r.record.operator_po === 'PO-1001')!
    expect(hit.record.id).toBe('11111111-1111-4111-8111-111111111111')
    expect(hit.already_stored).toBe(true)
    expect(stored.records.filter((r) => r.already_stored)).toHaveLength(1)
  })
})

describe('the plan: dry run and SQL', () => {
  const files = [
    { name: 'a.csv', text: CLIENTS },
    { name: 'b.csv', text: OPERATORS },
    { name: 'c.csv', text: BASES },
    { name: 'd.csv', text: DISPATCH },
    { name: 'e.csv', text: SHEET },
    { name: 'f.csv', text: 'x,y\n1,2' },
  ]
  const plan = buildImportPlan(files, { today: '2026-12-27' })
  const sql = plan.sqlFiles.map((f) => f.sql).join('\n')

  it('recognises the files and counts what it would add', () => {
    expect(plan.files.map((f) => f.kind)).toEqual(['clients', 'approved_operators', 'base_priority', 'dispatch', 'financials', null])
    const by = Object.fromEntries(plan.tallies.map((t) => [t.table, t]))
    expect(by.clients).toMatchObject({ fresh: 2, skipped: 0 })
    expect(by.client_contacts!.reasons['contacts with no email address']).toBe(1)
    expect(by.operators!.fresh).toBe(3)
    expect(by.aircraft!.fresh).toBe(2)
    expect(by.trips).toMatchObject({ fresh: 5, skipped: 1 })
    expect(by.financial_records!.fresh).toBe(5)
    expect(plan.odd['trips with two operators']).toBe(2)
    expect(plan.odd['duplicate clients']).toBe(1)
    expect(plan.checkedAgainstLive).toBe(false)
  })

  it('writes SQL that only adds: no delete, drop, truncate or bare overwrite', () => {
    expect(plan.sqlFiles.map((f) => f.name)).toEqual([
      '01-clients.sql', '02-operators.sql', '03-trips.sql', '04-financial-records.sql', '05-ledger.sql',
    ])
    expect(sql).not.toMatch(/\b(delete\s+from|drop\s+|truncate\s+|alter\s+table)/i)
    for (const f of plan.sqlFiles) {
      expect(f.sql).toContain('begin;')
      expect(f.sql.trim().endsWith('commit;')).toBe(true)
      for (const stmt of f.sql.split(/;\n/).filter((s) => /^\s*(--[^\n]*\n)*\s*insert into/i.test(s))) {
        // Every insert is guarded: by a key it may not repeat, or by a check that the row is not there yet.
        expect(stmt).toMatch(/on conflict|not exists/i)
      }
    }
    // Operators: approval is never claimed, and stored notes win over incoming ones.
    expect(sql).not.toMatch(/onboarding_status\s*=/)
    expect(sql).toContain("notes = coalesce(nullif(o.notes, ''), v.notes)")
    // Trips carry the Lovable mark and no money or carrier names.
    expect(sql).toContain('"source":"lovable"')
    const tripSql = plan.sqlFiles.find((f) => f.name === '03-trips.sql')!.sql
    expect(tripSql).toContain("insert into public.trip_events")
    expect(tripSql).toContain("'lovable_import'")
    expect(tripSql).not.toContain('Zulu Charter')
    expect(tripSql).not.toMatch(/margin|'(1000|1500|800|1200|400|300|200)'/)
  })

  it('doubles quotes so a name cannot break out of its string', () => {
    const tricky = buildImportPlan(
      [{ name: 'c.csv', text: CLIENTS.replace('Bravo Jets LLC,Bravo Jets LLC', "O'Test Air,O'Test Air") }],
      { today: '2026-12-27' },
    )
    expect(tricky.sqlFiles[0]!.sql).toContain("'O''Test Air'")
  })

  it('splits the SQL into files under the size asked for', () => {
    const small = buildImportPlan(files, { today: '2026-12-27', maxFileBytes: 6000 })
    expect(small.sqlFiles.length).toBeGreaterThan(plan.sqlFiles.length)
    expect(packSqlFiles([{ label: 'x', statements: [] }])).toEqual([])
  })

  it('keeps real names out of the counts-only summary', () => {
    expect(plan.report).toContain('Client listed 2 times')
    expect(plan.summary).not.toContain('acme air')
    expect(plan.summary).toContain('Not moved, and why')
  })

  it('tells new from already there when it has a snapshot of the live database', () => {
    const snapshot = parseLiveSnapshot(
      JSON.stringify({
        at: '2026-12-27T00:00:00Z',
        x: false,
        c: [[null, 'ACME AIR', 'n', [], 1, ['abcd1234|pat@acme.test|']]],
        o: [['Zulu Charter', 'r', [], ['5550200|'], 'N100ZZ'], ['Other Air', '', [], [], 'N200ZZ:srp']],
        t: [['PO-1005'], []],
        f: {},
        l: {},
      }),
    )
    const checked = buildImportPlan(files, { today: '2026-12-27', snapshot })
    const by = Object.fromEntries(checked.tallies.map((t) => [t.table, t]))
    expect(by.clients).toMatchObject({ fresh: 1, change: 1, same: 0 })
    expect(by.client_rules).toMatchObject({ fresh: 1, same: 1 })
    expect(by.client_contacts!.same).toBe(1)
    expect(by.operators).toMatchObject({ fresh: 2, change: 1 })
    expect(by.operator_contacts!.same).toBe(1)
    expect(by.aircraft).toMatchObject({ same: 1, skipped: 1 })
    expect(by.trips!.reasons['trips already in the new app under the same PO']).toBe(1)
    expect(checked.checkedAgainstLive).toBe(true)
    // What is already there is left out of the SQL.
    const clientSql = checked.sqlFiles[0]!.sql
    expect(clientSql).not.toContain('pat@acme.test')
    expect(checked.sqlFiles.find((f) => f.name.includes('trips'))!.sql).not.toContain('PO-1005')
    // Without the newer contact columns the SQL leaves them out.
    expect(clientSql).not.toContain('eta_icaos')
    const withCols = buildImportPlan([{ name: 'a.csv', text: CLIENTS }], {
      today: '2026-12-27',
      snapshot: { ...EMPTY_SNAPSHOT, contact_extras: true },
    })
    expect(withCols.sqlFiles[0]!.sql).toContain('eta_icaos')
  })

  it('knows a sheet row again after the app renamed its client or its date was corrected', () => {
    const sheet = parseFinancialSheet(rowsOf(SHEET))
    // The database holds every row; one of them under another flight date.
    const held = sheet.records.map(({ match }, i) =>
      match.po
        ? `${match.po}|${i === 0 ? '2020-02-02' : (match.date ?? '')}`
        : `|${match.date ?? ''}|${match.route_key}`,
    )
    const snapshot = parseLiveSnapshot(JSON.stringify({ c: [], o: [], t: [[], []], f: held, l: held }))
    const renamed = SHEET.replace(/Acme Air/g, 'Acme').replace(/Bravo Jets/g, 'Bravo Jets LLC')
    const plan = buildImportPlan([{ name: 'e.csv', text: renamed }], { today: '2026-12-27', snapshot })
    const by = Object.fromEntries(plan.tallies.map((t) => [t.table, t]))
    expect(by.financial_records).toMatchObject({ fresh: 0, same: 5 })
    expect(plan.sqlFiles).toEqual([])
    expect(plan.summary).toMatch(/1 sheet rows already here under the same PO but another flight date/)

    // The SQL carries the same two rules for a run with no snapshot.
    const sql = buildImportPlan([{ name: 'e.csv', text: SHEET }], { today: '2026-12-27' })
      .sqlFiles.map((f) => f.sql)
      .join('\n')
    expect(sql).toContain('f.date_of_flight is not distinct from x.date_of_flight')
    expect(sql).toMatch(/not \(x\.po_once and exists/)
    expect(sql).toMatch(/not \(v\.po_once and exists/)
    expect(sql).not.toContain('m_client')
  })

  it('writes no SQL at all for rows the database already holds', () => {
    const sheet = parseFinancialSheet(rowsOf(SHEET))
    const held = sheet.records.map(({ match }) =>
      match.po ? `${match.po}|${match.date ?? ''}` : `|${match.date ?? ''}|${match.route_key}`,
    )
    const loaded = parseLiveSnapshot(JSON.stringify({ c: [], o: [], t: [[], []], f: held, l: held }))
    expect(Object.values(loaded.financial_keys).reduce((a, b) => a + b, 0)).toBe(5)
    const again = buildImportPlan([{ name: 'e.csv', text: SHEET }], { today: '2026-12-27', snapshot: loaded })
    const by = Object.fromEntries(again.tallies.map((t) => [t.table, t]))
    expect(by.financial_records).toMatchObject({ fresh: 0, same: 5 })
    expect(again.tallies[1]).toMatchObject({ fresh: 0, same: 5 })
    expect(again.sqlFiles).toEqual([])

    // One of two identical rows stored: only the second is still to add.
    const half = { ...loaded, financial_keys: Object.fromEntries(Object.entries(loaded.financial_keys).map(([k, n]) => [k, Math.min(n, 1)])) }
    const rest = buildImportPlan([{ name: 'e.csv', text: SHEET }], { today: '2026-12-27', snapshot: half })
    expect(rest.tallies[0]).toMatchObject({ fresh: 1, same: 4 })
  })
})

describe('a fresh sheet chosen in the app', () => {
  it('adds only the trips the ledger does not hold yet', () => {
    const first = planFreshSheet(SHEET)
    expect(first.error).toBeNull()
    expect(first).toMatchObject({ rows: 5, already: 0, po_taken: 0 })
    expect(first.add).toHaveLength(5)
    // Two operators on one row stay one ledger trip with two operator lines.
    const shared = first.add.find((b) => b.trip.po_written === 'PO-1002')!
    expect(shared.assignments.map((a) => [a.slot, a.operator_name])).toEqual([
      [1, 'Zulu Charter'],
      [2, 'Yankee Air'],
    ])

    // Choosing the same file again adds nothing.
    const again = planFreshSheet(SHEET, { bundles: first.add })
    expect(again).toMatchObject({ already: 5, po_taken: 0 })
    expect(again.add).toEqual([])

    // Trips stored under other ids (made from the old sheet in the app) still count as held.
    const renamed = first.add.map((b, i) => ({
      ...b,
      trip: { ...b.trip, id: `trip:other-${i}`, legacy_record_id: `other-${i}` },
    }))
    expect(planFreshSheet(SHEET, { bundles: renamed }).add).toEqual([])
  })

  it('keeps the id of a row the old sheet already holds, and leaves out a PO another trip carries', () => {
    const stored = [{ id: '22222222-2222-4222-8222-222222222222', po: 'PO-1001', date: '2026-01-05', route: null }]
    const plan = planFreshSheet(SHEET, { financials: stored })
    expect(plan.add.some((b) => b.trip.id === 'trip:22222222-2222-4222-8222-222222222222')).toBe(true)

    const other = planFreshSheet(SHEET).add.find((b) => b.trip.po_written === 'PO-1001')!
    const taken = planFreshSheet(SHEET, {
      bundles: [{ ...other, trip: { ...other.trip, id: 'trip:x', legacy_record_id: 'x', flight_date: '2024-03-03' } }],
    })
    expect(taken).toMatchObject({ already: 0, po_taken: 1 })
    expect(taken.add).toHaveLength(4)
  })

  it('refuses a file that is not the financials sheet', () => {
    expect(planFreshSheet(CLIENTS).error).toMatch(/not the financials sheet/)
    expect(planFreshSheet('').error).toMatch(/not the financials sheet/)
  })
})

describe('SQL helpers', () => {
  it('casts the first row only, and keeps a statement to the size asked for', () => {
    const table = valuesTable('v', ['a', 'b'], [
      ["'x'::text", '1::int'],
      ["'it''s::text'::text", 'null::int'],
    ])
    expect(table).toContain("('x'::text, 1::int)")
    expect(table).toContain("('it''s::text', null)")
    const rows = Array.from({ length: 250 }, (_, i) => [`'row ${i}'::text`])
    expect(chunkRows(rows).map((c) => c.length)).toEqual([100, 100, 50])
    expect(chunkRows(rows, 400).every((c) => c.length < 30)).toBe(true)
    expect(chunkRows(rows, 400).flat()).toHaveLength(250)
  })

  it('recognises a ledger trip by PO and date, whatever id or client spelling it has', () => {
    const base = { po_written: ' po-7 ', flight_date: '2026-01-05', route: 'KAAA → KBBB' }
    expect(ledgerMatchKey(base)).toBe('po:PO-7|2026-01-05')
    expect(ledgerMatchKey({ ...base, po_written: '' })).toBe('nopo:2026-01-05|kaaakbbb')
  })
})

describe('the live snapshot', () => {
  it('is one read-only statement', () => {
    expect(LIVE_SNAPSHOT_QUERY.trim().startsWith('select json_build_object(')).toBe(true)
    expect(LIVE_SNAPSHOT_QUERY.split(';').filter((s) => s.trim())).toHaveLength(1)
    expect(LIVE_SNAPSHOT_QUERY).not.toMatch(/\b(insert|update|delete|drop|alter|truncate)\b/i)
  })

  it('reads the saved answer however it was wrapped', () => {
    const inner = {
      at: 'now',
      x: true,
      c: [['import-acme-air', 'Acme Air', 'tp', ['bases'], 0, ['0a1b2c3d|pat@acme.test|c']]],
      o: [['Zulu Charter', 'bu', ['pax'], ['5550200|ops@zulu.test'], 'N100ZZ:sr N200ZZ']],
      t: [['PO-1'], ['po:PO1']],
      f: ['PO-1|2026-01-05', 'PO-1|2026-01-05', 'PO-2|2026-02-01', '|2025-01-07|kaaakbbb'],
      l: [],
    }
    const plain = parseLiveSnapshot(JSON.stringify(inner))
    expect(plain.contact_extras).toBe(true)
    expect(plain.clients[0]).toMatchObject({ legacy_key: 'import-acme-air', blank: ['billing_terms', 'po_prefix'] })
    expect(plain.client_contacts[0]).toMatchObject({ id8: '0a1b2c3d', email: 'pat@acme.test', blank: ['cell'] })
    expect(plain.client_rules).toEqual([])
    expect(plain.operators[0]!.blank).toEqual(['base_icao', 'usefulness'])
    expect(plain.operator_contacts[0]).toMatchObject({ cell: '5550200', email: 'ops@zulu.test' })
    expect(plain.aircraft).toEqual([
      { operator_id: plain.operators[0]!.id, tail: 'N100ZZ', blank: ['seats', 'range_nm'] },
      { operator_id: plain.operators[0]!.id, tail: 'N200ZZ', blank: [] },
    ])
    expect(plain.trips).toEqual({ pos: ['PO-1'], lovable_keys: ['po:PO1'] })
    expect(plain.financial_keys).toEqual({ 'po:PO-1|2026-01-05': 2, 'po:PO-2|2026-02-01': 1, 'nopo:2025-01-07|kaaakbbb': 1 })
    expect(plain.financial_pos).toEqual({ 'PO-1': 2, 'PO-2': 1 })
    // An older snapshot grouped the same entries under each client's name.
    const older = parseLiveSnapshot(JSON.stringify({ ...inner, f: { acmeair: ['PO-1|2026-01-05'], other: ['PO-2|2026-02-01'] } }))
    expect(older.financial_keys).toEqual({ 'po:PO-1|2026-01-05': 1, 'po:PO-2|2026-02-01': 1 })

    expect(parseLiveSnapshot(JSON.stringify([{ snapshot: inner }])).clients).toHaveLength(1)
    const wrapped = JSON.stringify({ result: `Note about the data.\n<data>\n${JSON.stringify([{ snapshot: inner }])}\n</data>\nEnd.` })
    expect(parseLiveSnapshot(wrapped).operators).toHaveLength(1)
    expect(() => parseLiveSnapshot('{"nope":1}')).toThrow()
  })
})
