import { describe, expect, it } from 'vitest'
import bundledPack from '@/fixtures/operator_directory.json'
import bundledSeed from '@/fixtures/operator_owner_seed.json'
import type { Place, PlaceLookup } from '@/domain/finderPlaces'
import { rankCallList, type FinderTrip } from '@/domain/operatorFinder'
import {
  buildFinderIndex,
  normalizeOperatorAlias,
  operatorNameCandidates,
  type DirectoryPack,
  type OwnerSeed,
} from '@/domain/operatorDirectory'
import {
  aliasesWithOurName,
  matchOurOperators,
  normalizeOurOperator,
  onboardingLine,
  ourOperatorsNear,
  searchOurOperators,
  type OurOperator,
} from './ourOperators'

// Made-up data throughout: no real operator, person or phone. The last block
// reads the bundled FAA directory, and builds its made-up list from that.

const pack: DirectoryPack = {
  version: 2,
  operators: [
    ['TSTA', 'Test Air Charter LLC', '135', 'Not sorted', 0, 'Exampleville, OH', 'Checked', 40, -82, 'Ohio Valley', 'Test Office', 10, 1],
    ['TSTB', 'Example Freight Inc', '135', 'Cargo', 0, 'Sampleton, TX', 'Checked', 32, -97, 'Texas', 'Test Office', 4, 1],
    ['TSTC', 'Sample Jet LLC', '135', 'Not sorted', 0, 'Northfield, MN', 'Checked', 44, -93, 'Midwest', 'Test Office', 2, 1],
    ['TSTD', 'Sample Jet Inc', '135', 'Not sorted', 0, 'Southfield, GA', 'Checked', 33, -84, 'South', 'Test Office', 2, 1],
    ['x:made-up-air', 'Made Up Air', '', 'Not sorted', 0, 'Westfield, CA', 'Checked', 37, -120, 'West', '', 0, 1],
    ['TSTE', 'Premier Demo Aviation', '135', 'Not sorted', 0, 'Eastfield, NY', 'Checked', 42, -75, 'East', 'Test Office', 1, 1],
    ['TSTF', 'Premier Trial Aviation', '135', 'Not sorted', 0, 'Eastfield, NY', 'Checked', 42, -75, 'East', 'Test Office', 1, 1],
    ['TSTG', 'Premier Pilot Aviation', '135', 'Not sorted', 0, 'Eastfield, NY', 'Checked', 42, -75, 'East', 'Test Office', 1, 1],
    ['TSTH', 'Premier Mock Aviation', '135', 'Not sorted', 0, 'Eastfield, NY', 'Checked', 42, -75, 'East', 'Test Office', 1, 1],
    ['TSTI', 'Premier Dummy Aviation', '135', 'Not sorted', 0, 'Eastfield, NY', 'Checked', 42, -75, 'East', 'Test Office', 1, 1],
  ],
  aircraft: [],
}

const seed: OwnerSeed = {
  TSTA: { status: 'Used before', weCallThem: 'Test Air', aliases: ['Testy Charter'] },
}

const index = buildFinderIndex(pack, seed, {})

let n = 0
function ours(name: string, over: Partial<OurOperator> = {}): OurOperator {
  return { id: `op-${++n}`, name, baseIcao: '', certificate: '', onboardingStatus: '', oldApp: null, ...over }
}

const PLACES: Record<string, Place> = {
  KAAA: { code: 'AAA', icao: 'KAAA', name: 'Testville', state: 'OH', label: 'Testville, OH (AAA)', lat: 40.5, lon: -82 },
  KBBB: { code: 'BBB', icao: 'KBBB', name: 'Sampleton', state: 'TX', label: 'Sampleton, TX (BBB)', lat: 32, lon: -97 },
  KCCC: { code: 'CCC', icao: 'KCCC', name: 'Nowhere', state: '', label: 'Nowhere (CCC)', lat: null, lon: null },
}
const places: PlaceLookup = (code) => PLACES[(code ?? '').toUpperCase()] ?? null

