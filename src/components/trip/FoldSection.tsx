/**
 * One folded section of a trip: a single row with a title and a one-line
 * summary. Tapping the row opens the panel underneath, exactly as it was.
 * A section that needs attention carries a small flag on its row.
 *
 * The panel is built the first time the row is opened and then kept, so a
 * half-typed message or recipient list survives folding the row away.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

export type FoldTone = 'page' | 'card'

type Props = {
  /** Stable name of this section, used for the test id and the element id. */
  name: string
  title: string
  /** One short line: "2 new", "1 file", "400 lb piece · both ends still to plan". */
  summary?: string | null
  /** Short words for the flag when the section needs attention. */
  flag?: string | null
  open: boolean
  onToggle: () => void
  /** Page rows sit on the page; card rows sit inside a Dispatch card. */
  tone?: FoldTone
  /** Scopes the element id when several trips are on one screen. */
  scope?: string
  children: ReactNode
}

export function foldElementId(name: string, scope?: string): string {
  return scope ? `fold-${scope}-${name}` : `fold-${name}`
}

export function FoldSection({
  name,
  title,
  summary,
  flag,
  open,
  onToggle,
  tone = 'page',
  scope,
  children,
}: Props) {
  // Build the panel on first open, then keep it.
  const [built, setBuilt] = useState(open)
  if (open && !built) setBuilt(true)
  const id = foldElementId(name, scope)

  return (
    <section id={id} data-testid={`fold-${name}`} data-open={open ? 'true' : 'false'} className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-panel`}
        onClick={onToggle}
        className={[
          'flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition',
          tone === 'card' ? 'bg-ink/30' : 'bg-surface',
          open
            ? 'border-gold/45'
            : flag
              ? 'border-gold/40 hover:border-gold/60'
              : 'border-border/70 hover:border-gold/40',
        ].join(' ')}
      >
        <span aria-hidden className="w-3 shrink-0 text-xs text-muted">
          {open ? '▾' : '▸'}
        </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-sm font-medium text-cream">{title}</span>
          {summary ? <span className="min-w-0 truncate text-xs text-muted">{summary}</span> : null}
        </span>
        {flag ? (
          <span
            data-testid={`fold-flag-${name}`}
            className="shrink-0 rounded-full border border-gold/50 bg-gold/10 px-2 py-0.5 text-[11px] font-medium text-gold"
          >
            {flag}
          </span>
        ) : null}
      </button>
      {built || open ? (
        <div id={`${id}-panel`} hidden={!open} className="mt-2 min-w-0 space-y-3">
          {children}
        </div>
      ) : null}
    </section>
  )
}

/**
 * Which sections of one trip are open. `openFold` opens a section and brings
 * it into view — the next-step button uses it to take you to the right panel.
 */
export function useFolds(initiallyOpen: readonly string[] = [], scope?: string) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(initiallyOpen))
  const pendingScroll = useRef<string | null>(null)

  const isOpen = useCallback((name: string) => open.has(name), [open])

  const toggleFold = useCallback((name: string) => {
    setOpen((prev) => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }, [])

  const openFold = useCallback((name: string) => {
    pendingScroll.current = name
    setOpen((prev) => (prev.has(name) ? new Set(prev) : new Set(prev).add(name)))
  }, [])

  useEffect(() => {
    const name = pendingScroll.current
    if (!name) return
    pendingScroll.current = null
    document.getElementById(foldElementId(name, scope))?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [open, scope])

  return { isOpen, toggleFold, openFold }
}
