import { describe, expect, it } from 'vitest'
import {
  buildGroundSupport,
  fbosForAirport,
  forkliftVerdict,
  type GroundSupportAirport,
  type GroundSupportFboInput,
} from './groundSupport'
import { migrateGroundVendor, type GroundVendor } from './groundVendors'

const NOW = '2026-12-27T12:00:00.000Z'
let seq = 0
const makeId = () => `id-${++seq}`

const AIRPORTS: Record<string, GroundSupportAirport> = {
  KCAK: { icao: 'KCAK', iata: 'CAK', name: 'Akron-Canton', city: 'Akron', state: 'OH', lat: 40.9161, lon: -81.4422 },
  KPIT: { icao: 'KPIT', iata: 'PIT', name: 'Pittsburgh Intl', city: 'Pittsburgh', state: 'PA', lat: 40.4915, lon: -80.2329 },
}
const lookupAirport = (code: string) =>
  Object.values(AIRPORTS).find((a) => a.icao === code || a.iata === code) ?? null

function fbo(over: Partial<GroundSupportFboInput>): GroundSupportFboInput {
  return {
    id: makeId(),
    name: 'FBO',
    airport_icao: 'KCAK',
    phone: '+13305550101',
    after_hours_phone: '',
    is_24hr: false,
    forklift: false,
    forklift_capacity_lbs: null,
    fee_handling: null,
    fee_callout: null,
    notes: '',
    last_verified: '2026-11-01',
    needs_info: [],
    ...over,
  }
}

function vendor(over: Partial<GroundVendor>): GroundVendor {
  return {
    ...migrateGroundVendor({ name: 'Vendor' }, { makeId, nowIso: NOW })!,
    phone: '3305550100',
    insurance_expiry: '2027-12-01',
    ...over,
  }
}

const VAN = {
  id: 'van',
  kind: 'cargo_van' as const,
  payload_lbs: 3000,
  cargo_l_in: 126,
  cargo_w_in: 54,
  cargo_h_in: 54,
  liftgate: false,
  notes: '',
}

describe('forkliftVerdict', () => {
  it('compares the piece with the forklift capacity', () => {
    expect(forkliftVerdict({ forklift: false, forklift_capacity_lbs: null }, 500)).toEqual({
      verdict: 'no',
      note: 'No forklift on file',
    })
    expect(forkliftVerdict({ forklift: true, forklift_capacity_lbs: null }, 500).verdict).toBe('unknown')
    expect(forkliftVerdict({ forklift: true, forklift_capacity_lbs: 5000 }, 4200)).toEqual({
      verdict: 'yes',
      note: '5,000 lb forklift — OK for this piece',
    })
    expect(forkliftVerdict({ forklift: true, forklift_capacity_lbs: 5000 }, 6200)).toEqual({
      verdict: 'no',
      note: '5,000 lb forklift — piece is 1,200 lb over',
    })
    expect(forkliftVerdict({ forklift: true, forklift_capacity_lbs: 5000 }, null)).toEqual({
      verdict: 'yes',
      note: '5,000 lb forklift',
    })
  })
})

describe('fbosForAirport', () => {
  it('lists only that field, forklift-capable and 24 hr first', () => {
    const rows = fbosForAirport(
      [
        fbo({ name: 'No Lift' }),
        fbo({ name: 'Big Lift Day', forklift: true, forklift_capacity_lbs: 8000, after_hours_phone: '+13305550199' }),
        fbo({ name: 'Big Lift 24', forklift: true, forklift_capacity_lbs: 6000, is_24hr: true }),
        fbo({ name: 'Unknown Lift', forklift: true }),
        fbo({ name: 'Small Lift', forklift: true, forklift_capacity_lbs: 2000 }),
        fbo({ name: 'Elsewhere', airport_icao: 'KPIT', forklift: true, forklift_capacity_lbs: 9000 }),
      ],
      'kcak',
      4200,
    )
    expect(rows.map((r) => r.name)).toEqual([
      'Big Lift 24',
      'Big Lift Day',
      'Unknown Lift',
      'No Lift',
      'Small Lift',
    ])
    expect(rows.map((r) => r.forklift_ok)).toEqual(['yes', 'yes', 'unknown', 'no', 'no'])
    expect(rows[0].hours_label).toBe('24 hr')
    expect(rows[1].hours_label).toBe('Not 24 hr · after-hours line on file')
    expect(rows[3].hours_label).toBe('Not 24 hr · no after-hours line')
  })
})