const only = (list: OurOperator[]) => matchOurOperators(index, list).all[0]!

describe('our operator list: reading a database row', () => {
  it('reads the columns the finder needs', () => {
    const our = normalizeOurOperator({
      id: 'op-1',
      name: ' Test Air Charter ',
      base_icao: 'kaaa',
      certificate_no: 'TSTA123K',
      onboarding_status: 'packet_submitted',
      capabilities: { pax: true, lovable: { source: 'lovable', approval_tier: 'Gold', onboarding_status: 'Complete' } },
      notes: 'Not read by the finder.',
    })
    expect(our).toEqual({
      id: 'op-1',
      name: 'Test Air Charter',
      baseIcao: 'KAAA',
      certificate: 'TSTA123K',
      onboardingStatus: 'packet_submitted',
      oldApp: { onboarding: 'Complete', approval: 'Gold' },
    })
  })

  it('turns away a row with no id or no name', () => {
    expect(normalizeOurOperator(null)).toBeNull()
    expect(normalizeOurOperator({ id: 'op-1' })).toBeNull()
    expect(normalizeOurOperator({ name: 'Test Air' })).toBeNull()
  })
})

describe('our operator list: the onboarding state in plain words', () => {
  it('says what the app recorded', () => {
    expect(onboardingLine(ours('A', { onboardingStatus: 'packet_submitted' }))).toBe(
      'Onboarding: they sent in their packet. It has not been checked yet.',
    )
    expect(onboardingLine(ours('A', { onboardingStatus: 'docs_requested' }))).toBe('Onboarding: docs requested.')
  })

  it('says what the old app said, and that this app has nothing yet', () => {
    expect(onboardingLine(ours('A', { oldApp: { onboarding: 'Complete', approval: 'Gold' } }))).toBe(
      'Onboarding: nothing recorded in this app yet. The old app said onboarding "Complete" and approval "Gold".',
    )
    expect(onboardingLine(ours('A', { oldApp: { onboarding: '', approval: '' } }))).toBe(
      'Onboarding: nothing recorded in this app yet. Brought over from the old app.',
    )
  })

  it('says so when there is nothing', () => {
    expect(onboardingLine(ours('A'))).toBe('Onboarding: nothing recorded yet.')
  })
})

