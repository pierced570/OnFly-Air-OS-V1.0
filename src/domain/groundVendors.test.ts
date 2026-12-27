import { describe, expect, it } from 'vitest'
import {
  assessGroundVendor,
  groundTelHref,
  groundVendorNeedsInfo,
  insuranceState,
  isoDateOrNull,
  migrateGroundVendor,
  positiveOrNull,
  rankGroundVendors,
  rateSummary,
  serviceAreaMentions,
  vehicleCarry,
  vehicleSummary,
  vendorCarry,
  vendorDistanceMi,
  type AirportRef,
  type GroundVehicle,
  type GroundVendor,
} from './groundVendors'

let seq = 0
const makeId = () => `id-${++seq}`
const NOW = '2026-12-27T12:00:00.000Z'

// Akron-Canton, Cleveland Hopkins, Pittsburgh — real coordinates.
const KCAK: AirportRef = { icao: 'KCAK', iata: 'CAK', city: 'Akron', lat: 40.9161, lon: -81.4422 }
const CLE = { lat: 41.4117, lon: -81.8498 }
const PIT = { lat: 40.4915, lon: -80.2329 }

function van(over: Partial<GroundVehicle> = {}): GroundVehicle {
  return {
    id: makeId(),
    kind: 'cargo_van',
    payload_lbs: 3000,
    cargo_l_in: 126,
    cargo_w_in: 54,
    cargo_h_in: 54,
    liftgate: false,
    notes: '',
    ...over,
  }
}

function vendor(over: Partial<GroundVendor> = {}): GroundVendor {
  const base = migrateGroundVendor({ name: 'Vendor' }, { makeId, nowIso: NOW })!
  return { ...base, phone: '2165550100', ...over }
}

describe('migrateGroundVendor', () => {
  it('carries every legacy field forward and defaults the new ones', () => {
    const legacy = {
      id: 'old-1',
      name: ' Fast Hotshot ',
      phone: '2165550100',
      email: 'ops@fast.test',
      service_areas: 'CLE · CAK · PIT',
      notes: 'ask for Sam',
      active: false,
      created_at: '2026-05-01T00:00:00.000Z',
      updated_at: '2026-06-01T00:00:00.000Z',
    }
    const v = migrateGroundVendor(legacy, { makeId, nowIso: NOW })!
    expect(v).toMatchObject({
      id: 'old-1',
      name: 'Fast Hotshot',
      phone: '2165550100',
      email: 'ops@fast.test',
      service_areas: 'CLE · CAK · PIT',
      notes: 'ask for Sam',
      active: false,
      created_at: '2026-05-01T00:00:00.000Z',
      updated_at: '2026-06-01T00:00:00.000Z',
      vehicles: [],
      home_icao: '',
      home_lat: null,
      home_lon: null,
      service_radius_mi: null,
      is_24_7: false,
      rate_per_mile: null,
      rate_minimum: null,
      insurance_expiry: null,
      status: 'new',
      last_call_note: '',
      last_call_at: null,
    })
  })

  it('is idempotent on an already-current row and cleans bad values', () => {
    const cur = vendor({
      status: 'approved',
      vehicles: [van()],
      home_icao: 'KCAK',
      home_lat: KCAK.lat,
      home_lon: KCAK.lon,
      service_radius_mi: 200,
      insurance_expiry: '2027-03-01',
    })
    expect(migrateGroundVendor(cur, { makeId, nowIso: NOW })).toEqual(cur)

    const dirty = migrateGroundVendor(
      {
        name: 'X',
        status: 'bogus',
        home_lat: 400,
        home_lon: -81,
        service_radius_mi: -5,
        insurance_expiry: '2027-02-31',
        vehicles: [{ kind: 'spaceship' }, { kind: 'box_truck', payload_lbs: '10,000' }],
      },
      { makeId, nowIso: NOW },
    )!
    expect(dirty.status).toBe('new')
    expect(dirty.home_lat).toBeNull()
    expect(dirty.home_lon).toBeNull()
    expect(dirty.service_radius_mi).toBeNull()
    expect(dirty.insurance_expiry).toBeNull()
    expect(dirty.vehicles).toHaveLength(1)
    expect(dirty.vehicles[0]).toMatchObject({ kind: 'box_truck', payload_lbs: 10000 })
  })

  it('refuses rows with no name and non-objects', () => {
    expect(migrateGroundVendor({ phone: '1' }, { makeId, nowIso: NOW })).toBeNull()
    expect(migrateGroundVendor('x', { makeId, nowIso: NOW })).toBeNull()
  })
})

