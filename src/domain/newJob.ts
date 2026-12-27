/**
 * New job — the one intake form on Dispatch.
 * Service type, prefill from a trip request or parsed call notes, and the
 * links that open the form. Pure TypeScript.
 */

import { pieceFromInputs, type CargoPiece } from '@/domain/cargoFit'
import { composeDimsLine, parseDims, totalWeightLbs } from '@/domain/dimsParser'
import type { TripRequestRecord } from '@/domain/tripRequest'

export const SERVICE_TYPES = ['air_cargo', 'air_pax', 'ground'] as const
export type ServiceType = (typeof SERVICE_TYPES)[number]

export const SERVICE_TYPE_LABEL: Record<ServiceType, string> = {
  air_cargo: 'Air cargo',
  air_pax: 'Air with people',
  ground: 'Ground',
}

/** What the vendor is called on each service line. */
export const SERVICE_VENDOR_LABEL: Record<ServiceType, string> = {
  air_cargo: 'Operator',
  air_pax: 'Operator',
  ground: 'Ground vendor',
}

export function isServiceType(raw: unknown): raw is ServiceType {
  return typeof raw === 'string' && (SERVICE_TYPES as readonly string[]).includes(raw)
}

/**
 * Service line of a trip. Older trips carry no service type — fall back to
 * whether people were on board.
 */
export function serviceTypeOfTrip(trip: {
  service_type?: string | null
  quick?: { service_type?: string | null; cargo_only?: boolean } | null
  hard_quote?: { payload_kind?: string | null } | null
}): ServiceType {
  if (isServiceType(trip.service_type)) return trip.service_type
  if (isServiceType(trip.quick?.service_type)) return trip.quick.service_type
  if (trip.quick) return trip.quick.cargo_only === false ? 'air_pax' : 'air_cargo'
  const kind = trip.hard_quote?.payload_kind
  return kind === 'pax' || kind === 'both' ? 'air_pax' : 'air_cargo'
}

export type NewJobLegPrefill = {
  origin_icao: string
  dest_icao: string
  /** yyyy-mm-dd, or '' */
  date: string
  pax: number
  /** HH:mm, or '' */
  pickup_time: string
}

export type NewJobPrefill = {
  client_id: string | null
  client_name: string
  service_type: ServiceType
  timing: 'asap' | 'scheduled'
  roundtrip: boolean
  legs: NewJobLegPrefill[]
  notes: string
  po: string
}

function cleanIcao(raw: string | null | undefined): string {
  return (raw ?? '').trim().toUpperCase()
}

function joinNotes(parts: Array<string | null | undefined>): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const p of parts) {
    const t = (p ?? '').trim()
    if (!t || seen.has(t.toLowerCase())) continue
    seen.add(t.toLowerCase())
    out.push(t)
  }
  return out.join('\n')
}

/** Fill the form from a trip request (client portal or desk). */
export function newJobPrefillFromRequest(row: TripRequestRecord): NewJobPrefill {
  const tripPax = row.pax?.length ?? 0
  const legs: NewJobLegPrefill[] = (row.legs ?? [])
    .filter((l) => cleanIcao(l.origin_icao) || cleanIcao(l.dest_icao))
    .map((l) => ({
      origin_icao: cleanIcao(l.origin_icao),
      dest_icao: cleanIcao(l.dest_icao),
      date: (l.date ?? '').trim(),
      pax: row.cargo_only ? 0 : Math.max(l.pax?.length ?? 0, tripPax),
      pickup_time: (l.pickup_time ?? '').trim(),
    }))
  const people = !row.cargo_only && legs.some((l) => l.pax > 0)
  return {
    client_id: row.client_id ?? null,
    client_name: (row.client_name ?? '').trim(),
    service_type: people ? 'air_pax' : 'air_cargo',
    timing: row.timing === 'scheduled' ? 'scheduled' : 'asap',
    roundtrip: row.direction === 'round_trip',
    legs,
    notes: joinNotes([
      row.cargo_notes,
      row.cargo_weight_lbs !== '' && row.cargo_weight_lbs != null
        ? `${row.cargo_weight_lbs} lb`
        : '',
      row.hazmat ? 'HAZMAT' : '',
      row.notes,
    ]),
    po: (row.po_number ?? '').trim(),
  }
}

/** The parts of a parsed call-notes draft the form needs. */
export type ParsedNotesLike = {
  client_id: string | null
  client_name: string
  timing: 'asap' | 'scheduled'
  roundtrip: boolean
  cargo_only: boolean
  pax_count: number
  pieces_text: string
  hazmat: boolean
  notes: string
  legs: Array<{
    origin_icao: string
    dest_icao: string
    date: string
    pax: number
  }>
}

/** Fill the form from parsed call notes. */
export function newJobPrefillFromNotes(draft: ParsedNotesLike): NewJobPrefill {
  const people = !draft.cargo_only && draft.pax_count > 0
  return {
    client_id: draft.client_id,
    client_name: draft.client_name.trim(),
    service_type: people ? 'air_pax' : 'air_cargo',
    timing: draft.timing,
    roundtrip: draft.roundtrip,
    legs: draft.legs
      .filter((l) => cleanIcao(l.origin_icao) || cleanIcao(l.dest_icao))
      .map((l) => ({
        origin_icao: cleanIcao(l.origin_icao),
        dest_icao: cleanIcao(l.dest_icao),
        date: draft.timing === 'scheduled' ? (l.date ?? '').trim() : '',
        pax: people ? Math.max(l.pax, draft.pax_count) : 0,
        pickup_time: '',
      })),
    notes: joinNotes([
      draft.pieces_text,
      draft.hazmat ? 'HAZMAT' : '',
      draft.notes,
    ]),
    po: '',
  }
}

