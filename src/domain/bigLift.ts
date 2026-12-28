/**
 * Big lift — who to call when the freight is too big for the usual aircraft
 * (747, C-130, DC-9, Shorts …). Pure TypeScript. Staff screens only: the pack
 * holds named contacts and operators' prices, so nothing here may be imported
 * by a client, operator or public page.
 *
 * What this does:
 *   - one search over aircraft, operator and person (`searchBigLift`)
 *   - a load summary from the form (pieces, total weight, longest piece)
 *   - "fits / tight / does not fit" where the carrier sheet gives a door size
 *     or a max load, and "ask" where it does not — it never fills a gap
 *   - one plain email draft per carrier, for a person to send
 *
 * Nothing here calls, texts or emails anyone.
 */

import { DateTime } from 'luxon'
import packJson from '@/fixtures/big_lift.json'
import type { AircraftProfile } from '@/domain/aircraftProfiles'
import { isHeavyCargoGroup, normalizeOperatorName, type BasePriorityList } from '@/domain/basePriority'
import { checkFit, DOOR_CLEARANCE_IN, type DoorPass, type FitStatus } from '@/domain/cargoFit'
import type { CallLogEntry } from '@/domain/operatorFinder'
import {
  bigLiftKey,
  bigLiftShortName,
  parseBigLiftEmails,
  parseBigLiftPhone,
  type BigLiftCarrier,
  type BigLiftLimits,
  type BigLiftPack,
  type BigLiftPhone,
} from '@/domain/bigLiftParse'

export type { BigLiftCarrier, BigLiftLimits, BigLiftPack, BigLiftPhone }
export { bigLiftShortName }

export const BIG_LIFT_PACK = packJson as unknown as BigLiftPack
export const BIG_LIFT_CARRIERS: readonly BigLiftCarrier[] = BIG_LIFT_PACK.carriers

const lb = (n: number) => Math.round(n).toLocaleString('en-US')
const digitsOf = (s: string) => s.replace(/\D/g, '')

// ---------------------------------------------------------------------------
// What staff add on top of the pack
// ---------------------------------------------------------------------------

export type BigLiftOwnerFields = {
  /** A phone number a person typed in. Shown first; the sheet's numbers stay. */
  phone?: string
  /** Numbers a person reached someone on, by digits. */
  confirmed?: Record<string, { by: string; at: string }>
}

export type BigLiftOverlay = Record<string, BigLiftOwnerFields>

export type BigLiftCardPhone = BigLiftPhone & {
  digits: string
  /** True when a person typed this number in on the screen. */
  fromStaff: boolean
  confirmed: boolean
  confirmedBy: string
  confirmedAt: string
}

export type BigLiftCard = Omit<BigLiftCarrier, 'phones'> & {
  phones: BigLiftCardPhone[]
  /** True once any number on the card was confirmed after a real call. */
  phoneConfirmed: boolean
}

/**
 * The pack with staff's own fields laid over it. A confirmation belongs to
 * one number: when the sheet's number changes, the card goes back to
 * "phone not confirmed".
 */
