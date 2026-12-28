import { describe, expect, it } from 'vitest'
import {
  AIR_REQUEST,
  BROKER_AUTHORITY_OFF,
  BROKER_SWITCH_OFF_WORDS,
  BROKER_SWITCH_ON_WORDS,
  GROUND_HELD_REASON,
  customerItineraryShowsLeg,
  customerPatternLabel,
  customerSeesGround,
  customerSendsHeld,
  customerServiceMode,
  customerServiceModes,
  customerTripFacts,
  groundContextOfTrip,
  groundIsPartOfAirShipment,
  groundQuotesAllowed,
  normalizeBrokerAuthority,
  offerGroundCourierAddOn,
  type GroundTripContext,
} from './brokerAuthority'

const AIR: GroundTripContext = { serviceType: 'air_cargo', legTypes: ['truck_pickup', 'air_leg'] }
const GROUND_ONLY: GroundTripContext = { serviceType: 'ground', legTypes: [] }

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

  it('knows ground that is part of an air shipment from a ground-only job', () => {
    // A van leg on a trip that has an air leg.
    expect(groundIsPartOfAirShipment({ legTypes: ['truck_pickup', 'air_leg', 'truck_delivery'] })).toBe(true)
    // An air job whose legs are not built yet.
    expect(groundIsPartOfAirShipment({ serviceType: 'air_cargo' })).toBe(true)
    expect(groundIsPartOfAirShipment({ serviceType: 'air_pax', legTypes: [] })).toBe(true)
    // A ground-only job, whatever legs it carries.
    expect(groundIsPartOfAirShipment({ serviceType: 'ground' })).toBe(false)
    expect(groundIsPartOfAirShipment({ serviceType: 'ground', legTypes: ['truck_pickup'] })).toBe(false)
    expect(groundIsPartOfAirShipment({ serviceType: 'ground', legTypes: ['air_leg'] })).toBe(false)
    // Nothing known: the safe side.
    expect(groundIsPartOfAirShipment({})).toBe(false)
    expect(groundIsPartOfAirShipment({ legTypes: ['truck_pickup'] })).toBe(false)
    expect(groundIsPartOfAirShipment(null)).toBe(false)
    expect(groundIsPartOfAirShipment(undefined)).toBe(false)
  })

  it('reads the ground context from a stored trip', () => {
    expect(
      groundContextOfTrip({ service_type: 'ground', eta_chain: [] }),
    ).toEqual({ serviceType: 'ground', legTypes: [] })
    expect(
      groundContextOfTrip({
        service_type: 'air_cargo',
        eta_chain: [{ type: 'truck_pickup' }, { type: 'air_leg' }],
      }),
    ).toEqual({ serviceType: 'air_cargo', legTypes: ['truck_pickup', 'air_leg'] })
    // An older trip with no service type and no chain reads as a flight.
    expect(groundIsPartOfAirShipment(groundContextOfTrip({}))).toBe(true)
  })

  it('switch off: paired ground shows, a ground-only job stays hidden', () => {
    expect(customerSeesGround(false, AIR)).toBe(true)
    expect(customerSeesGround(false, AIR_REQUEST)).toBe(true)
    expect(customerSeesGround(false, GROUND_ONLY)).toBe(false)
    expect(customerSeesGround(false, null)).toBe(false)
  })

  it('switch on: everything shows, as before', () => {
    expect(customerSeesGround(true, AIR)).toBe(true)
    expect(customerSeesGround(true, GROUND_ONLY)).toBe(true)
    expect(customerSeesGround(true, null)).toBe(true)
  })

  it('offers door service and the van add-on on a customer flight request while off', () => {
    expect(customerServiceModes(false, AIR_REQUEST)).toEqual(['a2a', 'd2d', 'mixed'])
    expect(customerServiceModes(true, AIR_REQUEST)).toEqual(['a2a', 'd2d', 'mixed'])
    expect(customerServiceMode('d2d', false, AIR_REQUEST)).toBe('d2d')
    expect(customerServiceMode('mixed', false, AIR_REQUEST)).toBe('mixed')
    expect(offerGroundCourierAddOn(false, AIR_REQUEST)).toBe(true)
    expect(offerGroundCourierAddOn(true, AIR_REQUEST)).toBe(true)
  })

  it('leaves door service and the van add-on off a ground-only request while off', () => {
    expect(customerServiceModes(false, GROUND_ONLY)).toEqual(['a2a'])
    expect(customerServiceModes(true, GROUND_ONLY)).toEqual(['a2a', 'd2d', 'mixed'])
    expect(customerServiceMode('d2d', false, GROUND_ONLY)).toBe('a2a')
    expect(customerServiceMode('d2d', true, GROUND_ONLY)).toBe('d2d')
    expect(offerGroundCourierAddOn(false, GROUND_ONLY)).toBe(false)
    expect(offerGroundCourierAddOn(true, GROUND_ONLY)).toBe(true)
  })

  it('holds customer emails for ground-only jobs only', () => {
    expect(customerSendsHeld('ground', false)).toBe(true)
    expect(customerSendsHeld('ground', true)).toBe(false)
    expect(customerSendsHeld('air_cargo', false)).toBe(false)
    expect(customerSendsHeld('air_pax', false)).toBe(false)
    expect(customerSendsHeld(null, false)).toBe(false)
  })

  const rows = [
    { k: 'Load', v: '1 skid' },
    { k: 'Service', v: 'Door to door' },
    { k: 'Courier', v: 'Pickup at origin' },
    { k: 'Dispatcher', v: 'Desk' },
  ]

  it('keeps courier and door-to-door lines on an air shipment card while off', () => {
    expect(customerTripFacts(rows, false, AIR)).toEqual(rows)
    expect(customerTripFacts(rows, true, AIR)).toEqual(rows)
  })

  it('drops courier and door-to-door lines from a ground-only card while off', () => {
    expect(customerTripFacts(rows, false, GROUND_ONLY).map((r) => r.k)).toEqual(['Load', 'Dispatcher'])
    expect(customerTripFacts(rows, true, GROUND_ONLY)).toEqual(rows)
    const air = [{ k: 'Service', v: 'Airport to airport' }]
    expect(customerTripFacts(air, false, GROUND_ONLY)).toEqual(air)
  })

  it('never adds a carrier name or a margin: it only ever removes rows', () => {
    for (const allowed of [true, false]) {
      for (const ctx of [AIR, GROUND_ONLY, null]) {
        const out = customerTripFacts(rows, allowed, ctx)
        expect(out.every((r) => rows.includes(r))).toBe(true)
      }
    }
  })

  it('shows the courier pickup row on an air shipment itinerary while off', () => {
    expect(customerItineraryShowsLeg('truck_pickup', false, AIR)).toBe(true)
    expect(customerItineraryShowsLeg('air_leg', false, AIR)).toBe(true)
  })

  it('leaves the courier pickup row off a ground-only itinerary while off', () => {
    expect(customerItineraryShowsLeg('truck_pickup', false, GROUND_ONLY)).toBe(false)
    expect(customerItineraryShowsLeg('truck_pickup', true, GROUND_ONLY)).toBe(true)
    expect(customerItineraryShowsLeg('position', false, GROUND_ONLY)).toBe(true)
  })

  it('keeps door wording on an air shipment itinerary, and off a ground-only one while off', () => {
    expect(customerPatternLabel('Door to door', false, AIR)).toBe('Door to door')
    expect(customerPatternLabel('Airport to door', false, AIR)).toBe('Airport to door')
    expect(customerPatternLabel('Door to door', false, GROUND_ONLY)).toBe('Air charter')
    expect(customerPatternLabel('Airport to airport', false, GROUND_ONLY)).toBe('Airport to airport')
    expect(customerPatternLabel('Door to door', true, GROUND_ONLY)).toBe('Door to door')
  })

  it('says the rule in the owner\u2019s words on the switch', () => {
    expect(BROKER_SWITCH_OFF_WORDS).toBe(
      'Off: ground-only jobs are hidden from customers. A van that is part of an air shipment still shows.',
    )
    expect(BROKER_SWITCH_ON_WORDS).toMatch(/^On: ground-only jobs show to customers too/)
    expect(GROUND_HELD_REASON).toMatch(/A van that is part of an air shipment still shows/)
  })
})
