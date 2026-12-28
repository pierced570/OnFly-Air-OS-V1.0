import { beforeEach, describe, expect, it } from 'vitest'
import { buildFinderIndex, type DirectoryPack } from '@/domain/operatorDirectory'
import type { OurOperator } from '@/domain/ourOperators'
import {
  __resetOurOperatorsForTests,
  getOurOperatorLinks,
  getOurOperators,
  ourOperatorsLine,
  ourOperatorsVersion,
  ourRecordMissingLine,
  subscribeOurOperators,
  syncOurOperators,
  type OurOperatorsRemote,
} from './ourOperatorsStore'

// Made-up data throughout: no real operator.

const pack: DirectoryPack = {
  version: 2,
  operators: [
    ['TSTA', 'Test Air Charter LLC', '135', 'Not sorted', 0, 'Exampleville, OH', 'Checked', 40, -82, 'Ohio Valley', 'Test Office', 10, 1],
    ['TSTB', 'Example Freight Inc', '135', 'Cargo', 0, 'Sampleton, TX', 'Checked', 32, -97, 'Texas', 'Test Office', 4, 1],
  ],
  aircraft: [],
}
const index = buildFinderIndex(pack, {}, {})

const our = (id: string, name: string, over: Partial<OurOperator> = {}): OurOperator => ({
  id,
  name,
  baseIcao: '',
  certificate: '',
  onboardingStatus: '',
  oldApp: null,
  ...over,
})

type AuthState = ReturnType<OurOperatorsRemote['authState']>

/** A stand-in for the sign-in and the operators table. */
function fakeDatabase(opts: { state?: AuthState; rows?: OurOperator[] } = {}) {
  const authListeners = new Set<() => void>()
  const live = {
    state: opts.state ?? ('signed_in' as AuthState),
    reachable: true,
    rows: opts.rows ?? [our('op-1', 'Whatever', { certificate: 'TSTA' }), our('op-2', 'Zephyr Demo Air')],
  }
  let pulls = 0
  const remote: OurOperatorsRemote = {
    authState: () => live.state,
    onAuthChange(fn) {
      authListeners.add(fn)
      return () => authListeners.delete(fn)
    },
    async pull() {
      pulls++
      return live.reachable ? live.rows.map((r) => ({ ...r })) : null
    },
  }
  return { remote, live, pulls: () => pulls }
}

beforeEach(() => {
  __resetOurOperatorsForTests()
})

describe('our operator list in the finder', () => {
  it('stays out of the way with nobody signed in: the finder is the FAA list alone', async () => {
    for (const state of ['signed_out', 'off', 'checking'] as const) {
      const database = fakeDatabase({ state })
      __resetOurOperatorsForTests({ remote: database.remote })
      await syncOurOperators()
      expect(database.pulls()).toBe(0)
      expect(getOurOperators()).toEqual([])
      expect(ourOperatorsLine()).toBeNull()
      expect(getOurOperatorLinks(index).counts).toEqual({ matched: 0, maybe: 0, none: 0 })
    }
  })

  it('says in one plain line why a record cannot be shown', async () => {
    const database = fakeDatabase({ state: 'checking' })
    __resetOurOperatorsForTests({ remote: database.remote })
    await syncOurOperators()
    expect(ourRecordMissingLine()).toBe("Reading OnFly's operator list.")

    database.live.state = 'signed_out'
    await syncOurOperators()
    expect(ourRecordMissingLine()).toBe(
      "This record cannot be shown here. OnFly's operator list is read once you are signed in with a code.",
    )

    database.live.state = 'signed_in'
    await syncOurOperators()
    expect(ourRecordMissingLine()).toBe("That operator is not on OnFly's operator list any more.")

    database.live.reachable = false
    await syncOurOperators()
    expect(ourRecordMissingLine()).toBe(
      "OnFly's operator list could not be read just now, so this record cannot be shown.",
    )
  })

  it('reads the list for a signed-in dispatcher and ties it to the FAA list', async () => {
    const database = fakeDatabase()
    __resetOurOperatorsForTests({ remote: database.remote })
    let calls = 0
    const off = subscribeOurOperators(() => calls++)
    await syncOurOperators()

    expect(getOurOperators().map((o) => o.name)).toEqual(['Whatever', 'Zephyr Demo Air'])
    expect(calls).toBeGreaterThan(0)
    expect(ourOperatorsLine()).toBe("OnFly's own operator list is included: 2 operators.")
    const links = getOurOperatorLinks(index)
    expect(links.counts).toEqual({ matched: 1, maybe: 0, none: 1 })
    expect(links.matchedByKey.get('TSTA')?.[0]?.our.name).toBe('Whatever')
    off()
  })

  it('gives the same answer until the list or the directory changes', async () => {
    const database = fakeDatabase()
    __resetOurOperatorsForTests({ remote: database.remote })
    await syncOurOperators()
    const first = getOurOperatorLinks(index)
    const before = ourOperatorsVersion()

    // Reading the same rows again changes nothing on screen.
    await syncOurOperators()
    expect(ourOperatorsVersion()).toBe(before)
    expect(getOurOperatorLinks(index)).toBe(first)

    database.live.rows = [...database.live.rows, our('op-3', 'Example Freight')]
    await syncOurOperators()
    expect(ourOperatorsVersion()).toBeGreaterThan(before)
    expect(getOurOperatorLinks(index).counts).toEqual({ matched: 2, maybe: 0, none: 1 })

    // A name someone tied to an operator (an alias saved on the finder card) is picked up.
    const edited = buildFinderIndex(pack, {}, { TSTB: { aliases: ['Zephyr Demo Air'] } })
    expect(getOurOperatorLinks(edited).counts).toEqual({ matched: 3, maybe: 0, none: 0 })
  })

  it('keeps what it read when the table cannot be reached, and says so', async () => {
    const database = fakeDatabase()
    __resetOurOperatorsForTests({ remote: database.remote })
    await syncOurOperators()
    database.live.reachable = false
    await syncOurOperators()
    expect(getOurOperators()).toHaveLength(2)
    expect(ourOperatorsLine()).toBe(
      "OnFly's own operator list could not be read again just now. Showing what was read earlier.",
    )
  })

  it('says so when the table could never be read, and shows the FAA list alone', async () => {
    const database = fakeDatabase()
    database.live.reachable = false
    __resetOurOperatorsForTests({ remote: database.remote })
    await syncOurOperators()
    expect(getOurOperators()).toEqual([])
    expect(ourOperatorsLine()).toBe("OnFly's own operator list could not be read just now. This is the FAA list alone.")
    expect(getOurOperatorLinks(index).all).toEqual([])
  })

  it('takes the list off the screen when the dispatcher signs out', async () => {
    const database = fakeDatabase()
    __resetOurOperatorsForTests({ remote: database.remote })
    await syncOurOperators()
    expect(getOurOperators()).toHaveLength(2)

    database.live.state = 'signed_out'
    await syncOurOperators()
    expect(getOurOperators()).toEqual([])
    expect(ourOperatorsLine()).toBeNull()
    expect(getOurOperatorLinks(index).all).toEqual([])
  })
})
