/**
 * Around every screen of the team's iPhone app: the Face ID lock, the alerts
 * hook-up once someone is signed in, and the sheet that shows a file.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { BrandLockup } from '@/components/BrandLockup'
import { useStaffAuth } from '@/lib/staffAuth'
import { LOCK_AFTER_MS, askFaceId, checkFaceId, onAppActive, startPhoneAlerts, usePhone } from '@/lib/teamApp'
import { onPhoneFile, shareFile, type PhoneFile } from '@/lib/teamAppFiles'

function FileSheet() {
  const [file, setFile] = useState<PhoneFile | null>(null)
  useEffect(() => onPhoneFile(setFile), [])
  if (!file) return null
  const close = () => setFile(null)
  return (
    <div className="fixed inset-0 z-[90] flex flex-col bg-ink pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]" role="dialog" aria-label={file.name} data-testid="phone-file">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2">
        <button type="button" className="min-h-11 pr-3 text-base text-gold" onClick={close}>
          Done
        </button>
        <span className="min-w-0 flex-1 truncate text-center text-sm text-cream">{file.name}</span>
        <button type="button" className="min-h-11 rounded-md bg-gold px-4 text-sm font-semibold text-ink" onClick={() => void shareFile(file)}>
          Open or share
        </button>
      </div>
      <iframe title={file.name} src={file.url} className="min-h-0 w-full flex-1 bg-white" />
    </div>
  )
}

export function TeamAppFrame({ children }: { children: ReactNode }) {
  const auth = useStaffAuth()
  const phone = usePhone()
  const nav = useNavigate()
  const signedIn = auth.state === 'signed_in'
  const [locked, setLocked] = useState(phone.faceIdOn)
  const asking = useRef(false)
  const leftAt = useRef<number | null>(null)

  useEffect(() => {
    void checkFaceId()
  }, [])
  useEffect(() => {
    if (signedIn) void startPhoneAlerts((href) => void nav(href))
  }, [signedIn, nav])

  const unlock = useCallback(async () => {
    if (asking.current) return
    asking.current = true
    try {
      if (await askFaceId()) setLocked(false)
    } finally {
      asking.current = false
    }
  }, [])

  const on = phone.faceIdOn && signedIn
  useEffect(() => {
    if (locked && on) void unlock()
  }, [locked, on, unlock])
  useEffect(
    () =>
      onAppActive((active) => {
        // The Face ID question itself takes the app out of view for a moment.
        if (asking.current) return
        if (!active) leftAt.current = Date.now()
        else if (on && leftAt.current !== null && Date.now() - leftAt.current > LOCK_AFTER_MS) setLocked(true)
      }),
    [on],
  )

  return (
    <>
      {children}
      <FileSheet />
      {locked && on ? (
        <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-6 bg-[#0C0C0E] px-8 text-center text-[#F4F2EC]" data-testid="face-lock">
          <BrandLockup variant="mark" />
          <p className="text-lg font-semibold">OnFly Dispatch is locked</p>
          <button type="button" className="min-h-12 w-full max-w-xs rounded-xl bg-gold text-base font-semibold text-ink" onClick={() => void unlock()}>
            Unlock with Face ID
          </button>
          <button type="button" className="min-h-11 text-sm text-[#A8A8AE] underline underline-offset-2" onClick={() => void auth.signOut()}>
            Sign in with my password instead
          </button>
        </div>
      ) : null}
    </>
  )
}
