import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>

/** A stand-in database: a few tables, a list of columns it does not have, and a log of what was saved. */
const db = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  missing: new Set<string>(),
  updates: [] as Array<{ table: string; body: Record<string, unknown>; id: string | null }>,
}))

const mem = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => {
    mem.set(k, v)
  },
  removeItem: (k: string) => {
    mem.delete(k)
  },
})

vi.mock('@/lib/supabase', () => {
  function query(table: string) {
    let mode: 'select' | 'update' = 'select'
    let cols = '*'
    let body: Row = {}
    let id: string | null = null
    let returning = false
    const run = () => {
      const named =
        mode === 'select'
          ? cols.split(',').map((c) => c.trim()).filter((c) => c !== '*' && !c.includes('('))
          : Object.keys(body)
      const bad = named.find((n) => db.missing.has(`${table}.${n}`))
      if (bad) return { data: null, error: { message: `column ${table}.${bad} does not exist` } }
      const rows = db.tables[table] ?? []
      if (mode === 'select') return { data: rows.map((r) => ({ ...r })), error: null }
      db.updates.push({ table, body, id })
      const hit = rows.filter((r) => r.id === id)
      for (const r of hit) Object.assign(r, body)
      return { data: returning ? hit.map((r) => ({ id: r.id })) : null, error: null }
    }
    const q = {
      select(c: string) {
        if (mode === 'update') returning = true
        else cols = c
        return q
      },
      update(b: Row) {
        mode = 'update'
        body = b
        return q
      },
      eq(_col: string, value: string) {
        id = value
        return q
      },
      order: () => q,
      then<T>(done: (r: ReturnType<typeof run>) => T) {
        return Promise.resolve(run()).then(done)
      },
    }
    return q
  }
  return { isSupabaseConfigured: true, supabase: { from: query } }
})

import { __resetNetworkCacheForTests, getCachedNetwork, loadNetwork } from '@/lib/networkData'
import {
  __resetNetworkSheetForTests,
  ensureNetworkSheetLoaded,
  saveAircraftClass,
  saveOperatorOnFile,
  updateSheetAircraftField,
  updateSheetOperatorField,
} from '@/lib/networkSheetStore'

const OP = '11111111-1111-4111-8111-111111111111'
const AC = '22222222-2222-4222-8222-222222222222'
const ON_FILE = [
  'insurance_amount_cents', 'insurance_notes', 'verified_address', 'billing_address', 'billing_email',
  'website', 'faa_office', 'best_use', 'fleet_size',
]

/** What this browser keeps for itself, as it would be read back after a reload. */
function keptInBrowser(): { operators: Record<string, Row>; aircraft: Record<string, Row> } {
  return JSON.parse(mem.get('onfly.network.sheet.overrides.v1') ?? '{"operators":{},"aircraft":{}}')
}

const settle = () => new Promise((r) => setTimeout(r, 0))

function seed(opts: { withColumns: boolean }) {
  db.missing.clear()
  db.updates.length = 0
  if (!opts.withColumns) {
    for (const c of ON_FILE) db.missing.add(`operators.${c}`)
    db.missing.add('aircraft.aircraft_class')
  }
  db.tables = {
    operators: [
      {
        id: OP,
        name: 'Zulu Charter',
        base_icao: 'KZZZ',
        needs_info: [],
        ops_email: 'ops@zulu.test',
        notes: null,
        quote_link_channel: null,
        ...(opts.withColumns
          ? { insurance_amount_cents: 100000000, insurance_notes: 'made up', fleet_size: 2, website: null }
          : {}),
      },
    ],
    aircraft: [
      {
        id: AC,
        operator_id: OP,
        tail: 'N100ZZ',
        type_name: 'Test Jet 100',
        category: 'Light jet',
        needs_info: [],
        active: true,
        operators: { name: 'Zulu Charter' },
        ...(opts.withColumns ? { aircraft_class: 'light_jet' } : {}),
      },
    ],
    type_specs: [],
    operator_contacts: [],
    rates_block: [],
  }
}