/** Link that opens the New job form, optionally filled from a request. */
export function newJobHref(opts?: { requestId?: string | null }): string {
  const p = new URLSearchParams({ tool: 'quick' })
  if (opts?.requestId) p.set('request', opts.requestId)
  return `/dispatch?${p.toString()}`
}

/**
 * Where an old intake URL lands now. Every retired screen maps to the New
 * job form or the Dispatch drawer that replaced it.
 */
export function legacyIntakeRedirect(
  pathname: string,
  search = '',
): string | null {
  const q = new URLSearchParams(search)
  if (pathname === '/trips/new') {
    return newJobHref({ requestId: q.get('request') })
  }
  if (
    pathname === '/quotes/preview' ||
    pathname === '/desk' ||
    pathname === '/scratch'
  ) {
    return newJobHref()
  }
  const offers = /^\/trips\/([^/]+)\/offers$/.exec(pathname)
  if (offers) {
    const next = new URLSearchParams({ drawer: 'offers', focus: offers[1]! })
    if (q.get('add') === '1') next.set('add', '1')
    if (q.get('update') === '1') next.set('update', '1')
    return `/dispatch?${next.toString()}`
  }
  return null
}

/** Old `?tool=` values on Dispatch that now mean the New job form. */
export function isRetiredDispatchTool(tool: string | null): boolean {
  return tool === 'newtrip' || tool === 'scratchpad' || tool === 'parse'
}

// ───────── "What are we moving?" — the optional cargo row ─────────

/** The cargo row on the New job form, as typed. Inches and pounds. */
export type CargoRow = {
  length: string
  width: string
  height: string
  weight: string
  keepUpright: boolean
}

export function emptyCargoRow(): CargoRow {
  return { length: '', width: '', height: '', weight: '', keepUpright: false }
}

const UPRIGHT_WORDS = /keep upright|this side up|upright only|do not tip|don't tip/i

/**
 * The row as a notes line the dims parser reads back: "48x40x36 @ 400ea".
 * Empty until length, width and height are all filled in.
 */
export function cargoRowLine(row: CargoRow): string {
  const piece = pieceFromInputs(row)
  if (!piece) return ''
  const line = composeDimsLine({
    count: 1,
    l: String(piece.lengthIn),
    w: String(piece.widthIn),
    h: String(piece.heightIn),
    weightLbs: piece.weightLb ?? null,
  })
  return piece.keepUpright ? `${line} keep upright` : line
}

/**
 * The notes to save with a job: the cargo line first, then what was typed.
 * The form keeps cargo in the notes, so nothing new is stored. When the notes
 * already give the same size the line is not added twice.
 */
export function notesWithCargoRow(notes: string, row: CargoRow): string {
  const text = notes.trim()
  const piece = pieceFromInputs(row)
  const line = cargoRowLine(row)
  if (!piece || !line) return text
  const already = parseDims(text).pieces.some(
    (p) => p.l_in === piece.lengthIn && p.w_in === piece.widthIn && p.h_in === piece.heightIn,
  )
  if (already) return text
  return text ? `${line}\n${text}` : line
}

/**
 * The piece to check against aircraft doors: the cargo row when it is filled
 * in, otherwise the biggest piece the notes describe.
 */
export function cargoPieceForFit(
  row: CargoRow,
  notes: string,
): { piece: CargoPiece | null; from: 'row' | 'notes' | null; summary: string } {
  const typed = pieceFromInputs(row)
  if (typed) return { piece: typed, from: 'row', summary: '' }
  const pieces = parseDims(notes).pieces.filter((p) => p.l_in > 0 && p.w_in > 0 && p.h_in > 0)
  if (pieces.length === 0) return { piece: null, from: null, summary: '' }
  const size = (p: (typeof pieces)[number]) => Math.max(p.l_in, p.w_in, p.h_in)
  const biggest = pieces.reduce((a, b) =>
    size(b) > size(a) || (size(b) === size(a) && b.l_in * b.w_in * b.h_in > a.l_in * a.w_in * a.h_in) ? b : a,
  )
  const count = Math.max(1, biggest.count || 1)
  const total = totalWeightLbs(pieces)
  const piece: CargoPiece = {
    lengthIn: biggest.l_in,
    widthIn: biggest.w_in,
    heightIn: biggest.h_in,
    ...(total > 0 ? { weightLb: total / count } : {}),
    ...(count > 1 ? { count } : {}),
    ...(UPRIGHT_WORDS.test(notes) ? { keepUpright: true } : {}),
  }
  const many = pieces.length > 1 || count > 1
  const summary = [
    `${biggest.l_in} × ${biggest.w_in} × ${biggest.h_in} in`,
    total > 0 ? `${Math.round(total).toLocaleString('en-US')} lb${many ? ' in all' : ''}` : '',
    pieces.length > 1 ? `largest of ${pieces.length} sizes` : count > 1 ? `${count} pieces` : '',
  ]
    .filter(Boolean)
    .join(', ')
  return { piece, from: 'notes', summary }
}
