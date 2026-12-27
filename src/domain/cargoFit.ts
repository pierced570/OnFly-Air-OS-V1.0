/**
 * Will it fit through the door? Pure TypeScript.
 *
 * Takes one freight piece (inches and pounds) and an aircraft profile and says
 * fits / tight / does not fit, with the reason in plain words.
 *
 * This is a planning check on typical sizes, not a load plan. The operator's
 * word on their own aircraft always wins.
 */

import {
  AIRCRAFT_PROFILES,
  profileForClass,
  type AircraftProfile,
  type DoorSpec,
} from '@/domain/aircraftProfiles'
import { AIRCRAFT_CLASSES, type AircraftClass } from '@/domain/operatorDirectory'

/** Each person on board counts this much against payload, bag included. */
export const PERSON_WITH_BAG_LB = 200

/** Less room than this at the door is "tight", not "fits". */
export const DOOR_CLEARANCE_IN = 2

/** Taken off the cabin length when it was measured from the instrument panel. */
export const COCKPIT_ROW_IN = 48

/** Over typical payload by up to this share is "tight"; more is "does not fit". */
export const PAYLOAD_TIGHT_FRACTION = 0.1

/** A piece within this share of the longest that will turn in is "tight". */
export const TURN_IN_TIGHT_FRACTION = 0.1

export type FitStatus = 'fits' | 'tight' | 'no'

export interface CargoPiece {
  lengthIn: number
  widthIn: number
  heightIn: number
  /** Weight of one piece. Leave out to skip the payload check. */
  weightLb?: number
  /** How many identical pieces. Default 1. */
  count?: number
  /** True = the height must stay vertical. */
  keepUpright?: boolean
}

export interface DoorPass {
  door: 'main' | 'alt'
  /** Piece size across the door opening. */
  acrossIn: number
  /** Piece size standing up. */
  uprightIn: number
  /** Piece size going in through the door. */
  deepIn: number
  /** How the piece stands compared with the sizes as entered. */
  standing: 'upright' | 'on its side' | 'on end'
  /** Degrees of tilt in the door opening. 0 unless it only passes on the diagonal. */
  tiltDeg: number
  /** True when it is longer than the cabin is wide and has to be angled in. */
  turnedIn: boolean
}

export interface FitResult {
  status: FitStatus
  /** One plain sentence, no full stop. */
  reason: string
  doorStatus: FitStatus
  payloadStatus: FitStatus | 'unknown'
  /** Smallest room to spare at the door in inches; negative = too big by that much. */
  marginIn: number
  /** Typical payload minus freight and people; negative = over. Null when no weight was given. */
  payloadMarginLb: number | null
  freightLb: number
  peopleLb: number
  /** How the piece goes through (the closest attempt when it does not fit). */
  pass: DoorPass
  /** True when it only works through the wider door some aircraft of the type have. */
  usesAltDoor: boolean
  /** True when the aircraft sizes behind this answer are an estimate. */
  estimate: boolean
}

export interface FitOptions {
  /** People on board. Each counts PERSON_WITH_BAG_LB against payload. */
  people?: number
}

type Problem =
  | { kind: 'tall-door' | 'wide-door' | 'tall-cabin' | 'long-turn' | 'long-cabin'; overIn: number }

interface Attempt {
  status: FitStatus
  marginIn: number
  problem: Problem | null
  pass: DoorPass
  /** Why a passing attempt is only tight. */
  tightBecause: 'tilt' | 'clearance' | 'turn' | null
}

const pos = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0

/** True when the three sizes are usable numbers. */
export function pieceHasSizes(piece: Partial<CargoPiece> | null | undefined): piece is CargoPiece {
  return !!piece && pos(piece.lengthIn) && pos(piece.widthIn) && pos(piece.heightIn)
}

/** Build a piece from form text. Null until all three sizes are filled in. */
export function pieceFromInputs(input: {
  length?: string | number | null
  width?: string | number | null
  height?: string | number | null
  weight?: string | number | null
  keepUpright?: boolean
}): CargoPiece | null {
  const num = (v: string | number | null | undefined) => {
    const n = typeof v === 'number' ? v : Number.parseFloat(String(v ?? '').replace(/,/g, ''))
    return Number.isFinite(n) && n > 0 ? n : null
  }
  const l = num(input.length)
  const w = num(input.width)
  const h = num(input.height)
  if (l == null || w == null || h == null) return null
  const weight = num(input.weight)
  return {
    lengthIn: l,
    widthIn: w,
    heightIn: h,
    ...(weight != null ? { weightLb: weight } : {}),
    ...(input.keepUpright ? { keepUpright: true } : {}),
  }
}

/** Cabin length freight can use. */
export function usableCabinLengthIn(profile: AircraftProfile): number {
  return profile.cabin.lengthIn - (profile.cabin.includesCockpit ? COCKPIT_ROW_IN : 0)
}

