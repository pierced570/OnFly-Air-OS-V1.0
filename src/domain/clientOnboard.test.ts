import { describe, expect, it } from 'vitest'
import {
  emptyMissionAircraftPolicy,
  hardFiltersFromPolicy,
  normalizeMissionPolicy,
} from './clientOnboard'

describe('aircraft restrictions on a client', () => {
  it('nothing checked means no hard filters', () => {
    expect(hardFiltersFromPolicy(emptyMissionAircraftPolicy())).toEqual({
      dual_pilot_required: false,
      multi_engine_only: false,
      single_engine_turboprop_only: false,
    })
  })

  it('no single-engine and two pilots become hard filters', () => {
    expect(
      hardFiltersFromPolicy({
        ...emptyMissionAircraftPolicy(),
        no_single_engine: true,
        dual_pilot_required: true,
      }),
    ).toEqual({
      dual_pilot_required: true,
      multi_engine_only: true,
      single_engine_turboprop_only: false,
    })
  })

  it('no single-engine pistons still allows single-engine turboprops', () => {
    const f = hardFiltersFromPolicy({
      ...emptyMissionAircraftPolicy(),
      no_single_engine_pistons: true,
    })
    expect(f.single_engine_turboprop_only).toBe(true)
    expect(f.multi_engine_only).toBe(false)
  })

  it('normalizes legacy opt-in policy shapes', () => {
    const legacy = normalizeMissionPolicy({
      dual_pilot_only: true,
      multi_engine_only: true,
      single_engine_ok: false,
      single_engine_turboprop_ok: false,
      exceptions_with_permission: true,
    })
    expect(legacy.no_single_engine).toBe(true)
    expect(legacy.dual_pilot_required).toBe(true)
    expect(legacy.no_single_engine_pistons).toBe(false)
  })
})
