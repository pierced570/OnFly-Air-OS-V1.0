import { describe, expect, it } from 'vitest'
import { profileById, type AircraftProfile } from '@/domain/aircraftProfiles'
import {
  bestTilt,
  checkFit,
  DOOR_CLEARANCE_IN,
  fitByClass,
  fitForProfiles,
  fitSentence,
  largestBoxIn,
  largestBoxLine,
  PERSON_WITH_BAG_LB,
  pieceFromInputs,
  turnInLimitIn,
  usableCabinLengthIn,
  type CargoPiece,
} from '@/domain/cargoFit'

const p = (id: string): AircraftProfile => {
  const hit = profileById(id)
  if (!hit) throw new Error(`no profile ${id}`)
  return hit
}

const navajo = p('pa31') // door 25 × 40, cabin 129 × 48 × 51, payload 1,200
const caravan = p('c208') // cargo door 49 × 50, cabin 179 × 62 × 51, payload 2,800
const kingAir = p('be20') // door 27 × 51, cargo door 52 × 52, payload 2,300
const pc12 = p('pc12') // cargo door 53 × 52, cabin 203 × 60 × 58
const skid: CargoPiece = { lengthIn: 48, widthIn: 40, heightIn: 48, weightLb: 400 }

describe('cargo fit — the door', () => {
  it('says nothing until all three sizes are in', () => {
    expect(checkFit(null, navajo)).toBeNull()
    expect(checkFit({ lengthIn: 20, widthIn: 0, heightIn: 20 }, navajo)).toBeNull()
    expect(checkFit({ lengthIn: 20, widthIn: Number.NaN, heightIn: 20 }, navajo)).toBeNull()
  })

  it('fits a small box with room to spare', () => {
    const r = checkFit({ lengthIn: 24, widthIn: 18, heightIn: 18, weightLb: 60 }, navajo)!
    expect(r.status).toBe('fits')
    expect(r.reason).toBe('Fits the door with 7 in to spare')
    expect(r.marginIn).toBe(7)
    expect(r.pass.standing).toBe('upright')
    expect(r.pass.tiltDeg).toBe(0)
    expect(r.payloadMarginLb).toBe(1140)
  })

  it('reports how much too tall a keep-upright piece is', () => {
    const r = checkFit({ lengthIn: 30, widthIn: 20, heightIn: 47, keepUpright: true }, navajo)!
    expect(r.status).toBe('no')
    expect(r.reason).toBe('7 in too tall for the door')
    expect(r.marginIn).toBe(-7)
  })

  it('lays a piece on its side when that is the only way in', () => {
    const r = checkFit({ lengthIn: 30, widthIn: 20, heightIn: 47 }, navajo)!
    expect(r.status).toBe('fits')
    expect(r.pass.standing).not.toBe('upright')
    expect(r.pass.uprightIn).toBeLessThanOrEqual(40)
    expect(r.reason).toMatch(/^Fits on (its side|end), \d+ in to spare at the door$/)
  })

  it('calls less than the clearance "tight", with the room left', () => {
    const r = checkFit({ lengthIn: 40, widthIn: 24, heightIn: 39, keepUpright: true }, navajo)!
    expect(DOOR_CLEARANCE_IN).toBe(2)
    expect(r.status).toBe('tight')
    expect(r.reason).toBe('Tight at the door — 1 in to spare')
    expect(r.marginIn).toBe(1)
  })

  it('treats a pass on the door diagonal as tight, never as fits', () => {
    const panel: CargoPiece = { lengthIn: 44, widthIn: 3, heightIn: 44 }
    const r = checkFit(panel, navajo)!
    expect(r.status).toBe('tight')
    expect(r.reason).toBe('Only goes through the door tilted on the diagonal')
    expect(r.pass.tiltDeg).toBeGreaterThan(20)
    expect(r.pass.tiltDeg).toBeLessThan(70)
    // Kept upright it cannot be tilted, so it does not go.
    const upright = checkFit({ ...panel, keepUpright: true }, navajo)!
    expect(upright.status).toBe('no')
    expect(upright.reason).toBe('4 in too tall for the door')
  })

  it('angles a long thin piece in when it is longer than the cabin is wide', () => {
    const r = checkFit({ lengthIn: 96, widthIn: 12, heightIn: 12 }, pc12)!
    expect(r.status).toBe('fits')
    expect(r.pass.turnedIn).toBe(true)
    expect(r.reason).toBe('Fits — angled in through the door, 40 in to spare')
  })

  it('refuses a piece that is too long to turn in', () => {
    const r = checkFit({ lengthIn: 120, widthIn: 20, heightIn: 20 }, navajo)!
    expect(r.status).toBe('no')
    expect(r.reason).toBe('About 72 in too long to turn in through the door')
  })

  it('refuses a piece longer than the cabin', () => {
    const r = checkFit({ lengthIn: 260, widthIn: 4, heightIn: 4 }, pc12)!
    expect(r.status).toBe('no')
    expect(r.reason).toBe('57 in too long for the cabin')
  })

  it('checks the cabin height as well as the door', () => {
    const lowCabin: AircraftProfile = { ...caravan, cabin: { ...caravan.cabin, heightIn: 44 } }
    const r = checkFit({ lengthIn: 47, widthIn: 47, heightIn: 47, keepUpright: true }, lowCabin)!
    expect(r.status).toBe('no')
    expect(r.reason).toBe('3 in too tall for the cabin')
  })

  it('takes a standard skid through a Caravan cargo door', () => {
    const r = checkFit(skid, caravan)!
    expect(r.status).toBe('fits')
    expect(r.reason).toBe('Fits the door with 2 in to spare')
    expect(r.pass).toMatchObject({ acrossIn: 40, uprightIn: 48, deepIn: 48, standing: 'upright' })
  })

  it('says when only the cargo-door version of a type will take it', () => {
    const r = checkFit(skid, kingAir)!
    expect(r.usesAltDoor).toBe(true)
    expect(r.status).toBe('tight')
    expect(r.reason).toBe(
      'Needs the cargo door (52 × 52 in) — only on the cargo-door version (200C / B200C)',
    )
    expect(r.pass.door).toBe('alt')
    // No wider door on the King Air 90: it simply does not fit.
    const c90 = checkFit(skid, p('be9l'))!
    expect(c90.status).toBe('no')
    expect(c90.reason).toBe('13 in too wide for the door')
  })

  it('flags answers that rest on estimated aircraft sizes', () => {
    expect(checkFit(skid, caravan)!.estimate).toBe(false)
    expect(checkFit(skid, p('class-twin-turboprop'))!.estimate).toBe(true)
  })
})

