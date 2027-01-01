/** What a tap on an alert does, and how files open where there are no tabs. */
import { describe, expect, it, vi } from 'vitest'
import { isTeamApp, openAlert } from '@/lib/teamApp'
import { installPhoneFiles, onPhoneFile, type PhoneFile } from '@/lib/teamAppFiles'

const deps = (ok: boolean) => ({ go: vi.fn(), take: vi.fn(async () => ({ ok })), refresh: vi.fn(async () => true) })

describe('a tap on an alert', () => {
  it('opens Dispatch, and takes nothing by itself', async () => {
    const d = deps(true)
    await openAlert({ actionId: 'tap', requestId: 'r1' }, d)
    expect(d.take).not.toHaveBeenCalled()
    expect(d.go).toHaveBeenCalledWith('/dispatch')
  })

  it('"Take it" opens the form only for the one who got it', async () => {
    const won = deps(true)
    await openAlert({ actionId: 'TAKE', requestId: 'r1' }, won)
    expect(won.go).toHaveBeenCalledWith('/dispatch?tool=quick&request=r1')
    const lost = deps(false)
    await openAlert({ actionId: 'TAKE', requestId: 'r1' }, lost)
    expect(lost.go).toHaveBeenCalledWith('/dispatch')
  })

  it('still opens the app with no signal', async () => {
    const d = { go: vi.fn(), take: vi.fn(async () => Promise.reject(new Error('offline'))), refresh: vi.fn(async () => Promise.reject(new Error('offline'))) }
    await openAlert({ actionId: 'TAKE', requestId: 'r1' }, d)
    expect(d.go).toHaveBeenCalledWith('/dispatch')
  })

  it('is off in a browser', () => expect(isTeamApp).toBe(false))
})

describe('files on a phone', () => {
  it('shows a PDF meant for a new tab and a download, and leaves web links alone', () => {
    class A {
      download = ''
      href = ''
      clicked = false
      click() {
        this.clicked = true
      }
    }
    const open = vi.fn()
    const win = { open, HTMLAnchorElement: A } as unknown as Window & typeof globalThis
    installPhoneFiles(win)
    const seen: PhoneFile[] = []
    const stop = onPhoneFile((f) => seen.push(f))
    const tab = win.open('', '_blank')!
    tab.location.href = 'blob:one'
    win.open('https://example.test', '_blank')
    const a = new A()
    Object.assign(a, { download: 'Trips.csv', href: 'blob:two' })
    a.click()
    const link = new A()
    link.href = 'https://example.test'
    link.click()
    stop()
    expect(seen).toEqual([{ url: 'blob:one', name: 'Document.pdf' }, { url: 'blob:two', name: 'Trips.csv' }])
    expect(open).toHaveBeenCalledTimes(1)
    expect([a.clicked, link.clicked]).toEqual([false, true])
  })
})
