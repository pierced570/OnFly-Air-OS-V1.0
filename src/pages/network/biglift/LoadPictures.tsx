/**
 * To-scale drawings for the Big lift tab, in the same line style as the
 * aircraft guide (the .acv drawing classes): the pieces side by side next to a
 * 6 ft figure, and one piece against a carrier's door opening.
 *
 * Drawn from the numbers typed in and the door size on the carrier sheet —
 * never from a picture.
 */
import { useId } from 'react'
import '@/styles/aircraft-visuals.css'
import type { DoorPass, FitStatus } from '@/domain/cargoFit'
import type { BigLiftPiece } from '@/domain/bigLift'

const r1 = (n: number) => Math.round(n * 10) / 10

const PERSON_IN = 72
const PERSON_W_IN = 20

/** Pick a round scale bar that draws between about 30 and 90 px. */
function scaleBarFt(pxPerIn: number): number {
  const steps = [1, 2, 5, 10, 20, 50, 100, 200]
  return steps.find((ft) => ft * 12 * pxPerIn >= 34) ?? 200
}

/** Side view of every sized piece (length × height) on one floor line. */
export function LoadPicture({ pieces }: { pieces: readonly BigLiftPiece[] }) {
  if (pieces.length === 0) return null
  const VIEW_W = 340
  const LEFT = 6
  const GAP = pieces.length > 8 ? 4 : 7
  const TOP = 8
  const FLOOR = 92
  const VIEW_H = FLOOR + 26

  const sumLen = pieces.reduce((s, p) => s + p.lengthIn, 0) + PERSON_W_IN
  const maxH = Math.max(PERSON_IN, ...pieces.map((p) => p.heightIn))
  const usableW = VIEW_W - LEFT * 2 - GAP * pieces.length
  const s = Math.min(usableW / sumLen, (FLOOR - TOP) / maxH)

  // The figure: head and body, 6 ft tall.
  const pw = PERSON_W_IN * s
  const ph = PERSON_IN * s
  const px = LEFT
  const head = Math.max(1.2, ph * 0.09)

  let x = LEFT + pw + GAP
  const boxes = pieces.map((p) => {
    const w = p.lengthIn * s
    const h = p.heightIn * s
    const box = { n: p.n, x, w, h }
    x += w + GAP
    return box
  })

  const barFt = scaleBarFt(s)
  const barPx = barFt * 12 * s
  const label = `Side view to scale: ${pieces
    .map((p) => `piece ${p.n} ${Math.round(p.lengthIn)} inches long by ${Math.round(p.heightIn)} high`)
    .join(', ')}, next to a 6 foot figure.`

  return (
    <figure className="acv-draw">
      <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} role="img" aria-label={label}>
        <line className="acv-svg-floor" x1={2} x2={VIEW_W - 2} y1={FLOOR} y2={FLOOR} />
        {/* 6 ft figure */}
        <circle className="acv-svg-soft" cx={r1(px + pw / 2)} cy={r1(FLOOR - ph + head)} r={r1(head)} />
        <line className="acv-svg-soft" x1={r1(px + pw / 2)} x2={r1(px + pw / 2)} y1={r1(FLOOR - ph + head * 2)} y2={FLOOR} />
        {boxes.map((b) => (
          <g key={b.n}>
            <rect className="acv-svg-line" x={r1(b.x)} y={r1(FLOOR - b.h)} width={r1(b.w)} height={r1(b.h)} rx="1.5" />
            {b.w >= 13 && b.h >= 15 ? (
              <text className="acv-svg-num" x={r1(b.x + b.w / 2)} y={r1(FLOOR - b.h / 2 + 4.5)} textAnchor="middle">
                {b.n}
              </text>
            ) : null}
          </g>
        ))}
        {/* Scale bar */}
        <line className="acv-svg-dim" x1={LEFT} x2={r1(LEFT + barPx)} y1={FLOOR + 9} y2={FLOOR + 9} />
        <line className="acv-svg-dim" x1={LEFT} x2={LEFT} y1={FLOOR + 5} y2={FLOOR + 13} />
        <line className="acv-svg-dim" x1={r1(LEFT + barPx)} x2={r1(LEFT + barPx)} y1={FLOOR + 5} y2={FLOOR + 13} />
        <text className="acv-svg-text" x={r1(LEFT + barPx + 6)} y={FLOOR + 13.5}>
          {barFt} ft · figure is 6 ft
        </text>
      </svg>
    </figure>
  )
}