describe('small helpers', () => {
  it('parses numbers and dates defensively', () => {
    expect(positiveOrNull('2,500')).toBe(2500)
    expect(positiveOrNull('$2.75')).toBe(2.75)
    expect(positiveOrNull(0)).toBeNull()
    expect(positiveOrNull('abc')).toBeNull()
    expect(isoDateOrNull('2027-03-01T10:00:00Z')).toBe('2027-03-01')
    expect(isoDateOrNull('03/01/2027')).toBeNull()
  })

  it('builds tel links only for dialable numbers', () => {
    expect(groundTelHref('(216) 555-0100')).toBe('tel:2165550100')
    expect(groundTelHref('+1 216 555 0100')).toBe('tel:+12165550100')
    expect(groundTelHref('n/a')).toBe('')
  })

  it('summarises vehicles and rates', () => {
    expect(vehicleSummary(van({ liftgate: true }))).toBe(
      'Cargo van · 3,000 lb · 126×54×54 in · liftgate',
    )
    expect(
      vehicleSummary(van({ kind: 'flatbed', payload_lbs: null, cargo_l_in: null })),
    ).toBe('Flatbed / hotshot · payload ? · cargo dims ?')
    expect(rateSummary({ rate_per_mile: 2.75, rate_minimum: 350 })).toBe(
      '$2.75/mi · $350 min',
    )
    expect(rateSummary({ rate_per_mile: null, rate_minimum: null })).toBe('')
  })
})

describe('vehicleCarry — can it carry this piece', () => {
  it('passes a piece inside payload and box', () => {
    expect(
      vehicleCarry(van(), { weightLbs: 1200, dims: { l: 48, w: 40, h: 36 } }),
    ).toEqual({ verdict: 'yes', reasons: [] })
  })

  it('fails on weight over payload', () => {
    const r = vehicleCarry(van(), { weightLbs: 3400 })
    expect(r.verdict).toBe('no')
    expect(r.reasons).toEqual(['400 lb over payload'])
  })

  it('lets the piece turn 90° on the floor but not tip over', () => {
    // 60 wide × 50 long does not fit 126×54 as-is, but does when turned.
    expect(vehicleCarry(van(), { dims: { l: 50, w: 60, h: 40 } }).verdict).toBe('yes')
    // 60 × 60 footprint cannot fit a 54 in wide floor either way.
    expect(vehicleCarry(van(), { dims: { l: 60, w: 60, h: 20 } }).verdict).toBe('no')
    // Too tall for the box, even though it would fit lying down.
    const tall = vehicleCarry(van(), { dims: { l: 40, w: 40, h: 60 } })
    expect(tall.verdict).toBe('no')
    expect(tall.reasons[0]).toMatch(/60 in tall/)
  })

  it('treats missing capacity as unknown, not a no', () => {
    const blank = van({ payload_lbs: null, cargo_l_in: null, cargo_h_in: null })
    const r = vehicleCarry(blank, { weightLbs: 500, dims: { l: 40, w: 40, h: 40 } })
    expect(r.verdict).toBe('unknown')
    expect(r.reasons).toEqual([
      'payload not on file',
      'cargo floor not on file',
      'cargo height not on file',
    ])
  })

  it('has no height limit on an open flatbed and honours liftgate needs', () => {
    const flat = van({
      kind: 'flatbed',
      payload_lbs: 16500,
      cargo_l_in: 480,
      cargo_w_in: 96,
      cargo_h_in: null,
    })
    expect(
      vehicleCarry(flat, { weightLbs: 9000, dims: { l: 200, w: 90, h: 110 } }).verdict,
    ).toBe('yes')
    expect(vehicleCarry(van(), { weightLbs: 800, needsLiftgate: true })).toEqual({
      verdict: 'no',
      reasons: ['no liftgate'],
    })
  })

  it('picks the smallest vehicle of a vendor that does the job', () => {
    const small = van()
    const big = van({ kind: 'box_truck', payload_lbs: 10000, cargo_l_in: 312, cargo_w_in: 96, cargo_h_in: 96 })
    const v = vendor({ vehicles: [big, small] })
    expect(vendorCarry(v, { weightLbs: 1500 }).vehicle).toBe(small)
    expect(vendorCarry(v, { weightLbs: 6000 }).vehicle).toBe(big)
    expect(vendorCarry(v, { weightLbs: 12000 }).verdict).toBe('no')
    expect(vendorCarry(vendor(), { weightLbs: 10 })).toMatchObject({
      verdict: 'unknown',
      vehicle: null,
      reasons: ['no vehicles on file'],
    })
  })
})

describe('distance and service area', () => {
  it('measures straight-line miles from the home base', () => {
    const v = vendor({ home_lat: CLE.lat, home_lon: CLE.lon })
    const d = vendorDistanceMi(v, KCAK)!
    // Cleveland Hopkins → Akron-Canton is roughly 40 statute miles.
    expect(d).toBeGreaterThan(36)
    expect(d).toBeLessThan(44)
    expect(vendorDistanceMi(vendor(), KCAK)).toBeNull()
    expect(vendorDistanceMi(v, null)).toBeNull()
  })

  it('matches legacy service-area text by ICAO, IATA or city', () => {
    expect(serviceAreaMentions('CLE · CAK · PIT', KCAK)).toBe(true)
    expect(serviceAreaMentions('kcak, kcle', KCAK)).toBe(true)
    expect(serviceAreaMentions('Akron / Canton metro', KCAK)).toBe(true)
    expect(serviceAreaMentions('Columbus only', KCAK)).toBe(false)
    expect(serviceAreaMentions('', KCAK)).toBe(false)
  })
})

