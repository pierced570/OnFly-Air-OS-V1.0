import { describe, expect, it } from 'vitest'
import { createQuickDispatchTrip } from '@/lib/tripStore'
import { portalShipmentFromTrip } from '@/lib/portalClientShipments'

describe('portalClientShipments', () => {
  it('builds a portal row from a booked trip without cost fields', () => {
    const trip = createQuickDispatchTrip({
      client_id: 'c1',
      client_name: 'Acme',
      po: '00001',
      timing: 'scheduled',
      roundtrip: false,
      cargo_only: false,
      operator_name: 'Sky Cargo',
      aircraft_type: 'TBM 700',
      tail: 'N12345',
      vendor_cost: 4000,
      client_price: 6500,
      pay_terms: 'Net 30',
      invoice_email: 'ap@acme.test',
      cc_emails: [],
      send_invoice: false,
      referred_by: '',
      referral_id: null,
      referral_share_amount: null,
      notes: '',
      legs: [
        {
          origin_icao: 'KCAK',
          dest_icao: 'KMIA',
          date: '2026-12-22',
          pax: 2,
          repo_time: '1h',
          live_leg_time: '2h',
        },
      ],
    })

    const row = portalShipmentFromTrip(trip, `/portal/track/tok`)
    expect(row.id).toBe(trip.id)
    expect(row.poNumber).toBe('00001')
    expect(row.lane).toMatch(/KCAK/)
    expect(row.trackHref).toBe('/portal/track/tok')
    expect(JSON.stringify(row)).not.toMatch(/vendor_cost|client_price|Sky Cargo/)
  })
})
