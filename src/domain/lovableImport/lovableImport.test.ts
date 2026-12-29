import { describe, expect, it } from 'vitest'
import { profilesFromClientExportCsv } from '../clientExportImport'
import { canTransition } from '../stateMachine'
import {
  buildImportPlan,
  clientContactId,
  contactIdentity,
  detectExportKind,
  mergeOperatorParses,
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

// The same files with what the import used to leave behind filled in.
// Clients: a note on a contact, a note on a base, a contact with no email
// (listed twice, the second time in capitals) and a contact row with nothing on it.
const CLIENTS_FULL = CLIENTS.replace(
  'CONTACT,Acme Air,Acme Air,,,,,,,,,,Pat Sample,',
  'CONTACT,Acme Air,Acme Air,,,,,,,,,Calls back after noon,Pat Sample,',
)
  .replace(
    'CONTACT,Acme Air,Acme Air,,,,,,,,,,No Email,primary,,,555-0102,true,false,false,,,,,,',
    [
      'CONTACT,Acme Air,Acme Air,,,,,,,,,Night desk,No Email,primary,,,555-0102,true,false,false,,,,,,',
      'CONTACT,Acme Air,Acme Air,,,,,,,,,,NO EMAIL,primary,Lead,,,false,false,false,,,,,,',
      'CONTACT,Acme Air,Acme Air,,,,,,,,,,,primary,,,,false,false,false,,,,,,',
    ].join('\n'),
  )
  .replace(
    'BASE,Acme Air,Acme Air,,,,,,,,,,,,,,,,,,KAAA,Alpha base,',
    'BASE,Acme Air,Acme Air,,,,,,,,,Gate code at the desk,,,,,,,,,KAAA,Alpha base,',
  )
// Operators: both addresses on the approved list, and a billing email and website on a call-order row.
const OPERATORS_FULL = OPERATORS.replace(
  'freight,,,"Made up, quoted note"',
  'freight,"1 Hangar Rd, Testville, OH 44000","PO Box 1, Testville, OH 44000","Made up, quoted note"',
)
const BASES_FULL = BASES.replace(
  'Zulu Charter,KZZZ,Midwest,555-0200,,,,,,,,,,,yes',
  'Zulu Charter,KZZZ,Midwest,555-0200,,,,,,,,,other@zulu.test,other.zulu.test,yes',
).replace('X-Ray Aviation,KXXX,,555-0300,,,,,,,,,,,no', 'X-Ray Aviation,KXXX,,555-0300,,,,,,,,,ap@xray.test,xray.test,no')

/** A snapshot of an empty database where every newer column is live. */
const ALL_COLUMNS = {
  ...EMPTY_SNAPSHOT,
  contact_extras: true,
  columns_checked: true,
  contact_notes: true,
  contact_email_optional: true,
  operator_extras: true,
  aircraft_class: true,
}
const CAP_KEYS = ['pax', 'cargo', 'hazmat', 'medivac', 'ops_24hr', 'lovable']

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
  it('keeps the name a person typed next to a number, with the night line ahead of the office', () => {
    const head = 'Type,Company,Base Location,24hr Phone,Company Number,Extra Contacts,Primary Contact,Contact Phone,Contact Email'
    const planes = ',Tail #,Aircraft Type,Category,Class,Seats,Range (NM),Max Payload (lbs),Active'
    const read = (row: string) => parseApprovedOperators(parseCsvRows([head, planes, row].join('\n'))).operators[0]!.contacts
    expect(
      read('COMPANY,Zulu Charter,KAAA,555-0101,555-0102,Main: 555-0102 | 24/7 - Alex: 555-0101 | Pilot - Kim: 555-0103,,555-0102,').map(
        (c) => [c.name, c.cell, c.after_hours, c.order],
      ),
    ).toEqual([
      ['Alex', '555-0101', true, 0],
      ['Main', '555-0102', false, 1],
      ['Pilot - Kim', '555-0103', false, 2],
    ])
    expect(read('COMPANY,Zulu Charter,KAAA,,,24/7: 555-0101,,555-0101,')).toMatchObject([{ name: '24 hour line', after_hours: true }])
  })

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

  it('reads insurance, addresses, billing email, website, FAA office, best use, fleet size and aircraft class', () => {
    expect(OPERATORS_FULL).not.toBe(OPERATORS)
    const zulu = parseApprovedOperators(parseCsvRows(OPERATORS_FULL)).operators[0]!
    expect(zulu).toMatchObject({
      // "Insurance $" is whole dollars; it is kept in whole cents.
      insurance_amount_cents: 100_000_000,
      insurance_notes: 'made up',
      verified_address: '1 Hangar Rd, Testville, OH 44000',
      billing_address: 'PO Box 1, Testville, OH 44000',
      billing_email: 'ap@zulu.test',
      website: 'zulu.test',
      faa_office: 'TEST-FSDO',
      best_use: 'freight',
      fleet_size: 2,
    })
    expect(zulu.aircraft[0]).toMatchObject({ tail: 'N100ZZ', category: 'Light jet', aircraft_class: 'Jet' })
    // A blank cell is nothing to carry, and so is the 0 Lovable stores for "not set".
    const yankee = parseApprovedOperators(parseCsvRows(OPERATORS_FULL)).operators[1]!
    expect(yankee).toMatchObject({
      insurance_amount_cents: null,
      insurance_notes: null,
      verified_address: null,
      billing_address: null,
      billing_email: null,
      website: null,
      faa_office: null,
      best_use: null,
      fleet_size: null,
    })
    const zeroed = parseApprovedOperators(parseCsvRows(OPERATORS.replace(',2,1000000,made up,', ',0,0,,'))).operators[0]!
    expect(zeroed).toMatchObject({ fleet_size: null, insurance_amount_cents: null, insurance_notes: null })
    expect(parseApprovedOperators(parseCsvRows(OPERATORS.replace(',1000000,made up,', ',"$2,500,000.50",made up,'))).operators[0]!.insurance_amount_cents).toBe(250_000_050)
  })

  it('reads billing email and website off the call-order file, and lets the approved list win', () => {
    expect(BASES_FULL).not.toBe(BASES)
    const calls = parseBasePriority(parseCsvRows(BASES_FULL))
    expect(calls.operators.find((o) => o.name === 'Zulu Charter')).toMatchObject({
      billing_email: 'other@zulu.test',
      website: 'other.zulu.test',
      capabilities: { pax: true },
    })
    expect(calls.operators.find((o) => o.name === 'X-Ray Aviation')).toMatchObject({
      billing_email: 'ap@xray.test',
      website: 'xray.test',
    })
    const merged = mergeOperatorParses([parseApprovedOperators(parseCsvRows(OPERATORS_FULL)), calls])
    expect(merged.find((o) => o.name === 'Zulu Charter')).toMatchObject({
      billing_email: 'ap@zulu.test',
      website: 'zulu.test',
    })
    // A tail seen in both files keeps the class the approved list gave it.
    expect(merged.find((o) => o.name === 'Zulu Charter')!.aircraft.map((a) => [a.tail, a.aircraft_class])).toEqual([
      ['N100ZZ', 'Jet'],
      ['N200ZZ', null],
    ])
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

describe('what the import used to leave behind', () => {
  const full = [
    { name: 'a.csv', text: CLIENTS_FULL },
    { name: 'b.csv', text: OPERATORS_FULL },
    { name: 'c.csv', text: BASES_FULL },
  ]
  const tallyOf = (plan: ReturnType<typeof buildImportPlan>) => Object.fromEntries(plan.tallies.map((t) => [t.table, t]))
  const sqlOf = (plan: ReturnType<typeof buildImportPlan>) => plan.sqlFiles.map((f) => f.sql).join('\n')
  /**
   * The answer to the snapshot query. `n` says which columns of migration
   * 0056 are live (all of them unless told otherwise); null is an answer
   * saved before the query asked.
   */
  const snap = (c: unknown[], o: unknown[], n: unknown[] | null = [9, 1, 1, true]) =>
    parseLiveSnapshot(JSON.stringify({ at: 'now', x: true, ...(n ? { n } : {}), c, o, t: [[], []], f: [], l: [] }))

  it('reads the note typed on a contact and on a base off the one notes column', () => {
    expect(CLIENTS_FULL.split('\n')).toHaveLength(CLIENTS.split('\n').length + 2)
    const acme = profilesFromClientExportCsv(CLIENTS_FULL).find((c) => c.name === 'Acme Air')!
    // The client's own note is still the CLIENT row's.
    expect(acme.notes).toBe('Made up note')
    expect(acme.contacts.find((c) => c.email === 'pat@acme.test')!.notes).toBe('Calls back after noon')
    expect(acme.profile.bases).toEqual([expect.objectContaining({ icao: 'KAAA', notes: 'Gate code at the desk' })])
    // A contact or a base with nothing typed gets no note at all.
    expect(acme.contacts.find((c) => c.email === 'sup@acme.test')).not.toHaveProperty('notes')
    expect(profilesFromClientExportCsv(CLIENTS)[0]!.profile.bases![0]).not.toHaveProperty('notes')
  })

  it('keeps a contact with no email only when asked, one per name', () => {
    // Left alone, the reader gives every contact an email, as it always did.
    expect(profilesFromClientExportCsv(CLIENTS_FULL)[0]!.contacts.every((c) => c.email.includes('@'))).toBe(true)
    const acme = profilesFromClientExportCsv(CLIENTS_FULL, { contactsWithNoEmail: true })[0]!
    const lone = acme.contacts.filter((c) => !c.email)
    // Listed twice under two spellings: one contact, with the blanks of the first filled from the second.
    expect(lone).toEqual([
      expect.objectContaining({ name: 'No Email', email: '', cell: '555-0102', title: 'Lead', notes: 'Night desk' }),
    ])
    // Its own email is never guessed, and it does not become the client's address.
    expect(acme.email).toBe('pat@acme.test')
    expect(acme.profile.allowed_email_domains).toEqual(['acme.test'])

    // The same name as a contact that has an email is that contact: its blank phone is filled, nothing else.
    const twin = CLIENTS_FULL.replace('Pat Sample,primary,Buyer,pat@acme.test,555-0101,', 'Pat Sample,primary,Buyer,pat@acme.test,,').replace(
      'Night desk,No Email,primary,,,555-0102,',
      'Other note,pat sample,primary,,,555-0199,',
    )
    const folded = profilesFromClientExportCsv(twin, { contactsWithNoEmail: true })[0]!
    expect(folded.contacts.filter((c) => /pat sample/i.test(c.name))).toEqual([
      expect.objectContaining({ email: 'pat@acme.test', cell: '555-0199', notes: 'Calls back after noon' }),
    ])
  })

  it('tells a contact with no email by its name, and never by an email it does not have', () => {
    expect(contactIdentity({ email: ' Pat@Acme.Test ', name: 'Pat' })).toBe('pat@acme.test')
    expect(contactIdentity({ email: '', name: 'No  E-mail' })).toBe('name:noemail')
    const a = clientContactId('import-acme-air', contactIdentity({ email: '', name: 'No Email' }))
    expect(a).toBe(clientContactId('import-acme-air', contactIdentity({ email: '', name: 'NO EMAIL' })))
    expect(a).not.toBe(clientContactId('import-acme-air', contactIdentity({ email: '', name: 'Other Person' })))
    // An email contact keeps the id it had before this change.
    expect(clientContactId('import-acme-air', contactIdentity({ email: 'pat@acme.test', name: 'Pat' }))).toBe(
      clientContactId('import-acme-air', 'pat@acme.test'),
    )
  })

  it('writes every new field once the live tables have the columns', () => {
    const plan = buildImportPlan(full, { today: '2026-12-27', snapshot: ALL_COLUMNS })
    const sql = sqlOf(plan)
    const operators = plan.sqlFiles.find((f) => f.name === '02-operators.sql')!.sql
    for (const column of [
      'insurance_amount_cents', 'insurance_notes', 'verified_address', 'billing_address', 'billing_email',
      'website', 'faa_office', 'best_use', 'fleet_size', 'aircraft_class',
    ]) {
      expect(operators).toContain(column)
    }
    // Insurance goes in as whole cents, in a column wide enough for them.
    expect(operators).toContain('null::bigint')
    expect(operators).toMatch(/'freight', 4, 100000000, 2, /)
    for (const value of [
      "'made up'", "'1 Hangar Rd, Testville, OH 44000'", "'PO Box 1, Testville, OH 44000'",
      "'ap@zulu.test'", "'zulu.test'", "'TEST-FSDO'", "'freight'", "'ap@xray.test'", "'xray.test'", "'Jet'",
    ]) {
      expect(operators).toContain(value)
    }
    // The approved list is read first, so the call-order file's billing email for the same company is not used.
    expect(operators).not.toContain('other@zulu.test')

    const clients = plan.sqlFiles.find((f) => f.name === '01-clients.sql')!.sql
    // A new client's base carries its note inside the client's profile.
    expect(clients).toContain('"notes":"Gate code at the desk"')
    expect(clients).toMatch(/insert into public\.client_contacts \(id, client_id, name, role, email, cell, notify_prefs, kind, title, eta_icaos, notes\)/)
    expect(clients).toContain("'Calls back after noon'")
    // The contact with no email goes in with a blank email and the id its name gives it.
    expect(clients).toContain(`'${clientContactId('import-acme-air', 'name:noemail')}'`)
    expect(clients).toMatch(/'No Email', 'requester', null, '555-0102'/)
    expect(clients).toContain("'Night desk'")
    const by = tallyOf(plan)
    expect(by.client_contacts!.reasons['contacts with no email address']).toBeUndefined()
    expect(by.client_contacts!.reasons['contacts with no name, email or phone']).toBe(1)
    // pat, the two base mailboxes and the one contact with no email.
    expect(by.client_contacts!.fresh).toBe(4)

    // Nothing of this is left on the not-moved list, and the rest of that list is untouched.
    const left = plan.notMoved.join('\n')
    expect(left).not.toMatch(/insurance amount|billing email|fleet size|class of each aircraft|notes typed|contacts with no email address|base notes/)
    expect(left).toContain('1 contacts with no name, email or phone')
    expect(left).toContain('base diagram pictures')
    expect(left).toContain('approval tier')
    expect(left).toContain('Call order: 2 base lists')
    expect(left).toContain('Finder marks')
    expect(plan.decisions.join('\n')).toContain('1 contacts have no email address. Each is told apart by its name')
    // Still additive only.
    expect(sql).not.toMatch(/\b(delete\s+from|drop\s+|truncate\s+|alter\s+table)/i)
  })

  it('keeps the new app\'s value: every new field only fills a blank', () => {
    const sql = sqlOf(buildImportPlan(full, { today: '2026-12-27', snapshot: ALL_COLUMNS }))
    for (const column of ['insurance_notes', 'verified_address', 'billing_address', 'billing_email', 'website', 'faa_office', 'best_use']) {
      expect(sql).toContain(`${column} = coalesce(nullif(o.${column}, ''), v.${column})`)
    }
    expect(sql).toContain('insurance_amount_cents = coalesce(o.insurance_amount_cents, v.insurance_amount_cents)')
    expect(sql).toContain('fleet_size = coalesce(o.fleet_size, v.fleet_size)')
    expect(sql).toContain("aircraft_class = coalesce(nullif(aircraft.aircraft_class, ''), excluded.aircraft_class)")
    // A contact's note and a base's note are written only where there is none.
    expect(sql).toMatch(/update public\.client_contacts cc set notes = x\.notes[\s\S]*?nullif\(cc\.notes, ''\) is null/)
    expect(sql).not.toMatch(/notes = excluded\.notes/)

    // An operator the new app already holds: only the blanks count as a change.
    const lines = ['5550205|sam@zulu.test', '5550200|', '5550201|', '5550202|', '5550203|', '5550204|']
    const only = [{ name: 'b.csv', text: OPERATORS_FULL }]
    const held = snap([], [['Zulu Charter', '', CAP_KEYS, lines, 'N100ZZ']])
    expect(tallyOf(buildImportPlan(only, { today: '2026-12-27', snapshot: held })).operators).toMatchObject({ fresh: 1, change: 0, same: 1 })
    expect(tallyOf(buildImportPlan(only, { today: '2026-12-27', snapshot: held })).aircraft).toMatchObject({ change: 0, same: 1 })
    for (const letter of ['i', 'j', 'a', 'd', 'm', 'w', 'f', 's', 'z']) {
      const blank = snap([], [['Zulu Charter', letter, CAP_KEYS, lines, 'N100ZZ']])
      expect(tallyOf(buildImportPlan(only, { today: '2026-12-27', snapshot: blank })).operators).toMatchObject({ change: 1, same: 0 })
    }
    const noClass = snap([], [['Zulu Charter', '', CAP_KEYS, lines, 'N100ZZ:k']])
    expect(tallyOf(buildImportPlan(only, { today: '2026-12-27', snapshot: noClass })).aircraft).toMatchObject({ change: 1, same: 0 })
    // A blank the export has nothing for is not a change: Yankee Air has no insurance to give.
    const yankee = snap([], [['Yankee Air', 'ijadmwfsz', ['cargo', 'pax', 'lovable'], [], '']])
    expect(tallyOf(buildImportPlan(only, { today: '2026-12-27', snapshot: yankee })).operators).toMatchObject({ fresh: 1, change: 0, same: 1 })
  })

  it('fills a blank contact note or base note on a client the new app already holds, and nothing else', () => {
    const only = [{ name: 'a.csv', text: CLIENTS_FULL }]
    const keys = ['source', 'front_desk_phone', 'vendor_number', 'needs_vendor_number', 'billing_address', 'bases', 'allowed_email_domains']
    const contacts = (pat: string) => [pat, 'bbbb0002|sup@acme.test||kaaasupervisors', 'bbbb0003|stores@acme.test||kaaastores', 'bbbb0004|||noemail']
    const client = (pat: string, bases: string) => [[null, 'Acme Air', '', keys, 1, contacts(pat), bases]]

    // Everything already has a note: nothing to do for this client.
    const done = buildImportPlan(only, { today: '2026-12-27', snapshot: snap(client('bbbb0001|pat@acme.test||patsample', 'KAAA'), []) })
    expect(tallyOf(done).clients).toMatchObject({ fresh: 1, change: 0, same: 1 })
    expect(tallyOf(done).client_contacts).toMatchObject({ fresh: 0, change: 0, same: 4 })
    expect(sqlOf(done)).not.toContain('Acme Air')

    // The contact is there under another id (the app saved the client since) with no note: the note is filled.
    const blankNote = buildImportPlan(only, { today: '2026-12-27', snapshot: snap(client('bbbb0001|pat@acme.test|o|patsample', 'KAAA'), []) })
    expect(tallyOf(blankNote).client_contacts).toMatchObject({ fresh: 0, change: 1, same: 3 })
    expect(sqlOf(blankNote)).toContain("'Calls back after noon'")
    expect(sqlOf(blankNote)).not.toContain('Night desk')

    // The contact with no email is already there under its name, with no note.
    const lone = buildImportPlan(only, {
      today: '2026-12-27',
      snapshot: snap([[null, 'Acme Air', '', keys, 1, [...contacts('bbbb0001|pat@acme.test||patsample').slice(0, 3), 'bbbb0004||o|noemail'], 'KAAA']], []),
    })
    expect(tallyOf(lone).client_contacts).toMatchObject({ fresh: 0, change: 1, same: 3 })
    expect(sqlOf(lone)).toContain("'Night desk'")
    expect(sqlOf(lone)).toMatch(/x\.email is null and lower\(regexp_replace\(coalesce\(cc\.name, ''\)/)

    // The base is on the client with no note: the note is filled, and only that base is touched.
    const blankBase = buildImportPlan(only, { today: '2026-12-27', snapshot: snap(client('bbbb0001|pat@acme.test||patsample', 'KZZZ:n KAAA:n'), []) })
    expect(tallyOf(blankBase).clients).toMatchObject({ fresh: 1, change: 1, same: 0 })
    const baseSql = sqlOf(blankBase)
    expect(baseSql).toContain("jsonb_set(c.profile, '{bases}'")
    expect(baseSql).toMatch(/\('import-acme-air'::text, 'acmeair'::text, 'KAAA'::text, 'Gate code at the desk'::text\)/)
    expect(baseSql).toContain("nullif(b.elem ->> 'notes', '') is null")
    // The client row itself is left out: only the base-note statement carries it.
    expect(baseSql).not.toContain("'Acme Air'")
    expect(blankBase.notMoved.join('\n')).not.toContain('base notes for a base')

    // The new app's own base list does not hold that base: it is kept as it is, and the report says so.
    const otherBases = buildImportPlan(only, { today: '2026-12-27', snapshot: snap(client('bbbb0001|pat@acme.test||patsample', 'KZZZ:n'), []) })
    expect(tallyOf(otherBases).clients).toMatchObject({ change: 0, same: 1 })
    expect(sqlOf(otherBases)).not.toContain('Gate code')
    expect(otherBases.notMoved.join('\n')).toContain('1 base notes for a base the new app does not list on that client')

    // With no snapshot the SQL looks for itself.
    expect(sqlOf(buildImportPlan(only, { today: '2026-12-27' }))).toContain("jsonb_set(c.profile, '{bases}'")
  })

  it('falls back to what it did before when the live tables lack the columns, and says which update is missing', () => {
    const before = buildImportPlan([{ name: 'a.csv', text: CLIENTS }, { name: 'b.csv', text: OPERATORS }, { name: 'c.csv', text: BASES }], {
      today: '2026-12-27',
      snapshot: snap([], [], null),
    })
    const missing = buildImportPlan(full, { today: '2026-12-27', snapshot: snap([], [], [0, 0, 0, false]) })
    const sql = sqlOf(missing)
    const operators = missing.sqlFiles.find((f) => f.name === '02-operators.sql')!.sql
    for (const column of [
      'insurance_amount_cents', 'insurance_notes', 'verified_address', 'billing_address', 'billing_email',
      'website', 'faa_office', 'best_use', 'fleet_size', 'aircraft_class',
    ]) {
      expect(operators).not.toContain(column)
    }
    expect(operators).not.toMatch(/100000000|Hangar Rd|ap@zulu\.test|xray\.test|TEST-FSDO|'Jet'/)
    expect(sql).not.toMatch(/client_contacts \([^)]*notes\)/)
    expect(sql).not.toMatch(/update public\.client_contacts/)
    expect(sql).not.toContain('Calls back after noon')
    expect(sql).not.toContain('Night desk')
    expect(sql).not.toContain("'No Email'")
    // Same statements, in the same order, as a run on files with none of the new values.
    const shape = (p: ReturnType<typeof buildImportPlan>) =>
      p.sqlFiles.flatMap((f) => f.sql.split('\n').filter((l) => /^(insert into|update|with x as)/.test(l)))
    expect(shape(before).length).toBeGreaterThan(6)
    expect(shape(missing)).toEqual(shape(before))
    expect(tallyOf(missing).client_contacts!.reasons['contacts with no email address']).toBe(2)
    expect(tallyOf(missing).client_contacts!.fresh).toBe(3)

    const left = missing.notMoved.join('\n')
    const update = 'database update 0056 (supabase/migrations/0056_lovable_leftovers.sql) has not been applied there'
    expect(left).toContain(`Operators: insurance amount and notes, addresses, billing email, website, FAA office, "best use" and fleet size (2 operators in these files have some of them). The live operators table has no columns for them yet: ${update}.`)
    expect(left).toContain(`Operators: the class of each aircraft (1 in these files). The live aircraft table has no column for it yet: ${update}.`)
    expect(left).toContain(`Clients: the notes typed on a contact (1 in these files). The live contacts table has no column for them yet: ${update}.`)
    expect(left).toContain('Clients: contacts with no email address (2 in these files). The live contacts table does not take a contact with no email address.')

    // A partly applied update is not good enough: all nine operator columns or none.
    const partly = buildImportPlan(full, { today: '2026-12-27', snapshot: snap([], [], [8, 1, 1, true]) })
    expect(sqlOf(partly)).not.toContain('insurance_notes')
    expect(sqlOf(partly)).toContain('aircraft_class')
    expect(partly.notMoved.join('\n')).toContain('Operators: insurance amount')

    // No snapshot at all: nothing is known, so nothing new is written and the report says how to find out.
    const blind = buildImportPlan(full, { today: '2026-12-27' })
    expect(sqlOf(blind)).not.toMatch(/insurance_notes|aircraft_class|Calls back after noon|'No Email'/)
    expect(blind.notMoved.join('\n')).toContain('Written only when a snapshot shows the live operators table has columns for them.')
    expect(blind.notMoved.join('\n')).toContain('Carried only when a snapshot shows the live contacts table takes a contact with no email.')

    // A snapshot saved with the older query cannot say either way, and the report does not pretend it can.
    const older = buildImportPlan(full, { today: '2026-12-27', snapshot: snap([], [], null) })
    expect(sqlOf(older)).not.toMatch(/insurance_notes|aircraft_class|Calls back after noon|'No Email'/)
    expect(older.notMoved.join('\n')).toContain('older query that does not say whether the live operators table has columns for them. Run 00-live-snapshot-query.sql again')
    expect(older.notMoved.join('\n')).not.toContain('has not been applied there')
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

  it('gives each bill to the right operator, and leaves one that is there alone', () => {
    const withBills = SHEET.replace('Yes,Yes,Yes,,,,,,No,No bill,', 'Yes,Yes,Yes,,,,,,No,vendor_bills/one.pdf,').replace(
      'No,No bill,No bill',
      'No,vendor_bills/first.JPEG,vendor_bills/second.pdf',
    )
    const plan = planFreshSheet(withBills)
    const name = (id: string) => plan.add.flatMap((b) => b.assignments).find((a) => a.id === id)!.operator_name
    expect(plan.bills.map((b) => [b.po, name(b.assignment_id), b.file, b.mime])).toEqual([
      ['PO-1001', 'Zulu Charter', 'vendor_bills/one.pdf', 'application/pdf'],
      ['PO-1002', 'Zulu Charter', 'vendor_bills/first.JPEG', 'image/jpeg'],
      ['PO-1002', 'Yankee Air', 'vendor_bills/second.pdf', 'application/pdf'],
    ])
    // The bucket's own rule on names.
    for (const b of plan.bills) expect(b.path).toMatch(/^sheet\/[A-Za-z0-9-]{1,200}\.(pdf|jpg|png|heic|heif)$/)
    expect(new Set(plan.bills.map((b) => b.path)).size).toBe(3)

    // Trips here already: only the operator without a bill gets one, and a deleted trip gets none.
    const held = plan.add.map((b) =>
      b.trip.po_written === 'PO-1002'
        ? { ...b, assignments: b.assignments.map((a) => (a.slot === 1 ? { ...a, document_path: 'theirs.pdf' } : a)) }
        : b.trip.po_written === 'PO-1001'
          ? { ...b, trip: { ...b.trip, deleted_at: '2030-01-01T00:00:00Z' } }
          : b,
    )
    const later = planFreshSheet(withBills, { bundles: held })
    expect(later).toMatchObject({ add: [], already: 5, bills_already: 1 })
    expect(later.bills.map((b) => b.file)).toEqual(['vendor_bills/second.pdf'])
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

  it('asks whether the columns of migration 0056 are live, and still runs where they are not', () => {
    // It asks the catalogue for each column by name, and whether a contact may have no email.
    for (const column of [
      'insurance_amount_cents', 'insurance_notes', 'verified_address', 'billing_address', 'billing_email',
      'website', 'faa_office', 'best_use', 'fleet_size', 'aircraft_class',
    ]) {
      expect(LIVE_SNAPSHOT_QUERY).toMatch(new RegExp(`column_name in \\([^)]*'${column}'`))
    }
    expect(LIVE_SNAPSHOT_QUERY).toContain("table_name = 'client_contacts' and column_name in ('notes', 'email')")
    expect(LIVE_SNAPSHOT_QUERY).toContain("is_nullable = 'YES'")
    // It never names a column that may be missing as a column: that would fail the whole query.
    expect(LIVE_SNAPSHOT_QUERY).not.toMatch(/\bo\.(insurance_|verified_|billing_|website|faa_office|best_use|fleet_size)/)
    expect(LIVE_SNAPSHOT_QUERY).not.toMatch(/\ba\.aircraft_class|\bcc\.notes/)
    expect(LIVE_SNAPSHOT_QUERY).toContain("to_jsonb(o) ->> 'insurance_notes'")
    expect(LIVE_SNAPSHOT_QUERY).toContain("to_jsonb(a) ->> 'aircraft_class'")
    expect(LIVE_SNAPSHOT_QUERY).toContain("to_jsonb(cc) ->> 'notes'")
  })

  it('reads which columns are live, the blanks in them, and each client\'s bases', () => {
    const live = parseLiveSnapshot(
      JSON.stringify({
        x: true,
        n: [9, 1, 1, true],
        c: [['import-acme-air', 'Acme Air', '', ['bases'], 0, ['0a1b2c3d|pat@acme.test|co|patsample', 'ffff0000|||noemail'], 'KAAA:n KBBB']],
        o: [['Zulu Charter', 'ijz', [], [], 'N100ZZ:k N200ZZ']],
        t: [[], []],
        f: [],
        l: [],
      }),
    )
    expect(live).toMatchObject({
      columns_checked: true,
      operator_extras: true,
      aircraft_class: true,
      contact_notes: true,
      contact_email_optional: true,
    })
    expect(live.client_contacts).toEqual([
      { client_id: 'client-0', id8: '0a1b2c3d', email: 'pat@acme.test', blank: ['cell', 'notes'], name_key: 'patsample' },
      { client_id: 'client-0', id8: 'ffff0000', email: null, blank: [], name_key: 'noemail' },
    ])
    expect(live.clients[0]!.bases).toEqual([
      { icao: 'KAAA', blank_note: true },
      { icao: 'KBBB', blank_note: false },
    ])
    expect(live.operators[0]!.blank).toEqual(['insurance_amount_cents', 'insurance_notes', 'fleet_size'])
    expect(live.aircraft.map((a) => a.blank)).toEqual([['aircraft_class'], []])

    // Some columns live, some not; and a contacts table that insists on an email.
    expect(parseLiveSnapshot(JSON.stringify({ n: [8, 0, 1, false], c: [], o: [] }))).toMatchObject({
      columns_checked: true,
      operator_extras: false,
      aircraft_class: false,
      contact_notes: true,
      contact_email_optional: false,
    })
    // A snapshot saved before the query asked: unknown, which is treated as not there.
    const older = parseLiveSnapshot(JSON.stringify({ c: [['k', 'Acme Air', '', ['bases'], 0, ['0a1b2c3d|pat@acme.test|c']]], o: [] }))
    expect(older).toMatchObject({
      columns_checked: false,
      operator_extras: false,
      aircraft_class: false,
      contact_notes: false,
      contact_email_optional: false,
    })
    expect(older.clients[0]!.bases).toBeNull()
    expect(older.client_contacts[0]!.name_key).toBe('')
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