/**
 * Longest piece of thickness `acrossIn` that can be angled in through a door
 * `doorWidthIn` wide into a cabin `cabinWidthIn` wide. The piece is fed in at
 * the flattest angle the door allows until its nose reaches the far wall.
 */
export function turnInLimitIn(acrossIn: number, doorWidthIn: number, cabinWidthIn: number): number {
  if (acrossIn >= doorWidthIn) return cabinWidthIn
  const sin = acrossIn / doorWidthIn
  const cos = Math.sqrt(1 - sin * sin)
  return Math.max(cabinWidthIn, (cabinWidthIn - acrossIn * cos) / sin)
}

/**
 * Can a p × q face pass a w × h opening when tilted? Returns the tilt in
 * degrees that leaves the most room, and that room (negative = no).
 */
export function bestTilt(p: number, q: number, w: number, h: number): { deg: number; slackIn: number } {
  let best = { deg: 0, slackIn: Math.min(w - p, h - q) }
  for (let deg = 0.5; deg < 90; deg += 0.5) {
    const t = (deg * Math.PI) / 180
    const across = p * Math.cos(t) + q * Math.sin(t)
    const up = p * Math.sin(t) + q * Math.cos(t)
    const slack = Math.min(w - across, h - up)
    if (slack > best.slackIn) best = { deg, slackIn: slack }
  }
  return best
}

const STANDING = ['on end', 'on its side', 'upright'] as const

/** [across, upright, deep] as indexes into [length, width, height]; upright-as-entered first. */
const ORIENTATIONS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 2, 0],
  [0, 2, 1],
  [0, 1, 2],
  [2, 1, 0],
  [1, 0, 2],
  [2, 0, 1],
]

function attempt(
  dims: readonly [number, number, number],
  o: readonly [number, number, number],
  door: DoorSpec,
  which: 'main' | 'alt',
  profile: AircraftProfile,
  keepUpright: boolean,
): Attempt {
  const a = dims[o[0]]
  const v = dims[o[1]]
  const d = dims[o[2]]
  const cabin = profile.cabin
  const pass: DoorPass = {
    door: which,
    acrossIn: a,
    uprightIn: v,
    deepIn: d,
    standing: STANDING[o[1]],
    tiltDeg: 0,
    turnedIn: false,
  }
  const problems: Problem[] = []
  let tightBecause: Attempt['tightBecause'] = null

  if (v > cabin.heightIn) problems.push({ kind: 'tall-cabin', overIn: v - cabin.heightIn })

  const spareAcross = door.widthIn - a
  const spareUp = door.heightIn - v
  let margin = Math.min(spareAcross, spareUp)
  if (margin < 0) {
    const tilt = keepUpright ? null : bestTilt(a, v, door.widthIn, door.heightIn)
    if (tilt && tilt.slackIn >= 0 && d <= cabin.widthIn) {
      pass.tiltDeg = tilt.deg
      margin = tilt.slackIn
      tightBecause = 'tilt'
    } else if (-spareUp >= -spareAcross) {
      problems.push({ kind: 'tall-door', overIn: -spareUp })
    } else {
      problems.push({ kind: 'wide-door', overIn: -spareAcross })
    }
  }

  if (d > cabin.widthIn) {
    const usable = usableCabinLengthIn(profile)
    const turn = turnInLimitIn(a, door.widthIn, cabin.widthIn)
    const limit = Math.min(turn, usable)
    if (d > limit) {
      problems.push({ kind: usable < turn ? 'long-cabin' : 'long-turn', overIn: d - limit })
    } else {
      pass.turnedIn = true
      if (d > limit * (1 - TURN_IN_TIGHT_FRACTION) && !tightBecause) tightBecause = 'turn'
    }
  }

  if (problems.length > 0) {
    const worst = problems.reduce((x, y) => (y.overIn > x.overIn ? y : x))
    return { status: 'no', marginIn: -worst.overIn, problem: worst, pass, tightBecause: null }
  }
  if (!tightBecause && margin < DOOR_CLEARANCE_IN) tightBecause = 'clearance'
  return { status: tightBecause ? 'tight' : 'fits', marginIn: margin, problem: null, pass, tightBecause }
}

const RANK: Record<FitStatus, number> = { fits: 2, tight: 1, no: 0 }

function better(x: Attempt, y: Attempt): boolean {
  if (RANK[x.status] !== RANK[y.status]) return RANK[x.status] > RANK[y.status]
  if (x.status === 'tight' && (x.tightBecause === 'tilt') !== (y.tightBecause === 'tilt')) {
    return y.tightBecause === 'tilt'
  }
  if (x.status !== 'no') {
    if (x.pass.turnedIn !== y.pass.turnedIn) return !x.pass.turnedIn
    // A piece that goes in the way it was entered beats one laid over for more room.
    const xUp = x.pass.standing === 'upright'
    const yUp = y.pass.standing === 'upright'
    if (xUp !== yUp) return xUp
  }
  return x.marginIn > y.marginIn
}