describe('buildGroundSupport', () => {
  const fbos = [
    fbo({ name: 'CAK Aviation', forklift: true, forklift_capacity_lbs: 5000, is_24hr: true }),
    fbo({ name: 'PIT Jet Center', airport_icao: 'KPIT', forklift: true, forklift_capacity_lbs: 3000 }),
  ]
  const vendors = [
    vendor({ name: 'Akron Vans', status: 'approved', vehicles: [VAN], home_lat: 40.92, home_lon: -81.44, service_radius_mi: 60 }),
    vendor({ name: 'Pittsburgh Vans', status: 'approved', vehicles: [VAN], home_lat: 40.49, home_lon: -80.23, service_radius_mi: 60 }),
  ]

  it('returns both ends with FBOs and vendors ranked per airport', () => {
    const r = buildGroundSupport({
      pickupIcao: 'cak',
      dropIcao: 'KPIT',
      weightLbs: 2400,
      dims: { l: 48, w: 40, h: 40 },
      fbos,
      vendors,
      lookupAirport,
      todayIso: NOW,
    })
    expect(r.piece).toEqual({ weightLbs: 2400, dims: { l: 48, w: 40, h: 40 } })

    expect(r.pickup?.airport?.icao).toBe('KCAK')
    expect(r.pickup?.query).toBe('CAK')
    expect(r.pickup?.fbos.map((f) => [f.name, f.forklift_ok])).toEqual([['CAK Aviation', 'yes']])
    expect(r.pickup?.vendors.map((v) => [v.vendor.name, v.can_do])).toEqual([
      ['Akron Vans', 'yes'],
      ['Pittsburgh Vans', 'no'], // ~70 mi away, 60 mi radius — still listed
    ])

    expect(r.drop?.fbos.map((f) => [f.name, f.forklift_ok])).toEqual([['PIT Jet Center', 'yes']])
    expect(r.drop?.vendors[0].vendor.name).toBe('Pittsburgh Vans')
    expect(r.drop?.vendors[0].distance_mi).toBeLessThan(5)
  })

  it('handles one airport, no piece, and an unknown code', () => {
    const one = buildGroundSupport({ dropIcao: 'KPIT', fbos, vendors, lookupAirport, todayIso: NOW })
    expect(one.pickup).toBeNull()
    expect(one.piece).toEqual({ weightLbs: null, dims: null })
    expect(one.drop?.fbos[0].forklift_note).toBe('3,000 lb forklift')

    const unknown = buildGroundSupport({
      pickupIcao: 'ZZZZ',
      weightLbs: 100,
      fbos: [...fbos, fbo({ name: 'Private Strip FBO', airport_icao: 'ZZZZ' })],
      vendors,
      lookupAirport,
      todayIso: NOW,
    })
    expect(unknown.pickup?.airport).toBeNull()
    expect(unknown.pickup?.fbos.map((f) => f.name)).toEqual(['Private Strip FBO'])
    expect(unknown.pickup?.vendors).toHaveLength(2)
    expect(unknown.pickup?.vendors.every((v) => v.distance_mi === null)).toBe(true)
  })

  it('a piece over the forklift and the van is a clear no at both', () => {
    const r = buildGroundSupport({
      pickupIcao: 'KCAK',
      weightLbs: 7000,
      fbos,
      vendors,
      lookupAirport,
      todayIso: NOW,
    })
    expect(r.pickup?.fbos[0].forklift_ok).toBe('no')
    expect(r.pickup?.vendors.every((v) => v.can_do === 'no')).toBe(true)
  })
})
