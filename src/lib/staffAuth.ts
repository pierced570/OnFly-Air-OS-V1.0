/**
 * Real staff session.
 *
 * `staffStore` only knows who was *chosen* on this device. This wraps the
 * shared Supabase client's sign-in state so a staff member can prove who they
 * are with a texted code, and the database can tell (see is_staff() and
 * staff_can() in supabase/migrations/0045_staff_auth.sql).
 *
 * While a real session exists the app's staff identity — what `getSession()`
 * in staffStore returns — follows it, so the rest of the app needs no
 * changes. With no real session everything works as before on the local
 * choice; screens that need proof wrap themselves in <RequireStaffSignIn>.
 *
 * States:
 *   'off'         Supabase is not configured (dev / mock). Nothing to prove.
 *   'signed_out'  Supabase is configured, no real staff session.
 *   'signed_in'   A real session for an active roster member.
 */

import { useSyncExternalStore } from 'react'
import type { StaffMember } from '@/domain/staffAccess'
import {
  maskEmail,
  requestCodeFailureFrom,
  staffIdFromAuthUser,
  verifyCodeFailureFrom,
  type RequestCodeFailure,
  type StaffLoginChannel,
  type StaffLoginWho,
  type VerifyCodeFailure,
} from '@/domain/staffAuth'
import {
  adoptStaffSession,
  getSession,
  logoutStaff,
  refreshStaffFromDb,
  subscribeStaff,
} from '@/lib/staffStore'
import { isSupabaseConfigured, supabase } from '@/lib/supabase'

export type StaffAuthState = 'off' | 'signed_out' | 'signed_in'

export type StaffAuthSnapshot = {
  state: StaffAuthState
  /**
   * 'signed_in': the proven staff member. 'off': whoever is chosen on this
   * device. 'signed_out': null — nobody has proved anything yet.
   */
  staff: StaffMember | null
  /** False until the first look at the saved session has finished. */
  ready: boolean
}

export type RequestCodeResult = { ok: true } | { ok: false; reason: RequestCodeFailure }

export type VerifyCodeResult =
  | { ok: true; staff: StaffMember }
  | { ok: false; reason: VerifyCodeFailure; attemptsLeft?: number }

type AuthSessionLike = {
  user?: { app_metadata?: Record<string, unknown> | null } | null
}

/** The slice of the Supabase client this needs — small enough to stub. */
export type StaffAuthClient = {
  auth: {
    getSession(): Promise<{ data: { session: AuthSessionLike | null } }>
    onAuthStateChange(
      callback: (event: string, session: AuthSessionLike | null) => void,
    ): { data: { subscription: { unsubscribe(): void } } }
    verifyOtp(params: { token_hash: string; type: 'magiclink' }): Promise<{
      data: { session: AuthSessionLike | null }
      error: { message?: string } | null
    }>
    signOut(options?: { scope: 'local' }): Promise<unknown>
  }
  functions: {
    invoke(
      name: string,
      options: { body: Record<string, unknown> },
    ): Promise<{ data: unknown; error: unknown }>
  }
}

/** The slice of staffStore this drives. */
export type StaffAuthStore = {
  getSession(): StaffMember | null
  subscribe(fn: () => void): () => void
  /** Make this roster id the identity on this device; null if not active. */
  adopt(staffId: string): StaffMember | null
  logout(): void
  /** Pull a fresh roster — the person signing in may be new to this device. */
  refreshRoster(): Promise<unknown>
}

function cleanWho(who: StaffLoginWho): Record<string, string> {
  const out: Record<string, string> = {}
  if (who.staff_id?.trim()) out.staff_id = who.staff_id.trim()
  else if (who.phone?.trim()) out.phone = who.phone.trim()
  else if (who.email?.trim()) out.email = who.email.trim()
  return out
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null
}

