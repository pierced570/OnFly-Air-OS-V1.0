/**
 * Top view of the cabin, to scale: length and width, the seats, and the
 * freight piece on the floor. Nose is to the left, like the side pictures.
 */
import { useId } from 'react'
import '@/styles/aircraft-visuals.css'
import type { AircraftProfile } from '@/domain/aircraftProfiles'
import {
  checkFit,
  COCKPIT_ROW_IN,
  usableCabinLengthIn,
  type CargoPiece,
  type FitResult,
} from '@/domain/cargoFit'

type Props = {
  profile: AircraftProfile
  piece?: CargoPiece | null
  people?: number
  result?: FitResult | null
}

const VIEW_W = 340
const GUTTER = 36
const DRAW_W = VIEW_W - GUTTER - 6
const MAX_H = 104
const TOP = 22

const r1 = (n: number) => Math.round(n * 10) / 10

function seatsAbreast(widthIn: number): number {
  if (widthIn < 72) return 2
  if (widthIn < 105) return 3
  if (widthIn < 130) return 4
  return 6
}

export function CabinPlanDiagram({ profile, piece, people, result }: Props) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const fit = result === undefined ? checkFit(piece, profile, { people }) : result
  const { lengthIn, widthIn } = profile.cabin
  const s = Math.min(DRAW_W / lengthIn, MAX_H / widthIn)
  const w = lengthIn * s
  const h = widthIn * s
  const x0 = GUTTER
  const y0 = TOP
  const viewH = y0 + h + 24

  const cockpit = profile.cabin.includesCockpit ? COCKPIT_ROW_IN : 0
  const usable = usableCabinLengthIn(profile)

  // Freight sits at the back; pieces step forward from the rear wall.
  const pass = fit?.pass ?? null
  const along = pass ? (pass.turnedIn ? pass.deepIn : pass.acrossIn) : 0
  const across = pass ? (pass.turnedIn ? pass.acrossIn : pass.deepIn) : 0
  const count = Math.min(12, Math.max(1, Math.floor(piece?.count ?? 1)))
  const perRow = across > 0 ? Math.max(1, Math.floor(widthIn / across)) : 1
  const rowsOfFreight = pass ? Math.ceil(count / perRow) : 0
  const freightFrontIn = pass ? lengthIn - rowsOfFreight * along : lengthIn

  const abreast = seatsAbreast(widthIn)
  const rows = profile.seats > 0 ? Math.ceil(profile.seats / abreast) : 0
  const pitch = rows > 0 ? Math.min(38, usable / rows) : 0
  const seat = Math.min(17, pitch * 0.72, ((widthIn - 8) / abreast) * 0.78)
  const seats: Array<{ x: number; y: number; out: boolean }> = []
  let left = profile.seats
  for (let r = 0; r < rows && left > 0; r += 1) {
    const cx = cockpit + pitch * (r + 0.5)
    for (let c = 0; c < abreast && left > 0; c += 1) {
      // Spread across the width with the aisle in the middle.
      const half = abreast / 2
      const side = c < half ? -1 : 1
      const rank = c < half ? half - c : c - half + 1
      const lane = (widthIn / 2 - 4) / half
      const cy = widthIn / 2 + side * (rank - 0.5) * lane * (abreast === 2 ? 1.1 : 1)
      seats.push({ x: cx, y: cy, out: cx + seat / 2 > freightFrontIn })
      left -= 1
    }
  }

  const status = fit ? `acv-is-${fit.status}` : ''
  const label = `${profile.name} cabin from above: ${lengthIn} inches long, ${widthIn} wide, ${profile.seats} seats.`

  return (
    <figure className="acv-draw">
      <svg viewBox={`0 0 ${VIEW_W} ${r1(viewH)}`} role="img" aria-label={label}>
        <defs>
          <clipPath id={`acv-plan-${uid}`}>
            <rect x={x0 - 2} y={y0 - 2} width={r1(w + 4)} height={r1(h + 4)} />
          </clipPath>
        </defs>
        <text className="acv-svg-text" x={GUTTER - 30} y={13}>
          Cabin from above — nose to the left
        </text>
        <rect className="acv-svg-line" x={x0} y={y0} width={r1(w)} height={r1(h)} rx={r1(Math.min(9, h / 4))} />
        {cockpit > 0 ? (
          <>
            <line
              className="acv-svg-dash"
              x1={r1(x0 + cockpit * s)}
              x2={r1(x0 + cockpit * s)}
              y1={y0 + 2}
              y2={r1(y0 + h - 2)}
            />
            {[0.3, 0.7].map((f) => (
              <rect
                key={f}
                className="acv-svg-seat acv-svg-seat--out"
                x={r1(x0 + (cockpit / 2 - seat / 2) * s)}
                y={r1(y0 + (widthIn * f - seat / 2) * s)}
                width={r1(seat * s)}
                height={r1(seat * s)}
                rx="2"
              />
            ))}
          </>
        ) : null}
        {seats.map((p, i) => (
          <rect
            key={i}
            className={p.out ? 'acv-svg-seat acv-svg-seat--out' : 'acv-svg-seat'}
            x={r1(x0 + (p.x - seat / 2) * s)}
            y={r1(y0 + (p.y - seat / 2) * s)}
            width={r1(seat * s)}
            height={r1(seat * s)}
            rx="2"
          />
        ))}
        {pass ? (
          <g className={status} clipPath={`url(#acv-plan-${uid})`}>
            {Array.from({ length: count }, (_, i) => {
              const row = Math.floor(i / perRow)
              const col = i % perRow
              const rowWidth = Math.min(perRow, count - row * perRow) * across
              const px = lengthIn - (row + 1) * along
              const py = (widthIn - rowWidth) / 2 + col * across
              return (
                <rect
                  key={i}
                  className="acv-svg-piece"
                  x={r1(x0 + px * s)}
                  y={r1(y0 + py * s)}
                  width={r1(along * s)}
                  height={r1(across * s)}
                  rx="1.5"
                />
              )
            })}
          </g>
        ) : null}
        <text className="acv-svg-num" x={r1(x0 - 6)} y={r1(y0 + h / 2 + 4)} textAnchor="end">
          {widthIn}
        </text>
        <text className="acv-svg-num" x={r1(x0 + w / 2)} y={r1(y0 + h + 17)} textAnchor="middle">
          {lengthIn} in long
        </text>
      </svg>
      <figcaption className="acv-draw__note">
        {profile.seats > 0
          ? `${profile.seats} seats shown. Dashed seats come out to make room for freight.`
          : 'Flown as a freighter — no passenger seats.'}
        {cockpit > 0 ? ' The length includes the pilot seats.' : ''}
      </figcaption>
    </figure>
  )
}
