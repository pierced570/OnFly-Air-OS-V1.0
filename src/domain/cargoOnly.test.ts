import { describe, expect, it } from 'vitest'
import packJson from '@/fixtures/operator_directory.json'
import seedJson from '@/fixtures/operator_owner_seed.json'
import { BIG_LIFT_CARRIERS } from './bigLift'
import {
  cargoCompanies,
  cargoSizeOfAircraft,
  cargoSizesOf,
  filterCargoCompanies,
  parseCargoSize,
} from './cargoOnly'
import { buildFinderIndex, type DirectoryPack, type OwnerSeed } from './operatorDirectory'

const index = buildFinderIndex(packJson as unknown as DirectoryPack, seedJson as OwnerSeed, {})
const companies = cargoCompanies(index.operators, BIG_LIFT_CARRIERS)
const carrier = (start: string) => BIG_LIFT_CARRIERS.find((c) => c.operator.startsWith(start))!

describe('aircraft sizes', () => {
  it("follows the owner's three sizes", () => {
    for (const t of ['737', '727', 'DC-9 freighter', '747-400 freighter', 'McDonnell Douglas DC-9-15F']) {
      expect(cargoSizeOfAircraft(t), t).toBe('big')
    }
    for (const t of ['Falcon 20', 'Learjet 35/36', 'Metro / Merlin', 'Shorts 330/360', 'Beech 1900']) {
      expect(cargoSizeOfAircraft(t), t).toBe('medium')
    }
    for (const t of ['King Air 200', 'Beech 99', 'Caravan', 'Baron 58 (small aircraft)', 'Bonanza', 'Cessna 310']) {
      expect(cargoSizeOfAircraft(t), t).toBe('small')
    }
  })

  it('tells look-alike type names apart', () => {
    expect(cargoSizeOfAircraft('Bombardier Inc CL-600-2B19')).toBe('big')
    expect(cargoSizeOfAircraft('CL-600-2B16')).toBe('medium')
    expect(cargoSizeOfAircraft('Saab 340')).toBe('medium')
    expect(cargoSizeOfAircraft('mystery')).toBeNull()
  })

  it('reads every size in one line, biggest first', () => {
    expect(cargoSizesOf('Falcon 20, DC-9 freighter')).toEqual(['big', 'medium'])
  })
})

describe('the cargo-only list', () => {
  it('puts a size on every carrier on the sheet', () => {
    expect(BIG_LIFT_CARRIERS.filter((c) => !cargoSizesOf(c.aircraft).length).map((c) => c.operator)).toEqual([])
    expect(cargoSizesOf(carrier('GTA').aircraft)).toEqual(['small'])
    expect(cargoSizesOf(carrier('Royal').aircraft)).toEqual(['medium', 'small'])
    expect(cargoSizesOf(carrier('IFL').aircraft)).toEqual(['big', 'medium'])
    expect(cargoSizesOf(carrier('Kalitta Air').aircraft)).toEqual(['big'])
  })

  it('adds the cargo companies from the FAA directory once each', () => {
    const names = companies.map((c) => c.name).join(' | ')
    for (const n of ['AirNet', 'Castle', 'Mountain Air Cargo']) expect(names).toContain(n)
    for (const n of ['Royal Air Freight', 'IFL', 'Ameriflight', 'Kalitta', 'Ameristar', 'USA Jet', 'Everts', 'McNeely']) {
      expect(names, `${n} is on the sheet already`).not.toContain(n)
    }
    expect(companies.filter((c) => !c.sizes.length).map((c) => c.name)).toEqual([])
  })

  it('picks up a company a person marks as cargo only, and drops a declined one', () => {
    const op = index.operators.find((o) => o.active && o.workType === 'Not sorted' && o.aircraft.length)!
    expect(cargoCompanies([op], [])).toEqual([])
    expect(cargoCompanies([{ ...op, status: 'Cargo only' }], [])).toHaveLength(1)
    expect(cargoCompanies([{ ...op, workType: 'Cargo', status: 'Declined' }], [])).toEqual([])
  })

  it('searches by name, aircraft or town', () => {
    expect(filterCargoCompanies('airnet lear', companies)).toHaveLength(1)
    expect(filterCargoCompanies('columbus', companies).map((c) => c.name).join()).toContain('AirNet')
    expect(filterCargoCompanies('zzz', companies)).toEqual([])
  })

  it('reads the size from the link', () => {
    expect(parseCargoSize('medium')).toBe('medium')
    expect(parseCargoSize('huge')).toBeNull()
  })
})
