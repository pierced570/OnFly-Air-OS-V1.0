/**
 * To-scale drawing of the door opening and the cabin cross-section, with the
 * freight piece laid over both. Drawn from the profile's numbers, never from a
 * picture, so what you see is what the fit check used.
 */
import { useId } from 'react'
import '@/styles/aircraft-visuals.css'
import { CONFIDENCE_LABEL, type AircraftProfile } from '@/domain/aircraftProfiles'
import { checkFit, type CargoPiece, type FitResult } from '@/domain/cargoFit'
import { FitStatusLine } from '@/components/aircraft/FitStatusLine'

type Props = {
  profile: AircraftProfile
  piece?: CargoPiece | null
  people?: number
  /** Pass a result you already have to skip a second check. */
  result?: FitResult | null
  /** Hide the words under the drawing where the parent prints them. */
  statusLine?: boolean
}

const VIEW_W = 340
const GUTTER = 36
const PANEL_W = 165
const DRAW_W = PANEL_W - GUTTER - 6
const DRAW_H = 118
const TOP = 24
const FLOOR_Y = TOP + DRAW_H
const VIEW_H = FLOOR_Y + 24

const r1 = (n: number) => Math.round(n * 10) / 10

export function DoorFitDiagram({ profile, piece, people, result, statusLine = true }: Props) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const fit = result === undefined ? checkFit(piece, profile, { people }) : result
  const door = fit?.usesAltDoor && profile.altDoor ? profile.altDoor : profile.door
  const cabin = profile.cabin
  const pass = fit?.pass ?? null

  const tilt = pass ? (pass.tiltDeg * Math.PI) / 180 : 0
  const faceW = pass ? pass.acrossIn * Math.cos(tilt) + pass.uprightIn * Math.sin(tilt) : 0
  const faceH = pass ? pass.acrossIn * Math.sin(tilt) + pass.uprightIn * Math.cos(tilt) : 0
  const insideW = pass ? (pass.turnedIn ? pass.acrossIn : pass.deepIn) : 0

  // One scale for both views. An oversize piece may grow the frame by half,
  // past that it is clipped so the door never shrinks to a dot.
  const baseW = Math.max(door.widthIn, cabin.widthIn)
  const baseH = Math.max(door.heightIn, cabin.heightIn)
  const frameW = Math.max(baseW, Math.min(Math.max(faceW, insideW), baseW * 1.5))
  const frameH = Math.max(baseH, Math.min(Math.max(faceH, pass?.uprightIn ?? 0), baseH * 1.5))
  const s = Math.min(DRAW_W / frameW, DRAW_H / frameH)

  const leftCx = GUTTER + DRAW_W / 2
  const rightX0 = PANEL_W + 10
  const rightCx = rightX0 + GUTTER + DRAW_W / 2

  const dw = door.widthIn * s
  const dh = door.heightIn * s
  const cw = cabin.widthIn * s
  const ch = cabin.heightIn * s
  const cr = Math.min(cw, ch) * 0.28
  const cx0 = rightCx - cw / 2
  const cabinPath = [
    `M${r1(cx0)} ${FLOOR_Y}`,
    `V${r1(FLOOR_Y - ch + cr)}`,
    `Q${r1(cx0)} ${r1(FLOOR_Y - ch)} ${r1(cx0 + cr)} ${r1(FLOOR_Y - ch)}`,
    `H${r1(cx0 + cw - cr)}`,
    `Q${r1(cx0 + cw)} ${r1(FLOOR_Y - ch)} ${r1(cx0 + cw)} ${r1(FLOOR_Y - ch + cr)}`,
    `V${FLOOR_Y}Z`,
  ].join('')

  const status = fit ? `acv-is-${fit.status}` : ''
  const pw = pass ? pass.acrossIn * s : 0
  const ph = pass ? pass.uprightIn * s : 0
  const tilted = !!pass && pass.tiltDeg > 0
  const pieceCy = tilted ? FLOOR_Y - dh / 2 : FLOOR_Y - ph / 2

  // Keep the height figures clear of an oversize piece.
  const doorLabelX = Math.max(22, Math.min(leftCx - dw / 2, pass ? leftCx - (faceW * s) / 2 : Infinity) - 6)
  const cabinLabelX = Math.max(rightX0 + 22, Math.min(cx0, pass ? rightCx - (insideW * s) / 2 : Infinity) - 6)

  const label = fit
    ? `${profile.name}: ${door.label.toLowerCase()} ${door.widthIn} by ${door.heightIn} inches, cabin ${cabin.widthIn} wide by ${cabin.heightIn} high. ${fit.reason}.`
    : `${profile.name}: ${door.label.toLowerCase()} ${door.widthIn} by ${door.heightIn} inches, cabin ${cabin.widthIn} wide by ${cabin.heightIn} high.`

  return (
    <figure className="acv-draw">
      <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} role="img" aria-label={label}>
        <defs>
          <clipPath id={`acv-clip-l-${uid}`}>
            <rect x="0" y={TOP - 6} width={PANEL_W} height={DRAW_H + 8} />
          </clipPath>
          <clipPath id={`acv-clip-r-${uid}`}>
            <rect x={rightX0} y={TOP - 6} width={PANEL_W} height={DRAW_H + 8} />
          </clipPath>
        </defs>

        <text className="acv-svg-text" x={GUTTER - 30} y={13}>
          {fit?.usesAltDoor ? 'Cargo-door version' : 'Door opening'}
        </text>
        <text className="acv-svg-text" x={rightX0 + GUTTER - 30} y={13}>
          Cabin, looking forward
        </text>

        {/* Door */}
        <rect
          className="acv-svg-line"
          x={r1(leftCx - dw / 2)}
          y={r1(FLOOR_Y - dh)}
          width={r1(dw)}
          height={r1(dh)}
          rx="3"
        />
        <text className="acv-svg-num" x={r1(doorLabelX)} y={r1(FLOOR_Y - dh / 2 + 4)} textAnchor="end">
          {door.heightIn}
        </text>
        <text className="acv-svg-num" x={r1(leftCx)} y={FLOOR_Y + 17} textAnchor="middle">
          {door.widthIn} in
        </text>

        {/* Cabin cross-section */}
        <path className="acv-svg-line" d={cabinPath} />
        <text className="acv-svg-num" x={r1(cabinLabelX)} y={r1(FLOOR_Y - ch / 2 + 4)} textAnchor="end">
          {cabin.heightIn}
        </text>
        <text className="acv-svg-num" x={r1(rightCx)} y={FLOOR_Y + 17} textAnchor="middle">
          {cabin.widthIn} in
        </text>

        {/* Floor */}
        <line className="acv-svg-floor" x1={GUTTER - 30} x2={PANEL_W - 2} y1={FLOOR_Y} y2={FLOOR_Y} />
        <line className="acv-svg-floor" x1={rightX0 + GUTTER - 30} x2={VIEW_W - 2} y1={FLOOR_Y} y2={FLOOR_Y} />

        {/* The piece, same scale */}
        {pass ? (
          <g className={status}>
            <g clipPath={`url(#acv-clip-l-${uid})`}>
              <rect
                className="acv-svg-piece"
                x={r1(leftCx - pw / 2)}
                y={r1(pieceCy - ph / 2)}
                width={r1(pw)}
                height={r1(ph)}
                rx="1.5"
                transform={tilted ? `rotate(${-pass.tiltDeg} ${r1(leftCx)} ${r1(pieceCy)})` : undefined}
              />
            </g>
            <g clipPath={`url(#acv-clip-r-${uid})`}>
              <rect
                className="acv-svg-piece"
                x={r1(rightCx - (insideW * s) / 2)}
                y={r1(FLOOR_Y - ph)}
                width={r1(insideW * s)}
                height={r1(ph)}
                rx="1.5"
              />
            </g>
          </g>
        ) : null}
      </svg>
      {fit && statusLine ? <FitStatusLine result={fit} /> : null}
      {!fit && profile.confidence === 'estimate' ? (
        <div className="acv-est">{CONFIDENCE_LABEL.estimate}</div>
      ) : null}
    </figure>
  )
}
