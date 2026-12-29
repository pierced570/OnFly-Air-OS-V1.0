/** Who is around, nearest first. A row and its dot open the same thing. */

import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { milesText, type NearRow } from '@/domain/tripMap'
import { telHref } from '@/pages/network/finder/finderUi'

const PAGE = 40

function Row({
  row,
  open,
  onPick,
  onHover,
}: {
  row: NearRow
  open: boolean
  onPick: (key: string | null) => void
  onHover: (key: string | null) => void
}) {
  const { spot, seen } = row
  const ref = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (open) ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [open])
  const tel = spot.phone ? telHref(spot.phone) : null
  return (
    <li
      ref={ref}
      className={`tmap-row ${open ? 'is-open' : ''}`}
      data-testid="trip-map-row"
      onPointerEnter={(e) => e.pointerType === 'mouse' && onHover(spot.key)}
      onPointerLeave={() => onHover(null)}
    >
      <i className={spot.known ? 'tmap-dot is-known' : 'tmap-dot'} aria-hidden="true" />
      <button type="button" className="name" aria-expanded={open} onClick={() => onPick(open ? null : spot.key)}>
        {spot.name}
        {!spot.known && <span className="sr-only"> (lead)</span>}
      </button>
      <span className="miles">{Number.isFinite(row.miles) ? milesText(row.miles) : ''}</span>
      <span className="what">{spot.what}</span>
      {!open &&
        (tel ? (
          <a className="tel" href={tel} aria-label={`Call ${spot.name}, ${spot.phone}`}>
            {spot.phone}
          </a>
        ) : (
          <span className="tel is-none">{spot.phone || 'No phone'}</span>
        ))}
      {seen && (
        <span className="seen">
          <b>{seen.tail}</b> {seen.text}
        </span>
      )}
      {open && (
        <>
          <span className="where">
            {spot.place || 'Base not on file'}
            {row.offMiles != null && ` · ${milesText(row.offMiles)} off the line`}
          </span>
          <div className="act">
            {tel ? (
              <a className="call" href={tel} aria-label={`Call ${spot.name}, ${spot.phone}`}>
                Call {spot.phone}
              </a>
            ) : (
              <span>{spot.phone || 'No phone on file'}</span>
            )}
            {spot.href && <Link to={spot.href}>Full card</Link>}
          </div>
        </>
      )}
    </li>
  )
}

export function NearList({
  rows,
  pickedKey,
  onPick,
  onHover,
}: {
  rows: readonly NearRow[]
  pickedKey: string | null
  onPick: (key: string | null) => void
  onHover: (key: string | null) => void
}) {
  const [shown, setShown] = useState(PAGE)
  // A dot far down the list still has to be able to open its row.
  const at = pickedKey ? rows.findIndex((r) => r.spot.key === pickedKey) : -1
  const count = Math.max(shown, at + 1)
  return (
    <ul className="tmap-list">
      {rows.slice(0, count).map((r) => (
        <Row key={r.spot.key} row={r} open={r.spot.key === pickedKey} onPick={onPick} onHover={onHover} />
      ))}
      {rows.length > count && (
        <li>
          <button type="button" className="tmap-moreRows" onClick={() => setShown(count + PAGE)}>
            {(rows.length - count).toLocaleString('en-US')} more
          </button>
        </li>
      )}
    </ul>
  )
}