function bestAttempt(
  piece: CargoPiece,
  door: DoorSpec,
  which: 'main' | 'alt',
  profile: AircraftProfile,
): Attempt {
  const dims = [piece.lengthIn, piece.widthIn, piece.heightIn] as const
  const keepUpright = piece.keepUpright === true
  let best: Attempt | null = null
  for (const o of ORIENTATIONS) {
    if (keepUpright && o[1] !== 2) continue
    const next = attempt(dims, o, door, which, profile, keepUpright)
    if (!best || better(next, best)) best = next
  }
  return best as Attempt
}

const up = (n: number) => Math.max(1, Math.ceil(n - 1e-9))
const lb = (n: number) => Math.round(n).toLocaleString('en-US')

function doorReason(at: Attempt, keepUpright: boolean): string {
  const { pass } = at
  if (at.problem) {
    const n = up(at.problem.overIn)
    const asEntered = keepUpright || pass.standing === 'upright'
    switch (at.problem.kind) {
      case 'tall-door':
        return asEntered ? `${n} in too tall for the door` : `${n} in too big for the door any way round`
      case 'wide-door':
        return asEntered ? `${n} in too wide for the door` : `${n} in too big for the door any way round`
      case 'tall-cabin':
        return `${n} in too tall for the cabin`
      case 'long-cabin':
        return `${n} in too long for the cabin`
      case 'long-turn':
        return `About ${n} in too long to turn in through the door`
    }
  }
  const spare = Math.floor(at.marginIn + 1e-9)
  const room = spare < 1 ? 'under 1 in to spare' : `${spare} in to spare`
  if (at.tightBecause === 'tilt') return 'Only goes through the door tilted on the diagonal'
  if (at.tightBecause === 'turn') return 'Has to be angled in, and it is close to the longest piece that will turn'
  if (at.tightBecause === 'clearance') return `Tight at the door — ${room}`
  if (pass.turnedIn) return `Fits — angled in through the door, ${room}`
  if (pass.standing !== 'upright') return `Fits ${pass.standing}, ${room} at the door`
  return `Fits the door with ${room}`
}

/** How many identical pieces sit on the cabin floor without stacking. */
function floorCapacity(pass: DoorPass, profile: AircraftProfile): number {
  const usable = usableCabinLengthIn(profile)
  const width = profile.cabin.widthIn
  const lay = (along: number, across: number) =>
    across > width || along > usable ? 0 : Math.floor(width / across) * Math.floor(usable / along)
  const [x, y] = pass.turnedIn ? [pass.deepIn, pass.acrossIn] : [pass.acrossIn, pass.deepIn]
  return Math.max(lay(x, y), lay(y, x))
}

const worse = (a: FitStatus, b: FitStatus): FitStatus => (RANK[a] <= RANK[b] ? a : b)

/**
 * Check one piece against one aircraft profile.
 * Returns null until the piece has all three sizes.
 */
export function checkFit(
  piece: CargoPiece | null | undefined,
  profile: AircraftProfile,
  opts: FitOptions = {},
): FitResult | null {
  if (!pieceHasSizes(piece)) return null
  const keepUpright = piece.keepUpright === true
  const count = pos(piece.count) ? Math.floor(piece.count) : 1
  const people = pos(opts.people) ? Math.floor(opts.people) : 0

  let at = bestAttempt(piece, profile.door, 'main', profile)
  let usesAltDoor = false
  let altNote = ''
  if (at.status === 'no' && profile.altDoor) {
    const alt = bestAttempt(piece, profile.altDoor, 'alt', profile)
    if (alt.status !== 'no') {
      const d = profile.altDoor
      altNote = `Needs the ${d.label.toLowerCase()} (${d.widthIn} × ${d.heightIn} in) — only on ${d.when}`
      at = alt
      usesAltDoor = true
    }
  }

  let doorStatus: FitStatus = usesAltDoor ? 'tight' : at.status
  let reason = usesAltDoor ? altNote : doorReason(at, keepUpright)

  if (doorStatus !== 'no' && count > 1) {
    const room = floorCapacity(at.pass, profile)
    if (room < count) {
      doorStatus = 'no'
      reason =
        room === 0
          ? 'Goes through the door but will not sit on the cabin floor'
          : `One goes in, but only ${room} of ${count} fit on the floor without stacking`
    }
  }

  const peopleLb = people * PERSON_WITH_BAG_LB
  const freightLb = pos(piece.weightLb) ? piece.weightLb * count : 0
  let payloadStatus: FitResult['payloadStatus'] = 'unknown'
  let payloadMarginLb: number | null = null
  if (freightLb > 0) {
    payloadMarginLb = profile.payloadLb - freightLb - peopleLb
    payloadStatus =
      payloadMarginLb >= 0
        ? 'fits'
        : -payloadMarginLb <= profile.payloadLb * PAYLOAD_TIGHT_FRACTION
          ? 'tight'
          : 'no'
  }

  let status = doorStatus
  if (payloadStatus !== 'unknown') status = worse(status, payloadStatus)

  if (doorStatus !== 'no' && payloadMarginLb != null && payloadMarginLb < 0) {
    const who = people > 0 ? ` with ${people} passenger${people === 1 ? '' : 's'}` : ''
    const over = `${lb(-payloadMarginLb)} lb over typical payload${who}`
    if (payloadStatus === 'no') reason = `Fits the door, but ${over}`
    else if (doorStatus === 'tight') reason = `${reason}; ${over}`
    else reason = `Fits the door, ${over}`
  }

  return {
    status,
    reason,
    doorStatus,
    payloadStatus,
    marginIn: at.marginIn,
    payloadMarginLb,
    freightLb,
    peopleLb,
    pass: at.pass,
    usesAltDoor,
    estimate: profile.confidence === 'estimate',
  }
}

