import { describe, expect, it } from 'vitest'
import {
  applyPortalStageOverride,
  clientAircraftStatus,
  clientOpsStageLabel,
  formatClientTrackUpdated,
  type OpsForecastRow,
  type PortalOpsStageKey,
} from '@/domain/portalTracking'

function row(
  key: PortalOpsStageKey,
  status: OpsForecastRow['status'] = 'pending',
): OpsForecastRow {
  return {
    key,
    label: key,
    estimatedLocal: '12:00 PM',
    estimatedZulu: '16:00 Z',
    actualOrForecastLocal: '12:15 PM',
    deltaMin: 15,
    status,
    isForecast: true,
    kind: 'arrival',
  }
}

describe('clientOpsStageLabel', () => {
  it('maps ops keys to FlightAware-style trip stages (no clocks)', () => {
    expect(clientOpsStageLabel(row('enroute_pickup'))).toBe('Enroute to pickup')
    expect(clientOpsStageLabel(row('at_pickup'))).toBe('At Pickup airport')
    expect(clientOpsStageLabel(row('enroute_dest'))).toBe(
      'Enroute to destination',
    )
    expect(clientOpsStageLabel(row('landed_dest'))).toBe(
      'Landed at destination',
    )
    expect(
      clientOpsStageLabel({
        ...row('landed_dest', 'done'),
        label: 'Delivered',
      }),
    ).toBe('Delivered')
  })
})

describe('clientAircraftStatus', () => {
  const base = {
    phase: 'unknown' as const,
    source: 'none' as const,
    seenAt: null,
    laddBlocked: false,
    lat: null,
    lon: null,
  }

  it('stays scheduled with a plain reason when no tail is assigned', () => {
    const s = clientAircraftStatus({
      state: 'in_progress',
      tail: 'TBD',
      aircraft: base,
    })
    expect(s.label).toBe('Scheduled')
    expect(s.reason).toMatch(/No tail assigned/)
    expect(s.updatedAt).toBeNull()
  })

  it('says airborne when the feed shows the airplane in the air', () => {
    const seen = '2026-12-09T22:00:00.000Z'
    const s = clientAircraftStatus({
      state: 'in_progress',
      tail: 'N123',
      aircraft: { ...base, phase: 'airborne', source: 'adsb', seenAt: seen },
    })
    expect(s.label).toBe('Airborne')
    expect(s.reason).toBeNull()
    expect(s.updatedAt).toBe(seen)
  })

  it('says on the ramp when the airplane is on the ground', () => {
    const s = clientAircraftStatus({
      state: 'in_progress',
      tail: 'N123',
      aircraft: {
        ...base,
        phase: 'on_ground',
        source: 'adsb',
        seenAt: '2026-12-09T22:10:00.000Z',
      },
    })
    expect(s.label).toBe('On the ramp')
    expect(s.reason).toBeNull()
  })

  it('explains a blocked registration and keeps the schedule', () => {
    const s = clientAircraftStatus({
      state: 'booked',
      tail: 'N123',
      aircraft: { ...base, laddBlocked: true },
    })
    expect(s.label).toBe('Scheduled')
    expect(s.reason).toMatch(/blocks public tracking/)
  })

  it('formats the last fix as a relative update', () => {
    const now = Date.parse('2026-12-09T22:14:00.000Z')
    expect(
      formatClientTrackUpdated('2026-12-09T22:10:00.000Z', now),
    ).toBe('Updated 4 min ago')
    expect(formatClientTrackUpdated(null, now)).toBe('No position yet')
  })
})

describe('applyPortalStageOverride', () => {
  const base = [
    row('enroute_pickup', 'done'),
    row('at_pickup', 'active'),
    row('enroute_dest', 'pending'),
    row('landed_dest', 'pending'),
  ]

  it('pins the selected stage as active and marks prior done', () => {
    const next = applyPortalStageOverride(base, 'enroute_dest')
    expect(next.map((r) => r.status)).toEqual([
      'done',
      'done',
      'active',
      'pending',
    ])
  })

  it('leaves rows unchanged when override is null', () => {
    expect(applyPortalStageOverride(base, null)).toEqual(base)
  })
})