describe('our operator list: tying a record to the FAA list', () => {
  it('matches on the certificate number first, whatever the record is called', () => {
    expect(only([ours('Totally Different Name', { certificate: 'tsta' })])).toMatchObject({
      kind: 'matched',
      operatorKey: 'TSTA',
      by: 'certificate',
    })
    // The whole certificate number starts with the four-character designator.
    expect(only([ours('Other Name', { certificate: 'TSTB-123K' })])).toMatchObject({
      kind: 'matched',
      operatorKey: 'TSTB',
      by: 'certificate',
    })
  })

  it('matches on the name when it is the same name, company endings aside', () => {
    expect(only([ours('EXAMPLE FREIGHT, INC.')])).toMatchObject({ kind: 'matched', operatorKey: 'TSTB', by: 'name' })
    expect(only([ours('Made Up Air LLC')])).toMatchObject({ kind: 'matched', operatorKey: 'x:made-up-air', by: 'name' })
  })

  it('matches on a name OnFly already uses for them', () => {
    expect(only([ours('Test Air')])).toMatchObject({ kind: 'matched', operatorKey: 'TSTA', by: 'alias' })
    expect(only([ours('Testy Charter Inc')])).toMatchObject({ kind: 'matched', operatorKey: 'TSTA', by: 'alias' })
  })

  it('only offers a close name: may be the same, for a person to confirm', () => {
    expect(only([ours('Example Freight of Texas')])).toEqual({
      kind: 'maybe',
      our: expect.objectContaining({ name: 'Example Freight of Texas' }),
      candidates: ['TSTB'],
      why: 'close name',
    })
    expect(only([ours('Example')])).toMatchObject({ kind: 'maybe', candidates: ['TSTB'], why: 'close name' })
  })

  it('does not pick one when two operators on the FAA list share the name', () => {
    expect(only([ours('Sample Jet')])).toMatchObject({ kind: 'maybe', candidates: ['TSTC', 'TSTD'], why: 'shared name' })
  })

  it('does not match a same-named operator when our record holds another certificate number', () => {
    expect(only([ours('Example Freight Inc', { certificate: 'ZZ9Z' })])).toMatchObject({
      kind: 'maybe',
      candidates: ['TSTB'],
      why: 'other certificate',
    })
    expect(only([ours('Example Freight Inc', { certificate: 'ZZ9Z-456Q' })])).toMatchObject({
      kind: 'maybe',
      why: 'other certificate',
    })
    // An operator with no FAA certificate has no number to disagree with.
    expect(only([ours('Made Up Air', { certificate: 'ZZ9Z' })])).toMatchObject({ kind: 'matched', by: 'name' })
  })

  it('does not take hand-typed words in the certificate field for a number that disagrees', () => {
    for (const certificate of ['135', 'on file', 'Part 135', 'n/a']) {
      expect(only([ours('Example Freight Inc', { certificate })]), certificate).toMatchObject({
        kind: 'matched',
        operatorKey: 'TSTB',
        by: 'name',
      })
    }
  })

  it('does not land on an operator because a later word of the name is that operator\'s name', () => {
    // "Example Freight" is one of theirs, but this name starts with another word.
    expect(only([ours('Zephyr Example Freight Lines')])).toMatchObject({ kind: 'none' })
  })

  it('matches nobody on a word half the list uses, or on no distinctive word at all', () => {
    expect(only([ours('Premier')])).toMatchObject({ kind: 'none' })
    expect(only([ours('Air Charter Services')])).toMatchObject({ kind: 'none' })
    expect(only([ours('Nobody Has This Name')])).toMatchObject({ kind: 'none' })
  })

  it('sorts every record into matched, may be the same, or not on the list', () => {
    const links = matchOurOperators(index, [
      ours('Whatever', { certificate: 'TSTA' }),
      ours('Example Freight'),
      ours('Sample Jet'),
      ours('Example Freight of Texas'),
      ours('Nobody Has This Name'),
    ])
    expect(links.counts).toEqual({ matched: 2, maybe: 2, none: 1 })
    expect(links.all).toHaveLength(5)
    expect([...links.matchedByKey.keys()]).toEqual(['TSTA', 'TSTB'])
    expect([...links.maybeByKey.keys()]).toEqual(['TSTC', 'TSTD', 'TSTB'])
    // The ones with no sure match come up on their own.
    expect(links.apart.map((m) => m.our.name)).toEqual(['Sample Jet', 'Example Freight of Texas', 'Nobody Has This Name'])
  })

  it('leaves the finder alone: no status and no card changes because of a match', () => {
    const before = JSON.stringify(index.operators)
    matchOurOperators(index, [ours('Whatever', { certificate: 'TSTA' }), ours('Example Freight of Texas')])
    expect(JSON.stringify(index.operators)).toBe(before)
    expect(index.byKey.get('TSTB')!.status).toBe('New')
  })
})

describe('our operator list: a person says "yes, same operator"', () => {
  it('ties the name to that operator from then on, and changes nothing else', () => {
    const our = ours('Sample Jet')
    const op = index.byKey.get('TSTD')!
    const aliases = aliasesWithOurName(op, our)
    expect(aliases).toEqual(['Sample Jet'])

    // The aliases are the only thing saved.
    const after = buildFinderIndex(pack, seed, { TSTD: { aliases } })
    expect(matchOurOperators(after, [our]).all[0]).toMatchObject({ kind: 'matched', operatorKey: 'TSTD', by: 'alias' })
    expect(after.byKey.get('TSTD')!.status).toBe(op.status)
    expect(after.byKey.get('TSTC')!.aliases).toEqual([])
  })

  it('works for a record that holds another certificate number too', () => {
    const our = ours('Example Freight Inc', { certificate: 'ZZ9Z' })
    const after = buildFinderIndex(pack, seed, { TSTB: { aliases: aliasesWithOurName(index.byKey.get('TSTB')!, our) } })
    expect(matchOurOperators(after, [our]).all[0]).toMatchObject({ kind: 'matched', operatorKey: 'TSTB', by: 'alias' })
  })

  it('does not add the same name twice', () => {
    expect(aliasesWithOurName({ aliases: ['Testy Charter'] }, { name: 'TESTY CHARTER LLC' })).toEqual(['Testy Charter'])
  })
})

