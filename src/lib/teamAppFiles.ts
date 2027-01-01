/**
 * A phone app has no tabs and no downloads folder. Inside the team app, the
 * places that open a PDF in a new tab or download a file hand it here instead,
 * and it is shown with a button for the phone's own share sheet (view, print,
 * mail, save to Files). The pages themselves do not change.
 */

export type PhoneFile = { url: string; name: string }

const listeners = new Set<(f: PhoneFile) => void>()
export function onPhoneFile(fn: (f: PhoneFile) => void): () => void {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}
const show = (f: PhoneFile) => listeners.forEach((l) => l(f))

export function installPhoneFiles(win: Window & typeof globalThis = window): void {
  const open = win.open.bind(win)
  win.open = ((url?: string | URL, target?: string, features?: string) => {
    const at = String(url ?? '')
    if (at.startsWith('blob:')) {
      show({ url: at, name: 'Document.pdf' })
      return null
    }
    if (at && at !== 'about:blank') return open(url, target, features)
    // "Open a tab now, fill it when the file is ready": the tab is us.
    const location = {
      set href(next: string) {
        if (next.startsWith('blob:')) show({ url: next, name: 'Document.pdf' })
        else open(next, '_blank')
      },
    }
    return { location, close() {}, closed: false, opener: null, document: { title: '', body: null, write() {} } } as unknown as Window
  }) as typeof win.open

  const click = win.HTMLAnchorElement.prototype.click
  win.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    if (this.download && this.href.startsWith('blob:')) return show({ url: this.href, name: this.download })
    return click.call(this)
  }
}

/** The phone's share sheet. False when it was closed or is not there. */
export async function shareFile(f: PhoneFile): Promise<boolean> {
  try {
    const blob = await (await fetch(f.url)).blob()
    await navigator.share({ files: [new File([blob], f.name, { type: blob.type || 'application/pdf' })] })
    return true
  } catch {
    return false
  }
}