export function createStaffAuth(deps: {
  client: StaffAuthClient | null
  store: StaffAuthStore
  /** Runs work outside the Supabase auth callback (it must not be awaited there). */
  defer?: (fn: () => void) => void
  /** While the session still stands: the last thing done with it. */
  beforeSignOut?: () => Promise<unknown>
}) {
  const { client, store } = deps
  const defer = deps.defer ?? ((fn: () => void) => void setTimeout(fn, 0))
  const listeners = new Set<() => void>()

  /** Roster id of the real session, when there is one. */
  let realId: string | null = null
  let ready = !client
  /** Above zero while a code is being exchanged for a session. */
  let signingIn = 0
  let adopting = false
  let started = false
  let chain: Promise<unknown> = Promise.resolve()
  let snapshot: StaffAuthSnapshot = client
    ? { state: 'signed_out', staff: null, ready: false }
    : { state: 'off', staff: store.getSession(), ready: true }

  function publish(next: StaffAuthSnapshot) {
    if (
      next.state === snapshot.state &&
      next.staff === snapshot.staff &&
      next.ready === snapshot.ready
    ) {
      return
    }
    snapshot = next
    for (const l of listeners) l()
  }

  function refresh() {
    if (!client) {
      publish({ state: 'off', staff: store.getSession(), ready: true })
      return
    }
    const local = store.getSession()
    if (realId && local?.id === realId) {
      publish({ state: 'signed_in', staff: local, ready })
    } else {
      publish({ state: 'signed_out', staff: null, ready })
    }
  }

  async function endClientSession() {
    try {
      // This device only — the same person stays signed in elsewhere.
      await client?.auth.signOut({ scope: 'local' })
    } catch {
      /* already gone */
    }
  }

  function onStoreChange() {
    if (adopting) return
    if (!client || !realId) {
      refresh()
      return
    }
    if (store.getSession()?.id === realId) {
      refresh()
      return
    }
    // The identity on this device changed under the real session: someone
    // else chose their name here, or this person was removed or switched
    // off. A real session must never outlive the person it was for.
    realId = null
    refresh()
    void endClientSession()
  }

  function adopt(staffId: string): StaffMember | null {
    adopting = true
    try {
      return store.adopt(staffId)
    } finally {
      adopting = false
    }
  }

  async function apply(session: AuthSessionLike | null): Promise<StaffMember | null> {
    const staffId = staffIdFromAuthUser(session?.user)
    if (!staffId) {
      // No session, or one that is not staff (a portal user). Leave the
      // local choice alone.
      realId = null
      ready = true
      refresh()
      return null
    }

    const local = store.getSession()
    if (staffId === realId && local?.id === staffId) {
      ready = true
      refresh()
      return local
    }

    if (local && local.id !== staffId && signingIn === 0) {
      // A saved session for one person, but this device has since been
      // handed to another. Never switch identity silently on load.
      realId = null
      ready = true
      refresh()
      void endClientSession()
      return null
    }

    // The roster on this device usually knows the person already; only wait
    // for a fresh copy when it does not.
    let member = adopt(staffId)
    if (!member) {
      try {
        await store.refreshRoster()
      } catch {
        /* keep the roster already on this device */
      }
      member = adopt(staffId)
    }
    realId = member ? staffId : null
    ready = true
    refresh()
    // A session for someone who is no longer on the roster (or switched off)
    // is good for nothing — and left in place it would make every request
    // from this device a signed-in stranger's. Drop it.
    if (!member) void endClientSession()
    return member
  }

  /** One at a time, in the order they arrived. */
  function applySession(session: AuthSessionLike | null): Promise<StaffMember | null> {
    const run = chain.then(() => apply(session))
    chain = run.catch(() => undefined)
    return run
  }

  function start() {
    if (started) return
    started = true
    store.subscribe(onStoreChange)
    if (!client) return
    client.auth.onAuthStateChange((_event, session) => {
      defer(() => {
        void applySession(session)
      })
    })
    client.auth
      .getSession()
      .then(({ data }) => applySession(data.session))
      .catch(() => {
        ready = true
        refresh()
      })
  }

  async function requestCode(
    who: StaffLoginWho,
    channel: StaffLoginChannel = 'sms',
  ): Promise<RequestCodeResult> {
    if (!client) return { ok: false, reason: 'off' }
    try {
      const { data, error } = await client.functions.invoke('staff-login', {
        body: { action: 'request_code', ...cleanWho(who), channel },
      })
      const res = asRecord(data)
      if (error || !res) return { ok: false, reason: 'unavailable' }
      if (res.ok === true) return { ok: true }
      return { ok: false, reason: requestCodeFailureFrom(res.error) }
    } catch {
      return { ok: false, reason: 'unavailable' }
    }
  }

  async function verifyCode(who: StaffLoginWho, code: string): Promise<VerifyCodeResult> {
    if (!client) return { ok: false, reason: 'off' }
    signingIn += 1
    try {
      const { data, error } = await client.functions.invoke('staff-login', {
        body: { action: 'verify_code', ...cleanWho(who), code },
      })
      const res = asRecord(data)
      if (error || !res) return { ok: false, reason: 'unavailable' }
      if (res.ok !== true) {
        return {
          ok: false,
          reason: verifyCodeFailureFrom(res.error),
          attemptsLeft:
            typeof res.attempts_left === 'number' ? res.attempts_left : undefined,
        }
      }
      if (typeof res.token_hash !== 'string' || !res.token_hash) {
        return { ok: false, reason: 'session_failed' }
      }
      const otp = await client.auth.verifyOtp({
        token_hash: res.token_hash,
        type: 'magiclink',
      })
      if (otp.error || !otp.data.session) {
        return { ok: false, reason: 'session_failed' }
      }
      const staff = await applySession(otp.data.session)
      if (!staff) return { ok: false, reason: 'session_failed' }
      return { ok: true, staff }
    } catch {
      return { ok: false, reason: 'unavailable' }
    } finally {
      signingIn -= 1
    }
  }

  /** Swap a one-time token from the sign-in function for a session here. */
  async function withToken(tokenHash: string): Promise<StaffMember | null> {
    if (!client) return null
    signingIn += 1
    try {
      const otp = await client.auth.verifyOtp({ token_hash: tokenHash, type: 'magiclink' })
      if (otp.error || !otp.data.session) return null
      return await applySession(otp.data.session)
    } catch {
      return null
    } finally {
      signingIn -= 1
    }
  }

  /** Ends the real session and the local choice on this device. */
  async function signOut(): Promise<void> {
    const hadReal = realId !== null
    if (hadReal) await deps.beforeSignOut?.().catch(() => undefined)
    realId = null
    // Only a staff session is ended — a client's portal sign-in in the same
    // browser is not ours to close.
    if (hadReal) await endClientSession()
    store.logout()
    refresh()
  }

  return {
    start,
    getSnapshot: () => snapshot,
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    requestCode,
    verifyCode,
    withToken,
    signOut,
  }
}