describe('cargo fit — payload', () => {
  const box = { lengthIn: 20, widthIn: 20, heightIn: 20 }

  it('counts each person at 200 lb, bag included', () => {
    expect(PERSON_WITH_BAG_LB).toBe(200)
    const r = checkFit({ ...box, weightLb: 500 }, navajo, { people: 3 })!
    expect(r.peopleLb).toBe(600)
    expect(r.freightLb).toBe(500)
    expect(r.payloadMarginLb).toBe(100)
    expect(r.status).toBe('fits')
  })

  it('is tight when a little over typical payload', () => {
    const r = checkFit({ ...box, weightLb: 840 }, navajo, { people: 2 })!
    expect(r.status).toBe('tight')
    expect(r.doorStatus).toBe('fits')
    expect(r.payloadStatus).toBe('tight')
    expect(r.reason).toBe('Fits the door, 40 lb over typical payload with 2 passengers')
    expect(r.payloadMarginLb).toBe(-40)
  })

  it('does not fit when well over typical payload', () => {
    const r = checkFit({ ...box, weightLb: 1500 }, p('be58'))!
    expect(r.status).toBe('no')
    expect(r.doorStatus).toBe('fits')
    expect(r.reason).toBe('Fits the door, but 600 lb over typical payload')
  })

  it('names one passenger in the singular and skips the check with no weight', () => {
    const one = checkFit({ ...box, weightLb: 1100 }, navajo, { people: 1 })!
    expect(one.reason).toBe('Fits the door, 100 lb over typical payload with 1 passenger')
    const none = checkFit(box, navajo, { people: 4 })!
    expect(none.payloadStatus).toBe('unknown')
    expect(none.payloadMarginLb).toBeNull()
    expect(none.status).toBe('fits')
  })

  it('keeps the door reason first when the door is the problem', () => {
    const r = checkFit({ lengthIn: 60, widthIn: 50, heightIn: 50, weightLb: 5000 }, navajo)!
    expect(r.status).toBe('no')
    expect(r.reason).toMatch(/too (big|tall|wide) for the door/)
  })

  it('multiplies by the piece count and checks the floor', () => {
    const b1900 = p('b190') // cargo door 52 × 49, cabin 303 × 54, payload 5,500
    const six = checkFit({ ...skid, heightIn: 47, count: 6 }, b1900)!
    expect(six.freightLb).toBe(2400)
    expect(six.status).toBe('fits')
    const eight = checkFit({ ...skid, heightIn: 47, count: 8 }, b1900)!
    expect(eight.status).toBe('no')
    expect(eight.reason).toBe('One goes in, but only 7 of 8 fit on the floor without stacking')
  })
})