describe('our operator list: Look up', () => {
  const links = matchOurOperators(index, [
    ours('Zephyr Demo Air', { baseIcao: 'KAAA', certificate: 'QQ1Q' }),
    ours('Zephyr Demo Freight', { baseIcao: 'KBBB' }),
    ours('Whatever', { certificate: 'TSTA' }),
  ])
  const found = (q: string) => searchOurOperators(links, q).map((h) => h.match.our.name)

  it('finds one by name', () => {
    expect(found('zephyr')).toEqual(['Zephyr Demo Air', 'Zephyr Demo Freight'])
    expect(found('Zephyr Demo Freight')).toEqual(['Zephyr Demo Freight'])
    expect(found('demo fr')).toEqual(['Zephyr Demo Freight'])
  })

  it('finds one by base airport code or certificate number', () => {
    expect(found('KAAA')).toEqual(['Zephyr Demo Air'])
    expect(found('bbb')).toEqual(['Zephyr Demo Freight'])
    expect(found('qq1q')).toEqual(['Zephyr Demo Air'])
  })

  it('finds a matched one too, so its FAA-list card can be shown', () => {
    const [hit] = searchOurOperators(links, 'whatever')
    expect(hit?.match).toMatchObject({ kind: 'matched', operatorKey: 'TSTA' })
  })

  it('finds nothing for one letter or a stranger', () => {
    expect(found('z')).toEqual([])
    expect(found('nobody')).toEqual([])
  })
})

describe('our operator list: near a pickup', () => {
  const links = matchOurOperators(index, [
    ours('Far Demo Air', { baseIcao: 'KBBB' }),
    ours('Near Demo Air', { baseIcao: 'KAAA' }),
    ours('No Base Demo Air'),
    ours('Unplaced Demo Air', { baseIcao: 'KCCC' }),
    ours('Whatever', { certificate: 'TSTA', baseIcao: 'KAAA' }),
  ])
  const pickup = { lat: 40, lon: -82 }

  it('lists the ones with no FAA-list match by distance from their base', () => {
    const near = ourOperatorsNear(links, pickup, 2000, places)
    expect(near.map((x) => [x.match.our.name, x.base.label, Math.round(x.nm)])).toEqual([
      ['Near Demo Air', 'Testville, OH (AAA)', 30],
      ['Far Demo Air', 'Sampleton, TX (BBB)', 871],
    ])
  })

  it('leaves out the ones too far away, with no base, or already on the list through their FAA card', () => {
    expect(ourOperatorsNear(links, pickup, 100, places).map((x) => x.match.our.name)).toEqual(['Near Demo Air'])
    expect(ourOperatorsNear(links, null, 100, places)).toEqual([])
  })
})

