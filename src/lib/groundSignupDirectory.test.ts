import { beforeEach, describe, expect, it } from 'vitest'
import {
  emptyGroundSignupDraft,
  validateGroundSignup,
  type GroundSignup,
} from '@/domain/groundSignup'
import { lookupAirport } from '@/domain/airports'
import { rankGroundVendors } from '@/domain/groundVendors'
import {
  __resetGroundCouriersForTests,
  listGroundCouriers,
  upsertGroundCourier,
} from './groundCourierStore'
import { addGroundSignupToDirectory, findGroundCarrierMatch } from './groundSignupDirectory'

function signup(over: Record<string, unknown> = {}): GroundSignup {
  const r = validateGroundSignup({
    ...emptyGroundSignupDraft(),
    company: 'Rubber City Hotshot LLC',
    contact: 'Dana Whitlock',
    phone: '(330) 555-0142',
    email: 'dana@rubbercity.example',
    home: 'Akron, OH',
    radiusMi: '350',
    vehicles: { cargo_van: 2, box_truck: 1 },
    liftgate: true,
    maxWeightLb: '8000',
    is247: true,
    ratePerMile: '2.85',
    rateMinimum: '350',
    insurer: 'Great Lakes Mutual',
    insuranceExpiry: '2027-06-30',
    ...over,
  })
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  return r.value
}

describe('addGroundSignupToDirectory', () => {
  beforeEach(() => {
    __resetGroundCouriersForTests()
  })

  it('adds a new carrier as New, placed on the map, with insurance not on file', () => {
    const { vendor, updated, near_icao } = addGroundSignupToDirectory(signup())
    expect(updated).toBe(false)
    expect(near_icao).toMatch(/^K[A-Z0-9]{3}$/)
    expect(listGroundCouriers()).toHaveLength(1)
    expect(vendor).toMatchObject({
      name: 'Rubber City Hotshot LLC',
      phone: '(330) 555-0142',
      email: 'dana@rubbercity.example',
      status: 'new',
      active: true,
      insurance_expiry: null,
      service_radius_mi: 350,
      is_24_7: true,
      rate_per_mile: 2.85,
      rate_minimum: 350,
      home_city: 'Akron, OH',
    })
    expect(vendor.home_lat).not.toBeNull()
    expect(vendor.home_lon).not.toBeNull()
    expect(vendor.vehicles.map((v) => v.kind)).toEqual(['box_truck', 'cargo_van'])
    expect(vendor.vehicles.every((v) => v.id)).toBe(true)
    expect(vendor.notes).toContain('Insurance as stated, not verified')
    expect(vendor.notes).toContain('expires 2027-06-30')
  })

  it('ranks near its home base, flagged for insurance, below an approved vendor', () => {
    upsertGroundCourier({
      name: 'Approved Vans',
      phone: '330-555-0001',
      status: 'approved',
      home_city: 'Akron, OH',
      service_radius_mi: 100,
      insurance_expiry: '2030-01-01',
      vehicles: [
        {
          id: 'v1',
          kind: 'cargo_van',
          payload_lbs: 3000,
          cargo_l_in: 126,
          cargo_w_in: 54,
          cargo_h_in: 54,
          liftgate: false,
          notes: '',
        },
      ],
    })
    addGroundSignupToDirectory(signup())
    const cak = lookupAirport('KCAK')!
    const ranked = rankGroundVendors(listGroundCouriers(), {
      airport: { icao: cak.icao, city: cak.city, lat: cak.lat, lon: cak.lon },
      piece: { weightLbs: 150 },
      todayIso: '2026-12-27',
    })
    expect(ranked.map((r) => r.vendor.name)).toEqual(['Approved Vans', 'Rubber City Hotshot LLC'])
    const mine = ranked[1]!
    expect(mine.distance_mi).not.toBeNull()
    expect(mine.distance_mi!).toBeLessThan(40)
    expect(mine.in_radius).toBe(true)
    expect(mine.flags).toContain('insurance_unknown')
    expect(mine.carry).toBe('yes')
    expect(mine.can_do).toBe('yes')
  })

  it('keeps an unknown home as typed and flags it instead of dropping the carrier', () => {
    const { vendor, near_icao } = addGroundSignupToDirectory(signup({ home: 'Somewhere Nowhere' }))
    expect(vendor.home_city).toBe('Somewhere Nowhere')
    expect(vendor.home_lat).toBeNull()
    expect(near_icao).toBeNull()
    expect(addGroundSignupToDirectory(signup({ company: 'Field Co', phone: '330-555-0177', home: 'cak' })).near_icao).toBe('KCAK')
  })

  it('fills gaps on a carrier already in the directory without overwriting dispatch', () => {
    const existing = upsertGroundCourier({
      name: 'Rubber City Hotshot',
      phone: '330.555.0142',
      status: 'approved',
      notes: 'Good on nights.',
      rate_per_mile: 3.1,
      insurance_expiry: '2027-01-15',
    })
    expect(findGroundCarrierMatch(signup())?.id).toBe(existing.id)

    const { vendor, updated } = addGroundSignupToDirectory(signup())
    expect(updated).toBe(true)
    expect(listGroundCouriers()).toHaveLength(1)
    expect(vendor.id).toBe(existing.id)
    expect(vendor.name).toBe('Rubber City Hotshot')
    expect(vendor.status).toBe('approved')
    expect(vendor.rate_per_mile).toBe(3.1)
    expect(vendor.rate_minimum).toBe(350)
    expect(vendor.insurance_expiry).toBe('2027-01-15')
    expect(vendor.email).toBe('dana@rubbercity.example')
    expect(vendor.vehicles).toHaveLength(2)
    expect(vendor.home_lat).not.toBeNull()
    expect(vendor.notes.startsWith('Good on nights.')).toBe(true)
    expect(vendor.notes).toContain('Ask for Dana Whitlock')

    // Opening the same link twice does not pile the notes up.
    const again = addGroundSignupToDirectory(signup())
    expect(again.vendor.notes).toBe(vendor.notes)
    expect(listGroundCouriers()).toHaveLength(1)
  })
})
