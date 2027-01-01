import { describe, expect, it } from 'vitest'
import { decodeGroundCarrierPack, GROUND_CARRIER_TYPES, type GroundCarrierPack } from '@/domain/groundCarriers'
import { haversineMiles } from '@/domain/geo'
import { lookupAirport } from '@/domain/airports'
import pack from './ground_carriers.json'

const carriers = decodeGroundCarrierPack(pack as unknown as GroundCarrierPack).filter((c) => c.active)

describe('vans across the US', () => {
  it('has carriers in all fifty states', () => {
    const states = new Set(carriers.map((c) => c.state))
    const all =
      'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'
    expect(all.split(' ').filter((s) => !states.has(s))).toEqual([])
  })

  it('has someone within 75 miles of cities OnFly flies to', () => {
    for (const icao of ['KBTV', 'KMHT', 'KBGR', 'KMSP', 'KORD', 'KMCI', 'KLAX', 'KSEA', 'KDEN', 'KPHX', 'KBIL', 'KBOI', 'PANC', 'PHNL']) {
      const ap = lookupAirport(icao)!
      const near = carriers.filter((c) => c.lat != null && c.lon != null && haversineMiles(ap.lat, ap.lon, c.lat, c.lon) <= 75)
      expect(near.length, icao).toBeGreaterThan(0)
    }
  })

  it('has a phone for every carrier and only kinds the app can draw', () => {
    expect(carriers.filter((c) => c.phone.replace(/\D/g, '').length < 10)).toEqual([])
    expect([...new Set(carriers.map((c) => c.type))].filter((t) => !(GROUND_CARRIER_TYPES as readonly string[]).includes(t))).toEqual([])
  })
})