describe('cargo fit — helpers', () => {
  it('reads form text into a piece', () => {
    expect(pieceFromInputs({ length: '48', width: '40', height: '' })).toBeNull()
    expect(pieceFromInputs({ length: '48', width: '40', height: '36', weight: '1,250' })).toEqual({
      lengthIn: 48,
      widthIn: 40,
      heightIn: 36,
      weightLb: 1250,
    })
    expect(pieceFromInputs({ length: 10, width: 10, height: 10, keepUpright: true })).toEqual({
      lengthIn: 10,
      widthIn: 10,
      heightIn: 10,
      keepUpright: true,
    })
    expect(pieceFromInputs({ length: 'abc', width: '-4', height: '3' })).toBeNull()
  })

  it('finds the tilt that passes a face through an opening', () => {
    expect(bestTilt(10, 10, 20, 20)).toEqual({ deg: 0, slackIn: 10 })
    const t = bestTilt(3, 44, 25, 40)
    expect(t.slackIn).toBeGreaterThan(0)
    expect(bestTilt(30, 44, 25, 40).slackIn).toBeLessThan(0)
  })

  it('lets thinner pieces turn in longer', () => {
    const thin = turnInLimitIn(4, 25, 48)
    const thick = turnInLimitIn(20, 25, 48)
    expect(thin).toBeGreaterThan(250)
    expect(thick).toBe(48)
    expect(turnInLimitIn(30, 25, 48)).toBe(48)
  })

  it('takes the pilot seats off a cabin measured from the panel', () => {
    expect(usableCabinLengthIn(caravan)).toBe(179)
    expect(usableCabinLengthIn(p('be58'))).toBe(151 - 48)
  })

  it('derives the largest straight-in box from the door and cabin', () => {
    expect(largestBoxIn(caravan)).toEqual({ acrossIn: 47, tallIn: 48, deepIn: 60 })
    expect(largestBoxLine(caravan)).toBe('about 47 × 48 × 60 in')
    const b = largestBoxIn(navajo)
    const r = checkFit({ lengthIn: b.deepIn, widthIn: b.acrossIn, heightIn: b.tallIn }, navajo)!
    expect(r.status).toBe('fits')
  })

  it('words the answer without repeating the status', () => {
    expect(fitSentence({ status: 'fits', reason: 'Fits the door with 2 in to spare' })).toEqual({
      lead: 'Fits',
      rest: ' the door with 2 in to spare',
    })
    expect(fitSentence({ status: 'no', reason: '7 in too tall for the door' })).toEqual({
      lead: 'Does not fit',
      rest: ' — 7 in too tall for the door',
    })
    expect(fitSentence({ status: 'tight', reason: 'Only goes through the door tilted on the diagonal' }).rest).toBe(
      ' — only goes through the door tilted on the diagonal',
    )
    expect(fitSentence({ status: 'tight', reason: 'Tight at the door — 1 in to spare' }).rest).toBe(
      ' at the door — 1 in to spare',
    )
  })

  it('checks a list of profiles in order', () => {
    const rows = fitForProfiles(skid, [navajo, caravan, pc12])
    expect(rows.map((x) => [x.profile.id, x.result.status])).toEqual([
      ['pa31', 'no'],
      ['c208', 'fits'],
      ['pc12', 'fits'],
    ])
    expect(fitForProfiles(null, [navajo])).toEqual([])
  })

  it('summarises a piece by aircraft class', () => {
    const rows = fitByClass({ ...skid, keepUpright: true })
    const by = Object.fromEntries(rows.map((r) => [r.cls, r]))
    expect(rows).toHaveLength(8)
    expect(by['Twin piston'].status).toBe('no')
    expect(by['Single-engine turboprop'].status).toBe('fits')
    expect(by['Single-engine turboprop'].fits.map((x) => x.profile.id)).toEqual(
      expect.arrayContaining(['c208', 'pc12']),
    )
    expect(by['Twin turboprop'].status).toBe('fits')
    expect(by['Twin turboprop'].tight.map((x) => x.profile.id)).toEqual(
      expect.arrayContaining(['be20', 'b350']),
    )
    expect(by['Light jet'].fits.map((x) => x.profile.id)).toEqual(['pc24'])
    for (const r of rows) expect(r.fits.length + r.tight.length + r.no.length).toBe(r.total)
    expect(by['Single-engine piston'].total).toBe(1)
    expect(fitByClass(null)).toEqual([])
    // A shoebox fits something in every class.
    const small = fitByClass({ lengthIn: 12, widthIn: 8, heightIn: 6, weightLb: 10 })
    expect(small.every((r) => r.status === 'fits')).toBe(true)
  })
})
