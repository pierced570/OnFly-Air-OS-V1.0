import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/adapters/adsb', () => ({
  isRealAdsbEnabled: () => false,
  lastAdsbProvider: () => null,
  createAdsbAdapter: () => ({
    positions: async (tails: string[]) =>
      tails.map((tail) => ({
        tail,
        lat: 0,
        lon: 0,
        alt: 0,
        gs: 0,
        seenAt: new Date(0).toISOString(),
        laddBlocked: true,
        phase: 'no_data' as const,
      })),
    seedLastKnown: async (tails: string[]) =>
      tails.map((tail) => ({
        tail,
        lat: 0,
        lon: 0,
        alt: 0,
        gs: 0,
        seenAt: new Date(0).toISOString(),
        laddBlocked: true,
        phase: 'no_data' as const,
      })),
    setMovementAlert: async (tail: string, enabled: boolean) => ({
      ok: true,
      tail,
      enabled,
      alertId: enabled ? `mock-${tail}` : null,
    }),
  }),
}))

vi.mock('@/domain/airports', () => ({
  lookupAirport: (icao: string) =>
    icao === 'KCAK'
      ? { icao: 'KCAK', lat: 40.91, lon: -81.44, name: 'Akron', city: 'Akron', state: 'OH', tz: 'America/New_York' }
      : null,
}))

import {
  addTailToTracking,
  normalizeLookupTail,
  pollOperatorTailsLastKnown,
  pollTailGroupLastKnown,
  seedRadarLastKnown,
  setRadarMovementAlert,
} from './radarSeedFlow'
import {
  _resetRadarTracksForTests,
  getRadarTrack,
  listRadarTracks,
} from './radarTrackingStore'
import { syncWatchedFromFleet, listWatchedTails } from './watchedTailsStore'

describe('radarSeedFlow', () => {
  beforeEach(() => {
    _resetRadarTracksForTests()
    // wipe watched by re-syncing empty then adding
    syncWatchedFromFleet([])
    syncWatchedFromFleet([
      {
        tail: 'N123AB',
        type_name: 'BE58',
        operator_name: 'Test Op',
        operator_id: 'op1',
        base_icao: 'KCAK',
      },
    ])
    expect(listWatchedTails().length).toBeGreaterThan(0)
  })

  it('seeds last-known from base in mock mode', async () => {
    const result = await seedRadarLastKnown(['N123AB'])
    expect(result.requested).toBe(1)
    expect(result.seeded).toBe(1)
    const row = getRadarTrack('N123AB')
    expect(row?.lastKnown?.lat).toBeCloseTo(40.91, 1)
    expect(row?.lastKnown?.phase).toBe('on_ground')
  })

  it('toggles alert tracking on and off', async () => {
    await seedRadarLastKnown(['N123AB'])
    const on = await setRadarMovementAlert('N123AB', true)
    expect(on.ok).toBe(true)
    expect(getRadarTrack('N123AB')?.alertEnabled).toBe(true)
    expect(listRadarTracks().filter((t) => t.alertEnabled)).toHaveLength(1)
    const off = await setRadarMovementAlert('N123AB', false)
    expect(off.ok).toBe(true)
    expect(getRadarTrack('N123AB')?.alertEnabled).toBe(false)
  })

  it('normalizes FlightAware-style tail input', () => {
    expect(normalizeLookupTail('159fm')).toBe('N159FM')
    expect(normalizeLookupTail('n159fm')).toBe('N159FM')
    expect(normalizeLookupTail('  N159FM  ')).toBe('N159FM')
  })

  it('addTailToTracking seeds and enables alert', async () => {
    const res = await addTailToTracking({
      tail: '123AB',
      type_name: 'BE58',
      operator_name: 'Test Op',
      operator_id: 'op1',
      base_icao: 'KCAK',
    })
    expect(res.ok).toBe(true)
    expect(res.tail).toBe('N123AB')
    expect(getRadarTrack('N123AB')?.alertEnabled).toBe(true)
    expect(getRadarTrack('N123AB')?.lastKnown?.phase).toBe('on_ground')
  })

  it('pollOperatorTailsLastKnown seeds only selected company tails without alerts', async () => {
    const result = await pollOperatorTailsLastKnown({
      operator_id: 'op-acme',
      operator_name: 'Acme Air',
      base_icao: 'KCAK',
      tails: [
        { tail: 'N111AA', type_name: 'C208', base_icao: 'KCAK' },
        { tail: '222BB', type_name: 'BE58', base_icao: 'KCAK' },
      ],
    })
    expect(result.requested).toBe(2)
    expect(result.seeded).toBe(2)
    expect(getRadarTrack('N111AA')?.lastKnown?.phase).toBe('on_ground')
    expect(getRadarTrack('N222BB')?.lastKnown?.lat).toBeCloseTo(40.91, 1)
    expect(getRadarTrack('N111AA')?.alertEnabled).toBeFalsy()
    expect(getRadarTrack('N222BB')?.alertEnabled).toBeFalsy()
    const watched = listWatchedTails()
    expect(watched.some((w) => w.tail === 'N111AA' && w.operator_name === 'Acme Air')).toBe(
      true,
    )
  })

  it('pollTailGroupLastKnown seeds pasted tails without alerts', async () => {
    const result = await pollTailGroupLastKnown(['N333CC', '444DD'], new Map([
      [
        'N333CC',
        {
          type_name: 'C182',
          operator_name: 'Paste Op',
          base_icao: 'KCAK',
        },
      ],
      [
        'N444DD',
        {
          type_name: 'BE58',
          operator_name: 'Paste Op',
          base_icao: 'KCAK',
        },
      ],
    ]))
    expect(result.requested).toBe(2)
    expect(result.seeded).toBe(2)
    expect(getRadarTrack('N333CC')?.alertEnabled).toBeFalsy()
    expect(getRadarTrack('N444DD')?.lastKnown?.phase).toBe('on_ground')
  })
})
