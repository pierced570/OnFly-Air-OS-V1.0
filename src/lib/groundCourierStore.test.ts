import { beforeEach, describe, expect, it } from 'vitest'
import {
  __resetGroundCouriersForTests,
  getGroundCourier,
  listGroundCouriers,
  parseStoredGroundCouriers,
  removeGroundCourier,
  resolveGroundHomeBase,
  upsertGroundCourier,
} from './groundCourierStore'

describe('groundCourierStore', () => {
  beforeEach(() => {
    __resetGroundCouriersForTests()
  })

  it('adds and lists couriers', () => {
    upsertGroundCourier({
      name: 'Fast Hotshot',
      phone: '2165550100',
      service_areas: 'CLE · CAK · PIT',
    })
    expect(listGroundCouriers()).toHaveLength(1)
    expect(listGroundCouriers()[0]?.name).toBe('Fast Hotshot')
  })

  it('updates and removes', () => {
    const row = upsertGroundCourier({ name: 'A' })
    upsertGroundCourier({ id: row.id, name: 'B', phone: '1' })
    expect(listGroundCouriers()[0]?.name).toBe('B')
    removeGroundCourier(row.id)
    expect(listGroundCouriers()).toHaveLength(0)
  })

  it('a bare add starts as a new, unvetted vendor with nothing invented', () => {
    const row = upsertGroundCourier({ name: 'Plain Courier' })
    expect(row).toMatchObject({
      status: 'new',
      active: true,
      vehicles: [],
      home_icao: '',
      home_lat: null,
      service_radius_mi: null,
      is_24_7: false,
      rate_per_mile: null,
      rate_minimum: null,
      insurance_expiry: null,
      last_call_note: '',
      last_call_at: null,
    })
  })

  it('saves vehicles, home base, radius, rates, insurance and status', () => {
    const row = upsertGroundCourier({
      name: 'Akron Hotshot',
      phone: '(330) 555-0100',
      home_icao: 'kcak',
      service_radius_mi: 250,
      is_24_7: true,
      rate_per_mile: 2.75,
      rate_minimum: 350,
      insurance_expiry: '2027-06-30',
      status: 'approved',
      last_call_note: 'Spoke to dispatch — 2 vans on nights',
      vehicles: [
        {
          id: 'v1',
          kind: 'sprinter',
          payload_lbs: 3500,
          cargo_l_in: 168,
          cargo_w_in: 52,
          cargo_h_in: 72,
          liftgate: false,
          notes: '',
        },
        {
          id: 'v2',
          kind: 'box_truck',
          payload_lbs: 10000,
          cargo_l_in: 312,
          cargo_w_in: 96,
          cargo_h_in: 96,
          liftgate: true,
          notes: '',
        },
      ],
    })
    expect(row.home_icao).toBe('KCAK')
    expect(row.home_lat).toBeCloseTo(40.92, 1)
    expect(row.home_lon).toBeCloseTo(-81.44, 1)
    expect(row.vehicles.map((v) => v.kind)).toEqual(['sprinter', 'box_truck'])
    expect(row.vehicles[1].liftgate).toBe(true)
    expect(row).toMatchObject({
      service_radius_mi: 250,
      is_24_7: true,
      rate_per_mile: 2.75,
      rate_minimum: 350,
      insurance_expiry: '2027-06-30',
      status: 'approved',
    })
    expect(row.last_call_at).toMatch(/Z$/)

    // A partial edit leaves everything else alone.
    const edited = upsertGroundCourier({ id: row.id, name: row.name, status: 'want' })
    expect(edited.status).toBe('want')
    expect(edited.vehicles).toHaveLength(2)
    expect(edited.home_icao).toBe('KCAK')
    expect(edited.last_call_at).toBe(row.last_call_at)
    expect(getGroundCourier(row.id)).toEqual(edited)
  })

  it('keeps a home base it cannot place, flagged as unknown', () => {
    const row = upsertGroundCourier({ name: 'Mystery', home_city: 'Nowhereville, ZZ' })
    expect(row.home_city).toBe('Nowhereville, ZZ')
    expect(row.home_lat).toBeNull()
    expect(row.home_lon).toBeNull()
  })

  it('resolves a home base from an airport code or a city', () => {
    expect(resolveGroundHomeBase('CAK')).toMatchObject({ home_icao: 'KCAK', via: 'airport' })
    expect(resolveGroundHomeBase('kcle')?.home_icao).toBe('KCLE')
    const city = resolveGroundHomeBase('Cleveland, OH')
    expect(city?.via).toBe('city')
    expect(city?.home_lat).toBeGreaterThan(41)
    expect(city?.home_lat).toBeLessThan(42)
    expect(resolveGroundHomeBase('')).toBeNull()
    expect(resolveGroundHomeBase('zz')).toBeNull()
  })
})

describe('stored couriers migrate forward without data loss', () => {
  const V1 = JSON.stringify([
    {
      id: 'old-1',
      name: 'Fast Hotshot',
      phone: '2165550100',
      email: 'ops@fast.test',
      service_areas: 'CLE · CAK · PIT',
      notes: 'ask for Sam',
      active: true,
      created_at: '2026-05-01T00:00:00.000Z',
      updated_at: '2026-06-01T00:00:00.000Z',
    },
    {
      id: 'old-2',
      name: 'Paused Trucking',
      phone: '',
      email: '',
      service_areas: '',
      notes: '',
      active: false,
      created_at: '2026-05-02T00:00:00.000Z',
      updated_at: '2026-05-02T00:00:00.000Z',
    },
  ])

  it('reads the first-version shape and keeps every field', () => {
    const rows = parseStoredGroundCouriers(V1)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      id: 'old-1',
      name: 'Fast Hotshot',
      phone: '2165550100',
      email: 'ops@fast.test',
      service_areas: 'CLE · CAK · PIT',
      notes: 'ask for Sam',
      active: true,
      created_at: '2026-05-01T00:00:00.000Z',
      updated_at: '2026-06-01T00:00:00.000Z',
      status: 'new',
      vehicles: [],
    })
    expect(rows[1]).toMatchObject({ id: 'old-2', active: false })
  })

  it('survives junk, and never drops a contact with a blank name', () => {
    expect(parseStoredGroundCouriers(null)).toEqual([])
    expect(parseStoredGroundCouriers('not json')).toEqual([])
    expect(parseStoredGroundCouriers('{"a":1}')).toEqual([])
    const rows = parseStoredGroundCouriers(
      JSON.stringify([null, 7, { id: 'x', name: '  ', phone: '3305550111' }]),
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 'x', phone: '3305550111', name: '(unnamed vendor)' })
  })

  it('round-trips the current shape unchanged', () => {
    __resetGroundCouriersForTests()
    const row = upsertGroundCourier({
      name: 'Round Trip',
      home_icao: 'KPIT',
      service_radius_mi: 120,
      status: 'approved',
      vehicles: [
        { id: 'v', kind: 'cargo_van', payload_lbs: 3000, cargo_l_in: 126, cargo_w_in: 54, cargo_h_in: 54, liftgate: false, notes: '' },
      ],
    })
    expect(parseStoredGroundCouriers(JSON.stringify([row]))).toEqual([row])
  })
})
