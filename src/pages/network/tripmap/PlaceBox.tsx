/** One end of the trip: type a code or a city, pick one or press Enter. */

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { searchTripPlaces, tripPointOf, type TripPoint } from '@/domain/tripMap'

export function PlaceBox({
  label,
  value,
  onChange,
  to = false,
}: {
  label: string
  value: TripPoint | null
  onChange: (p: TripPoint | null) => void
  to?: boolean
}) {
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  /** What is being typed; null when the box just shows its place. */
  const [typed, setTyped] = useState<string | null>(null)
  const [at, setAt] = useState(0)
  const hits = useMemo(() => (typed ? searchTripPlaces(typed) : []), [typed])
  useEffect(() => setAt(0), [typed])
  const lost = typed != null && typed.trim().length >= 3 && hits.length === 0
  const open = hits.length > 0 || lost

  function take(p: TripPoint | null) {
    setTyped(null)
    onChange(p)
  }

  return (
    <div className="tmap-place">
      <i className={to ? 'tmap-end is-to' : 'tmap-end'} aria-hidden="true" />
      <input
        ref={inputRef}
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={hits[at] ? `${listId}-${at}` : undefined}
        aria-autocomplete="list"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        placeholder={label}
        value={typed ?? (value ? `${value.code} · ${value.place}` : '')}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setTyped(e.target.value)}
        onBlur={() => {
          // Emptied on purpose clears it; a full code counts as an answer.
          if (typed != null && !typed.trim()) take(null)
          else if (typed && hits[0] && [hits[0].icao, hits[0].iata].includes(typed.trim().toUpperCase())) take(tripPointOf(hits[0]))
          else setTyped(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setTyped(null)
            e.currentTarget.blur()
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            if (!hits.length) return
            e.preventDefault()
            setAt((i) => (i + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length)
          } else if (e.key === 'Enter') {
            e.preventDefault()
            const hit = hits[at]
            if (hit) take(tripPointOf(hit))
            else if (typed != null && !typed.trim()) take(null)
            else return
            // On to the drop-off when there is none yet.
            const next = to ? null : e.currentTarget.closest('.tmap-places')?.querySelector<HTMLInputElement>('.tmap-place:last-of-type input')
            if (hit && next && !next.value) next.focus()
            else e.currentTarget.blur()
          }
        }}
      />
      {(value || typed) && (
        <button
          type="button"
          className="tmap-clear"
          aria-label={`Clear ${label.toLowerCase()}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            take(null)
            inputRef.current?.focus()
          }}
        >
          ×
        </button>
      )}
      {open && (
        <ul id={listId} role="listbox" aria-label={label} className="tmap-hits">
          {hits.map((a, i) => {
            const p = tripPointOf(a)
            return (
              <li
                key={a.icao}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === at}
                className={i === at ? 'is-on' : ''}
                onPointerEnter={() => setAt(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  take(p)
                  inputRef.current?.blur()
                }}
              >
                <b>{p.code}</b>
                <span>
                  {p.place}
                  <small>{a.name}</small>
                </span>
              </li>
            )
          })}
          {lost && <li className="is-lost">No airport or city by that name.</li>}
        </ul>
      )}
    </div>
  )
}
