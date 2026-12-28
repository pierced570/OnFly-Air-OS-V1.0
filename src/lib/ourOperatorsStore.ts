/**
 * OnFly's own operator list, for "Who to call".
 *
 * Read when a dispatcher is signed in with a code and the operators table can
 * be reached: on load, when they sign in, when the tab comes back, when the
 * network returns and every few minutes. Kept in memory only. With nobody
 * signed in, or offline, there is nothing here and the finder works exactly
 * as it did: the FAA directory alone.
 *
 * Read only. Nothing here changes an operator record or a finder status, and
 * nothing here reaches the client portal or an operator.
 */

import type { FinderIndex } from '@/domain/operatorDirectory'
import { EMPTY_OUR_LINKS, matchOurOperators, type OurOperator, type OurOperatorLinks } from '@/domain/ourOperators'

const POLL_MS = 5 * 60_000
/** Coming back to the tab does not read again within this long of the last read. */
const FRESH_MS = 60_000

/** The outside world, so tests can stand in for the sign-in and the database. */
export type OurOperatorsRemote = {
  authState(): 'checking' | 'off' | 'signed_out' | 'signed_in'
  onAuthChange(fn: () => void): () => void
  /** Every operator on our list; null when out of reach. */
  pull(): Promise<OurOperator[] | null>
}

type Mode = 'checking' | 'off' | 'signed_out' | 'loaded' | 'unreachable'

const listeners = new Set<() => void>()
let ours: OurOperator[] = []
let mode: Mode = 'checking'
let version = 0
let lastRead = 0

let remote: OurOperatorsRemote | null = null
let remoteLoading: Promise<OurOperatorsRemote> | null = null
let started = false
let running: Promise<void> | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null

function notify(): void {
  version++
  for (const l of listeners) l()
}

/** For screens. Starts reading our list the first time it is used. */
export function subscribeOurOperators(fn: () => void): () => void {
  listeners.add(fn)
  startOurOperators()
  return () => {
    listeners.delete(fn)
  }
}

/** Changes whenever our list, or the line about it, changes. */
export function ourOperatorsVersion(): number {
  return version
}

export function getOurOperators(): readonly OurOperator[] {
  return ours
}

/** One plain line for the screen; null when there is nothing to say. */
export function ourOperatorsLine(): string | null {
  if (mode === 'unreachable') {
    return ours.length
      ? "OnFly's own operator list could not be read again just now. Showing what was read earlier."
      : "OnFly's own operator list could not be read just now. This is the FAA list alone."
  }
  if (mode !== 'loaded' || !ours.length) return null
  return `OnFly's own operator list is included: ${ours.length} ${ours.length === 1 ? 'operator' : 'operators'}.`
}

/** What to say in place of one operator's record when it is not in the list held here. */
export function ourRecordMissingLine(): string {
  if (mode === 'checking') return "Reading OnFly's operator list."
  if (mode === 'loaded') return "That operator is not on OnFly's operator list any more."
  if (mode === 'unreachable') return "OnFly's operator list could not be read just now, so this record cannot be shown."
  return "This record cannot be shown here. OnFly's operator list is read once you are signed in with a code."
}

const linksCache = new WeakMap<FinderIndex, { version: number; links: OurOperatorLinks }>()

/** Our operators tied to the FAA list as it stands. The same answer until either changes. */
export function getOurOperatorLinks(index: FinderIndex): OurOperatorLinks {
  if (!ours.length) return EMPTY_OUR_LINKS
  const hit = linksCache.get(index)
  if (hit && hit.version === version) return hit.links
  const links = matchOurOperators(index, ours)
  linksCache.set(index, { version, links })
  return links
}

async function loadRemote(): Promise<OurOperatorsRemote> {
  if (remote) return remote
  if (!remoteLoading) {
    remoteLoading = Promise.all([import('@/lib/staffAuth'), import('@/lib/db/ourOperatorsDb')]).then(([auth, db]) => {
      const live: OurOperatorsRemote = {
        authState() {
          const snap = auth.getStaffAuth()
          if (snap.state === 'off') return 'off'
          if (!snap.ready) return 'checking'
          return snap.state
        },
        onAuthChange: (fn) => auth.subscribeStaffAuth(fn),
        pull: db.fetchOurOperators,
      }
      remote ??= live
      return remote
    })
  }
  return remoteLoading
}

/** Begin reading our list. Safe to call many times. */
export function startOurOperators(): void {
  if (started) return
  // Only in a browser (or a test that hands in its own stand-in).
  if (!remote && typeof window === 'undefined') return
  started = true
  void loadRemote().then((r) => {
    r.onAuthChange(() => void syncOurOperators())
    void syncOurOperators()
  })
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - lastRead > FRESH_MS) void syncOurOperators()
    })
    pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && listeners.size > 0) void syncOurOperators()
    }, POLL_MS)
  }
  if (typeof window !== 'undefined') window.addEventListener('online', () => void syncOurOperators())
}

/** Read our list again. */
export function syncOurOperators(): Promise<void> {
  running ??= syncOnce().finally(() => {
    running = null
  })
  return running
}

async function syncOnce(): Promise<void> {
  const r = await loadRemote()
  const auth = r.authState()
  if (auth !== 'signed_in') {
    // Signed out: our list goes off the screen with the session.
    const had = ours.length > 0
    ours = []
    if (had || mode !== auth) {
      mode = auth
      notify()
    }
    return
  }
  const rows = await r.pull()
  lastRead = Date.now()
  if (!rows) {
    if (mode !== 'unreachable') {
      mode = 'unreachable'
      notify()
    }
    return
  }
  const same = mode === 'loaded' && JSON.stringify(rows) === JSON.stringify(ours)
  if (same) return
  ours = rows
  mode = 'loaded'
  notify()
}

/** Start again, optionally with a stand-in for the outside world. */
export function __resetOurOperatorsForTests(opts?: { remote?: OurOperatorsRemote }): void {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
  started = false
  running = null
  remote = opts?.remote ?? null
  remoteLoading = null
  ours = []
  mode = 'checking'
  lastRead = 0
  notify()
}
