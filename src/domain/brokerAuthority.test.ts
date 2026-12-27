import { describe, expect, it } from 'vitest'
import {
  BROKER_AUTHORITY_OFF,
  customerItineraryShowsLeg,
  customerPatternLabel,
  customerSendsHeld,
  customerServiceMode,
  customerServiceModes,
  customerTripFacts,
  groundQuotesAllowed,
  normalizeBrokerAuthority,
  offerGroundCourierAddOn,
} from './brokerAuthority'

describe('freight broker authority', () => {
  it('is off by default and only a literal true turns it on', () => {
    expect(groundQuotesAllowed(BROKER_AUTHORITY_OFF)).toBe(false)
    expect(groundQuotesAllowed(null)).toBe(false)
    expect(groundQuotesAllowed(undefined)).toBe(false)
    expect(normalizeBrokerAuthority(null)).toEqual(BROKER_AUTHORITY_OFF)
    expect(normalizeBrokerAuthority({ confirmed: 'true' }).confirmed).toBe(false)
    expect(normalizeBrokerAuthority({ confirmed: 1 }).confirmed).toBe(false)
    expect(
      normalizeBrokerAuthority({ confirmed: true, by: ' Pierce ', at: '2026-12-27T03:00:00.000Z' }),
    ).toEqual({ confirmed: true, by: 'Pierce', at: '2026-12-27T03:00:00.000Z' })
    expect(groundQuotesAllowed({ confirmed: true, by: 'Pierce', at: '' })).toBe(true)
  })

  it('leaves door service and the courier add-on off customer requests while off', () => {
    expect(customerServiceModes(false)).toEqual(['a2a'])
    expect(customerServiceModes(true)).toEqual(['a2a', 'd2d', 'mixed'])
    expect(customerServiceMode('d2d', false)).toBe('a2a')
    expect(customerServiceMode('mixed', false)).toBe('a2a')
    expect(customerServiceMode('d2d', true)).toBe('d2d')
    expect(offerGroundCourierAddOn(false)).toBe(false)
    expect(offerGroundCourierAddOn(true)).toBe(true)
  })

  it('holds customer emails for ground jobs only', () => {
    expect(customerSendsHeld('ground', false)).toBe(true)
    expect(customerSendsHeld('ground', true)).toBe(false)
    expect(customerSendsHeld('air_cargo', false)).toBe(false)
    expect(customerSendsHeld('air_pax', false)).toBe(false)
    expect(customerSendsHeld(null, false)).toBe(false)
  })

  it('drops courier and door-to-door lines from a customer trip card while off', () => {
    const rows = [
      { k: 'Load', v: '1 skid' },
      { k: 'Service', v: 'Door to door' },
      { k: 'Courier', v: 'Pickup at origin' },
      { k: 'Dispatcher', v: 'Desk' },
    ]
    expect(customerTripFacts(rows, false).map((r) => r.k)).toEqual(['Load', 'Dispatcher'])
    expect(customerTripFacts(rows, true)).toEqual(rows)
    const air = [{ k: 'Service', v: 'Airport to airport' }]
    expect(customerTripFacts(air, false)).toEqual(air)
  })

  it('leaves the courier pickup row off a customer itinerary while off', () => {
    expect(customerItineraryShowsLeg('truck_pickup', false)).toBe(false)
    expect(customerItineraryShowsLeg('truck_pickup', true)).toBe(true)
    expect(customerItineraryShowsLeg('air_leg', false)).toBe(true)
    expect(customerItineraryShowsLeg('position', false)).toBe(true)
  })

  it('never puts door wording on a customer itinerary while off', () => {
    expect(customerPatternLabel('Door to door', false)).toBe('Air charter')
    expect(customerPatternLabel('Airport to door', false)).toBe('Air charter')
    expect(customerPatternLabel('Airport to airport', false)).toBe('Airport to airport')
    expect(customerPatternLabel('Door to door', true)).toBe('Door to door')
  })
})
