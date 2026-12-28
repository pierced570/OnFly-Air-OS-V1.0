import { describe, expect, it } from 'vitest'
import { BIG_LIFT_CARRIERS } from '@/domain/bigLift'
import { GROUND_SIGNUP_VEHICLES } from '@/domain/groundSignup'
import {
  carrierTypePictureName,
  classPictureName,
  freighterPictureFor,
  generatedPicture,
  picturesFromManifest,
  signupVehiclePictureName,
  vehiclePictureName,
} from './generatedPictures'

describe('picturesFromManifest', () => {
  const have = picturesFromManifest([
    { file: 'generated/van-cargo.webp', from: 'Generated (Higgsfield)', shows: 'A typical cargo van ' },
    { file: 'class/light-jet.webp', shows: 'not a generated picture' },
    { file: 'generated/../oops.webp', shows: 'bad path' },
  ])

  it('lists only real generated pictures, with both copies', () => {
    expect([...have.keys()]).toEqual(['van-cargo'])
    expect(have.get('van-cargo')).toEqual({
      name: 'van-cargo',
      src: '/aircraft/generated/van-cargo.webp',
      email: '/aircraft/generated/van-cargo.jpg',
      shows: 'A typical cargo van',
    })
  })

  it('gives null for a picture that has not been pulled in', () => {
    expect(generatedPicture('van-cargo', have)?.src).toBe('/aircraft/generated/van-cargo.webp')
    expect(generatedPicture('truck-box', have)).toBeNull()
    expect(generatedPicture(null, have)).toBeNull()
  })
})

describe('class and vehicle pictures', () => {
  it('covers the three classes with no JetGrade render', () => {
    expect(classPictureName('Single-engine piston')).toBe('single-piston')
    expect(classPictureName('Twin piston')).toBe('twin-piston')
    expect(classPictureName('Single-engine turboprop')).toBe('single-turboprop')
    expect(classPictureName('Light jet')).toBeNull()
  })

  it('has one picture per ground vehicle kind', () => {
    expect(vehiclePictureName('cargo_van')).toBe('van-cargo')
    expect(vehiclePictureName('sprinter')).toBe('van-high-roof')
    expect(vehiclePictureName('box_truck')).toBe('truck-box')
    expect(vehiclePictureName('flatbed')).toBe('truck-hotshot')
  })
})

describe('ground carrier pictures', () => {
  it('names a picture for every vehicle on the carrier sign-up form', () => {
    const names = GROUND_SIGNUP_VEHICLES.map((v) => signupVehiclePictureName(v.key))
    expect(names).toEqual(['van-cargo', 'van-high-roof', 'truck-box', 'truck-hotshot', 'truck-flatbed'])
    expect(signupVehiclePictureName('bicycle')).toBeNull()
  })

  it('names a picture for every line of work on the ground list', () => {
    expect(carrierTypePictureName('Sprinter / cargo van')).toBe('van-high-roof')
    expect(carrierTypePictureName('Courier')).toBe('van-cargo')
    expect(carrierTypePictureName('Expedite')).toBe('truck-box')
    expect(carrierTypePictureName('Hot shot (pickup and flatbed)')).toBe('truck-hotshot')
    expect(carrierTypePictureName('Air freight and AOG')).toBe('truck-box')
    expect(carrierTypePictureName('')).toBeNull()
    expect(carrierTypePictureName(null)).toBeNull()
  })
})

describe('freighterPictureFor', () => {
  it('shows the aircraft named first on the line', () => {
    expect(freighterPictureFor('737, 727 and 757 freighter')?.name).toBe('freighter-narrow-body')
    expect(freighterPictureFor('727, MD-88 and MD-83 freighter')?.name).toBe('freighter-trijet')
    expect(freighterPictureFor('MD-11, 747-400')?.name).toBe('freighter-wide-twin')
    expect(freighterPictureFor('747-400 and 777 freighter')?.name).toBe('freighter-wide-body')
  })

  it('knows the special shapes', () => {
    expect(freighterPictureFor('C-130 type (L-382 Hercules)')?.name).toBe('freighter-ramp-turboprop')
    expect(freighterPictureFor('747 nose loader, oversized')?.name).toBe('freighter-wide-body')
    expect(freighterPictureFor('AN-124, outsized')?.name).toBe('freighter-outsized')
    expect(freighterPictureFor('Shorts 360 and 330')?.name).toBe('freighter-boxy-turboprop')
    expect(freighterPictureFor('DC-6, C-46, MD-80 freighter (Alaska)')?.name).toBe('freighter-classic-prop')
    expect(freighterPictureFor('DC-9 freighter, Falcon 20')?.name).toBe('freighter-rear-engine')
    expect(freighterPictureFor('Learjet and Falcon 20 cargo')?.name).toBe('freighter-small-jet')
  })

  it('does not mistake an A300 for a Shorts 330', () => {
    expect(freighterPictureFor('747, 757, 767, A300')?.name).toBe('freighter-wide-body')
    expect(freighterPictureFor('A300 freighter')?.name).toBe('freighter-wide-twin')
  })

  it('gives nothing for a line it does not know', () => {
    expect(freighterPictureFor('Metro, MU-2')).toBeNull()
    expect(freighterPictureFor('')).toBeNull()
    expect(freighterPictureFor(null)).toBeNull()
  })

  it('finds a picture for every freighter on the Big lift list', () => {
    const without = BIG_LIFT_CARRIERS.filter((c) => !freighterPictureFor(c.aircraft)).map((c) => c.aircraft)
    // Two carriers came over from the old heavy cargo call list with smaller
    // aircraft. No freighter picture looks like them, so they show none.
    expect(without).toEqual(['Beech 99, Metroliner, Beech 1900, Saab 340, Brasilia', 'Bonanza, Baron 58 (small aircraft)'])
  })
})