let shared: ReturnType<typeof createStaffAuth> | null = null

function staffAuth() {
  if (!shared) {
    shared = createStaffAuth({
      client: isSupabaseConfigured ? supabase : null,
      store: {
        getSession,
        subscribe: subscribeStaff,
        adopt: adoptStaffSession,
        logout: logoutStaff,
        refreshRoster: refreshStaffFromDb,
      },
      // The phone stops ringing for whoever leaves it.
      beforeSignOut: () => import('@/lib/teamApp').then((m) => m.forgetThisPhone()),
    })
    shared.start()
  }
  return shared
}

export function getStaffAuth(): StaffAuthSnapshot {
  return staffAuth().getSnapshot()
}

export function subscribeStaffAuth(fn: () => void): () => void {
  return staffAuth().subscribe(fn)
}

/** Ask for a sign-in code by text (or email). */
export function requestStaffCode(
  who: StaffLoginWho,
  channel: StaffLoginChannel = 'sms',
): Promise<RequestCodeResult> {
  return staffAuth().requestCode(who, channel)
}

/** Check the code; on success this device has a real staff session. */
export function verifyStaffCode(who: StaffLoginWho, code: string): Promise<VerifyCodeResult> {
  return staffAuth().verifyCode(who, code)
}

/** Finish an email and password sign-in (src/lib/staffPassword.ts). */
export function finishStaffSignIn(tokenHash: string): Promise<StaffMember | null> {
  return staffAuth().withToken(tokenHash)
}

export function signOutStaff(): Promise<void> {
  return staffAuth().signOut()
}

export function useStaffAuth(): StaffAuthSnapshot & { signOut: () => Promise<void> } {
  const snap = useSyncExternalStore(subscribeStaffAuth, getStaffAuth, getStaffAuth)
  return { ...snap, signOut: signOutStaff }
}

/**
 * Which roster members have an email a code can go to, as a masked hint
 * ("s•••@example.com") keyed by roster id. Empty when the column is not
 * there yet or the roster cannot be read — the screen then offers text only.
 */
export async function loadStaffEmailHints(): Promise<Record<string, string>> {
  if (!isSupabaseConfigured || !supabase) return {}
  try {
    const { data, error } = await supabase
      .from('staff_directory')
      .select('id,email')
      .eq('active', true)
    if (error || !data) return {}
    const hints: Record<string, string> = {}
    for (const row of data as { id?: unknown; email?: unknown }[]) {
      const masked = maskEmail(typeof row.email === 'string' ? row.email : '')
      if (masked && typeof row.id === 'string') hints[row.id] = masked
    }
    return hints
  } catch {
    return {}
  }
}