/** One piece against a door opening, same scale. Tilted when that is the only way through. */
export function DoorPicture({
  widthIn,
  heightIn,
  pass,
  status,
}: {
  widthIn: number
  heightIn: number
  pass: DoorPass
  status: FitStatus
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const VIEW_W = 190
  const TOP = 20
  const DRAW_H = 96
  const FLOOR = TOP + DRAW_H
  const VIEW_H = FLOOR + 22
  const GUTTER = 34
  const DRAW_W = VIEW_W - GUTTER - 8

  const tilt = (pass.tiltDeg * Math.PI) / 180
  const faceW = pass.acrossIn * Math.cos(tilt) + pass.uprightIn * Math.sin(tilt)
  const faceH = pass.acrossIn * Math.sin(tilt) + pass.uprightIn * Math.cos(tilt)
  // An oversize piece may grow the frame by half; past that it is clipped.
  const frameW = Math.max(widthIn, Math.min(faceW, widthIn * 1.5))
  const frameH = Math.max(heightIn, Math.min(faceH, heightIn * 1.5))
  const s = Math.min(DRAW_W / frameW, DRAW_H / frameH)

  const cx = GUTTER + DRAW_W / 2
  const dw = widthIn * s
  const dh = heightIn * s
  const pw = pass.acrossIn * s
  const ph = pass.uprightIn * s
  const tilted = pass.tiltDeg > 0
  const cy = tilted ? FLOOR - dh / 2 : FLOOR - ph / 2
  const labelX = Math.max(22, Math.min(cx - dw / 2, cx - (faceW * s) / 2) - 6)

  return (
    <figure className="acv-draw">
      <svg
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        role="img"
        aria-label={`Door opening ${widthIn} by ${heightIn} inches with the piece, ${Math.round(pass.acrossIn)} by ${Math.round(pass.uprightIn)} inches, drawn to the same scale.`}
      >
        <defs>
          <clipPath id={`bl-door-${uid}`}>
            <rect x="0" y={TOP - 8} width={VIEW_W} height={DRAW_H + 10} />
          </clipPath>
        </defs>
        <text className="acv-svg-text" x={4} y={12}>
          Door opening
        </text>
        <rect className="acv-svg-line" x={r1(cx - dw / 2)} y={r1(FLOOR - dh)} width={r1(dw)} height={r1(dh)} rx="3" />
        <text className="acv-svg-num" x={r1(labelX)} y={r1(FLOOR - dh / 2 + 4)} textAnchor="end">
          {heightIn}
        </text>
        <text className="acv-svg-num" x={r1(cx)} y={FLOOR + 17} textAnchor="middle">
          {widthIn} in
        </text>
        <line className="acv-svg-floor" x1={2} x2={VIEW_W - 2} y1={FLOOR} y2={FLOOR} />
        <g className={`acv-is-${status}`} clipPath={`url(#bl-door-${uid})`}>
          <rect
            className="acv-svg-piece"
            x={r1(cx - pw / 2)}
            y={r1(cy - ph / 2)}
            width={r1(pw)}
            height={r1(ph)}
            rx="1.5"
            transform={tilted ? `rotate(${-pass.tiltDeg} ${r1(cx)} ${r1(cy)})` : undefined}
          />
        </g>
      </svg>
    </figure>
  )
}