describe('operator details on file, loaded and saved', () => {
  beforeEach(() => {
    mem.clear()
    __resetNetworkCacheForTests()
    __resetNetworkSheetForTests()
  })

  it('loads them when the database has the columns', async () => {
    seed({ withColumns: true })
    const net = await loadNetwork()
    expect(net.source).toBe('live')
    expect(net.on_file_live).toEqual({ operators: true, aircraft: true })
    expect(net.operators[0]).toMatchObject({
      name: 'Zulu Charter',
      insurance_amount_cents: 100000000,
      insurance_notes: 'made up',
      fleet_size: 2,
      website: null,
    })
    expect(net.aircraft[0]).toMatchObject({ tail: 'N100ZZ', aircraft_class: 'light_jet' })
  })

  it('loads everything else as before when the database does not have them yet', async () => {
    seed({ withColumns: false })
    const net = await loadNetwork()
    expect(net.source).toBe('live')
    expect(net.on_file_live).toEqual({ operators: false, aircraft: false })
    expect(net.operators[0]).toMatchObject({ name: 'Zulu Charter', ops_email: 'ops@zulu.test' })
    expect(net.operators[0]).not.toHaveProperty('insurance_amount_cents')
    expect(net.aircraft[0]).toMatchObject({ tail: 'N100ZZ', operator_name: 'Zulu Charter' })
    expect(net.aircraft[0]).not.toHaveProperty('aircraft_class')
  })

  it('saves one detail at a time, to the database, and keeps no copy in this browser', async () => {
    seed({ withColumns: true })
    await ensureNetworkSheetLoaded()
    expect(await saveOperatorOnFile(OP, 'billing_email', 'ap@zulu.test')).toBe('database')
    expect(await saveOperatorOnFile(OP, 'insurance_amount_cents', 250000000)).toBe('database')
    expect(db.updates).toEqual([
      { table: 'operators', body: { billing_email: 'ap@zulu.test' }, id: OP },
      { table: 'operators', body: { insurance_amount_cents: 250000000 }, id: OP },
    ])
    expect(getCachedNetwork()!.operators[0]).toMatchObject({
      billing_email: 'ap@zulu.test',
      insurance_amount_cents: 250000000,
    })
    expect(keptInBrowser().operators[OP]).toBeUndefined()

    // A later name change sends the name only.
    updateSheetOperatorField(OP, 'name', 'Zulu Charter LLC')
    await settle()
    expect(db.updates.at(-1)).toEqual({ table: 'operators', body: { name: 'Zulu Charter LLC' }, id: OP })

    // The general save path handles a detail the same way.
    updateSheetOperatorField(OP, 'faa_office', 'TEST-FSDO')
    await settle()
    expect(db.updates.at(-1)).toEqual({ table: 'operators', body: { faa_office: 'TEST-FSDO' }, id: OP })
    expect(keptInBrowser().operators[OP]).not.toHaveProperty('faa_office')
  })

  it('keeps a detail in this browser when the database refuses it, without spoiling other saves', async () => {
    seed({ withColumns: false })
    await ensureNetworkSheetLoaded()
    expect(await saveOperatorOnFile(OP, 'website', 'zulu.test')).toBe('browser')
    expect(db.updates).toEqual([])
    // Still on screen, and still there after a reload of this browser.
    expect(getCachedNetwork()!.operators[0]!.website).toBe('zulu.test')
    expect(keptInBrowser().operators[OP]).toEqual({ website: 'zulu.test' })

    // The refused detail does not ride along with a note change and sink it.
    updateSheetOperatorField(OP, 'notes', 'Call the night desk')
    await settle()
    expect(db.updates).toEqual([{ table: 'operators', body: { notes: 'Call the night desk' }, id: OP }])
    expect(db.tables.operators![0]!.notes).toBe('Call the night desk')
  })

  it('treats the class of an aircraft the same way', async () => {
    seed({ withColumns: true })
    await ensureNetworkSheetLoaded()
    expect(await saveAircraftClass(AC, 'turboprop')).toBe('database')
    expect(db.updates).toEqual([{ table: 'aircraft', body: { aircraft_class: 'turboprop' }, id: AC }])
    expect(keptInBrowser().aircraft[AC]).toBeUndefined()

    seed({ withColumns: false })
    __resetNetworkCacheForTests()
    __resetNetworkSheetForTests()
    await ensureNetworkSheetLoaded()
    expect(await saveAircraftClass(AC, 'piston')).toBe('browser')
    expect(getCachedNetwork()!.aircraft[0]!.aircraft_class).toBe('piston')
    updateSheetAircraftField(AC, 'seats', 6)
    await settle()
    // The seats are saved; the class the database cannot take is left out.
    expect(db.updates).toEqual([{ table: 'aircraft', body: { seats: 6 }, id: AC }])
    expect(keptInBrowser().aircraft[AC]).toEqual({ aircraft_class: 'piston', seats: 6 })
  })

  it('says "this browser" when the operator is not a row in the database', async () => {
    seed({ withColumns: true })
    await ensureNetworkSheetLoaded()
    expect(await saveOperatorOnFile('not-in-the-database', 'best_use', 'freight')).toBe('browser')
    expect(keptInBrowser().operators['not-in-the-database']).toEqual({ best_use: 'freight' })
  })
})