export function applyBigLiftOverlay(
  carriers: readonly BigLiftCarrier[],
  overlay: BigLiftOverlay,
): BigLiftCard[] {
  return carriers.map((c) => {
    const own = overlay[c.key] ?? {}
    const list: Array<BigLiftPhone & { fromStaff: boolean }> = c.phones.map((p) => ({ ...p, fromStaff: false }))
    const typed = own.phone ? parseBigLiftPhone(own.phone) : null
    if (typed && !list.some((p) => digitsOf(p.number) === digitsOf(typed.number))) {
      list.unshift({ ...typed, fromStaff: true })
    }
    const phones: BigLiftCardPhone[] = list.map((p, i) => {
      const digits = digitsOf(p.number)
      const mark = own.confirmed?.[digits]
      const fromFile = !p.fromStaff && c.phoneConfirmed && i === list.findIndex((x) => !x.fromStaff)
      return {
        ...p,
        digits,
        confirmed: !!mark || fromFile,
        confirmedBy: mark?.by ?? (fromFile ? 'Carrier sheet' : ''),
        confirmedAt: mark?.at ?? '',
      }
    })
    return { ...c, phones, phoneConfirmed: phones.some((p) => p.confirmed) }
  })
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export type BigLiftSearchHit = {
  /** Operator name. */
  title: string
  /** Aircraft and who to call. */
  subtitle: string
  /** Main phone as written, or '' when the sheet has none. */
  phone: string
  /** Link that opens the Big lift tab on this carrier. */
  href: string
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')

/** Carriers whose aircraft, operator name or contact match every word typed. */
export function filterBigLift<T extends BigLiftCarrier | BigLiftCard>(
  query: string,
  carriers: readonly T[],
): T[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return [...carriers]
  return carriers.filter((c) => {
    const text = `${c.aircraft} ${c.operator} ${c.whoToCall}`.toLowerCase()
    const tight = squash(text)
    const phones = c.phones.map((p) => digitsOf(p.number)).join(' ')
    return words.every((w) => {
      if (text.includes(w)) return true
      const sw = squash(w)
      if (sw && tight.includes(sw)) return true
      return /^\d{4,}$/.test(sw) && phones.includes(sw)
    })
  })
}

export function bigLiftHref(carrier: Pick<BigLiftCarrier, 'operator'>): string {
  return `/network?tab=biglift&q=${encodeURIComponent(bigLiftShortName(carrier.operator))}`
}

/**
 * One-box lookup: type an aircraft ("C-130", "747"), an operator or a person.
 * Empty query returns nothing.
 */
export function searchBigLift(
  query: string,
  carriers: readonly BigLiftCarrier[] = BIG_LIFT_CARRIERS,
): BigLiftSearchHit[] {
  if (!query.trim()) return []
  return filterBigLift(query, carriers).map((c) => ({
    title: bigLiftShortName(c.operator),
    subtitle: [c.aircraft, c.whoToCall].filter(Boolean).join(' · '),
    phone: c.phones[0]?.number ?? '',
    href: bigLiftHref(c),
  }))
}

// ---------------------------------------------------------------------------
// The load
// ---------------------------------------------------------------------------

export const MAX_PIECES = 12

/** Form text for one piece. Inches and pounds. */
export type BigLiftPieceDraft = {
  length: string
  width: string
  height: string
  weight: string
  /** True = it may be laid on its side or end. False = it must stay upright. */
  canTip: boolean
}

export type BigLiftLoadDraft = {
  pieces: BigLiftPieceDraft[]
  /** Airport codes. */
  pickup: string
  dropoff: string
  /** ISO UTC, or '' when not set. */
  readyUtc: string
}

export const EMPTY_PIECE: BigLiftPieceDraft = { length: '', width: '', height: '', weight: '', canTip: false }

export const EMPTY_LOAD: BigLiftLoadDraft = { pieces: [{ ...EMPTY_PIECE }], pickup: '', dropoff: '', readyUtc: '' }

export type BigLiftPiece = {
  /** Position in the form, from 1. */
  n: number
  lengthIn: number
  widthIn: number
  heightIn: number
  weightLb: number | null
  canTip: boolean
}

const positive = (v: string): number | null => {
  const n = Number.parseFloat(String(v ?? '').replace(/,/g, ''))
  return Number.isFinite(n) && n > 0 ? n : null
}

/** The pieces that have all three sizes. */
export function piecesFromDraft(draft: Pick<BigLiftLoadDraft, 'pieces'>): BigLiftPiece[] {
  const out: BigLiftPiece[] = []
  draft.pieces.forEach((p, i) => {
    const l = positive(p.length)
    const w = positive(p.width)
    const h = positive(p.height)
    if (l == null || w == null || h == null) return
    out.push({ n: i + 1, lengthIn: l, widthIn: w, heightIn: h, weightLb: positive(p.weight), canTip: p.canTip })
  })
  return out
}

export type LoadSummary = {
  /** Rows in the form. */
  pieceCount: number
  /** Rows with all three sizes. */
  sizedCount: number
  /** Sum of the weights typed in, sized or not. */
  totalWeightLb: number
  /** Rows without a weight. */
  weightMissing: number
  /** Longest side of any piece, and which piece. */
  longestIn: number | null
  longestPiece: number | null
  heaviestLb: number | null
}

export function summarizeLoad(draft: Pick<BigLiftLoadDraft, 'pieces'>): LoadSummary {
  let total = 0
  let missing = 0
  let longest: number | null = null
  let longestPiece: number | null = null
  let heaviest: number | null = null
  draft.pieces.forEach((p, i) => {
    const w = positive(p.weight)
    if (w == null) missing++
    else {
      total += w
      if (heaviest == null || w > heaviest) heaviest = w
    }
    for (const side of [positive(p.length), positive(p.width), positive(p.height)]) {
      if (side != null && (longest == null || side > longest)) {
        longest = side
        longestPiece = i + 1
      }
    }
  })
  return {
    pieceCount: draft.pieces.length,
    sizedCount: piecesFromDraft(draft).length,
    totalWeightLb: total,
    weightMissing: missing,
    longestIn: longest,
    longestPiece,
    heaviestLb: heaviest,
  }
}

/** "312 in (26 ft)" — feet only once it is a useful number. */
export function inchesLine(inches: number): string {
  const whole = Math.round(inches * 10) / 10
  if (inches < 48) return `${whole} in`
  const ft = Math.floor(inches / 12)
  const rem = Math.round(inches - ft * 12)
  return rem === 0 || rem === 12 ? `${whole} in (${rem === 12 ? ft + 1 : ft} ft)` : `${whole} in (${ft} ft ${rem} in)`
}

/** "3 pieces, 12,400 lb, longest 312 in" — for the call log and the strip. */
export function loadLine(s: LoadSummary): string {
  const parts = [`${s.pieceCount} piece${s.pieceCount === 1 ? '' : 's'}`]
  if (s.totalWeightLb > 0) parts.push(`${lb(s.totalWeightLb)} lb${s.weightMissing > 0 ? ' so far' : ''}`)
  if (s.longestIn != null) parts.push(`longest ${Math.round(s.longestIn)} in`)
  return parts.join(', ')
}

// ---------------------------------------------------------------------------
// Ready time — stored as UTC, typed in the pickup airport's clock
// ---------------------------------------------------------------------------

/** `datetime-local` text in the pickup's zone (UTC when the zone is unknown) → ISO UTC. */
export function readyInputToUtc(local: string, tz: string | null | undefined): string {
  if (!local.trim()) return ''
  const dt = DateTime.fromISO(local, { zone: tz || 'utc' })
  return dt.isValid ? (dt.toUTC().toISO({ suppressMilliseconds: true }) ?? '') : ''
}

/** ISO UTC → `datetime-local` text in the pickup's zone. */
export function readyUtcToInput(utcIso: string, tz: string | null | undefined): string {
  if (!utcIso) return ''
  const dt = DateTime.fromISO(utcIso, { zone: 'utc' }).setZone(tz || 'utc')
  return dt.isValid ? dt.toFormat("yyyy-LL-dd'T'HH:mm") : ''
}

/** "Mon Dec 28, 2:00 PM PST (2200Z)". Without a zone: "Mon Dec 28, 2200Z". */
export function readyLine(utcIso: string, tz: string | null | undefined): string {
  if (!utcIso) return ''
  const utc = DateTime.fromISO(utcIso, { zone: 'utc' })
  if (!utc.isValid) return ''
  const zulu = utc.toFormat("HHmm'Z'")
  if (!tz) return `${utc.toFormat('ccc LLL d')}, ${zulu}`
  const local = utc.setZone(tz)
  if (!local.isValid) return `${utc.toFormat('ccc LLL d')}, ${zulu}`
  const sameDay = local.toFormat('yyyy-LL-dd') === utc.toFormat('yyyy-LL-dd')
  return `${local.toFormat('ccc LLL d, h:mm a ZZZZ')} (${sameDay ? '' : `${utc.toFormat('LLL d')} `}${zulu})`
}

// ---------------------------------------------------------------------------
// Does it look like it goes?
// ---------------------------------------------------------------------------

export type BigLiftFitStatus = FitStatus | 'ask'

export const BIG_LIFT_FIT_LABEL: Record<BigLiftFitStatus, string> = {
  fits: 'Fits',
  tight: 'Tight',
  no: 'Does not fit',
  ask: 'Ask',
}

/** Within this share of a stated max load is "tight". Over it is "does not fit". */
export const MAX_LOAD_TIGHT_FRACTION = 0.1

export type BigLiftCheck = {
  what: 'weight' | 'door' | 'height' | 'length'
  status: FitStatus
  /** One plain sentence, no full stop. */
  text: string
}

export type BigLiftFit = {
  status: BigLiftFitStatus
  /** Word for the chip. "Ask" unless the gap is on our side ("Add weights"). */
  label: string
  /** Plain sentences, ready to print. */
  reason: string
  checks: BigLiftCheck[]
  /** What the sheet does not give — things to ask on the call. */
  ask: string[]
  /** The aircraft the numbers are for, when the sheet names one. */
  appliesTo: string
  /** How the tightest piece meets the door, for the picture. */
  door: { piece: BigLiftPiece; pass: DoorPass; status: FitStatus; widthIn: number; heightIn: number } | null
}

const RANK: Record<FitStatus, number> = { fits: 2, tight: 1, no: 0 }
const worse = (a: FitStatus, b: FitStatus): FitStatus => (RANK[a] <= RANK[b] ? a : b)

/** A profile that is only a door: the sheet gives no cabin, so the cabin never limits. */
function doorOnlyProfile(door: { widthIn: number; heightIn: number }): AircraftProfile {
  return {
    id: 'big-lift-door',
    name: 'Door on the carrier sheet',
    cls: 'Other prop',
    typeCodes: [],
    match: [],
    seats: 0,
    door: { label: 'Cargo door', widthIn: door.widthIn, heightIn: door.heightIn },
    cabin: { lengthIn: Infinity, widthIn: Infinity, heightIn: Infinity },
    payloadLb: 0,
    payloadConfidence: 'published',
    picture: { outline: '', kind: 'drawn' },
    source: 'Big lift carrier sheet',
    confidence: 'published',
  }
}

const sentence = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)

/**
 * Compare the load with what the carrier sheet says about this carrier.
 * Null when there is nothing typed in to check.
 *
 *   - any check fails                         → does not fit, and why
 *   - door size AND max load both on the sheet → fits / tight
 *   - anything missing                        → ask, listing what passed and what to ask
 */
export function bigLiftFit(
  carrier: Pick<BigLiftCarrier, 'limits' | 'limitText'>,
  pieces: readonly BigLiftPiece[],
): BigLiftFit | null {
  if (pieces.length === 0) return null
  const limits = carrier.limits
  if (!limits) {
    return {
      status: 'ask',
      label: BIG_LIFT_FIT_LABEL.ask,
      reason: carrier.limitText
        ? `The sheet only says "${carrier.limitText}" — no door size or max load to check against.`
        : 'No door size or max load on the sheet.',
      checks: [],
      ask: ['Door size', 'Max load'],
      appliesTo: '',
      door: null,
    }
  }

  const many = pieces.length > 1
  const checks: BigLiftCheck[] = []
  const ask: string[] = []
  let door: BigLiftFit['door'] = null
  let weightsMissing = false

  // Door: every piece through the opening, using the same check as the aircraft guide.
  if (limits.door) {
    const profile = doorOnlyProfile(limits.door)
    let worst: { piece: BigLiftPiece; status: FitStatus; reason: string; marginIn: number; pass: DoorPass } | null = null
    for (const piece of pieces) {
      const r = checkFit(
        { lengthIn: piece.lengthIn, widthIn: piece.widthIn, heightIn: piece.heightIn, keepUpright: !piece.canTip },
        profile,
      )
      if (!r) continue
      let status = r.doorStatus
      let reason = r.reason
      // Longer than the door is wide: it has to turn once inside, and the sheet gives no cabin size.
      if (status !== 'no' && r.pass.deepIn > limits.door.widthIn) {
        status = worse(status, 'tight')
        reason = `Goes through the door, but at ${Math.round(r.pass.deepIn)} in long it has to turn inside — the sheet gives no cabin size`
      }
      if (!worst || RANK[status] < RANK[worst.status] || (status === worst.status && r.marginIn < worst.marginIn)) {
        worst = { piece, status, reason, marginIn: r.marginIn, pass: r.pass }
      }
    }
    if (worst) {
      const size = `${limits.door.widthIn} × ${limits.door.heightIn} in door`
      const who = many ? `Piece ${worst.piece.n}: ` : ''
      const text =
        worst.status === 'fits' && many
          ? `All ${pieces.length} pieces go through the ${size}; the closest has ${Math.floor(worst.marginIn)} in to spare`
          : `${who}${worst.reason} (${size})`
      checks.push({ what: 'door', status: worst.status, text })
      door = {
        piece: worst.piece,
        pass: worst.pass,
        status: worst.status,
        widthIn: limits.door.widthIn,
        heightIn: limits.door.heightIn,
      }
    }
  } else {
    ask.push(limits.maxHeightIn != null ? 'Door width' : 'Door size')
  }

  // A stated max height, when that is all the sheet gives about the opening.
  if (limits.maxHeightIn != null) {
    const max = limits.maxHeightIn
    let worst: { piece: BigLiftPiece; status: FitStatus; standing: number; laidOver: boolean } | null = null
    for (const piece of pieces) {
      const lowest = Math.min(piece.lengthIn, piece.widthIn, piece.heightIn)
      const standing = piece.canTip ? lowest : piece.heightIn
      const status: FitStatus = standing > max ? 'no' : max - standing < DOOR_CLEARANCE_IN ? 'tight' : 'fits'
      const laidOver = piece.canTip && piece.heightIn > max && standing <= max
      const beats =
        !worst ||
        RANK[status] < RANK[worst.status] ||
        (status === worst.status && max - standing < max - worst.standing)
      if (beats) worst = { piece, status, standing, laidOver }
    }
    if (worst) {
      const who = many ? `Piece ${worst.piece.n} ` : 'It '
      const text =
        worst.status === 'no'
          ? `${who}stands ${Math.round(worst.standing)} in — ${Math.ceil(worst.standing - max)} in over their ${max} in max height`
          : worst.status === 'tight'
            ? `${who}stands ${Math.round(worst.standing)} in, under 2 in below their ${max} in max height`
            : worst.laidOver
              ? `Under their ${max} in max height only laid over`
              : `Under their ${max} in max height`
      checks.push({ what: 'height', status: worst.laidOver && worst.status === 'fits' ? 'tight' : worst.status, text })
    }
  }

  // A longest piece the carrier mentioned.
  if (limits.maxLengthIn != null) {
    const max = limits.maxLengthIn
    const about = limits.lengthIsApprox ? 'about ' : ''
    let longest = 0
    let which = 0
    for (const piece of pieces) {
      const side = Math.max(piece.lengthIn, piece.widthIn, piece.heightIn)
      if (side > longest) {
        longest = side
        which = piece.n
      }
    }
    const who = many ? `Piece ${which}` : 'It'
    checks.push(
      longest > max
        ? { what: 'length', status: 'no', text: `${who} is ${lb(longest)} in long — over the ${about}${lb(max)} in they said they can take` }
        : { what: 'length', status: 'fits', text: `Shorter than the ${about}${lb(max)} in they said they can take` },
    )
  }

  // Weight against a stated max load.
  if (limits.maxLoadLb != null) {
    const max = limits.maxLoadLb
    weightsMissing = pieces.some((p) => p.weightLb == null)
    const total = pieces.reduce((sum, p) => sum + (p.weightLb ?? 0), 0)
    if (total > max) {
      checks.push({ what: 'weight', status: 'no', text: `${lb(total)} lb is ${lb(total - max)} lb over their ${lb(max)} lb max load` })
    } else if (!weightsMissing) {
      const tight = total > max * (1 - MAX_LOAD_TIGHT_FRACTION)
      checks.push({
        what: 'weight',
        status: tight ? 'tight' : 'fits',
        text: tight
          ? `${lb(total)} lb is within 10% of their ${lb(max)} lb max load`
          : `${lb(total)} lb is under their ${lb(max)} lb max load`,
      })
    }
  } else {
    ask.push('Max load')
  }

  const prefix = limits.appliesTo ? `On their ${limits.appliesTo}: ` : ''
  const said = (list: BigLiftCheck[]) => list.map((c) => sentence(c.text)).join('. ')
  const failed = checks.filter((c) => c.status === 'no')

  if (failed.length > 0) {
    return {
      status: 'no',
      label: BIG_LIFT_FIT_LABEL.no,
      reason: `${prefix}${said(failed)}.`,
      checks,
      ask,
      appliesTo: limits.appliesTo,
      door,
    }
  }

  const passed = checks.length > 0 ? `${said(checks)}. ` : ''
  if (ask.length > 0) {
    return {
      status: 'ask',
      label: BIG_LIFT_FIT_LABEL.ask,
      reason: `${prefix}${passed}Not on the sheet: ${ask.join(' and ').toLowerCase()}.`,
      checks,
      ask,
      appliesTo: limits.appliesTo,
      door,
    }
  }
  if (weightsMissing) {
    return {
      status: 'ask',
      label: 'Add weights',
      reason: `${prefix}${passed}Type in every weight to check their ${lb(limits.maxLoadLb ?? 0)} lb max load.`,
      checks,
      ask,
      appliesTo: limits.appliesTo,
      door,
    }
  }
  const status = checks.reduce<FitStatus>((s, c) => worse(s, c.status), 'fits')
  return {
    status,
    label: BIG_LIFT_FIT_LABEL[status],
    reason: `${prefix}${said(checks)}.`,
    checks,
    ask,
    appliesTo: limits.appliesTo,
    door,
  }
}

export type BigLiftFitRow = { status: BigLiftFitStatus; text: string }

/**
 * The verdict as short lines for the card, one per thing checked, each with
 * its own marker — then what the sheet does not give and has to be asked.
 */
export function bigLiftFitRows(fit: BigLiftFit): BigLiftFitRow[] {
  const rows: BigLiftFitRow[] = fit.checks.map((c) => ({ status: c.status, text: sentence(c.text) }))
  if (fit.ask.length > 0) {
    rows.push({ status: 'ask', text: `Not on the sheet — ask: ${fit.ask.join(', ').toLowerCase()}` })
  } else if (fit.status === 'ask') {
    // Everything is on the sheet but a weight is missing on the form.
    rows.push({ status: 'ask', text: 'Type in every weight to check their max load' })
  }
  return rows
}

const ORDER: Record<BigLiftFitStatus, number> = { fits: 0, tight: 1, ask: 2, no: 3 }

/** Carriers that look like they can take it first, "does not fit" last. Sheet order otherwise. */
export function orderByFit<T extends { key: string }>(
  cards: readonly T[],
  fits: ReadonlyMap<string, BigLiftFit | null>,
): T[] {
  return cards
    .map((card, i) => ({ card, i, rank: ORDER[fits.get(card.key)?.status ?? 'ask'] }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.card)
}

// ---------------------------------------------------------------------------
// The email a person sends
// ---------------------------------------------------------------------------

/** First name for "Hi Nick," — only when the sheet names one person. */
export function greetingName(whoToCall: string): string {
  const head = whoToCall.replace(/\([^)]*\)/g, ' ').split(/[,.;]/)[0]?.trim() ?? ''
  if (!head || /\b(or|and)\b/i.test(head)) return ''
  if (/\b(desk|line|dispatch|sales|charter|office|team|main|operations)\b/i.test(head)) return ''
  const words = head.split(/\s+/)
  if (words.length > 3 || !words.every((w) => /^[A-Z][A-Za-z'’-]*$/.test(w))) return ''
  return words[0] ?? ''
}

export type BigLiftEmailLoad = {
  pieces: readonly BigLiftPiece[]
  /** "Everett, WA (KPAE)" */
  pickupLine: string
  dropoffLine: string
  /** Short codes for the subject, e.g. "PAE". */
  pickupCode: string
  dropoffCode: string
  /** From `readyLine`, or '' when no time is set. */
  readyLine: string
}

export type BigLiftSender = {
  name: string
  company: string
  phone: string
}

export type BigLiftEmail = {
  to: string[]
  subject: string
  body: string
}

/** What the form still needs before the draft is worth sending. */
export function emailGaps(load: BigLiftEmailLoad): string[] {
  const gaps: string[] = []
  if (load.pieces.length === 0) gaps.push('a piece with all three sizes')
  if (!load.pickupLine) gaps.push('the pickup')
  if (!load.dropoffLine) gaps.push('the drop-off')
  return gaps
}

function pieceLine(p: BigLiftPiece): string {
  const size = `${Math.round(p.lengthIn)} x ${Math.round(p.widthIn)} x ${Math.round(p.heightIn)} in`
  const weight = p.weightLb != null ? `, ${lb(p.weightLb)} lb` : ''
  return `${size}${weight}, ${p.canTip ? 'can be tipped' : 'has to stay upright'}`
}

/**
 * One short request, filled from the form. It states the load and asks; it
 * never names a price, a promise, or another carrier.
 */
export function bigLiftEmailDraft(
  carrier: Pick<BigLiftCarrier, 'emails' | 'whoToCall'>,
  load: BigLiftEmailLoad,
  sender: BigLiftSender,
): BigLiftEmail {
  const n = load.pieces.length
  const allWeighed = n > 0 && load.pieces.every((p) => p.weightLb != null)
  const total = load.pieces.reduce((sum, p) => sum + (p.weightLb ?? 0), 0)
  const count = `${n} piece${n === 1 ? '' : 's'}`
  const totalText = allWeighed ? `, ${lb(total)} lb total` : ''

  const route = [load.pickupCode, load.dropoffCode].filter(Boolean).join(' to ')
  const subject = ['Charter request', route ? `: ${route}` : '', n > 0 ? `, ${count}${allWeighed ? `, ${lb(total)} lb` : ''}` : ''].join('')

  const name = greetingName(carrier.whoToCall)
  const lines: string[] = [name ? `Hi ${name},` : 'Hi,', '']
  lines.push('I have a load that needs to move by air and wanted to see if you can take it.', '')
  if (load.pickupLine) lines.push(`From: ${load.pickupLine}`)
  if (load.dropoffLine) lines.push(`To: ${load.dropoffLine}`)
  lines.push(`Ready: ${load.readyLine || 'time still to be confirmed'}`, '')
  if (n > 0) {
    lines.push(`${count}${totalText}. Sizes are length x width x height.`)
    load.pieces.forEach((p, i) => lines.push(n === 1 ? pieceLine(p) : `${i + 1}. ${pieceLine(p)}`))
    lines.push('')
  }
  lines.push('Can you do it, and what would it cost?')
  lines.push(sender.phone ? `If you need anything else from me, call or text ${sender.phone}.` : 'Let me know if you need anything else from me.')
  lines.push('', 'Thanks,', sender.name)
  if (sender.company) lines.push(sender.company)
  if (sender.phone) lines.push(sender.phone)

  return { to: [...carrier.emails], subject, body: lines.join('\n') }
}

/** `mailto:` link that opens the draft in the person's own mail app. */
export function bigLiftMailto(email: BigLiftEmail): string {
  const to = email.to.map((a) => encodeURIComponent(a).replace(/%40/g, '@')).join(',')
  return `mailto:${to}?subject=${encodeURIComponent(email.subject)}&body=${encodeURIComponent(email.body)}`
}

// ---------------------------------------------------------------------------
// Call log
// ---------------------------------------------------------------------------

/** One call or reply. `operatorKey` is the carrier key. Prices stay on staff screens. */
export type BigLiftCallEntry = CallLogEntry & {
  /** The load it was about, e.g. "3 pieces, 12,400 lb, longest 312 in". */
  load?: string
}

// ---------------------------------------------------------------------------
// The old "Heavy Cargo Carriers" call list, now part of Big lift
// ---------------------------------------------------------------------------

const sameCarrier = (a: string, b: string) =>
  normalizeOperatorName(bigLiftShortName(a)) === normalizeOperatorName(bigLiftShortName(b))

/**
 * Operators on the heavy cargo list that Big lift does not hold, as Big lift
 * carriers. The list is shared by the team and can hold someone the carrier
 * sheet has never heard of, so nobody goes missing when the group is not shown.
 */
export function heavyCargoNotInBigLift(
  lists: readonly Pick<BasePriorityList, 'client_name' | 'entries'>[],
  carriers: readonly BigLiftCarrier[],
): BigLiftCarrier[] {
  const out: BigLiftCarrier[] = []
  const used = new Set(carriers.map((c) => c.key))
  for (const e of lists.filter((l) => isHeavyCargoGroup(l.client_name)).flatMap((l) => l.entries)) {
    const name = e.company_name.trim()
    if (!name || [...carriers, ...out].some((c) => sameCarrier(c.operator, name))) continue
    const base = bigLiftKey(name) || 'call-list-carrier'
    let key = base
    for (let n = 2; used.has(key); n++) key = `${base}-${n}`
    used.add(key)
    const lines = [
      ...e.call_lines.map((c) => (c.label.trim() ? `${c.phone} (${c.label.trim()})` : c.phone)),
      e.phone_24hr,
      e.company_phone,
      e.contact_phone,
    ]
    const phones: BigLiftPhone[] = []
    for (const line of lines) {
      const p = parseBigLiftPhone(line)
      if (p && !phones.some((x) => digitsOf(x.number) === digitsOf(p.number))) phones.push(p)
    }
    out.push({
      key,
      operator: name,
      aircraft: e.fleet_types_csv.split('|').map((t) => t.trim()).filter(Boolean).join(', '),
      whoToCall: '',
      phones,
      emails: parseBigLiftEmails(e.general_email),
      seenFlying30d: '',
      limitText: '',
      limits: null,
      lastResult: e.notes.trim(),
      lastContact: '',
      contactSource: 'Your heavy cargo call list',
      phoneConfirmed: false,
    })
  }
  return out
}
