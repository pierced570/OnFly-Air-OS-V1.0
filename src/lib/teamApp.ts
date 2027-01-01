/**
 * The team's iPhone app, seen from the web code inside it: alerts, Face ID and
 * the phone's own ways of opening files. In a browser none of this does
 * anything. The iPhone project itself is in native/team.
 */

import { Capacitor, registerPlugin } from '@capacitor/core'
import { useSyncExternalStore } from 'react'
import { newJobHref } from '@/domain/newJob'
import { canPersist, db } from '@/lib/db/client'

/** True inside the team app on a phone. */
export const isTeamApp = import.meta.env.VITE_NATIVE_APP === 'team' && Capacitor.isNativePlatform()

type Permission = 'prompt' | 'prompt-with-rationale' | 'granted' | 'denied'
type Handle = { remove(): Promise<void> }
type PushPlugin = {
  checkPermissions(): Promise<{ receive: Permission }>
  requestPermissions(): Promise<{ receive: Permission }>
  register(): Promise<void>
  removeAllDeliveredNotifications(): Promise<void>
  addListener(event: string, fn: (e: never) => void): Promise<Handle>
}
type FaceIdPlugin = {
  checkBiometry(): Promise<{ isAvailable: boolean; biometryType: number; deviceIsSecure: boolean }>
  internalAuthenticate(o: { reason: string; allowDeviceCredential: boolean; iosFallbackTitle?: string }): Promise<void>
}
type AppPlugin = {
  getInfo(): Promise<{ version: string; build: string }>
  addListener(event: string, fn: (e: never) => void): Promise<Handle>
}

const Push = registerPlugin<PushPlugin>('PushNotifications')
const FaceId = registerPlugin<FaceIdPlugin>('BiometricAuthNative')
const Phone = registerPlugin<AppPlugin>('App')

// ── What this phone is set to ───────────────────────────────────────────────

const FACE_KEY = 'onfly.phone.face-id.v1'

export type PhoneState = {
  /** null until it has been looked at. */
  permission: Permission | null
  token: string | null
  requests: boolean
  estimates: boolean
  faceIdReady: boolean
  faceIdOn: boolean
  error: string | null
}

let state: PhoneState = { permission: null, token: null, requests: true, estimates: true, faceIdReady: false, faceIdOn: readFaceId(), error: null }
const listeners = new Set<() => void>()
function set(next: Partial<PhoneState>): void {
  state = { ...state, ...next }
  for (const l of listeners) l()
}
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}
export const usePhone = (): PhoneState => useSyncExternalStore(subscribe, () => state, () => state)

// ── Alerts ──────────────────────────────────────────────────────────────────

/** Where a tap on an alert leads. "Take it" on the lock screen takes it first. */
export async function openAlert(
  e: { actionId?: string; requestId?: string },
  deps: { go: (href: string) => void; take: (id: string) => Promise<{ ok: boolean }>; refresh: () => Promise<unknown> },
): Promise<void> {
  if (e.actionId === 'TAKE' && e.requestId) {
    const got = await deps.take(e.requestId).catch(() => ({ ok: false }))
    await deps.refresh().catch(() => undefined)
    // Someone else was faster, or there was no signal: Dispatch says which.
    return deps.go(got.ok ? newJobHref({ requestId: e.requestId }) : '/dispatch')
  }
  await deps.refresh().catch(() => undefined)
  deps.go('/dispatch')
}

async function saveToken(token: string): Promise<void> {
  set({ token })
  const info = await Phone.getInfo().catch(() => null)
  const { data, error } = await db().rpc('save_my_phone', { p_token: token, p_label: 'iPhone', p_version: info ? `${info.version} (${info.build})` : '' })
  if (error) return set({ error: 'This phone could not be added for alerts. Close the app and open it again.' })
  const a = data as { requests?: boolean; estimates?: boolean } | null
  set({ requests: a?.requests !== false, estimates: a?.estimates !== false, error: null })
}

let started = false
/** Once someone is signed in. Asks nothing: the first ask comes from a tap. */
export async function startPhoneAlerts(go: (href: string) => void): Promise<void> {
  if (!isTeamApp || !canPersist()) return
  if (!started) {
    started = true
    const inbox = () => import('@/lib/requestInbox')
    await Push.addListener('registration', ((t: { value: string }) => void saveToken(t.value)) as never)
    await Push.addListener('registrationError', (() => set({ error: 'Apple did not answer, so alerts are off. Close the app and open it again.' })) as never)
    await Push.addListener('pushNotificationReceived', (() => void inbox().then((m) => m.refreshRequestInbox())) as never)
    await Push.addListener('pushNotificationActionPerformed', ((e: { actionId: string; notification: { data?: { request_id?: string } } }) =>
      void inbox().then((m) =>
        openAlert({ actionId: e.actionId, requestId: e.notification.data?.request_id }, { go, take: m.takeRequest, refresh: m.refreshRequestInbox }),
      )) as never)
  }
  const { receive } = await Push.checkPermissions()
  set({ permission: receive })
  if (receive === 'granted') await Push.register()
}

/** From a tap: iOS shows its question only once, ever. */
export async function turnAlertsOn(): Promise<void> {
  const { receive } = await Push.requestPermissions()
  set({ permission: receive })
  if (receive === 'granted') await Push.register()
}

export async function chooseAlerts(next: { requests: boolean; estimates: boolean }): Promise<void> {
  const was = { requests: state.requests, estimates: state.estimates }
  set(next)
  const { error } = await db().rpc('set_my_phone_alerts', { p_token: state.token, p_requests: next.requests, p_estimates: next.estimates })
  if (error) set({ ...was, error: 'That did not save. Try again.' })
}

/** Signing out: this phone stops ringing for that person. Needs the session, so call it first. */
export async function forgetThisPhone(): Promise<void> {
  if (!isTeamApp || !state.token) return
  await db().rpc('forget_my_phone', { p_token: state.token }).then(
    () => undefined,
    () => undefined,
  )
  set({ token: null })
}

// ── Face ID ─────────────────────────────────────────────────────────────────

/** Long enough to answer a call and come back. */
export const LOCK_AFTER_MS = 2 * 60_000

function readFaceId(): boolean {
  try {
    return localStorage.getItem(FACE_KEY) === '1'
  } catch {
    return false
  }
}

export async function checkFaceId(): Promise<void> {
  if (!isTeamApp) return
  const b = await FaceId.checkBiometry().catch(() => null)
  set({ faceIdReady: Boolean(b?.isAvailable || b?.deviceIsSecure) })
}

/** Face ID, or the phone's own passcode when it will not see a face. */
export async function askFaceId(reason = 'Open OnFly Dispatch'): Promise<boolean> {
  try {
    await FaceId.internalAuthenticate({ reason, allowDeviceCredential: true })
    return true
  } catch {
    return false
  }
}

export async function setFaceId(on: boolean): Promise<void> {
  // Turning it off has to be the owner of the phone as well.
  if (!(await askFaceId(on ? 'Turn on Face ID for OnFly' : 'Turn off Face ID for OnFly'))) return
  try {
    if (on) localStorage.setItem(FACE_KEY, '1')
    else localStorage.removeItem(FACE_KEY)
  } catch {
    return
  }
  set({ faceIdOn: on })
}

/** Tells when the app is left and come back to. */
export function onAppActive(fn: (active: boolean) => void): () => void {
  const h = Phone.addListener('appStateChange', ((s: { isActive: boolean }) => fn(s.isActive)) as never)
  return () => void h.then((x) => x.remove())
}
