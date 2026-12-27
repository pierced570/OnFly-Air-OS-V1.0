import { describe, expect, it } from 'vitest'
import { loadingEndAirports } from './loadingPlan'
import { canTransition } from './stateMachine'
import {
  FORKLIFT_OPERATOR_RULE,
  LOADING_CALL_SCRIPT,
  LOADING_METHODS,
  LOADING_PLAN_OVER_LB,
  LoadingPlanRequiredError,
  hasLoadingPlan,
  heaviestPiece,
  isLoadingPlanRequiredError,
  isReleaseStep,
  loadingGate,
  loadingPlanLine,
  normalizeLoadingPlan,
  normalizeLoadingPlans,
  pieceWeightFromLine,
  releaseBlockedByLoading,
  type LoadingPlan,
} from './loadingPlan'

const plan = (over: Partial<LoadingPlan> = {}): LoadingPlan => ({
  method: 'fbo_forklift',
  who: 'Avflight Akron-Canton',
  phone: '330-494-6104',
  fee: '$250',
  note: '',
  setBy: 'Pierce',
  setAt: '2026-12-27T03:10:00.000Z',
  ...over,
})

describe('pieceWeightFromLine', () => {
  it('reads the "What are we moving?" row', () => {
    expect(pieceWeightFromLine('48x40x48 @ 400ea')).toBe(400)
    expect(pieceWeightFromLine('48x40x48 @ 400ea keep upright')).toBe(400)
    expect(pieceWeightFromLine('24x18x12 @ 100ea')).toBe(100)
  })

  it('reads the weight of each piece, not the total', () => {
    expect(pieceWeightFromLine('2 skids 48x40x60 @ 800ea')).toBe(800)
    expect(pieceWeightFromLine('3 boxes 20x20x20 60 lb each')).toBe(60)
  })

  it('reads a weight with no size', () => {
    expect(pieceWeightFromLine('Engine cowl, 400 lb')).toBe(400)
    expect(pieceWeightFromLine('1,250 lbs')).toBe(1250)
    expect(pieceWeightFromLine('400#')).toBe(400)
    expect(pieceWeightFromLine('180 kg brake assembly')).toBe(397)
  })

  it('does not mistake other numbers for a weight', () => {
    expect(pieceWeightFromLine('Call Bob at 0400')).toBeNull()
    expect(pieceWeightFromLine('Suite 200 #5, dock 3')).toBeNull()
    expect(pieceWeightFromLine('48x40x48')).toBeNull()
    expect(pieceWeightFromLine('')).toBeNull()
  })
})

describe('heaviestPiece', () => {
  it('takes the first notes line as the cargo row', () => {
    expect(heaviestPiece({ notes: '48x40x48 @ 400ea\nGate code 1234' })).toEqual({
      lb: 400,
      from: 'cargo_row',
      line: '48x40x48 @ 400ea',
    })
  })

  it('finds a heavier piece mentioned further down', () => {
    const h = heaviestPiece({ notes: '12x12x12 @ 40ea\nAlso a 600 lb APU on a skid' })
    expect(h.lb).toBe(600)
    expect(h.from).toBe('notes')
  })

  it("uses the client's portal entry when the notes say nothing", () => {
    expect(heaviestPiece({ notes: 'Rush', portalCargo: { dims: '48x40x36 in', total_weight_lbs: 420 } }).lb).toBe(420)
    // A total across counted pieces is split: 4 boxes at 100 lb each.
    expect(heaviestPiece({ portalCargo: { dims: '4 boxes 20x20x20', total_weight_lbs: 400 } }).lb).toBe(100)
  })

  it('has no weight when none is written', () => {
    expect(heaviestPiece({ notes: 'Two mechanics, tools in hand' })).toEqual({ lb: null, from: null, line: '' })
    expect(heaviestPiece({})).toEqual({ lb: null, from: null, line: '' })
  })
})

describe('loadingGate', () => {
  it('blocks a 400 lb part with no plan', () => {
    const g = loadingGate({ notes: '48x40x48 @ 400ea' })
    expect(g.required).toBe(true)
    expect(g.ok).toBe(false)
    expect(g.missing).toEqual(['pickup', 'drop'])
    expect(g.reason).toBe(
      'This job has a 400 lb piece. Pick how it gets loaded at pickup and drop-off before it goes out.',
    )
  })

  it('still blocks with a plan at one end only', () => {
    const g = loadingGate({ notes: '48x40x48 @ 400ea', plans: { pickup: plan() } })
    expect(g.ok).toBe(false)
    expect(g.missing).toEqual(['drop'])
    expect(g.reason).toContain('at drop-off before')
    const g2 = loadingGate({ notes: '48x40x48 @ 400ea', plans: { drop: plan() } })
    expect(g2.missing).toEqual(['pickup'])
    expect(g2.reason).toContain('at pickup before')
  })

  it('lets a 400 lb part through with a plan at both ends', () => {
    const g = loadingGate({
      notes: '48x40x48 @ 400ea',
      plans: { pickup: plan(), drop: plan({ method: 'liftgate_truck', who: 'Akron Vans LLC' }) },
    })
    expect(g.required).toBe(true)
    expect(g.ok).toBe(true)
    expect(g.missing).toEqual([])
    expect(g.reason).toBe('')
  })

  it('never blocks a 100 lb part', () => {
    const g = loadingGate({ notes: '24x18x12 @ 100ea' })
    expect(g.required).toBe(false)
    expect(g.ok).toBe(true)
  })

  it('draws the line just over 150 lb', () => {
    expect(LOADING_PLAN_OVER_LB).toBe(150)
    expect(loadingGate({ notes: '150 lb' }).required).toBe(false)
    expect(loadingGate({ notes: '151 lb' }).required).toBe(true)
  })

  it('never blocks a job with no weight written down', () => {
    expect(loadingGate({ notes: 'Two mechanics' }).ok).toBe(true)
  })

  it('does not count a half-filled plan', () => {
    const half = { pickup: { method: 'fbo_forklift', who: '  ' }, drop: { method: 'nope', who: 'X' } }
    expect(hasLoadingPlan(half as never, 'pickup')).toBe(false)
    expect(hasLoadingPlan(half as never, 'drop')).toBe(false)
    expect(loadingGate({ notes: '400 lb', plans: half as never }).missing).toEqual(['pickup', 'drop'])
  })
})