export const FIT_LABEL: Record<FitStatus, string> = {
  fits: 'Fits',
  tight: 'Tight',
  no: 'Does not fit',
}

/**
 * The status word and the rest of the sentence, without saying "Fits" twice:
 * "Fits" + " the door with 2 in to spare", "Does not fit" + " — 7 in too tall for the door".
 */
export function fitSentence(result: Pick<FitResult, 'status' | 'reason'>): { lead: string; rest: string } {
  const lead = FIT_LABEL[result.status]
  if (result.reason.startsWith(lead)) return { lead, rest: result.reason.slice(lead.length) }
  const first = result.reason.charAt(0)
  const rest = /[A-Z]/.test(first) ? first.toLowerCase() + result.reason.slice(1) : result.reason
  return { lead, rest: ` — ${rest}` }
}

/** The biggest box that goes straight in through the main door with room to spare. */
export function largestBoxIn(profile: AircraftProfile): {
  acrossIn: number
  tallIn: number
  deepIn: number
} {
  return {
    acrossIn: Math.max(0, profile.door.widthIn - DOOR_CLEARANCE_IN),
    tallIn: Math.max(0, Math.min(profile.door.heightIn, profile.cabin.heightIn) - DOOR_CLEARANCE_IN),
    deepIn: Math.max(0, profile.cabin.widthIn - DOOR_CLEARANCE_IN),
  }
}

/** "about 47 × 48 × 60 in" — across the door × tall × deep. */
export function largestBoxLine(profile: AircraftProfile): string {
  const b = largestBoxIn(profile)
  return `about ${b.acrossIn} × ${b.tallIn} × ${b.deepIn} in`
}

export interface ProfileFit {
  profile: AircraftProfile
  result: FitResult
}

/** Check one piece against several profiles, in the order given. */
export function fitForProfiles(
  piece: CargoPiece | null | undefined,
  profiles: readonly AircraftProfile[],
  opts: FitOptions = {},
): ProfileFit[] {
  const out: ProfileFit[] = []
  for (const profile of profiles) {
    const result = checkFit(piece, profile, opts)
    if (result) out.push({ profile, result })
  }
  return out
}

export interface ClassFit {
  cls: AircraftClass
  /** fits = at least one type fits; tight = none fit but some are tight; no = none. */
  status: FitStatus
  fits: ProfileFit[]
  tight: ProfileFit[]
  no: ProfileFit[]
  total: number
}

/** The type profiles that stand for a class (the class stand-in when it has no types). */
export function profilesOfClass(cls: AircraftClass): AircraftProfile[] {
  const types = AIRCRAFT_PROFILES.filter((p) => p.cls === cls)
  return types.length > 0 ? types : [profileForClass(cls)]
}

/** One row per aircraft class: which of its types fit, are tight, or do not fit. */
export function fitByClass(
  piece: CargoPiece | null | undefined,
  opts: FitOptions = {},
  classes: readonly AircraftClass[] = AIRCRAFT_CLASSES,
): ClassFit[] {
  if (!pieceHasSizes(piece)) return []
  return classes.map((cls) => {
    const all = fitForProfiles(piece, profilesOfClass(cls), opts)
    const fits = all.filter((x) => x.result.status === 'fits')
    const tight = all.filter((x) => x.result.status === 'tight')
    const no = all.filter((x) => x.result.status === 'no')
    const status: FitStatus = fits.length > 0 ? 'fits' : tight.length > 0 ? 'tight' : 'no'
    return { cls, status, fits, tight, no, total: all.length }
  })
}
