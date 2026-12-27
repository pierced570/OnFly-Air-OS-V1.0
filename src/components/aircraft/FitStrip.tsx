/**
 * Compact answer to "which aircraft will take this piece?".
 *
 * By default one chip per aircraft class, saying in words how many of its
 * types fit. Tap a chip to see the types and the reason for each. Pass
 * `profiles` to show a fixed list of types instead of the classes.
 */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import '@/styles/aircraft-visuals.css'
import type { AircraftProfile } from '@/domain/aircraftProfiles'
import {
  fitByClass,
  fitForProfiles,
  FIT_LABEL,
  pieceHasSizes,
  type CargoPiece,
  type ClassFit,
  type FitStatus,
  type ProfileFit,
} from '@/domain/cargoFit'
import { AIRCRAFT_CLASSES, CLASS_SHORT, type AircraftClass } from '@/domain/operatorDirectory'

type Props = {
  piece: CargoPiece | null
  people?: number
  classes?: readonly AircraftClass[]
  profiles?: readonly AircraftProfile[]
  /** Show the link to the aircraft guide (staff screens only). */
  guideLink?: boolean
}

function classWords(row: ClassFit): string {
  if (row.total === 1) return FIT_LABEL[row.status]
  if (row.status === 'fits') return `${row.fits.length} of ${row.total} fit`
  if (row.status === 'tight') return `Tight — ${row.tight.length} of ${row.total}`
  return 'None fit'
}

/** Link to the aircraft guide with this piece already typed in. */
export function guideHref(piece: CargoPiece | null, people?: number): string {
  if (!pieceHasSizes(piece)) return '/aircraft'
  const q = new URLSearchParams({
    l: String(piece.lengthIn),
    w: String(piece.widthIn),
    h: String(piece.heightIn),
  })
  if (piece.weightLb) q.set('lb', String(piece.weightLb))
  if (piece.keepUpright) q.set('up', '1')
  if (people && people > 0) q.set('pax', String(people))
  return `/aircraft?${q.toString()}`
}

function Rows({ rows }: { rows: ProfileFit[] }) {
  return (
    <div className="acv-strip__rows">
      {rows.map(({ profile, result }) => (
        <div key={profile.id} className={`acv-strip__row acv-is-${result.status}`}>
          <span className="acv-dot" aria-hidden="true" />
          <span className="n">
            <b>{FIT_LABEL[result.status]}</b> · {profile.name}
          </span>
          <span className="w">
            {result.reason}
            {result.estimate ? ' (estimate — confirm with the operator)' : ''}
          </span>
        </div>
      ))}
    </div>
  )
}

const ORDER: Record<FitStatus, number> = { fits: 0, tight: 1, no: 2 }

export function FitStrip({ piece, people, classes = AIRCRAFT_CLASSES, profiles, guideLink = true }: Props) {
  const [open, setOpen] = useState<AircraftClass | null>(null)
  if (!pieceHasSizes(piece)) return null

  const foot = (
    <div className="acv-strip__foot">
      Typical sizes for each type — the operator has the final word on their own aircraft.{' '}
      {guideLink ? (
        // A new tab: the strip sits inside forms, and leaving would lose what was typed.
        <Link className="acv-link" to={guideHref(piece, people)} target="_blank" rel="noopener noreferrer">
          See the drawings
        </Link>
      ) : null}
    </div>
  )

  if (profiles) {
    const rows = fitForProfiles(piece, profiles, { people })
    return (
      <div className="acv acv-strip">
        <Rows rows={rows} />
        {foot}
      </div>
    )
  }

  const rows = fitByClass(piece, { people }, classes)
  const shown = rows.find((r) => r.cls === open) ?? null
  const detail = shown
    ? [...shown.fits, ...shown.tight, ...shown.no].sort(
        (a, b) => ORDER[a.result.status] - ORDER[b.result.status],
      )
    : []

  return (
    <div className="acv acv-strip">
      <div className="acv-strip__grid">
        {rows.map((row) => (
          <button
            key={row.cls}
            type="button"
            className={`acv-strip__chip acv-is-${row.status}`}
            aria-expanded={open === row.cls}
            onClick={() => setOpen(open === row.cls ? null : row.cls)}
          >
            <span className="c">{CLASS_SHORT[row.cls]}</span>
            <span className="s">{classWords(row)}</span>
          </button>
        ))}
      </div>
      {shown ? (
        <div className="acv-strip__open">
          <div className="acv-eyebrow">{shown.cls}</div>
          <Rows rows={detail} />
        </div>
      ) : null}
      {foot}
    </div>
  )
}
