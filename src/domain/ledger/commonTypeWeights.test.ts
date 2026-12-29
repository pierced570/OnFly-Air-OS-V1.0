import { describe, expect, it } from 'vitest'
import { commonTypeWeightLbs } from './commonTypeWeights'

describe('types whose every version is on one side of 6,000 lb', () => {
  it('knows the ones the tables miss', () => {
    for (const t of ['King Air 350', 'B350', 'BE30', 'MU2', 'MU-2', 'Mitsubishi MU2', 'Cheyenne', 'Chyenne', 'Cheyanne', 'PAY2', 'PA-31T', 'TBM 950', 'C525', 'Citation II', 'BeechJet 400', 'Cessna 414', 'C421', 'FA20', 'DC-9']) {
      expect(commonTypeWeightLbs(t), t).toBeGreaterThan(6_000)
    }
    for (const t of ['Bonanza', 'Bonaza', 'BE35', 'BE36', 'Seneca', 'Senneca', 'Cessna 340']) {
      expect(commonTypeWeightLbs(t), t).toBeLessThanOrEqual(6_000)
    }
  })

  it('leaves alone what it cannot be sure of', () => {
    for (const t of ['', null, 'DA-20', 'C319', 'N3839G', 'Aerostar', 'Navajo', 'Cessna 310', 'King Air']) {
      expect(commonTypeWeightLbs(t), String(t)).toBeNull()
    }
  })
})