describe('release step', () => {
  const blocked = loadingGate({ notes: '48x40x48 @ 400ea' })
  const clear = loadingGate({ notes: '24x18x12 @ 100ea' })

  it('is the Approved → live edge of the state machine', () => {
    expect(isReleaseStep('booked', 'in_progress')).toBe(true)
    expect(canTransition('booked', 'in_progress')).toBe(true)
    expect(isReleaseStep('booked', 'cancelled')).toBe(false)
    expect(isReleaseStep('in_progress', 'delivered')).toBe(false)
  })

  it('holds the desk to the rule', () => {
    expect(releaseBlockedByLoading('booked', 'in_progress', 'dispatcher', {}, blocked)).toBe('blocked')
    expect(releaseBlockedByLoading('booked', 'in_progress', 'dispatcher', {}, clear)).toBe('clear')
  })

  it('never stops any other step — a heavy job can still be cancelled', () => {
    expect(releaseBlockedByLoading('booked', 'cancelled', 'dispatcher', {}, blocked)).toBe('clear')
    expect(releaseBlockedByLoading('quoted_hard', 'booked', 'dispatcher', {}, blocked)).toBe('clear')
  })

  it('lets a tap from the field through, flagged', () => {
    expect(releaseBlockedByLoading('booked', 'in_progress', 'driver', { via: 'one_tap' }, blocked)).toBe('flag')
    expect(releaseBlockedByLoading('booked', 'in_progress', 'system', {}, blocked)).toBe('flag')
  })

  it('carries the reason on its error', () => {
    const e = new LoadingPlanRequiredError(blocked)
    expect(isLoadingPlanRequiredError(e)).toBe(true)
    expect(e.message).toBe(blocked.reason)
    expect(e.gate.missing).toEqual(['pickup', 'drop'])
    expect(isLoadingPlanRequiredError(new Error('other'))).toBe(false)
  })
})

describe('plan shape', () => {
  it('offers the six choices in the order of the rule', () => {
    expect(LOADING_METHODS.map((m) => m.label)).toEqual([
      'FBO forklift with its operator',
      'Cargo handler or airline on the field',
      'Truck with a liftgate and pallet jack',
      'Tow or rollback truck',
      'Rigging company',
      'Rented forklift with an operator',
    ])
  })

  it('keeps the call script and the operator rule', () => {
    expect(LOADING_CALL_SCRIPT).toHaveLength(6)
    expect(LOADING_CALL_SCRIPT[0]).toBe('What can it lift, and how long are the forks?')
    expect(LOADING_CALL_SCRIPT[5]).toBe('Will you sign for the freight?')
    expect(FORKLIFT_OPERATOR_RULE).toMatch(/must not run someone else's forklift/)
    expect(FORKLIFT_OPERATOR_RULE).toMatch(/trained and signed off by their own employer/)
  })

  it('normalizes stored plans', () => {
    expect(normalizeLoadingPlan({ method: 'rigging', who: ' Acme Rigging ', fee: 900 })).toEqual({
      method: 'rigging',
      who: 'Acme Rigging',
      phone: '',
      fee: '900',
      note: '',
      setBy: '',
      setAt: '',
    })
    expect(normalizeLoadingPlan(null)).toBeNull()
    expect(normalizeLoadingPlans({ pickup: plan(), drop: null })).toEqual({ pickup: plan() })
    expect(normalizeLoadingPlans({})).toBeUndefined()
    expect(normalizeLoadingPlans('x')).toBeUndefined()
  })

  it('writes one line for a card', () => {
    expect(loadingPlanLine(plan())).toBe('FBO forklift with its operator · Avflight Akron-Canton · $250')
  })
})

describe('loadingEndAirports', () => {
  it('takes pickup from the first leg and drop-off from the last', () => {
    expect(
      loadingEndAirports({
        legs: [
          { origin_icao: 'kcak', dest_icao: 'KDAY' },
          { origin_icao: 'KDAY', dest_icao: 'KCVG' },
        ],
      }),
    ).toEqual({ pickup: 'KCAK', drop: 'KCVG' })
  })

  it('drops a round trip at the far end, not back at the start', () => {
    const legs = [
      { origin_icao: 'KCAK', dest_icao: 'KDAY' },
      { origin_icao: 'KDAY', dest_icao: 'KCAK' },
    ]
    expect(loadingEndAirports({ legs, roundtrip: true })).toEqual({ pickup: 'KCAK', drop: 'KDAY' })
    expect(loadingEndAirports({ legs })).toEqual({ pickup: 'KCAK', drop: 'KDAY' })
  })

  it('falls back to the lane text, and to blanks when nothing is known', () => {
    expect(loadingEndAirports({ lane: 'KCAK → KDAY · 400 lb' })).toEqual({ pickup: 'KCAK', drop: 'KDAY' })
    expect(loadingEndAirports({ legs: [], lane: 'somewhere' })).toEqual({ pickup: '', drop: '' })
    expect(loadingEndAirports({})).toEqual({ pickup: '', drop: '' })
  })
})
