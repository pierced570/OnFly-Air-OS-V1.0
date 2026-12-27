import { beforeEach, describe, expect, it } from 'vitest'
import { addFbo, deleteFbo, listFbos } from '@/lib/fboStore'
import {
  __resetGroundCouriersForTests,
  upsertGroundCourier,
} from '@/lib/groundCourierStore'
import { findGroundSupport } from '@/lib/groundSupport'

describe('findGroundSupport', () => {
  beforeEach(() => {
    __resetGroundCouriersForTests()
    for (const f of listFbos()) deleteFbo(f.id)
  })

  it('starts with no built-in FBOs (the demo seeds are gone)', () => {
    expect(listFbos()).toEqual([])
    const r = findGroundSupport({ pickupIcao: 'KTEB' })
    expect(r.pickup?.airport?.icao).toBe('KTEB')
    expect(r.pickup?.fbos).toEqual([])
    expect(JSON.stringify(listFbos())).not.toContain('555')
  })

  it('reads the live FBO and vendor directories', () => {
    addFbo({
      name: 'Canton Air Service',
      airport_icao: 'KCAK',
      phone: '+13305550101',
      after_hours_phone: '',
      is_24hr: true,
      forklift: true,
      forklift_capacity_lbs: 6000,
      gl_insurance: true,
      gl_coverage: null,
      fee_handling: null,
      fee_ramp: null,
      fee_overnight: null,
      fee_callout: null,
      fees_waived_with_fuel: false,
      street: '',
      city: 'North Canton',
      state: 'OH',
      zip: '',
      lat: null,
      lon: null,
      notes: '',
    })
    upsertGroundCourier({
      name: 'Akron Hotshot',
      phone: '3305550100',
      home_icao: 'KCAK',
      service_radius_mi: 150,
      status: 'approved',
      insurance_expiry: '2027-06-30',
      vehicles: [
        { id: 'v', kind: 'sprinter', payload_lbs: 3500, cargo_l_in: 168, cargo_w_in: 52, cargo_h_in: 72, liftgate: false, notes: '' },
      ],
    })
    upsertGroundCourier({ name: 'Legacy Courier', service_areas: 'CLE, PIT' })

    const r = findGroundSupport({
      pickupIcao: 'CAK',
      dropIcao: 'KPIT',
      weightLbs: 2800,
      dims: { l: 60, w: 48, h: 50 },
      todayIso: '2026-12-27',
    })

    expect(r.pickup?.fbos).toHaveLength(1)
    expect(r.pickup?.fbos[0]).toMatchObject({
      name: 'Canton Air Service',
      forklift_ok: 'yes',
      forklift_capacity_lbs: 6000,
      hours_label: '24 hr',
    })
    expect(r.pickup?.vendors.map((v) => [v.vendor.name, v.can_do])).toEqual([
      ['Akron Hotshot', 'yes'],
      ['Legacy Courier', 'maybe'],
    ])
    expect(r.pickup?.vendors[0].distance_mi).toBeLessThan(2)
    expect(r.pickup?.vendors[0].best_vehicle?.kind).toBe('sprinter')

    // Drop-off: same vendor, ~70 mi away and inside its 150 mi radius.
    expect(r.drop?.fbos).toEqual([])
    const akron = r.drop?.vendors.find((v) => v.vendor.name === 'Akron Hotshot')
    expect(akron?.can_do).toBe('yes')
    expect(akron?.distance_mi).toBeGreaterThan(55)
    expect(akron?.distance_mi).toBeLessThan(85)
    const legacy = r.drop?.vendors.find((v) => v.vendor.name === 'Legacy Courier')
    expect(legacy?.listed_area).toBe(true)

    // Plain data — survives JSON.
    expect(JSON.parse(JSON.stringify(r))).toEqual(r)
  })
})