describe('our operator list against the bundled FAA directory', () => {
  // A made-up database list, built from the directory itself in six ways, so
  // it stays valid whenever the directory is refreshed.
  const real = buildFinderIndex(bundledPack as unknown as DirectoryPack, bundledSeed as OwnerSeed, {})
  const picked = real.operators.filter((op) => op.certificate).filter((_, i) => i % 23 === 0)
  const distinctive = (name: string) => {
    const { exact, loose } = operatorNameCandidates(real, name)
    return { exact, loose }
  }
  const list: { our: OurOperator; way: string; key: string }[] = picked.map((op, i) => {
    const way = ['designator', 'whole number', 'same name', 'part of the name', 'stranger', 'other number'][i % 6]!
    const id = `made-up-${i}`
    const blank = { id, baseIcao: '', onboardingStatus: '', oldApp: null }
    const our: OurOperator =
      way === 'designator'
        ? { ...blank, name: `Made Up Operator ${i}`, certificate: op.certificate.toLowerCase() }
        : way === 'whole number'
          ? { ...blank, name: `Made Up Operator ${i}`, certificate: `${op.certificate}123K` }
          : way === 'same name'
            ? { ...blank, name: `${op.name.toUpperCase()} LLC`, certificate: '' }
            : way === 'part of the name'
              ? { ...blank, name: `${op.name} of Testville`, certificate: '' }
              : way === 'stranger'
                ? { ...blank, name: `Zzyzx Qwfp Made Up ${i}`, certificate: '' }
                : { ...blank, name: op.name, certificate: 'ZZ9Z' }
    return { our, way, key: op.key }
  })
  const links = matchOurOperators(real, list.map((x) => x.our))
  const answer = (id: string) => links.byId.get(id)!

  it('ties every record with a certificate number to that certificate', { timeout: 30_000 }, () => {
    for (const { our, way, key } of list) {
      if (way !== 'designator' && way !== 'whole number') continue
      expect(answer(our.id), our.certificate).toMatchObject({ kind: 'matched', operatorKey: key, by: 'certificate' })
    }
  })

  it('never ties a record by name unless the name is exactly one of theirs', () => {
    for (const { our } of list) {
      const m = answer(our.id)
      if (m.kind !== 'matched' || m.by === 'certificate') continue
      const op = real.byKey.get(m.operatorKey)!
      const theirs = [op.name, op.weCallThem, ...op.aliases].map((x) => normalizeOperatorAlias(x))
      expect(theirs, our.name).toContain(normalizeOperatorAlias(our.name))
    }
  })

  it('offers, and never joins, a name that is only close or that carries another certificate number', () => {
    for (const { our, way, key } of list) {
      const m = answer(our.id)
      if (way === 'part of the name') {
        expect(m.kind, our.name).not.toBe('matched')
        // Offered when a handful of operators or fewer fit the words; nobody otherwise.
        if (m.kind === 'maybe') expect(distinctive(our.name).loose).toEqual(expect.arrayContaining(m.candidates))
      }
      if (way === 'other number') {
        expect(m.kind, our.name).toBe('maybe')
        if (m.kind === 'maybe') expect(m.candidates).toContain(key)
      }
      if (way === 'stranger') expect(m.kind, our.name).toBe('none')
      if (way === 'same name') {
        // Matched, unless two operators on the directory share the name.
        if (m.kind === 'matched') expect(m.operatorKey).toBe(key)
        else expect(m).toMatchObject({ kind: 'maybe', why: 'shared name' })
      }
    }
  })

  it('leaves the ranked call list exactly as it was', { timeout: 30_000 }, () => {
    const trip: FinderTrip = { pickup: { code: 'KAAA', lat: 40.9, lon: -81.4 }, dropoff: null, people: 2, weightLb: 150, longestIn: 40 }
    const ranked = () => {
      const r = rankCallList(real, trip, { maxNm: 400, showHidden: false })
      return JSON.stringify([r.ranked.map((x) => x.operator.key), r.left])
    }
    const before = ranked()
    const again = matchOurOperators(real, list.map((x) => x.our))
    ourOperatorsNear(again, trip.pickup, 400, () => null)
    expect(JSON.parse(before)[0].length).toBeGreaterThan(10)
    expect(ranked()).toBe(before)
  })

  it('sorts all of them, and finds some of each kind', () => {
    const { matched, maybe, none } = links.counts
    expect(matched + maybe + none).toBe(list.length)
    expect(matched).toBeGreaterThan(0)
    expect(maybe).toBeGreaterThan(0)
    expect(none).toBeGreaterThan(0)
  })
})