describe('insuranceState', () => {
  it('compares UTC dates', () => {
    expect(insuranceState('2026-12-26', NOW)).toBe('expired')
    expect(insuranceState('2026-12-27', NOW)).toBe('expiring')
    expect(insuranceState('2027-01-26', NOW)).toBe('expiring')
    expect(insuranceState('2027-01-27', NOW)).toBe('ok')
    expect(insuranceState(null, NOW)).toBe('unknown')
  })
})

describe('rankGroundVendors — can do it → approved first → closest', () => {
  const piece = { weightLbs: 1200, dims: { l: 48, w: 40, h: 36 } }
  const base = (p: { lat: number; lon: number }, over: Partial<GroundVendor>) =>
    vendor({
      vehicles: [van()],
      home_lat: p.lat,
      home_lon: p.lon,
      service_radius_mi: 150,
      insurance_expiry: '2027-12-01',
      ...over,
    })

  it('orders by capability, then status, then distance', () => {
    const nearNew = base({ lat: 40.92, lon: -81.44 }, { name: 'Near New', status: 'new' })
    const farApproved = base(PIT, { name: 'Far Approved', status: 'approved' })
    const closeApproved = base(CLE, { name: 'Close Approved', status: 'approved' })
    const tooSmall = base(
      { lat: 40.92, lon: -81.44 },
      { name: 'Too Small', status: 'approved', vehicles: [van({ payload_lbs: 800 })] },
    )
    const noData = vendor({ name: 'No Data', status: 'approved', service_areas: 'CAK' })
    const declined = base({ lat: 40.92, lon: -81.44 }, { name: 'Declined', status: 'declined' })
    const inactive = base({ lat: 40.92, lon: -81.44 }, { name: 'Inactive', status: 'approved', active: false })

    const ranked = rankGroundVendors(
      [declined, tooSmall, noData, nearNew, farApproved, inactive, closeApproved],
      { airport: KCAK, piece, todayIso: NOW },
    )
    expect(ranked.map((r) => r.vendor.name)).toEqual([
      'Close Approved', // can do · approved · ~40 mi
      'Far Approved', // can do · approved · ~70 mi
      'Near New', // can do · new
      'No Data', // maybe — nothing on file
      'Too Small', // cannot carry
      'Inactive', // parked at the bottom, still listed
      'Declined',
    ])
    expect(ranked.map((r) => r.can_do)).toEqual([
      'yes', 'yes', 'yes', 'maybe', 'no', 'yes', 'yes',
    ])
  })

  it('flags, but never drops, vendors with problems', () => {
    const out = assessGroundVendor(
      base(PIT, { name: 'Short Range', service_radius_mi: 25, phone: '', insurance_expiry: '2026-01-01' }),
      { airport: KCAK, piece, todayIso: NOW },
    )
    expect(out.can_do).toBe('no')
    expect(out.in_radius).toBe(false)
    expect(out.flags).toEqual(['outside_radius', 'insurance_expired', 'no_phone'])
    expect(out.reasons.join(' ')).toMatch(/mi beyond their 25 mi radius/)

    const legacy = assessGroundVendor(vendor({ service_areas: 'CAK, CLE' }), {
      airport: KCAK,
      piece,
      todayIso: NOW,
    })
    expect(legacy.can_do).toBe('maybe')
    expect(legacy.listed_area).toBe(true)
    expect(legacy.distance_mi).toBeNull()
    expect(legacy.flags).toEqual(['insurance_unknown', 'no_vehicles', 'no_home_base'])
  })

  it('ranks without an airport on capability and status alone', () => {
    const a = base(CLE, { name: 'A', status: 'want' })
    const b = base(PIT, { name: 'B', status: 'approved' })
    const ranked = rankGroundVendors([a, b], { airport: null, piece, todayIso: NOW })
    expect(ranked.map((r) => r.vendor.name)).toEqual(['B', 'A'])
    expect(ranked.every((r) => r.distance_mi === null && r.can_do === 'yes')).toBe(true)
  })
})

describe('groundVendorNeedsInfo', () => {
  it('lists the gaps to chase on the next call', () => {
    expect(groundVendorNeedsInfo(vendor({ phone: '' }))).toEqual([
      'phone',
      'home base',
      'service radius',
      'vehicles',
      'rates',
      'insurance expiry',
    ])
    expect(
      groundVendorNeedsInfo(
        vendor({
          vehicles: [van()],
          home_lat: 1,
          home_lon: 1,
          service_radius_mi: 100,
          rate_minimum: 300,
          insurance_expiry: '2027-01-01',
        }),
      ),
    ).toEqual([])
  })
})
